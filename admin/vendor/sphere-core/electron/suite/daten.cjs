'use strict';
// Eigene Daten einer App ausserhalb von AppData (Verbund 1.4, docs/store.md «Daten»).
//
// Im Microsoft-Store-Paket landen NEUE Dateien in %APPDATA%/%LOCALAPPDATA% in einem privaten Ordner je Paket und werden
// beim Deinstallieren (und bei «Zurücksetzen») gelöscht; die GitHub-Version sähe einen anderen Stand. Darum liegen die
// eigenen Daten jeder App mit wertvollen Daten (Kalender, Mails, Projekte, Rechnungen, Zeiten …) im Benutzerordner:
//
//     %USERPROFILE%\.sphere-interactive\<Name>
//
// Gleicher Ort für die GitHub- und die Store-Version. Caches von Chromium bleiben in AppData (userData).
// datenUmziehen() holt die bisherigen Daten einmal aus dem alten Ort: kopieren → jede Datei Byte für Byte prüfen →
// übernehmen → Marke schreiben. Der alte Ort bleibt unverändert als Sicherung (nur eine Notiz kommt dazu).
// Scheitert etwas, ist im neuen Ordner nichts halb da und die App arbeitet für diese Sitzung am alten Ort weiter.

const path = require('node:path');
const crypto = require('node:crypto');
const fs = require('./fs.cjs');
const { verbundOrdner, pfadModul, lokalerPfadPruefen, liegtIn } = require('./pfade.cjs');

