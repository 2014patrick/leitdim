'use strict';
// Wechsel von der GitHub-Version auf die Store-Version (ab Verbund 1.5, Patrick 14.12.2026: «Ich will ja aber alte voll
// auf Store Version umleiten»; gewählt: «Fragen, Store öffnen, alt entfernen» und «Portable auch auf Store umleiten»).
//
// Ablauf in der GitHub-Version (installiert, portabel oder Ordner-Version), sobald die App in der Liste «im Store live»
// steht (storelive.cjs – so landet nie jemand auf einer leeren Store-Seite):
//   1. Beim Start (oder von Hand über «Info»): «<App> gibt es jetzt im Microsoft Store» → «Zum Microsoft Store» öffnet
//      die Store-Seite (ms-windows-store://pdp/?ProductId=…), der Benutzer klickt dort «Installieren». «Später» fragt
//      frühestens in 3 Tagen wieder.
//   2. Die App merkt die Installation am Ausführungs-Alias der Store-Version (aliasPruefen: genau der Alias-Ort, Verweis in
//      ein Paket unter …\WindowsApps\ auf das Programm der App) – alle 5 s, höchstens 30 Minuten, und bei jedem Start.
//   3. «Jetzt wechseln?»
//      installiert: die App beendet sich normal (Rückfrage bei ungespeicherten Änderungen) und startet beim Beenden den
//                   eigenen Deinstaller still («/currentuser /S», ein Fensterprogramm – losgelöst erlaubt). Er läuft
//                   erst, wenn die App zu ist (das NSIS-Setup prüft das selbst), und lässt die Daten in AppData stehen
//                   (deleteAppDataOnUninstall: false). Die Store-Version wird NICHT gleich gestartet: Store- und
//                   GitHub-Version teilen die Einzelinstanz-Sperre (gleicher Datenordner), und ohne PowerShell beendet
//                   der Deinstaller Programme mit gleichem Namen (tasklist) – die Meldung sagt «über das Startmenü».
//      portabel/Ordner: nichts löschen (die laufende EXE kann sich nicht selbst löschen) – beim Schliessen zeigt der
//                   Explorer die Datei bzw. den Ordner, der Benutzer löscht sie selbst.
// Die Zustimmung gilt 10 Minuten (Beenden abgebrochen und weitergearbeitet → kein Deinstallieren beim späteren Beenden;
// der nächste Start fragt wieder). Unmittelbar vor dem Deinstallieren wird alles nochmals geprüft: Alias gültig,
// Deinstaller am eigenen Ort, gewöhnliche Datei.
// Nie im Store-Paket, nie in der Entwicklung, nie ausser Windows (Tests: plattform/aliasOk/istLive einstellbar).

const os = require('node:os');
const fs = require('./fs.cjs');
const { katalogEintrag } = require('./katalog.cjs');
const { istStoreLive } = require('./storelive.cjs');
const { aliasPfad, aliasPruefen, pfadModul, lokalerPfadPruefen, jsonAtomarSchreiben, kleineJsonDateiLesen } = require('./pfade.cjs');
const { programmStarten } = require('./starten.cjs');

const STORE_ID_RE = /^9[A-Z0-9]{11}$/;
const ZUSTAND_DATEI = 'sphere-store-wechsel.json';
const SPAETER_MS = 3 * 24 * 3600 * 1000;
const ZUSTIMMUNG_MS = 10 * 60 * 1000;
const WARTEN_TAKT_MS = 5000;
const WARTEN_MAX_MS = 30 * 60 * 1000;

const storeSeite = (id) => `ms-windows-store://pdp/?ProductId=${id}`;
const webSeite = (id) => `https://apps.microsoft.com/detail/${id}`;

