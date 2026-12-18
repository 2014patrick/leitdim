'use strict';
// Andere Sphere-Apps sicher starten.
//
// - Nur Programme, die finden.cjs geprüft hat (Katalog-Name, lokaler Pfad, Windows-Programm). Nie Argumente aus
//   Dateien von aussen: übergeben wird höchstens «--» und ein vom Verbund gebauter Link bzw. ein geprüfter Pfad.
// - Saubere Umgebung: Variablen der eigenen Instanz werden entfernt. Vor allem PORTABLE_EXECUTABLE_FILE: eine
//   installierte App, die von einer portablen gestartet wird, hielte sich sonst selbst für portabel – und ihr
//   Update würde die EXE der ANDEREN App ersetzen (detectMode im Update-Kern liest diese Variable zuerst).
//   Ebenso ELECTRON_RUN_AS_NODE (App liefe als Node), NODE_OPTIONS (fremder Code), Test-Schalter.
// - Nie aus einer App mit Administratorrechten: das Programm gehört dem Benutzer (beschreibbar) – mit Adminrechten
//   gestartet, wäre das eine Rechteausweitung. Lässt sich das nicht sicher prüfen, wird nicht gestartet.
// - Losgelöst (detached) nur, weil es Fensterprogramme sind; Konsolenprogramme lehnt starten() ab (Katalog-Namen
//   sind nie powershell/cmd …, zusätzliche Sperre unten). Ohne detached stürbe die andere App mit dieser.

const path = require('node:path');
const childProcess = require('node:child_process');
const { KATALOG, katalogEintrag } = require('./katalog.cjs');
const { pfadSchluessel, lokalerPfadPruefen, jsonAtomarSchreiben, kleineJsonDateiLesen } = require('./pfade.cjs');

const KONSOLE = /^(powershell|pwsh|cmd|conhost|cscript|wscript|mshta|rundll32|reg|regsvr32|schtasks|attrib|robocopy|xcopy|tar|taskkill|msiexec|bash|wsl|whoami|net|sc)(\.exe)?$/i;

const NODE_WEG = new Set([
  'NODE_OPTIONS',
  'NODE_PATH',
  'NODE_ENV',
  'NODE_CHANNEL_FD',
  'NODE_CHANNEL_SERIALIZATION_MODE',
  'NODE_UNIQUE_ID',
  'NODE_DEBUG',
  'NODE_DEBUG_NATIVE',
  'NODE_V8_COVERAGE',
  'NODE_TEST_CONTEXT',
  'NODE_INSPECT_RESUME_ON_START',
  'NODE_REPL_EXTERNAL_MODULE',
  'NODE_PENDING_DEPRECATION',
  'NODE_PRESERVE_SYMLINKS',
  'NODE_REDIRECT_WARNINGS',
]);
const APP_PRAEFIXE = KATALOG.map((e) => e.id.toUpperCase().replace(/-/g, '_') + '_');

/** Gehört die Variable zur eigenen Instanz (nicht an andere Apps weitergeben)? */
function instanzVariable(name) {
  const n = String(name).toUpperCase();
  if (/^(PORTABLE_EXECUTABLE_|ELECTRON_|SPHERE_|NPM_|VITE_|CHROME_CRASHPAD_)/.test(n)) return true;
  if (NODE_WEG.has(n)) return true;
  if (/(^|_)(SELBSTTEST|SELFTEST|UPDATE_TEST|UPDATE_HELFER)(_|$)/.test(n)) return true;
  return APP_PRAEFIXE.some((p) => n.startsWith(p));
}

/** Umgebung für eine andere App: Kopie ohne Variablen der eigenen Instanz. */
function startUmgebung(env = process.env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === 'string' && !instanzVariable(k)) out[k] = v;
  }
  return out;
}

const ERHOEHT_SIDS = ['S-1-16-12288', 'S-1-16-16384', 'S-1-16-20480']; // High, System, Protected Process
const NORMAL_SIDS = ['S-1-16-8192', 'S-1-16-8448', 'S-1-16-4096', 'S-1-16-0']; // Medium, Medium+, Low, Untrusted

/**
 * Läuft dieser Prozess mit Administratorrechten (Integritätsstufe hoch/System)?
 * Windows: «whoami /groups» (Konsolenprogramm, normal gestartet, Zeitlimit). true | false.
 * Wirft, wenn es sich nicht feststellen lässt – der Aufrufer startet dann aus Sicherheitsgründen nichts.
 */
