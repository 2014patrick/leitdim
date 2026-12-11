'use strict';
// Anmeldung der Apps im Verbund: eine kleine JSON-Datei pro App unter
//   %USERPROFILE%\.sphere-interactive\Apps\<id>.json   (ab Verbund 1.3; bis 1.2 %LOCALAPPDATA%\Sphere Interactive\Apps)
// Art «store» (ab 1.3): App aus dem Microsoft Store – «exe» ist ihr Ausführungs-Alias (sphere-<id>.exe), siehe docs/store.md.
// Jede App schreibt ihre Datei bei jedem Start (nur gepackte Versionen, nur wenn sich etwas geändert hat).
// Andere Apps lesen sie, um die App zu finden und zu wissen, welche Links sie versteht.
//
// Die Datei ist für jedes Programm des Benutzers beschreibbar. Darum gilt beim Lesen: alles prüfen, nichts
// übernehmen, was der Katalog nicht bestätigt (Name, Schema, Programmname, Download), nie Argumente oder
// Befehle aus der Datei. Was gestartet wird, entscheiden Katalog, Pfadprüfung und Standard-Ort/Bestätigung.

const fs = require('./fs.cjs');
const { katalogEintrag } = require('./katalog.cjs');
const { aktionenVon, LINK_VERSION } = require('./links.cjs');
const { SLK_VERSION } = require('./verknuepfung.cjs');
const { lokalerPfadPruefen, pfadModul, gleicherPfad, jsonAtomarSchreiben, kleineJsonDateiLesen, aliasName } = require('./pfade.cjs');

const FORMAT = 1;
const ARTEN = Object.freeze(['installer', 'portable', 'ordner', 'store']);
const MAX_DATEI = 96 * 1024;
const MAX_SYMBOL = 48 * 1024;
const VERSION_RE = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