/**
 * @param {object} o
 * @param {string} o.id                 Katalog-ID der App
 * @param {{art: string|null, exe: string|null}} o.installation  eigeneInstallation(detectMode(…), { uninstaller })
 * @param {string} [o.uninstaller]      Name des Deinstallers neben der EXE (installierte Version), z. B. «Uninstall Folio.exe»
 * @param {string} [o.datenOrdner]      Datenordner der App (Zustand «später», gestartet)
 * @param {(opts: object) => Promise<{response: number}>} o.dialog  Rückfrage (Electron dialog.showMessageBox, Hauptprozess)
 * @param {(url: string) => Promise<void>} o.oeffnen   Store-Seite öffnen (shell.openExternal)
 * @param {(datei: string) => void} [o.ordnerZeigen]  Datei im Explorer zeigen (shell.showItemInFolder)
 * @param {() => void} o.beenden        App normal beenden (mit Rückfrage bei ungespeicherten Änderungen)
 */
function createStoreWechsel(o = {}) {
  const plattform = o.plattform || process.platform;
  const jetzt = o.jetzt || Date.now;
  const istLive = o.istLive || istStoreLive;
  const starten = o.starten || programmStarten;
  const log = typeof o.log === 'function' ? o.log : () => {};
  const takt = o.taktMs || WARTEN_TAKT_MS;
  const eintrag = katalogEintrag(o.id);
  const name = (eintrag && eintrag.name) || String(o.id || '');
  const m = pfadModul(plattform);
  const pfadO = { plattform, env: o.env || process.env, home: o.home || os.homedir() };
  const aliasOk = o.aliasOk || (() => (eintrag ? aliasPruefen(aliasPfad(eintrag.id, pfadO), eintrag, pfadO).ok : false));
  const zustandDatei = o.datenOrdner ? m.join(o.datenOrdner, ZUSTAND_DATEI) : null;
  const inst = o.installation || { art: null, exe: null };

  let zustimmungBis = 0;
  let wartenTimer = null;
  let wartenSeit = 0;
  let offen = false; // eine Rückfrage ist offen – nie zwei gleichzeitig

  function gespeichert() {
    if (!zustandDatei) return {};
    const r = kleineJsonDateiLesen(zustandDatei, 16 * 1024);
    return r.ok && r.daten.v === 1 ? r.daten : {};
  }
  function speichern(daten) {
    if (!zustandDatei) return;
    try {
      jsonAtomarSchreiben(zustandDatei, { v: 1, ...gespeichert(), ...daten });
    } catch (e) {
      log(`Store-Wechsel: Zustand nicht gespeichert (${e.code || e.message})`);
    }
  }

  /** Deinstaller der installierten Version (gleicher Ordner wie die EXE) – nur Text geprüft, dann die Platte. */
  function deinstaller() {
    if (inst.art !== 'installer' || typeof inst.exe !== 'string' || typeof o.uninstaller !== 'string') return null;
    if (!/^[^\\/:*?"<>|]{1,80}\.exe$/i.test(o.uninstaller)) return null;
    const p = lokalerPfadPruefen(m.join(m.dirname(inst.exe), o.uninstaller), { plattform, endungen: ['.exe'] });
    if (!p.ok) return null;
    try {
      const st = fs.lstatSync(p.pfad);
      return st.isFile() ? p.pfad : null;
    } catch {
      return null;
    }
  }

  /**
   * { art: 'aus' | 'anbieten' | 'installiert', grund, variante, storeId, faellig }
   * aus: Store-Paket, Entwicklung, nicht Windows, keine Store-ID, (noch) nicht live, Art unbekannt.
   */
  function zustand() {
    const aus = (grund) => Object.freeze({ art: 'aus', grund, variante: inst.art, storeId: null, faellig: false });
    if (plattform !== 'win32' && o.alleSysteme !== true) return aus('nur unter Windows'); // alleSysteme: nur Tests
    if (!eintrag) return aus('App nicht im Katalog');
    if (inst.art === 'store') return aus('ist die Store-Version');
    if (!['installer', 'portable', 'ordner'].includes(inst.art)) return aus('keine gepackte Version');
    if (!eintrag.store || !STORE_ID_RE.test(eintrag.store)) return aus('keine Store-ID');
    if (!istLive(eintrag.id)) return aus('im Store noch nicht öffentlich');
    const storeId = eintrag.store;
    let installiert = false;
    try {
      installiert = !!aliasOk();
    } catch {
      installiert = false;
    }
    const z = gespeichert();
    const spaeterBis = Number.isFinite(z.spaeterBis) ? z.spaeterBis : 0;
    return Object.freeze({ art: installiert ? 'installiert' : 'anbieten', grund: null, variante: inst.art, storeId, faellig: jetzt() >= spaeterBis });
  }

  function spaeter() {
    speichern({ spaeterBis: jetzt() + SPAETER_MS });
  }

  async function fragen(optionen) {
    try {
      const r = await o.dialog({ noLink: true, ...optionen });
      return r && Number.isInteger(r.response) ? r.response : -1;
    } catch (e) {
      log(`Store-Wechsel: Rückfrage gescheitert (${e.message})`);
      return -1;
    }
  }

  function wartenStoppen() {
    if (wartenTimer) clearInterval(wartenTimer);
    wartenTimer = null;
  }

  /** Nach dem Öffnen der Store-Seite: alle 5 s schauen, ob die Store-Version da ist (höchstens 30 Minuten). */
  function wartenStarten() {
    wartenStoppen();
    wartenSeit = jetzt();
    wartenTimer = setInterval(() => {
      if (jetzt() - wartenSeit > WARTEN_MAX_MS) return wartenStoppen();
      if (offen) return;
      const z = zustand();
      if (z.art === 'installiert') {
        wartenStoppen();
        wechselnFragen().catch(() => {});
      } else if (z.art === 'aus') wartenStoppen();
    }, takt);
    if (typeof wartenTimer.unref === 'function') wartenTimer.unref();
  }

  /** Schritt 1: Store-Version anbieten. */
  async function storeAnbieten(z) {
    const r = await fragen({
      type: 'info',
      title: name,
      message: `${name} gibt es jetzt im Microsoft Store.`,
      detail:
        'Die Store-Version prüft Microsoft, Windows blockiert sie nicht, und sie aktualisiert sich selbst. Deine Dateien bleiben, wo sie sind.\n\n' +
        `So geht's: Im Store auf «Installieren» klicken. ${name} merkt, wenn die Store-Version da ist, und entfernt danach diese alte Version.`,
      buttons: ['Zum Microsoft Store', 'Später'],
      defaultId: 0,
      cancelId: 1,
    });
    if (r !== 0) {
      spaeter();
      return { ok: true, schritt: 'spaeter' };
    }
    speichern({ storeGeoeffnet: jetzt() });
    try {
      await o.oeffnen(storeSeite(z.storeId));
    } catch {
      // ohne Store-App (z. B. entfernt): die Store-Seite im Browser
      try {
        await o.oeffnen(webSeite(z.storeId));
      } catch {
        await fragen({ type: 'warning', title: name, message: 'Der Microsoft Store liess sich nicht öffnen.', detail: `Öffne den Microsoft Store und suche nach «${name}».`, buttons: ['OK'] });
      }
    }
    wartenStarten();
    return { ok: true, schritt: 'store-geoeffnet' };
  }

  /** Schritt 2: Store-Version ist da – alte Version entfernen (installiert) bzw. Datei zeigen (portabel/Ordner). */
  async function wechselnFragen() {
    const z = zustand();
    if (z.art !== 'installiert') return { ok: false, schritt: z.art };
    const installiert = z.variante === 'installer';
    const ziel = z.variante === 'portable' ? inst.exe : z.variante === 'ordner' && inst.exe ? m.dirname(inst.exe) : null;
    const detail = installiert
      ? `${name} schliesst jetzt und entfernt diese alte Version (von GitHub). Deine Dateien bleiben, wo sie sind.\n\n` +
        `Öffne ${name} danach wie gewohnt über das Startmenü. Ist die alte Version an die Taskleiste angeheftet, hefte ${name} danach neu an.`
      : `${z.variante === 'portable' ? 'Diese portable Datei' : 'Diesen Ordner'} brauchst du nicht mehr:\n${ziel || '(unbekannt)'}\n\n` +
        `${name} schliesst jetzt und zeigt sie im Explorer – lösche sie dort. Öffne ${name} danach über das Startmenü.`;
    const r = await fragen({
      type: 'info',
      title: name,
      message: `Die Store-Version von ${name} ist installiert.`,
      detail,
      buttons: [installiert ? 'Jetzt wechseln' : 'Schliessen und zeigen', 'Später'],
      defaultId: 0,
      cancelId: 1,
    });
    if (r !== 0) {
      spaeter();
      return { ok: true, schritt: 'spaeter' };
    }
    speichern({ spaeterBis: 0, wechselBestaetigt: jetzt() });
    if (installiert) {
      if (!deinstaller()) {
        await fragen({ type: 'warning', title: name, message: 'Die alte Version liess sich nicht automatisch entfernen.', detail: `Entferne «${name}» in den Windows-Einstellungen unter «Apps» → «Installierte Apps».`, buttons: ['OK'] });
        return { ok: false, schritt: 'kein-deinstaller' };
      }
      zustimmungBis = jetzt() + ZUSTIMMUNG_MS;
    } else if (ziel && typeof o.ordnerZeigen === 'function') {
      try {
        o.ordnerZeigen(ziel);
      } catch {
        /* egal */
      }
    }
    o.beenden();
    return { ok: true, schritt: installiert ? 'entfernen' : 'zeigen' };
  }

  /** Von Hand (z. B. «Info» → «Zur Store-Version wechseln»): fragt sofort, auch wenn «später» gewählt war. */
  async function anbieten() {
    if (offen) return { ok: false, schritt: 'offen' };
    const z = zustand();
    if (z.art === 'aus') return { ok: false, schritt: 'aus', grund: z.grund };
    offen = true;
    try {
      return z.art === 'installiert' ? await wechselnFragen() : await storeAnbieten(z);
    } finally {
      offen = false;
    }
  }

  /** Beim normalen Start (nie im Selbsttest): fragt einmal, wenn fällig. */
  async function beimStart() {
    const z = zustand();
    if (z.art === 'aus' || !z.faellig) return { ok: false, schritt: z.art === 'aus' ? 'aus' : 'spaeter' };
    return anbieten();
  }

  /**
   * In der Beenden-Routine der App, VOR einem anstehenden Update: wurde «Jetzt wechseln» bestätigt (vor höchstens
   * 10 Minuten), startet den Deinstaller still. Gibt { gestartet, fehler? } zurück, wirft nie.
   */
  async function beimBeenden() {
    wartenStoppen();
    if (!zustimmungBis || jetzt() > zustimmungBis) return { gestartet: false };
    zustimmungBis = 0;
    const z = zustand();
    if (z.art !== 'installiert' || z.variante !== 'installer') return { gestartet: false, fehler: 'Store-Version nicht mehr gefunden' };
    const datei = deinstaller();
    if (!datei) return { gestartet: false, fehler: 'Deinstaller fehlt' };
    try {
      await starten(datei, ['/currentuser', '/S'], { plattform, cwd: o.tempOrdner || os.tmpdir() });
      log('Store-Wechsel: alte Version wird entfernt');
      return { gestartet: true };
    } catch (e) {
      return { gestartet: false, fehler: e.message };
    }
  }

  /** Steht ein Deinstallieren an (für die App: dann kein Update installieren und nicht neu starten)? */
  const entferntBeimBeenden = () => zustimmungBis > 0 && jetzt() <= zustimmungBis;

  return Object.freeze({ zustand, anbieten, beimStart, beimBeenden, entferntBeimBeenden, stoppen: wartenStoppen });
}

module.exports = { createStoreWechsel, STORE_WECHSEL_DATEI: ZUSTAND_DATEI };