const DATEN_FORMAT = 1;
/** Marke im neuen Ordner: gibt es sie, ist der Ordner eingerichtet (umgezogen, neu oder schon vorhanden). */
const DATEN_MARKE = '.sphere-daten.json';
const SPERRE = '.sphere-umzug.sperre';
const ZWISCHEN = '.sphere-umzug-';
const NOTIZ = 'UMGEZOGEN.txt';
const SPERRE_VERALTET_MS = 15 * 60 * 1000;
/** Diese Namen gehören dem Verbund selbst (verbundOrdner) und sind keine App-Ordner. */
const VERBUND_NAMEN = new Set(['apps', 'fenster', 'verknuepfungen', 'katalog']);
const NAME_RE = /^[A-Za-z][A-Za-z0-9 _-]{0,38}[A-Za-z0-9]$/;
const EINTRAG_RE = /^[^\\/:*?"<>|\u0000-\u001f]{1,120}$/;

class DatenFehler extends Error {
  constructor(code, meldung, ursache) {
    super(meldung);
    this.name = 'DatenFehler';
    this.code = code;
    if (ursache) this.cause = ursache;
  }
}

function nameGueltig(name) {
  return typeof name === 'string' && NAME_RE.test(name) && !VERBUND_NAMEN.has(name.toLowerCase());
}

/** %USERPROFILE%\.sphere-interactive\<Name> (Windows, nie UNC) bzw. ~/.sphere-interactive/<Name>. */
function appDatenOrdner(name, o = {}) {
  if (!nameGueltig(name)) throw new DatenFehler('NAME', `Ungültiger Name für den Datenordner: ${String(name)}`);
  return pfadModul(o.plattform).join(verbundOrdner(o), name);
}

/** Ausgelassene Pfade (Zwischenspeicher in einem Daten-Ordner, z. B. «data/blobs»): relativ, «/» als Trenner. */
function auslassenPruefen(auslassen) {
  if (auslassen === undefined || auslassen === null) return new Set();
  if (!Array.isArray(auslassen) || auslassen.length > 50) throw new DatenFehler('EINTRAG', 'Ungültige Liste der ausgelassenen Pfade.');
  const out = new Set();
  for (const a of auslassen) {
    if (typeof a !== 'string' || a.length > 240) throw new DatenFehler('EINTRAG', 'Ungültiger ausgelassener Pfad.');
    const teile = a.split('/');
    if (teile.length < 1 || !teile.every((t) => EINTRAG_RE.test(t) && t !== '.' && t !== '..' && !/^\s|[\s.]$/.test(t))) {
      throw new DatenFehler('EINTRAG', `Ungültiger ausgelassener Pfad: ${a}`);
    }
    out.add(teile.join('/'));
  }
  return out;
}

function eintragGueltig(e) {
  return typeof e === 'string' && EINTRAG_RE.test(e) && e !== '.' && e !== '..' && !/^\s|[\s.]$/.test(e) && !e.startsWith('.sphere-');
}

async function lstatOderNull(p) {
  try {
    return await fs.promises.lstat(p);
  } catch (e) {
    if (e && e.code === 'ENOENT') return null;
    throw e;
  }
}

async function hashDatei(p) {
  const h = crypto.createHash('sha256');
  let groesse = 0;
  await new Promise((resolve, reject) => {
    const s = fs.createReadStream(p);
    s.on('data', (d) => {
      groesse += d.length;
      h.update(d);
    });
    s.on('error', reject);
    s.on('end', resolve);
  });
  return { sha256: h.digest('hex'), groesse };
}

/** Datei kopieren (Stream) und auf die Platte schreiben lassen; gibt Hash/Grösse der gelesenen Quelle zurück. */
async function dateiKopieren(von, nach) {
  const h = crypto.createHash('sha256');
  let groesse = 0;
  await new Promise((resolve, reject) => {
    const r = fs.createReadStream(von);
    const w = fs.createWriteStream(nach, { flags: 'wx' });
    r.on('data', (d) => {
      groesse += d.length;
      h.update(d);
    });
    r.on('error', (e) => {
      w.destroy();
      reject(e);
    });
    w.on('error', reject);
    w.on('finish', resolve);
    r.pipe(w);
  });
  const fd = await fs.promises.open(nach, 'r+');
  try {
    await fd.sync();
  } finally {
    await fd.close();
  }
  return { sha256: h.digest('hex'), groesse };
}

/** Rekursiv kopieren; nur gewöhnliche Dateien und Ordner (Verknüpfungen/Geräte → Fehler). */
async function baumKopieren(von, nach, rel, liste, auslassen = new Set()) {
  if (auslassen.has(rel)) return; // Zwischenspeicher: nicht mitnehmen (auch keine Prüfung, ob Verknüpfung)
  const st = await fs.promises.lstat(von);
  if (st.isSymbolicLink()) throw new DatenFehler('VERKNUEPFUNG', `Verknüpfung im Datenordner wird nicht übernommen: ${rel}`);
  if (st.isDirectory()) {
    await fs.promises.mkdir(nach);
    const namen = (await fs.promises.readdir(von)).sort();
    for (const n of namen) await baumKopieren(path.join(von, n), path.join(nach, n), rel ? `${rel}/${n}` : n, liste, auslassen);
    liste.push({ rel, ordner: true });
    return;
  }
  if (!st.isFile()) throw new DatenFehler('SPEZIAL', `Keine gewöhnliche Datei: ${rel}`);
  const q = await dateiKopieren(von, nach);
  liste.push({ rel, von, nach, ...q });
}

async function jsonAtomar(datei, obj) {
  const tmp = `${datei}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const fd = await fs.promises.open(tmp, 'wx');
  try {
    await fd.writeFile(`${JSON.stringify(obj, null, 2)}\n`, 'utf8');
    await fd.sync();
  } finally {
    await fd.close();
  }
  await fs.promises.rename(tmp, datei);
}

async function markeLesen(nach) {
  try {
    const t = await fs.promises.readFile(path.join(nach, DATEN_MARKE), 'utf8');
    if (t.length > 64 * 1024) return { kaputt: true };
    const o = JSON.parse(t);
    return o && typeof o === 'object' && !Array.isArray(o) ? o : { kaputt: true };
  } catch (e) {
    if (e && e.code === 'ENOENT') return null;
    return { kaputt: true };
  }
}

async function sperreNehmen(nach, jetzt) {
  const datei = path.join(nach, SPERRE);
  for (let versuch = 0; versuch < 2; versuch++) {
    try {
      const fd = await fs.promises.open(datei, 'wx');
      await fd.writeFile(JSON.stringify({ pid: process.pid, zeit: new Date(jetzt()).toISOString() }));
      await fd.close();
      return datei;
    } catch (e) {
      if (!e || e.code !== 'EEXIST') throw e;
      const st = await lstatOderNull(datei);
      if (st && jetzt() - st.mtimeMs > SPERRE_VERALTET_MS) {
        await fs.promises.rm(datei, { force: true });
        continue;
      }
      throw new DatenFehler('BELEGT', 'Der Datenordner wird gerade von einem anderen Programm eingerichtet.');
    }
  }
  throw new DatenFehler('BELEGT', 'Der Datenordner wird gerade von einem anderen Programm eingerichtet.');
}

/**
 * Datenordner einrichten und – einmal – die bisherigen Daten aus dem alten Ort übernehmen.
 *
 * @param {object} o
 * @param {string} o.von        bisheriger Ordner (z. B. %APPDATA%\Zenit)
 * @param {string} o.nach       neuer Ordner (appDatenOrdner(name))
 * @param {string[]} o.eintraege Namen der Dateien/Ordner in «von», die zu den Daten gehören (nie Caches)
 * @param {string} [o.app]      Name für die Notiz im alten Ordner
 * @param {string[]} [o.auslassen] Pfade innerhalb der Einträge, die nicht mitkommen (Zwischenspeicher, z. B. «data/blobs»)
 * @returns {Promise<{status:'bereit'|'vorhanden'|'neu'|'umgezogen', ordner:string, altAuchDa?:boolean, dateien?:number, bytes?:number}>}
 *   bereit     – schon eingerichtet (Marke vorhanden): nichts getan
 *   vorhanden  – im neuen Ordner lagen schon Daten (ohne Marke): nichts kopiert, Marke geschrieben
 *   neu        – am alten Ort gab es nichts: leerer Ordner mit Marke
 *   umgezogen  – Daten kopiert, geprüft und übernommen; alter Ort unverändert (plus Notiz)
 * Wirft DatenFehler (code BELEGT, VERKNUEPFUNG, SPEZIAL, GEAENDERT, PRUEFUNG, PFAD, EINTRAG) – dann ist im neuen Ordner
 * nichts Halbes geblieben; die App arbeitet für diese Sitzung am alten Ort weiter und versucht es beim nächsten Start.
 */
async function datenUmziehen({ von, nach, eintraege, auslassen, app = '', plattform = process.platform, jetzt = Date.now } = {}) {
  for (const [n, p] of [['von', von], ['nach', nach]]) {
    if (!lokalerPfadPruefen(p, { plattform, ordner: true }).ok) throw new DatenFehler('PFAD', `Ungültiger Pfad (${n}).`);
  }
  if (liegtIn(nach, von, plattform) || liegtIn(von, nach, plattform)) throw new DatenFehler('PFAD', 'Alter und neuer Ordner überschneiden sich.');
  if (!Array.isArray(eintraege) || eintraege.length === 0 || !eintraege.every(eintragGueltig) || new Set(eintraege).size !== eintraege.length) {
    throw new DatenFehler('EINTRAG', 'Ungültige Liste der Daten-Einträge.');
  }
  const ohne = auslassenPruefen(auslassen);
  await fs.promises.mkdir(nach, { recursive: true });
  const marke = await markeLesen(nach);
  if (marke && !marke.kaputt) return { status: 'bereit', ordner: nach };

  const sperre = await sperreNehmen(nach, jetzt);
  let zwischen = null;
  try {
    // Nochmals unter der Sperre (ein anderer Prozess kann gerade fertig geworden sein).
    const m2 = await markeLesen(nach);
    if (m2 && !m2.kaputt) return { status: 'bereit', ordner: nach };

    const altDa = [];
    for (const e of eintraege) if (await lstatOderNull(path.join(von, e))) altDa.push(e);
    const neuDa = [];
    for (const e of eintraege) if (await lstatOderNull(path.join(nach, e))) neuDa.push(e);
    const zeit = new Date(jetzt()).toISOString();

    if (neuDa.length > 0) {
      // Im neuen Ordner liegen schon Daten ohne Marke. Gibt es auch alte, ist unklar, welche gelten (z. B. ein früherer
      // Umzug brach mitten im Übernehmen ab) → nichts entscheiden, am alten Ort weiterarbeiten und melden.
      if (altDa.length > 0) throw new DatenFehler('UNKLAR', `Im neuen Datenordner (${nach}) und am bisherigen Ort liegen Daten – bitte prüfen.`);
      await jsonAtomar(path.join(nach, DATEN_MARKE), { format: DATEN_FORMAT, art: 'vorhanden', zeit });
      return { status: 'vorhanden', ordner: nach };
    }
    if (await lstatOderNull(path.join(von, NOTIZ))) {
      // Schon einmal umgezogen, aber der neue Ordner ist weg (gelöscht, anderes Benutzerprofil …): die Daten am alten
      // Ort sind die ALTE Fassung – nie still wieder übernehmen und nie still leer neu beginnen.
      throw new DatenFehler('UNKLAR', `Die Daten wurden schon einmal nach ${nach} übernommen, der Ordner fehlt aber – bitte prüfen.`);
    }
    if (altDa.length === 0) {
      await jsonAtomar(path.join(nach, DATEN_MARKE), { format: DATEN_FORMAT, art: 'neu', zeit });
      return { status: 'neu', ordner: nach };
    }

    zwischen = path.join(nach, `${ZWISCHEN}${crypto.randomBytes(6).toString('hex')}`);
    await fs.promises.mkdir(zwischen);
    const liste = [];
    for (const e of altDa) await baumKopieren(path.join(von, e), path.join(zwischen, e), e, liste, ohne);

    // Prüfen: Kopie = gelesene Quelle, und die Quelle hat sich während des Kopierens nicht verändert.
    let bytes = 0;
    let dateien = 0;
    for (const d of liste) {
      if (d.ordner) continue;
      const kopie = await hashDatei(d.nach);
      if (kopie.sha256 !== d.sha256 || kopie.groesse !== d.groesse) throw new DatenFehler('PRUEFUNG', `Kopie stimmt nicht: ${d.rel}`);
      const quelle = await hashDatei(d.von);
      if (quelle.sha256 !== d.sha256 || quelle.groesse !== d.groesse) throw new DatenFehler('GEAENDERT', `Datei hat sich während des Umzugs verändert: ${d.rel}`);
      bytes += d.groesse;
      dateien += 1;
    }

    // Übernehmen (gleicher Ordner → umbenennen). Scheitert eines, wird Bisheriges zurückgelegt.
    const uebernommen = [];
    try {
      for (const e of altDa) {
        await fs.promises.rename(path.join(zwischen, e), path.join(nach, e));
        uebernommen.push(e);
      }
    } catch (err) {
      for (const e of uebernommen.reverse()) {
        try {
          await fs.promises.rename(path.join(nach, e), path.join(zwischen, e));
        } catch {
          /* bleibt liegen; ohne Marke gilt der Ordner beim nächsten Start als «vorhanden» → nie gemischt */
        }
      }
      throw new DatenFehler('PRUEFUNG', 'Daten konnten nicht übernommen werden.', err);
    }
    await jsonAtomar(path.join(nach, DATEN_MARKE), { format: DATEN_FORMAT, art: 'umgezogen', zeit, von, eintraege: altDa, ...(ohne.size ? { ausgelassen: [...ohne] } : {}), dateien, bytes });
    await fs.promises.rm(zwischen, { recursive: true, force: true });
    zwischen = null;
    try {
      const text =
        `Die Daten${app ? ` von ${app}` : ''} liegen seit ${zeit.slice(0, 10)} in:\r\n${nach}\r\n\r\n` +
        `Die Dateien hier sind die alte Fassung (Sicherung vom Umzug) und werden nicht mehr benutzt.\r\n` +
        `Sie dürfen bleiben; löschen erst, wenn im neuen Ordner alles stimmt.\r\n`;
      await fs.promises.writeFile(path.join(von, NOTIZ), text, { flag: 'w' });
    } catch {
      /* Notiz ist freiwillig */
    }
    return { status: 'umgezogen', ordner: nach, dateien, bytes };
  } catch (e) {
    if (e instanceof DatenFehler) throw e;
    throw new DatenFehler('FEHLER', `Datenordner konnte nicht eingerichtet werden: ${e && e.message ? e.message : e}`, e);
  } finally {
    if (zwischen) await fs.promises.rm(zwischen, { recursive: true, force: true }).catch(() => {});
    await fs.promises.rm(sperre, { force: true }).catch(() => {});
  }
}

/**
 * Bequem für den Start einer App: Ordner bestimmen, umziehen, nie werfen.
 * @returns {Promise<{ordner:string, status:string, neu:boolean, fehler?:DatenFehler}>}
 *   neu=true: die App arbeitet im neuen Ordner; bei einem Fehler am alten Ort («von») – mit fehler zum Anzeigen.
 */
async function datenOrdnerBereitstellen({ name, von, eintraege, auslassen, o = {}, jetzt } = {}) {
  let nach;
  try {
    nach = appDatenOrdner(name, o);
    const r = await datenUmziehen({ von, nach, eintraege, auslassen, app: name, plattform: o.plattform || process.platform, ...(jetzt ? { jetzt } : {}) });
    return { ordner: r.ordner, status: r.status, neu: true, ...(r.dateien != null ? { dateien: r.dateien, bytes: r.bytes } : {}) };
  } catch (e) {
    const fehler = e instanceof DatenFehler ? e : new DatenFehler('FEHLER', String(e && e.message ? e.message : e), e);
    return { ordner: von, status: 'alt', neu: false, fehler };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Synchron (für Apps, die ihren Datenordner schon beim Laden des Hauptprozesses brauchen, z. B. Planwerk). Gleiche
// Regeln und gleiche Marke wie oben; blockiert nur beim ersten Start einmal für die Dauer des Kopierens.

function lstatOderNullSync(p) {
  try {
    return fs.lstatSync(p);
  } catch (e) {
    if (e && e.code === 'ENOENT') return null;
    throw e;
  }
}

function hashDateiSync(p) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(p, 'r');
  let groesse = 0;
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      groesse += n;
      h.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return { sha256: h.digest('hex'), groesse };
}

function baumKopierenSync(von, nach, rel, liste, auslassen = new Set()) {
  if (auslassen.has(rel)) return;
  const st = fs.lstatSync(von);
  if (st.isSymbolicLink()) throw new DatenFehler('VERKNUEPFUNG', `Verknüpfung im Datenordner wird nicht übernommen: ${rel}`);
  if (st.isDirectory()) {
    fs.mkdirSync(nach);
    for (const n of fs.readdirSync(von).sort()) baumKopierenSync(path.join(von, n), path.join(nach, n), rel ? `${rel}/${n}` : n, liste, auslassen);
    liste.push({ rel, ordner: true });
    return;
  }
  if (!st.isFile()) throw new DatenFehler('SPEZIAL', `Keine gewöhnliche Datei: ${rel}`);
  const q = hashDateiSync(von);
  fs.copyFileSync(von, nach, fs.constants.COPYFILE_EXCL);
  const fd = fs.openSync(nach, 'r+');
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  liste.push({ rel, von, nach, ...q });
}

function jsonAtomarSync(datei, obj) {
  const tmp = `${datei}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const fd = fs.openSync(tmp, 'wx');
  try {
    fs.writeFileSync(fd, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, datei);
}

function markeLesenSync(nach) {
  try {
    const t = fs.readFileSync(path.join(nach, DATEN_MARKE), 'utf8');
    if (t.length > 64 * 1024) return { kaputt: true };
    const o = JSON.parse(t);
    return o && typeof o === 'object' && !Array.isArray(o) ? o : { kaputt: true };
  } catch (e) {
    if (e && e.code === 'ENOENT') return null;
    return { kaputt: true };
  }
}

function sperreNehmenSync(nach, jetzt) {
  const datei = path.join(nach, SPERRE);
  for (let versuch = 0; versuch < 2; versuch++) {
    try {
      const fd = fs.openSync(datei, 'wx');
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, zeit: new Date(jetzt()).toISOString() }));
      fs.closeSync(fd);
      return datei;
    } catch (e) {
      if (!e || e.code !== 'EEXIST') throw e;
      const st = lstatOderNullSync(datei);
      if (st && jetzt() - st.mtimeMs > SPERRE_VERALTET_MS) {
        fs.rmSync(datei, { force: true });
        continue;
      }
      throw new DatenFehler('BELEGT', 'Der Datenordner wird gerade von einem anderen Programm eingerichtet.');
    }
  }
  throw new DatenFehler('BELEGT', 'Der Datenordner wird gerade von einem anderen Programm eingerichtet.');
}