/** Kleines PNG als data-URL (16–256 px, höchstens 48 KB) oder null. */
function symbolPruefen(s) {
  if (typeof s !== 'string' || !s.startsWith('data:image/png;base64,')) return null;
  const b64 = s.slice('data:image/png;base64,'.length);
  if (!b64 || b64.length > Math.ceil((MAX_SYMBOL * 4) / 3) + 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return null;
  const buf = Buffer.from(b64, 'base64');
  if (buf.length < 33 || buf.length > MAX_SYMBOL) return null;
  if (!buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return null;
  if (buf.readUInt32BE(8) !== 13 || buf.toString('latin1', 12, 16) !== 'IHDR') return null;
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);
  if (w < 16 || h < 16 || w > 256 || h > 256) return null;
  return s;
}

/** Programmname passend zur Art: Store = Alias «sphere-<id>.exe», sonst laut Katalog. */
const nameOk = (e, art, name) => (art === 'store' ? name.toLowerCase() === aliasName(e.id) : e.exeMuster.test(name));

/** Gibt es den Pfad (ohne Verweisen zu folgen – ein Store-Alias ist ein Verweis)? */
function vorhanden(p) {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

/** Datei der App im Apps-Ordner (nur Katalog-IDs – kein Pfad aus fremden Angaben). */
function registrierungsDatei(ordner, app, plattform = process.platform) {
  if (!katalogEintrag(app)) throw new Error(`Unbekannte App ${app}`);
  return pfadModul(plattform).join(ordner, `${app}.json`);
}

/**
 * Prüft den Inhalt einer Registrierungsdatei und gibt nur geprüfte Felder zurück – oder { ok: false, grund }.
 * Name, Schema, Download usw. kommen nie aus der Datei, sondern aus dem Katalog.
 */
function registrierungPruefen(obj, { app, plattform = process.platform } = {}) {
  const e = katalogEintrag(app);
  if (!e) return { ok: false, grund: 'unbekannte App' };
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, grund: 'kein Objekt' };
  const feld = (k) => (Object.prototype.hasOwnProperty.call(obj, k) ? obj[k] : undefined);
  if (feld('format') !== FORMAT) return { ok: false, grund: 'Format unbekannt' };
  if (feld('id') !== app) return { ok: false, grund: 'falsche App' };
  const art = feld('art');
  if (!ARTEN.includes(art)) return { ok: false, grund: 'Art ungültig' };
  const exe = feld('exe');
  const p = lokalerPfadPruefen(exe, { plattform, endungen: ['.exe'] });
  if (!p.ok) return { ok: false, grund: `Programmpfad ungültig (${p.grund})` };
  if (!nameOk(e, art, pfadModul(plattform).basename(p.pfad))) return { ok: false, grund: 'Programmname passt nicht zur App' };
  const version = typeof feld('version') === 'string' && VERSION_RE.test(feld('version')) ? feld('version') : null;
  const links = Number.isInteger(feld('links')) && feld('links') >= 1 && feld('links') <= 99 ? feld('links') : null;
  const bekannte = aktionenVon(app);
  const aktionen = Array.isArray(feld('aktionen')) ? [...new Set(feld('aktionen').filter((a) => typeof a === 'string' && bekannte.includes(a)))] : [];
  const slk = Array.isArray(feld('slk')) ? [...new Set(feld('slk').filter((v) => Number.isInteger(v) && v >= 1 && v <= 9))] : [];
  // Wechsel im gleichen Fenster (Verbund 1.1): Version der Übergabe, die diese App versteht – ältere Dateien ohne Feld
  const fenster = Number.isInteger(feld('fenster')) && feld('fenster') >= 1 && feld('fenster') <= 9 ? feld('fenster') : null;
  return {
    ok: true,
    daten: Object.freeze({
      id: app,
      exe: p.pfad,
      art,
      version,
      links,
      aktionen: Object.freeze(aktionen),
      slk: Object.freeze(slk),
      fenster,
      protokoll: feld('protokoll') === e.schema ? e.schema : null,
      symbol: symbolPruefen(feld('symbol')),
    }),
  };
}

/** Liest und prüft die Registrierung einer App. { ok: true, daten } oder { ok: false, grund }. */
function registrierungLesen({ ordner, app, plattform = process.platform }) {
  let datei;
  try {
    datei = registrierungsDatei(ordner, app, plattform);
  } catch (err) {
    return { ok: false, grund: err.message };
  }
  const r = kleineJsonDateiLesen(datei, MAX_DATEI);
  if (!r.ok) return r;
  return registrierungPruefen(r.daten, { app, plattform });
}

/**
 * Schreibt die eigene Registrierung. Regeln:
 * - nur mit gültigem, existierendem Programmpfad, der zum Katalog passt;
 * - die Store-Version hat Vorrang vor allen anderen (sie läuft auch mit Smart App Control): eine installierte, portable
 *   oder Ordner-Version überschreibt die Registrierung der Store-Version nicht, solange deren Alias noch existiert;
 * - eine installierte Version hat Vorrang: eine portable/Ordner-Version überschreibt die Registrierung einer
 *   installierten nicht, solange deren Programm noch existiert (sonst wechselt der Eintrag bei jedem Start);
 * - schreibt nur, wenn sich etwas geändert hat (Zeitstempel zählt nicht).
 * Ergebnis { geschrieben: boolean, grund }.
 */
function registrierungSchreiben({
  ordner,
  app,
  version,
  exe,
  art,
  aktionen = aktionenVon(app),
  symbol = null,
  fenster = null,
  plattform = process.platform,
  existiert = null,
  jetzt = () => new Date(),
}) {
  // ein Store-Alias ist ein Verweis ohne Inhalt: nur nachsehen, ob er da ist (nicht folgen)
  const da = typeof existiert === 'function' ? existiert : (pfad) => (art === 'store' ? vorhanden(pfad) : fs.existsSync(pfad));
  const e = katalogEintrag(app);
  if (!e) throw new Error(`Unbekannte App ${app}`);
  if (!ARTEN.includes(art)) return { geschrieben: false, grund: 'keine gepackte Version' };
  if (typeof version !== 'string' || !VERSION_RE.test(version)) throw new Error('Version ungültig (1.2.3)');
  const p = lokalerPfadPruefen(exe, { plattform, endungen: ['.exe'] });
  if (!p.ok) throw new Error(`Programmpfad ungültig (${p.grund})`);
  if (!nameOk(e, art, pfadModul(plattform).basename(p.pfad))) throw new Error('Programmname passt nicht zum Katalog');
  if (!da(p.pfad)) return { geschrieben: false, grund: 'Programm nicht gefunden' };
  const bekannte = aktionenVon(app);
  const akt = [...new Set(aktionen)];
  for (const a of akt) if (!bekannte.includes(a)) throw new Error(`Aktion ${a} gibt es für ${app} nicht`);
  if (symbol !== null && !symbolPruefen(symbol)) throw new Error('Symbol ungültig (PNG 16–256 px, höchstens 48 KB)');
  if (fenster !== null && !(Number.isInteger(fenster) && fenster >= 1 && fenster <= 9)) throw new Error('Fenster-Version ungültig');

  const vorher = registrierungLesen({ ordner, app, plattform });
  const vorherDa = (d) => (typeof existiert === 'function' ? existiert(d.exe) : d.art === 'store' ? vorhanden(d.exe) : fs.existsSync(d.exe));
  if (vorher.ok && art !== 'store' && vorher.daten.art === 'store' && vorherDa(vorher.daten)) {
    return { geschrieben: false, grund: 'Store-Version hat Vorrang' };
  }
  if (vorher.ok && art !== 'installer' && art !== 'store' && vorher.daten.art === 'installer' && !gleicherPfad(vorher.daten.exe, p.pfad, plattform) && vorherDa(vorher.daten)) {
    return { geschrieben: false, grund: 'installierte Version hat Vorrang' };
  }
  const inhalt = {
    format: FORMAT,
    id: app,
    name: e.name,
    version,
    exe: p.pfad,
    art,
    protokoll: e.schema,
    links: e.schema ? LINK_VERSION : null,
    aktionen: akt,
    slk: [SLK_VERSION],
    symbol,
  };
  // nur mit Wechsel im gleichen Fenster (ältere Leser übergehen unbekannte Felder)
  if (fenster !== null) inhalt.fenster = fenster;
  if (vorher.ok) {
    const d = vorher.daten;
    const gleich =
      d.version === version && d.exe === p.pfad && d.art === art && d.links === inhalt.links &&
      JSON.stringify(d.aktionen) === JSON.stringify(akt) && JSON.stringify(d.slk) === JSON.stringify(inhalt.slk) &&
      d.protokoll === inhalt.protokoll && d.symbol === symbol && d.fenster === fenster;
    if (gleich) return { geschrieben: false, grund: 'unverändert' };
  }
  jsonAtomarSchreiben(registrierungsDatei(ordner, app, plattform), { ...inhalt, aktualisiert: jetzt().toISOString() }, 0o644);
  return { geschrieben: true, grund: vorher.ok ? 'aktualisiert' : 'neu' };
}

/** Entfernt die eigene Registrierung, wenn sie auf dieses Programm zeigt (z. B. beim Deinstallieren). */
function registrierungEntfernen({ ordner, app, exe, plattform = process.platform }) {
  const r = registrierungLesen({ ordner, app, plattform });
  if (!r.ok || !gleicherPfad(r.daten.exe, exe, plattform)) return false;
  try {
    fs.rmSync(registrierungsDatei(ordner, app, plattform), { force: true });
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  REGISTRIERUNG_FORMAT: FORMAT,
  ARTEN,
  symbolPruefen,
  registrierungsDatei,
  registrierungPruefen,
  registrierungLesen,
  registrierungSchreiben,
  registrierungEntfernen,
};
