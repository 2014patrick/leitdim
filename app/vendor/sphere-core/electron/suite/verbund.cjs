'use strict';
// createVerbund(): alles, was eine App für den Verbund braucht – Anmeldung, App-Leiste (Liste, Starten,
// Installieren), Querverbindungen (Links, mailto, Dateien), Befehlszeile, Protokoll, IPC.
// Ohne Electron testbar: Electron-Teile (Dialog, shell, ipcMain, app) werden von der App übergeben.

const os = require('node:os');
const fs = require('./fs.cjs');
const { KATALOG, katalogEintrag, DOWNLOAD_RE } = require('./katalog.cjs');
const { istStoreLive } = require('./storelive.cjs');
const {
  appsOrdner: standardAppsOrdner,
  fensterOrdner: standardFensterOrdner,
  alterAppsOrdner,
  alterFensterOrdner,
  aliasPfad,
  pfadModul,
  pfadSchluessel,
  lokalerPfadPruefen,
  istGewoehnlicheDatei,
} = require('./pfade.cjs');
const { appFinden, appsFinden, kandidatPruefen } = require('./finden.cjs');
const { registrierungSchreiben } = require('./registrierung.cjs');
const { deinstallationsEintraege } = require('./registry.cjs');
const { LINK_VERSION, linkBauen, mailtoBauen, aktionsSchema, aktionenVon } = require('./links.cjs');
const { absichtenAusArgv, dateienAusArgv } = require('./einzelinstanz.cjs');
const { protokollRegistrieren } = require('./protokoll.cjs');
const { istErhoeht, programmStarten, Freigaben } = require('./starten.cjs');
const {
  FENSTER_VERSION,
  nonceNeu,
  uebergabeBauen,
  uebergabeAusArgv,
  lageSichtbar,
  quittungSchreiben,
  quittungLesen,
  geschlossenMelden,
  istGeschlossen,
  uebergabeEntfernen,
  alteEntfernen,
  prozessLebt: standardProzessLebt,
} = require('./fenster.cjs');

const FREIGABEN_DATEI = 'sphere-verbund.json';
const KANAELE = Object.freeze({
  liste: 'sphere-verbund:liste',
  starten: 'sphere-verbund:starten',
  installieren: 'sphere-verbund:installieren',
  senden: 'sphere-verbund:senden',
});
const ARTEN = ['installer', 'portable', 'ordner', 'store'];
/** Store-Seite einer App (Microsoft Store, Produkt-ID aus dem Katalog) */
const STORE_ID_RE = /^9[A-Z0-9]{11}$/;
const storeSeite = (id) => `ms-windows-store://pdp/?ProductId=${id}`;
/** Store-Seite eines Katalog-Eintrags (gültige Produkt-ID) oder null. */
const storeZiel = (e) => (e && typeof e.store === 'string' && STORE_ID_RE.test(e.store) ? storeSeite(e.store) : null);

const nein = (grund, meldung, extra = {}) => Object.freeze({ ok: false, grund, meldung, ...extra });

/**
 * Art und Programmdatei der eigenen App für den Verbund, aus detectMode() des Update-Kerns.
 * «portable» nur, wenn diese Instanz wirklich aus der portablen Hülle läuft (…\nsXXXX.tmp\app\, unpackDirName: true).
 * PORTABLE_EXECUTABLE_FILE wird sonst nur geerbt (eine portable App hat diese App gestartet): dann zählt der Deinstaller
 * neben der EXE (installiert) – oder die App meldet sich in dieser Sitzung nicht an.
 */
function eigeneInstallation(d, { execPath = process.execPath, uninstaller = null, plattform = process.platform, existiert = require('./fs.cjs').existsSync } = {}) {
  const m = pfadModul(plattform);
  // Store-Paket (detectMode: kind 'store'): Programm = Ausführungs-Alias, setzt createVerbund (braucht die App-ID)
  if (d && d.kind === 'store') return Object.freeze({ art: 'store', exe: null, grund: null });
  if (!d || !ARTEN.includes(d.mode)) return Object.freeze({ art: null, exe: null, grund: 'keine gepackte Version' });
  if (d.mode === 'portable') {
    const dir = m.dirname(execPath);
    const huelle = m.basename(dir).toLowerCase() === 'app' && /^ns[A-Za-z0-9]+\.tmp$/i.test(m.basename(m.dirname(dir)));
    if (huelle && typeof d.target === 'string') return Object.freeze({ art: 'portable', exe: d.target, grund: null });
    if (uninstaller && existiert(m.join(dir, uninstaller))) return Object.freeze({ art: 'installer', exe: execPath, grund: 'PORTABLE_EXECUTABLE_FILE geerbt' });
    return Object.freeze({ art: null, exe: null, grund: 'PORTABLE_EXECUTABLE_FILE geerbt (nicht aus der portablen Hülle gestartet)' });
  }
  if (d.mode === 'ordner') return Object.freeze({ art: 'ordner', exe: m.join(d.dir, d.exeName), grund: null });
  return Object.freeze({ art: 'installer', exe: typeof d.target === 'string' ? d.target : execPath, grund: null });
}