async function istErhoeht({ plattform = process.platform, env = process.env, ausfuehren = null } = {}) {
  if (plattform !== 'win32') return typeof process.getuid === 'function' && process.getuid() === 0;
  const sys = env.SystemRoot || env.SYSTEMROOT || env.windir || 'C:\\Windows';
  const r = lokalerPfadPruefen(sys, { plattform: 'win32', ordner: true });
  const whoami = path.win32.join(r.ok ? r.pfad : 'C:\\Windows', 'System32', 'whoami.exe');
  const run =
    ausfuehren ||
    ((datei, args, o) =>
      new Promise((resolve, reject) => {
        childProcess.execFile(datei, args, o, (err, stdout) => (err ? reject(err) : resolve({ stdout: String(stdout) })));
      }));
  const { stdout } = await run(whoami, ['/groups', '/fo', 'csv', '/nh'], { windowsHide: true, timeout: 8000, encoding: 'latin1', maxBuffer: 1024 * 1024 });
  const text = String(stdout).toUpperCase();
  if (ERHOEHT_SIDS.some((s) => text.includes(`"${s}"`))) return true;
  if (NORMAL_SIDS.some((s) => text.includes(`"${s}"`))) return false;
  throw new Error('Integritätsstufe nicht gefunden');
}

/**
 * Startet ein geprüftes Fensterprogramm losgelöst (überlebt die eigene App). Ergebnis: PID.
 * argumente: nur vom Verbund erzeugte Werte. shell:false – Node setzt die Anführungszeichen selbst.
 */
function programmStarten(exe, argumente = [], { spawn = childProcess.spawn, env = process.env, plattform = process.platform, cwd = null } = {}) {
  return new Promise((resolve, reject) => {
    const p = lokalerPfadPruefen(exe, { plattform, endungen: ['.exe'] });
    if (!p.ok) return reject(new Error(`Programmpfad ungültig (${p.grund})`));
    if (KONSOLE.test(path.win32.basename(p.pfad)) || KONSOLE.test(path.posix.basename(p.pfad))) return reject(new Error('Konsolenprogramme werden nie gestartet'));
    if (!Array.isArray(argumente) || argumente.some((a) => typeof a !== 'string' || a.length > 8200 || /[\u0000\r\n]/.test(a))) {
      return reject(new Error('Argumente ungültig'));
    }
    // Arbeitsordner: Ordner des Programms – oder ein eigener (Deinstaller: nie im Ordner, den er löscht)
    let ort = (plattform === 'win32' ? path.win32 : path.posix).dirname(p.pfad);
    if (cwd !== null) {
      const c = lokalerPfadPruefen(cwd, { plattform, ordner: true });
      if (!c.ok) return reject(new Error(`Arbeitsordner ungültig (${c.grund})`));
      ort = c.pfad;
    }
    let child;
    try {
      child = spawn(p.pfad, argumente, {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
        shell: false,
        windowsVerbatimArguments: false,
        cwd: ort,
        env: startUmgebung(env),
      });
    } catch (e) {
      return reject(e);
    }
    child.once('error', reject);
    child.once('spawn', () => {
      try {
        child.unref();
      } catch {
        /* egal */
      }
      resolve(child.pid);
    });
  });
}

/**
 * Bestätigte Orte («einmalige Bestätigung»): pro aufrufender App gespeichert (im eigenen Datenordner, Datei
 * sphere-verbund.json). Gemerkt wird der Pfad – wechselt der Ort, fragt der Verbund erneut.
 */
class Freigaben {
  constructor({ datei, plattform = process.platform, maxProApp = 10 }) {
    this.datei = datei;
    this.plattform = plattform;
    this.maxProApp = maxProApp;
    this.daten = null;
  }

  laden() {
    if (this.daten) return this.daten;
    const leer = { v: 1, erlaubt: {} };
    if (!this.datei) return (this.daten = leer);
    const r = kleineJsonDateiLesen(this.datei, 256 * 1024);
    const d = leer;
    if (r.ok && r.daten.v === 1 && r.daten.erlaubt && typeof r.daten.erlaubt === 'object' && !Array.isArray(r.daten.erlaubt)) {
      for (const e of KATALOG) {
        const liste = Object.prototype.hasOwnProperty.call(r.daten.erlaubt, e.id) ? r.daten.erlaubt[e.id] : null;
        if (!Array.isArray(liste)) continue;
        const ok = liste.filter((p) => typeof p === 'string' && lokalerPfadPruefen(p, { plattform: this.plattform, endungen: ['.exe'] }).ok);
        if (ok.length) d.erlaubt[e.id] = ok.slice(-this.maxProApp);
      }
    }
    return (this.daten = d);
  }

  hat(app, exe) {
    const liste = this.laden().erlaubt[app] || [];
    const k = pfadSchluessel(exe, this.plattform);
    return liste.some((p) => pfadSchluessel(p, this.plattform) === k);
  }

  merken(app, exe) {
    if (!katalogEintrag(app)) throw new Error(`Unbekannte App ${app}`);
    if (this.hat(app, exe)) return;
    const d = this.laden();
    d.erlaubt[app] = [...(d.erlaubt[app] || []), exe].slice(-this.maxProApp);
    if (this.datei) jsonAtomarSchreiben(this.datei, d);
  }

  vergessen(app = null) {
    const d = this.laden();
    if (app) delete d.erlaubt[app];
    else d.erlaubt = {};
    if (this.datei) jsonAtomarSchreiben(this.datei, d);
  }
}

module.exports = { startUmgebung, instanzVariable, istErhoeht, programmStarten, Freigaben, KONSOLE };