/** Wie datenUmziehen, aber synchron. */
function datenUmziehenSync({ von, nach, eintraege, auslassen, app = '', plattform = process.platform, jetzt = Date.now } = {}) {
  for (const [n, p] of [['von', von], ['nach', nach]]) {
    if (!lokalerPfadPruefen(p, { plattform, ordner: true }).ok) throw new DatenFehler('PFAD', `Ungültiger Pfad (${n}).`);
  }
  if (liegtIn(nach, von, plattform) || liegtIn(von, nach, plattform)) throw new DatenFehler('PFAD', 'Alter und neuer Ordner überschneiden sich.');
  if (!Array.isArray(eintraege) || eintraege.length === 0 || !eintraege.every(eintragGueltig) || new Set(eintraege).size !== eintraege.length) {
    throw new DatenFehler('EINTRAG', 'Ungültige Liste der Daten-Einträge.');
  }
  const ohne = auslassenPruefen(auslassen);
  fs.mkdirSync(nach, { recursive: true });
  const marke = markeLesenSync(nach);
  if (marke && !marke.kaputt) return { status: 'bereit', ordner: nach };
  let sperre;
  try {
    sperre = sperreNehmenSync(nach, jetzt);
  } catch (e) {
    if (e instanceof DatenFehler) throw e;
    throw new DatenFehler('FEHLER', `Datenordner konnte nicht eingerichtet werden: ${e && e.message ? e.message : e}`, e);
  }
  let zwischen = null;
  try {
    const m2 = markeLesenSync(nach);
    if (m2 && !m2.kaputt) return { status: 'bereit', ordner: nach };
    const altDa = eintraege.filter((e) => lstatOderNullSync(path.join(von, e)));
    const neuDa = eintraege.filter((e) => lstatOderNullSync(path.join(nach, e)));
    const zeit = new Date(jetzt()).toISOString();
    if (neuDa.length > 0) {
      if (altDa.length > 0) throw new DatenFehler('UNKLAR', `Im neuen Datenordner (${nach}) und am bisherigen Ort liegen Daten – bitte prüfen.`);
      jsonAtomarSync(path.join(nach, DATEN_MARKE), { format: DATEN_FORMAT, art: 'vorhanden', zeit });
      return { status: 'vorhanden', ordner: nach };
    }
    if (lstatOderNullSync(path.join(von, NOTIZ))) {
      throw new DatenFehler('UNKLAR', `Die Daten wurden schon einmal nach ${nach} übernommen, der Ordner fehlt aber – bitte prüfen.`);
    }
    if (altDa.length === 0) {
      jsonAtomarSync(path.join(nach, DATEN_MARKE), { format: DATEN_FORMAT, art: 'neu', zeit });
      return { status: 'neu', ordner: nach };
    }
    zwischen = path.join(nach, `${ZWISCHEN}${crypto.randomBytes(6).toString('hex')}`);
    fs.mkdirSync(zwischen);
    const liste = [];
    for (const e of altDa) baumKopierenSync(path.join(von, e), path.join(zwischen, e), e, liste, ohne);
    let bytes = 0;
    let dateien = 0;
    for (const d of liste) {
      if (d.ordner) continue;
      const kopie = hashDateiSync(d.nach);
      if (kopie.sha256 !== d.sha256 || kopie.groesse !== d.groesse) throw new DatenFehler('PRUEFUNG', `Kopie stimmt nicht: ${d.rel}`);
      const quelle = hashDateiSync(d.von);
      if (quelle.sha256 !== d.sha256 || quelle.groesse !== d.groesse) throw new DatenFehler('GEAENDERT', `Datei hat sich während des Umzugs verändert: ${d.rel}`);
      bytes += d.groesse;
      dateien += 1;
    }
    const uebernommen = [];
    try {
      for (const e of altDa) {
        fs.renameSync(path.join(zwischen, e), path.join(nach, e));
        uebernommen.push(e);
      }
    } catch (err) {
      for (const e of uebernommen.reverse()) {
        try {
          fs.renameSync(path.join(nach, e), path.join(zwischen, e));
        } catch {
          /* siehe datenUmziehen */
        }
      }
      throw new DatenFehler('PRUEFUNG', 'Daten konnten nicht übernommen werden.', err);
    }
    jsonAtomarSync(path.join(nach, DATEN_MARKE), { format: DATEN_FORMAT, art: 'umgezogen', zeit, von, eintraege: altDa, ...(ohne.size ? { ausgelassen: [...ohne] } : {}), dateien, bytes });
    fs.rmSync(zwischen, { recursive: true, force: true });
    zwischen = null;
    try {
      fs.writeFileSync(
        path.join(von, NOTIZ),
        `Die Daten${app ? ` von ${app}` : ''} liegen seit ${zeit.slice(0, 10)} in:\r\n${nach}\r\n\r\n` +
          `Die Dateien hier sind die alte Fassung (Sicherung vom Umzug) und werden nicht mehr benutzt.\r\n` +
          `Sie dürfen bleiben; löschen erst, wenn im neuen Ordner alles stimmt.\r\n`,
      );
    } catch {
      /* freiwillig */
    }
    return { status: 'umgezogen', ordner: nach, dateien, bytes };
  } catch (e) {
    if (e instanceof DatenFehler) throw e;
    throw new DatenFehler('FEHLER', `Datenordner konnte nicht eingerichtet werden: ${e && e.message ? e.message : e}`, e);
  } finally {
    if (zwischen) {
      try {
        fs.rmSync(zwischen, { recursive: true, force: true });
      } catch {
        /* bleibt liegen, stört nicht (Name .sphere-umzug-…) */
      }
    }
    try {
      fs.rmSync(sperre, { force: true });
    } catch {
      /* egal */
    }
  }
}

/** Wie datenOrdnerBereitstellen, aber synchron (wirft nie). */
function datenOrdnerBereitstellenSync({ name, von, eintraege, auslassen, o = {}, jetzt } = {}) {
  try {
    const nach = appDatenOrdner(name, o);
    const r = datenUmziehenSync({ von, nach, eintraege, auslassen, app: name, plattform: o.plattform || process.platform, ...(jetzt ? { jetzt } : {}) });
    return { ordner: r.ordner, status: r.status, neu: true, ...(r.dateien != null ? { dateien: r.dateien, bytes: r.bytes } : {}) };
  } catch (e) {
    const fehler = e instanceof DatenFehler ? e : new DatenFehler('FEHLER', String(e && e.message ? e.message : e), e);
    return { ordner: von, status: 'alt', neu: false, fehler };
  }
}

module.exports = { DATEN_FORMAT, DATEN_MARKE, DatenFehler, appDatenOrdner, datenUmziehen, datenOrdnerBereitstellen, datenUmziehenSync, datenOrdnerBereitstellenSync };