/**
 * Rückfrage mit dem Electron-Dialog (Hauptprozess – die Oberfläche kann sie nicht fälschen).
 * Standard-Knopf ist «Abbrechen».
 */
function electronBestaetigung({ dialog, fenster = () => null }) {
  return async ({ name, exe, version, art }) => {
    const w = typeof fenster === 'function' ? fenster() : null;
    const artText = art === 'portable' ? 'Portable Version' : art === 'ordner' ? 'Ordner-Version' : 'Installierte Version';
    const optionen = {
      type: 'question',
      title: `${name} starten`,
      message: `${name} an diesem Ort starten?`,
      detail:
        `${exe}\n${artText}${version ? `, Version ${version}` : ''}\n\n` +
        'Diese Datei liegt nicht am üblichen Installationsort. Starte sie nur, wenn du sie selbst dort abgelegt hast. ' +
        'Für diesen Ort fragt Sphere nur einmal.',
      buttons: ['Starten', 'Abbrechen'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    };
    const r = w ? await dialog.showMessageBox(w, optionen) : await dialog.showMessageBox(optionen);
    return !!r && r.response === 0;
  };
}

/**
 * Verbund einer App.
 * @param {object} o
 *   app          eigene Katalog-ID (z. B. 'zenit')
 *   version      eigene Version ('1.5.1')
 *   exe          eigene Programmdatei (portabel: PORTABLE_EXECUTABLE_FILE, sonst process.execPath; Store: leer lassen →
 *                Ausführungs-Alias %LOCALAPPDATA%\Microsoft\WindowsApps\sphere-<id>.exe)
 *   art          'installer' | 'portable' | 'ordner' | 'store' | null (Entwicklung) – aus eigeneInstallation(detectMode())
 *   datenOrdner  eigener Datenordner (bestätigte Orte: sphere-verbund.json)
 *   aktionen     Link-Aktionen, die diese App wirklich umsetzt (Standard: alle aus dem Schema)
 *   bestaetigen  async ({ app, name, exe, version, art }) => boolean – einmalige Rückfrage (electronBestaetigung)
 *   oeffneExtern async (url) – Download-Seite im Browser (shell.openExternal)
 *   log          (meldung, detail?) – Warnungen (nie Link-Inhalte)
 *   Wechsel im gleichen Fenster (Verbund 1.1, docs/verbund.md 2.4 Punkt 9):
 *   fenster        () => Hauptfenster (BrowserWindow) oder null
 *   fensterwechsel true, wenn diese Version fensterUebernehmen() beim Start und in «second-instance» aufruft
 *   bildschirm     electron.screen (Lage der Übergabe prüfen – ohne bleibt die eigene Lage)
 *   gruppeGeschlossen (fenster) – das vordere Fenster wurde geschlossen: wie «X» (Standard fenster.close())
 *   Tests: plattform, env, home, appsOrdner, alteAppsOrdner, fensterOrdner, alteFensterOrdner, deinstallation, istErhoeht,
 *          spawn, jetzt, prozessLebt,
 *          warteMs (Quittung, Standard 20 s), intervallMs
 */
function createVerbund(o = {}) {
  const eigene = katalogEintrag(o.app);
  if (!eigene) throw new Error('createVerbund: «app» muss eine bekannte App sein');
  const plattform = o.plattform || process.platform;
  const env = o.env || process.env;
  const home = o.home || os.homedir();
  const ordner = o.appsOrdner || standardAppsOrdner({ env, plattform, home });
  const liste_ = (x) => (Array.isArray(x) ? x : [x]).filter((y) => typeof y === 'string' && y);
  const ohneDoppelte = (l) => l.filter((x, i) => l.findIndex((y) => pfadSchluessel(y, plattform) === pfadSchluessel(x, plattform)) === i);
  // bisherige Orte (Kern ≤ 1.2): lesen, und ausser im Store-Paket mitschreiben (dort landete es nur privat im Paket)
  const alteOrdner = ohneDoppelte(liste_(o.alteAppsOrdner !== undefined ? o.alteAppsOrdner : alterAppsOrdner({ env, plattform, home }))).filter(
    (x) => pfadSchluessel(x, plattform) !== pfadSchluessel(ordner, plattform),
  );
  const eigeneVersion = typeof o.version === 'string' ? o.version : null;
  const eigeneArt = ARTEN.includes(o.art) ? o.art : null;
  const imStore = eigeneArt === 'store';
  const eigeneExe = typeof o.exe === 'string' ? o.exe : imStore ? aliasPfad(eigene.id, { env, plattform, home }) : null;
  const bekannte = aktionenVon(eigene.id);
  const aktionen = Array.isArray(o.aktionen) ? o.aktionen.filter((a) => bekannte.includes(a)) : bekannte;
  const bestaetigen = typeof o.bestaetigen === 'function' ? o.bestaetigen : async () => false;
  const oeffneExtern = typeof o.oeffneExtern === 'function' ? o.oeffneExtern : null;
  // Store-Seite nur für Apps, die im Store öffentlich sind (storelive.cjs) – sonst landete man auf einer leeren Seite
  const storeLive = typeof o.storeLive === 'function' ? o.storeLive : istStoreLive;
  const deinstallation = typeof o.deinstallation === 'function' ? o.deinstallation : () => deinstallationsEintraege({ plattform, env });
  const erhoehtPruefen = typeof o.istErhoeht === 'function' ? o.istErhoeht : () => istErhoeht({ plattform, env });
  const spawn = o.spawn;
  const jetzt = typeof o.jetzt === 'function' ? o.jetzt : Date.now;
  const log = typeof o.log === 'function' ? o.log : () => {};
  const freigaben = new Freigaben({ datei: o.datenOrdner ? pfadModul(plattform).join(o.datenOrdner, FREIGABEN_DATEI) : null, plattform });
  const fensterOrdner = o.fensterOrdner || standardFensterOrdner({ env, plattform, home });
  const fensterOrdnerAlle = ohneDoppelte([fensterOrdner, ...liste_(o.alteFensterOrdner !== undefined ? o.alteFensterOrdner : alterFensterOrdner({ env, plattform, home }))]);
  /** fn(ordner) für jeden Fenster-Ordner (neu, alt); Fehler einzeln übergangen. nurNeu: im Store-Paket nur der neue. */
  const fensterUeberAlle = (fn, { schreiben = false } = {}) => {
    const l = schreiben && imStore ? [fensterOrdner] : fensterOrdnerAlle;
    let ok = false;
    for (const f of l) {
      try {
        fn(f);
        ok = true;
      } catch (err) {
        if (f === fensterOrdner) throw err;
      }
    }
    return ok;
  };
  const fensterHolen = typeof o.fenster === 'function' ? o.fenster : null;
  const wechselAktiv = o.fensterwechsel === true && !!fensterHolen;
  const bildschirm = o.bildschirm || null;
  const gruppeGeschlossen = typeof o.gruppeGeschlossen === 'function' ? o.gruppeGeschlossen : (w) => w.close();
  const prozessLebt = typeof o.prozessLebt === 'function' ? o.prozessLebt : standardProzessLebt;
  const warteMs = Number.isInteger(o.warteMs) && o.warteMs > 0 ? o.warteMs : 20000;
  const intervallMs = Number.isInteger(o.intervallMs) && o.intervallMs > 0 ? o.intervallMs : 150;

  let deinstCache = null;
  const deinstallationGecacht = () => {
    if (!deinstCache || jetzt() - deinstCache.zeit > 60000) {
      deinstCache = { zeit: jetzt(), promise: Promise.resolve().then(deinstallation).catch(() => []) };
    }
    return deinstCache.promise;
  };
  let listenCache = null;
  let erhoehtErgebnis = null; // true/false, erst nach erfolgreicher Prüfung
  const zuletztGestartet = new Map();
  const findenOptionen = () => ({ appsOrdner: ordner, alteAppsOrdner: alteOrdner, deinstallation: deinstallationGecacht, plattform, env, home });

  /** Eine App suchen (Ergebnis von finden.cjs). */
  const finden = (id) => appFinden(id, findenOptionen());

  /** Alle Apps suchen (10 s zwischengespeichert). */
  function alleFinden({ neu = false } = {}) {
    if (neu || !listenCache || jetzt() - listenCache.zeit > 10000) listenCache = { zeit: jetzt(), promise: appsFinden(findenOptionen()) };
    return listenCache.promise;
  }

  /**
   * Einträge für die App-Leiste (ohne Pfade – die Oberfläche braucht keine).
   * zustand: 'aktuell' (diese App) | 'bereit' | 'bestaetigen' (anderer Ort, fragt einmal) | 'fehlt'
   */
  async function liste({ neu = false } = {}) {
    const funde = await alleFinden({ neu });
    const out = [];
    for (const e of KATALOG) {
      if (e.leiste === 'nie') continue;
      const f = funde.get(e.id);
      const aktuell = e.id === eigene.id;
      const installiert = aktuell || !!(f && f.installiert);
      if (e.leiste === 'installiert' && !installiert) continue;
      let zustand = 'fehlt';
      if (aktuell) zustand = 'aktuell';
      else if (installiert) zustand = f.standardort || freigaben.hat(e.id, f.exe) ? 'bereit' : 'bestaetigen';
      out.push(
        Object.freeze({
          id: e.id,
          name: e.name,
          beschreibung: e.beschreibung,
          gruppe: e.gruppe,
          taste: e.taste,
          farbe: e.farbe,
          zustand,
          version: aktuell ? eigeneVersion : installiert ? f.version : null,
          installierbar: !installiert && !!e.download,
        }),
      );
    }
    return out;
  }

  async function rechteOk() {
    if (erhoehtErgebnis === null) {
      try {
        erhoehtErgebnis = (await erhoehtPruefen()) === true;
      } catch (err) {
        log('Verbund: Rechte nicht prüfbar', err && err.message);
        return nein('rechte-unbekannt', 'Die Rechte dieser App liessen sich nicht prüfen – aus Sicherheitsgründen wird nichts gestartet.');
      }
    }
    if (erhoehtErgebnis) {
      return nein('erhoeht', 'Diese App läuft mit Administratorrechten. Von hier aus werden keine anderen Apps gestartet – bitte die App normal starten.');
    }
    return null;
  }

  // ---------------------------------------------------------------- Wechsel im gleichen Fenster
  let verdeckt = null; // diese App hat sich für eine andere versteckt: { nonce, durch, pid, timer }
  let deckt = null; // diese App ist vor einer versteckten: { nonce, von }
  const verbundeneFenster = new WeakSet();

  function hauptfenster() {
    if (!fensterHolen) return null;
    let w = null;
    try {
      w = fensterHolen();
    } catch {
      w = null;
    }
    if (!w || (typeof w.isDestroyed === 'function' && w.isDestroyed())) return null;
    return w;
  }

  const zeitgeber = (fn, ms, wiederholen = false) => {
    const t = wiederholen ? setInterval(fn, ms) : setTimeout(fn, ms);
    if (t && typeof t.unref === 'function') t.unref();
    return t;
  };

  function beobachtungBeenden() {
    if (verdeckt && verdeckt.timer) clearInterval(verdeckt.timer);
    verdeckt = null;
  }

  /** Das vordere Fenster (diese App) wurde geschlossen: der versteckten App melden (einmal). */
  function geschlossenWeitergeben() {
    const d = deckt;
    deckt = null;
    if (!d) return;
    try {
      fensterUeberAlle((f) => geschlossenMelden({ ordner: f, nonce: d.nonce, plattform }), { schreiben: true });
    } catch (err) {
      log('Verbund: geschlossenes Fenster nicht gemeldet', err && err.message);
    }
  }

  /** Ereignisse am Hauptfenster einmal anhängen. */
  function fensterEreignisse(w) {
    if (verbundeneFenster.has(w) || typeof w.on !== 'function') return;
    verbundeneFenster.add(w);
    // Wieder sichtbar (Wechsel zurück, Start aus dem Startmenü, Infobereich): nicht mehr versteckt
    w.on('show', () => {
      if (verdeckt) beobachtungBeenden();
    });
    // «X»: erst melden, wenn das Fenster wirklich weg oder versteckt ist (Rückfrage mit «Abbrechen» zählt nicht)
    w.on('close', () => {
      setImmediate(() => {
        let weg = true;
        try {
          weg = w.isDestroyed() || !w.isVisible();
        } catch {
          weg = true;
        }
        if (weg) geschlossenWeitergeben();
      });
    });
    w.on('closed', () => geschlossenWeitergeben());
  }

  /** Vorbereiten: Ziel versteht die Übergabe (Registrierung), eigenes Fenster sichtbar → { nonce, uebergabe, w } */
  function wechselVorbereiten(f) {
    if (!wechselAktiv || !f || f.quelle !== 'registrierung' || !f.registrierung) return null;
    if (!(Number.isInteger(f.registrierung.fenster) && f.registrierung.fenster >= FENSTER_VERSION)) return null;
    const w = hauptfenster();
    if (!w) return null;
    try {
      if (!w.isVisible() || w.isMinimized()) return null;
      const zustand = w.isFullScreen() ? 'vollbild' : w.isMaximized() ? 'maximiert' : 'normal';
      const nonce = nonceNeu();
      return { nonce, uebergabe: uebergabeBauen({ nonce, von: eigene.id, bounds: w.getNormalBounds(), zustand }), w };
    } catch (err) {
      log('Verbund: Fenster nicht übergeben', err && err.message);
      return null;
    }
  }

  /** Auf die Quittung der Ziel-App warten, dann das eigene Fenster verstecken. Ohne Quittung bleibt es sichtbar. */
  function wechselAbwarten(wx, ziel) {
    for (const f of fensterOrdnerAlle) {
      try {
        alteEntfernen({ ordner: f, plattform });
      } catch {
        /* egal */
      }
    }
    const start = Date.now();
    const pruefen = () => {
      // Quittung am neuen Ort (Kern ≥ 1.3) oder am alten (Ziel-App mit älterem Kern)
      let q = null;
      for (const f of fensterOrdnerAlle) {
        const x = quittungLesen({ ordner: f, nonce: wx.nonce, plattform });
        if (x) {
          q = x;
          break;
        }
      }
      if (q && q.app === ziel) {
        for (const f of fensterOrdnerAlle) {
          try {
            fs.rmSync(pfadModul(plattform).join(f, `${wx.nonce}.da`), { force: true });
          } catch {
            /* egal */
          }
        }
        verstecken(wx, q);
        return;
      }
      if (Date.now() - start >= warteMs) {
        for (const f of fensterOrdnerAlle) uebergabeEntfernen({ ordner: f, nonce: wx.nonce, plattform });
        log('Verbund: keine Quittung – Fenster bleibt sichtbar');
        return;
      }
      zeitgeber(pruefen, intervallMs);
    };
    zeitgeber(pruefen, intervallMs);
  }

  function verstecken(wx, q) {
    const w = wx.w;
    if (!w || (typeof w.isDestroyed === 'function' && w.isDestroyed())) return;
    fensterEreignisse(w);
    beobachtungBeenden();
    const v = { nonce: wx.nonce, durch: q.app, pid: q.pid, timer: null };
    verdeckt = v;
    try {
      w.hide();
    } catch (err) {
      log('Verbund: Fenster nicht versteckt', err && err.message);
    }
    v.timer = zeitgeber(() => beobachten(v), Math.max(intervallMs, 500), true);
  }

  /** Versteckt: vorderes Fenster geschlossen → wie «X»; vordere App beendet (Absturz) → wieder zeigen. */
  function beobachten(v) {
    if (verdeckt !== v) return;
    if (fensterOrdnerAlle.some((f) => istGeschlossen({ ordner: f, nonce: v.nonce, plattform }))) {
      beobachtungBeenden();
      for (const f of fensterOrdnerAlle) uebergabeEntfernen({ ordner: f, nonce: v.nonce, plattform });
      const w = hauptfenster();
      if (w) {
        try {
          gruppeGeschlossen(w);
        } catch (err) {
          log('Verbund: Schliessen nach der Gruppe fehlgeschlagen', err && err.message);
        }
      }
      return;
    }
    if (v.pid && !prozessLebt(v.pid)) {
      beobachtungBeenden();
      for (const f of fensterOrdnerAlle) uebergabeEntfernen({ ordner: f, nonce: v.nonce, plattform });
      const w = hauptfenster();
      if (w) {
        try {
          w.show();
        } catch {
          /* egal */
        }
      }
    }
  }

  /**
   * Ziel-App: Übergabe aus der Befehlszeile (erster Start mit zeigen: false, direkt nach dem Erstellen des Fensters –
   * die App zeigt es selbst; «second-instance» mit zeigen: true). Übernimmt Lage, Grösse und Zustand (nur auf einem
   * sichtbaren Bildschirm), zeigt das Fenster und quittiert. Ergebnis true, wenn eine gültige Übergabe da war.
   */
  function fensterUebernehmen(argv, { zeigen = true } = {}) {
    if (!wechselAktiv) return false;
    const u = uebergabeAusArgv(argv);
    if (!u || u.von === eigene.id) return false;
    const w = hauptfenster();
    if (!w) return false;
    fensterEreignisse(w);
    const zustandSetzen = () => {
      try {
        if (w.isDestroyed()) return;
        if (u.zustand === 'maximiert' && !w.isMaximized()) w.maximize();
        if (u.zustand === 'vollbild' && !w.isFullScreen()) w.setFullScreen(true);
      } catch (err) {
        log('Verbund: Zustand nicht übernommen', err && err.message);
      }
    };
    // Lage setzen (normale Grösse). Wiederherstellen aus maximiert/Vollbild wirkt je nach System erst danach und brächte
    // die alte Grösse zurück – darum nach dem Ereignis und kurz darauf nochmals, solange das Fenster normal ist.
    const lageSetzen = () => {
      try {
        if (w.isDestroyed() || w.isMaximized() || w.isFullScreen()) return;
        const b = w.getBounds(); // normaler Zustand: tatsächliche Lage (getNormalBounds hinkt unter Linux nach)
        if (b.x !== u.bounds.x || b.y !== u.bounds.y || b.width !== u.bounds.width || b.height !== u.bounds.height) w.setBounds(u.bounds);
      } catch {
        /* egal */
      }
    };
    try {
      const displays = bildschirm && typeof bildschirm.getAllDisplays === 'function' ? bildschirm.getAllDisplays() : [];
      if (lageSichtbar(u.bounds, displays)) {
        if (w.isFullScreen() && u.zustand !== 'vollbild') {
          w.once('leave-full-screen', lageSetzen);
          w.setFullScreen(false);
        }
        if (w.isMaximized() && u.zustand !== 'maximiert') {
          w.once('unmaximize', lageSetzen);
          w.unmaximize();
        }
        if (w.isMinimized()) w.restore();
        w.setBounds(u.bounds);
        zeitgeber(lageSetzen, 60);
        zeitgeber(lageSetzen, 160);
        if (!zeigen && !w.isVisible() && u.zustand !== 'normal') {
          // Erster Start: maximize() würde das noch leere Fenster zeigen – erst, wenn der Inhalt bereit ist
          // (ready-to-show, vor dem Handler der App, die gleich danach zeigt) bzw. beim Zeigen
          let gesetzt = false;
          const einmal = () => {
            if (!gesetzt) {
              gesetzt = true;
              zustandSetzen();
            }
          };
          w.once('ready-to-show', einmal);
          w.once('show', einmal);
        } else {
          zustandSetzen();
        }
      }
    } catch (err) {
      log('Verbund: Lage nicht übernommen', err && err.message);
    }
    let quittiert = false;
    const quittieren = () => {
      if (quittiert) return;
      quittiert = true;
      try {
        if (w.isDestroyed() || !w.isVisible()) return;
        fensterUeberAlle((f) => quittungSchreiben({ ordner: f, nonce: u.nonce, app: eigene.id, plattform }), { schreiben: true });
        deckt = { nonce: u.nonce, von: u.von };
      } catch (err) {
        log('Verbund: Quittung nicht geschrieben', err && err.message);
      }
    };
    // kurz warten, damit das Fenster an seinem Platz gezeichnet ist, bevor sich das andere versteckt
    const spaeter = () => zeitgeber(quittieren, 200);
    if (zeigen) {
      try {
        if (w.isMinimized()) w.restore();
        w.show();
        w.focus();
      } catch {
        /* egal */
      }
      spaeter();
    } else if (w.isVisible()) {
      spaeter();
    } else {
      w.once('show', spaeter);
      zeitgeber(() => {
        if (!quittiert) {
          try {
            w.removeListener('show', spaeter);
          } catch {
            /* egal */
          }
        }
      }, 15000);
    }
    return true;
  }

  /** Zustand für Prüfungen und Protokolle (ohne Zufallswerte). */
  const fensterZustand = () =>
    Object.freeze({ aktiv: wechselAktiv, verdeckt: verdeckt ? verdeckt.durch : null, deckt: deckt ? deckt.von : null });

  /**
   * Startet bzw. wechselt zu einer App (läuft sie schon, holt sie sich selbst nach vorne).
   * argumente: nur intern (senden/mailVerfassen/oeffnenMit) – nie aus der Oberfläche.
   * eigenesFenster: true = wie früher in einem eigenen Fenster (Umschalt+Klick), sonst Wechsel im gleichen Fenster,
   * wenn beide Apps das können.
   */
  async function starten(id, { argumente = [], eigenesFenster = false } = {}) {
    const e = katalogEintrag(typeof id === 'string' ? id : '');
    if (!e) return nein('ungueltig', 'Unbekannte App');
    if (e.adminrechte) return nein('adminrechte', `${e.name} braucht Administratorrechte – bitte über das Startmenü öffnen.`);
    if (e.id === eigene.id) return argumente.length ? nein('eigene-app', 'Das ist diese App.') : Object.freeze({ ok: true, aktuell: true });
    const t = jetzt();
    const vorher = zuletztGestartet.get(e.id);
    if (!argumente.length && vorher !== undefined && t - vorher < 1500) return Object.freeze({ ok: true, doppelt: true });
    const rechte = await rechteOk();
    if (rechte) return rechte;
    const f = await finden(e.id);
    if (!f.installiert) return nein('nicht-installiert', `${e.name} ist auf diesem PC nicht installiert.`, { download: e.download });
    if (!f.standardort && !freigaben.hat(e.id, f.exe)) {
      let ja = false;
      try {
        ja = (await bestaetigen({ app: e.id, name: e.name, exe: f.exe, version: f.version, art: f.art })) === true;
      } catch {
        ja = false;
      }
      if (!ja) return nein('abgelehnt', `${e.name} wurde nicht gestartet.`);
      try {
        freigaben.merken(e.id, f.exe);
      } catch (err) {
        log('Verbund: Freigabe nicht gespeichert', err && err.message);
      }
      listenCache = null;
    }
    const k = kandidatPruefen(f.exe, e, { plattform, env, home }); // unmittelbar vor dem Start nochmals
    if (!k.ok) return nein('fehler', `${e.name} konnte nicht gestartet werden (${k.grund}).`);
    const wechsel = !eigenesFenster && !argumente.length ? wechselVorbereiten(f) : null;
    try {
      const pid = await programmStarten(k.exe, wechsel ? ['--', wechsel.uebergabe] : argumente, { spawn, env, plattform });
      zuletztGestartet.set(e.id, t);
      if (wechsel) {
        wechselAbwarten(wechsel, e.id);
        return Object.freeze({ ok: true, pid, gleichesFenster: true });
      }
      return Object.freeze({ ok: true, pid });
    } catch (err) {
      return nein('fehler', `${e.name} konnte nicht gestartet werden (${err && err.message}).`);
    }
  }

  /**
   * «Installieren»: gibt es die App im Microsoft Store (Produkt-ID im Katalog und öffentlich laut storelive.cjs), öffnet sich ihre Store-Seite – Store-Apps
   * laufen auch mit Smart App Control. Sonst mit Sphere Office (Office-Installer, geprüfte Downloads), wenn es da ist – es
   * öffnet sich mit der App vorausgewählt (--auswahl=<id>), installiert wird erst nach Klick. Sonst die Download-Seite aus
   * dem Katalog im Browser.
   */
  async function installieren(id) {
    const e = katalogEintrag(typeof id === 'string' ? id : '');
    const store = e && storeLive(e.id) ? storeZiel(e) : null;
    if (store) {
      if (!oeffneExtern) return nein('fehler', 'Der Microsoft Store kann nicht geöffnet werden.');
      try {
        await oeffneExtern(store);
        return Object.freeze({ ok: true, url: store, ueber: 'store' });
      } catch {
        return nein('fehler', 'Der Microsoft Store konnte nicht geöffnet werden.');
      }
    }
    if (!e || !e.download || !DOWNLOAD_RE.test(e.download)) return nein('kein-download', 'Für diese App gibt es (noch) keine Download-Seite.');
    if (eigene.id !== 'sphere-office' && e.id !== 'sphere-office') {
      const so = await finden('sphere-office');
      if (so.installiert) {
        const r = await starten('sphere-office', { argumente: [`--auswahl=${e.id}`] });
        if (r.ok) return Object.freeze({ ok: true, ueber: 'sphere-office' });
        if (r.grund === 'abgelehnt' || r.grund === 'erhoeht' || r.grund === 'rechte-unbekannt') return r;
        // sonst (z. B. Startfehler): weiter mit der Download-Seite
      }
    }
    if (!oeffneExtern) return nein('fehler', 'Der Browser kann nicht geöffnet werden.');
    try {
      await oeffneExtern(e.download);
      return Object.freeze({ ok: true, url: e.download });
    } catch {
      return nein('fehler', 'Die Download-Seite konnte nicht geöffnet werden.');
    }
  }

  /**
   * Querverbindung: Link bauen und an die Ziel-App geben (sie öffnet einen vorausgefüllten Dialog).
   * Beispiel: senden('zenit', 'termin', { titel, beginn, notiz, teilnehmer, quelle: 'mail' })
   */
  async function senden(ziel, aktion, werte = {}) {
    const e = katalogEintrag(typeof ziel === 'string' ? ziel : '');
    const spec = e && aktionsSchema(e.id, aktion);
    if (!spec) return nein('ungueltig', `Unbekannte Aktion ${ziel}/${aktion}`);
    if (e.id === eigene.id) return nein('eigene-app', 'Link an diese App selbst – direkt in der App öffnen.');
    let link;
    try {
      link = linkBauen(e.id, aktion, werte);
    } catch (err) {
      return nein('ungueltig', err.message);
    }
    const f = await finden(e.id);
    if (!f.installiert) return nein('nicht-installiert', `${e.name} ist auf diesem PC nicht installiert.`, { download: e.download });
    const reg = f.quelle === 'registrierung' ? f.registrierung : null;
    const kann = reg ? reg.aktionen.includes(aktion) && (reg.links || 0) >= LINK_VERSION : spec.altKompatibel;
    if (!kann) return nein('zu-alt', `${e.name} unterstützt das noch nicht – bitte ${e.name} aktualisieren.`);
    return starten(e.id, { argumente: ['--', link] });
  }

  /** Neue E-Mail in Sphere Mail, vorausgefüllt (gesendet wird nur von Hand). */
  async function mailVerfassen(felder = {}) {
    if (eigene.id === 'mail') return nein('eigene-app', 'Das ist diese App.');
    let link;
    try {
      link = mailtoBauen(felder);
    } catch (err) {
      return nein('ungueltig', err.message);
    }
    return starten('mail', { argumente: ['--', link] });
  }

  /** Lokale Datei mit einer App öffnen (z. B. PDF in Folio) – wie ein Doppelklick im Explorer. */
  async function oeffnenMit(ziel, datei) {
    const e = katalogEintrag(typeof ziel === 'string' ? ziel : '');
    if (!e || !e.dateien.length) return nein('ungueltig', 'Diese App öffnet keine Dateien');
    const p = lokalerPfadPruefen(datei, { plattform, endungen: e.dateien });
    if (!p.ok) return nein('ungueltig', `Datei ungültig (${p.grund})`);
    if (!istGewoehnlicheDatei(p.pfad)) return nein('ungueltig', 'Datei nicht gefunden');
    if (e.id === eigene.id) return nein('eigene-app', 'Das ist diese App.');
    return starten(e.id, { argumente: ['--', p.pfad] });
  }

  /**
   * Eigene Registrierung schreiben (bei jedem Start; nur gepackte Versionen). Am neuen Ort, ausser im Store-Paket auch am
   * alten (Apps mit Kern ≤ 1.2 lesen nur dort). Ergebnis = das vom neuen Ort.
   */
  function anmelden({ symbol = null } = {}) {
    if (!eigeneExe || !eigeneArt || !eigeneVersion) return Object.freeze({ geschrieben: false, grund: 'keine gepackte Version' });
    const schreiben = (ziel) =>
      registrierungSchreiben({
        ordner: ziel,
        app: eigene.id,
        version: eigeneVersion,
        exe: eigeneExe,
        art: eigeneArt,
        aktionen,
        symbol,
        fenster: wechselAktiv ? FENSTER_VERSION : null,
        plattform,
      });
    let ergebnis;
    try {
      ergebnis = schreiben(ordner);
    } catch (err) {
      log('Verbund: Anmeldung fehlgeschlagen', err && err.message);
      return Object.freeze({ geschrieben: false, grund: err && err.message });
    }
    if (!imStore) {
      for (const alt of alteOrdner) {
        try {
          schreiben(alt);
        } catch (err) {
          log('Verbund: Anmeldung am alten Ort fehlgeschlagen', err && err.message);
        }
      }
    }
    return ergebnis;
  }

  /** Link-Protokoll registrieren (Electron-app übergeben). */
  const protokoll = (electronApp) => protokollRegistrieren({ electronApp, app: eigene.id, exe: eigeneExe, art: eigeneArt, plattform });

  /** Geprüfte Absichten für diese App aus einer Befehlszeile. */
  const absichten = (argv) => absichtenAusArgv(argv, { app: eigene.id });

  /** Geprüfte Dateien für diese App aus einer Befehlszeile (nur Apps mit Dateiendungen im Katalog). */
  const dateien = (argv) => (eigene.dateien.length ? dateienAusArgv(argv, { endungen: eigene.dateien, plattform }) : []);

  /** IPC-Handler für die App-Leiste. senden: true erlaubt der Oberfläche Querverbindungen (Ziel fragt immer nach). */
  function ipc({ senden: mitSenden = false } = {}) {
    const h = {
      [KANAELE.liste]: () => liste(),
      [KANAELE.starten]: (id, optionen) =>
        starten(typeof id === 'string' ? id : '', {
          eigenesFenster: !!(optionen && typeof optionen === 'object' && !Array.isArray(optionen) && optionen.eigenesFenster === true),
        }),
      [KANAELE.installieren]: (id) => installieren(typeof id === 'string' ? id : ''),
    };
    if (mitSenden) {
      h[KANAELE.senden] = (ziel, aktion, werte) => {
        if (!werte || typeof werte !== 'object' || Array.isArray(werte)) return nein('ungueltig', 'Werte fehlen');
        return senden(ziel, aktion, werte);
      };
    }
    return h;
  }

  /** IPC-Handler bei ipcMain eintragen. erlaubt(event): eigene Prüfung des Absenders (empfohlen). */
  function ipcEinrichten(ipcMain, { erlaubt = null, senden: mitSenden = false } = {}) {
    const h = ipc({ senden: mitSenden });
    for (const [kanal, fn] of Object.entries(h)) {
      ipcMain.handle(kanal, async (event, ...args) => {
        if (erlaubt && !erlaubt(event)) throw new Error('Nicht erlaubt');
        return fn(...args);
      });
    }
    return () => {
      for (const kanal of Object.keys(h)) ipcMain.removeHandler(kanal);
    };
  }

  return Object.freeze({
    app: eigene.id,
    appsOrdner: ordner,
    alteAppsOrdner: Object.freeze([...alteOrdner]),
    imStore,
    freigaben,
    finden,
    alleFinden,
    liste,
    starten,
    installieren,
    senden,
    mailVerfassen,
    oeffnenMit,
    anmelden,
    protokoll,
    absichten,
    dateien,
    fensterUebernehmen,
    fensterZustand,
    ipc,
    ipcEinrichten,
  });
}

module.exports = { createVerbund, electronBestaetigung, eigeneInstallation, KANAELE, FREIGABEN_DATEI, storeSeite, storeZiel, STORE_ID_RE };
