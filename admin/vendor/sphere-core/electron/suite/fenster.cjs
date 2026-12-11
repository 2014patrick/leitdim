'use strict';
// Wechsel im gleichen Fenster (App-Leiste, Verbund 1.1): Die Ziel-App übernimmt Platz, Grösse und Zustand des Fensters
// der aufrufenden App; diese versteckt sich, sobald die Ziel-App ihr Fenster zeigt (Quittung), und läuft unsichtbar weiter.
// Wird das vordere Fenster geschlossen, meldet die Ziel-App das – die versteckte App schliesst sich dann so, wie wenn ihr
// eigenes Fenster geschlossen würde. Ohne Electron testbar.
//
// Übergabe in der Befehlszeile (nach «--», Chromium wertet dort keine Schalter mehr aus):
//   sphere-fenster://v1?n=<32 hex>&von=<app-id>&x=<int>&y=<int>&b=<int>&h=<int>&z=<n|m|v>
//   n = einmaliger Zufallswert der aufrufenden App, z = normal | maximiert | vollbild
// Dateien in %LOCALAPPDATA%\Sphere Interactive\Fenster (Namen nur aus dem Zufallswert, nie aus fremden Angaben):
//   <n>.da  Quittung der Ziel-App { v: 1, app, pid, zeit } – Fenster ist sichtbar
//   <n>.zu  das vordere Fenster wurde geschlossen { v: 1, zeit }
// Alle Angaben sind von jedem Programm des Benutzers fälschbar: Sie bewegen höchstens ein Fenster auf einen sichtbaren
// Bildschirm, verstecken nur ein Fenster, dessen App den Zufallswert selbst erzeugt hat, und öffnen oder starten nichts.

const crypto = require('node:crypto');
const fs = require('./fs.cjs');
const { katalogEintrag } = require('./katalog.cjs');
const { pfadModul, jsonAtomarSchreiben, kleineJsonDateiLesen } = require('./pfade.cjs');

const FENSTER_VERSION = 1;
const PRAEFIX = 'sphere-fenster://';
const UEBERGABE_RE = /^sphere-fenster:\/\/v1\?n=([0-9a-f]{32})&von=([a-z][a-z0-9-]{1,30})&x=(-?\d{1,5})&y=(-?\d{1,5})&b=(\d{3,5})&h=(\d{3,5})&z=([nmv])$/;
const NONCE_RE = /^[0-9a-f]{32}$/;
const ZUSTAND = Object.freeze({ n: 'normal', m: 'maximiert', v: 'vollbild' });
const ZUSTAND_KURZ = Object.freeze({ normal: 'n', maximiert: 'm', vollbild: 'v' });
const GRENZEN = Object.freeze({ min: -32768, max: 32767, minGroesse: 200, maxGroesse: 16384 });
const DATEI_RE = /^[0-9a-f]{32}\.(da|zu)$/;

const ganz = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : NaN);
const imBereich = (v, a, b) => Number.isInteger(v) && v >= a && v <= b;

/** Neuer Zufallswert für eine Übergabe (128 Bit, hex). */
function nonceNeu() {
  return crypto.randomBytes(16).toString('hex');
}

/**
 * Übergabe für die Befehlszeile bauen. bounds = normale Grösse des Fensters (getNormalBounds), zustand
 * 'normal' | 'maximiert' | 'vollbild'. Wirft bei ungültigen Angaben (dann ohne Übergabe starten).
 */
function uebergabeBauen({ nonce, von, bounds, zustand = 'normal' }) {
  if (typeof nonce !== 'string' || !NONCE_RE.test(nonce)) throw new Error('Übergabe: Zufallswert ungültig');
  if (!katalogEintrag(von)) throw new Error('Übergabe: unbekannte App');
  const b = bounds || {};
  const x = ganz(b.x);
  const y = ganz(b.y);
  const w = ganz(b.width);
  const h = ganz(b.height);
  if (!imBereich(x, GRENZEN.min, GRENZEN.max) || !imBereich(y, GRENZEN.min, GRENZEN.max)) throw new Error('Übergabe: Lage ungültig');
  if (!imBereich(w, GRENZEN.minGroesse, GRENZEN.maxGroesse) || !imBereich(h, GRENZEN.minGroesse, GRENZEN.maxGroesse)) throw new Error('Übergabe: Grösse ungültig');
  const z = ZUSTAND_KURZ[zustand];
  if (!z) throw new Error('Übergabe: Zustand ungültig');
  return `${PRAEFIX}v1?n=${nonce}&von=${von}&x=${x}&y=${y}&b=${w}&h=${h}&z=${z}`;
}

/** Eine Übergabe prüfen (genau das Format oben, Werte in den Grenzen) → Objekt oder null. */
function uebergabePruefen(s) {
  if (typeof s !== 'string' || s.length > 200) return null;
  const m = UEBERGABE_RE.exec(s);
  if (!m) return null;
  const [, nonce, von, xs, ys, bs, hs, z] = m;
  if (!katalogEintrag(von)) return null;
  const x = Number(xs);
  const y = Number(ys);
  const breite = Number(bs);
  const hoehe = Number(hs);
  if (!imBereich(x, GRENZEN.min, GRENZEN.max) || !imBereich(y, GRENZEN.min, GRENZEN.max)) return null;
  if (!imBereich(breite, GRENZEN.minGroesse, GRENZEN.maxGroesse) || !imBereich(hoehe, GRENZEN.minGroesse, GRENZEN.maxGroesse)) return null;
  return Object.freeze({ nonce, von, bounds: Object.freeze({ x, y, width: breite, height: hoehe }), zustand: ZUSTAND[z] });
}

/** Erste gültige Übergabe aus einer Befehlszeile (ohne argv[0]) – oder null. Höchstens 20 Argumente angesehen. */
function uebergabeAusArgv(argv) {
  const args = Array.isArray(argv) ? argv.slice(1, 21) : [];
  for (const a of args) {
    if (typeof a !== 'string' || !a.startsWith(PRAEFIX)) continue;
    const u = uebergabePruefen(a);
    if (u) return u;
  }
  return null;
}

/**
 * Lage auf einem Bildschirm sichtbar? displays = screen.getAllDisplays() (workArea). Mindestens 160 × 120 px der
 * Titelzeile und des Fensters müssen auf einem Arbeitsbereich liegen – sonst Lage verwerfen (z. B. Bildschirm abgesteckt).
 */
function lageSichtbar(bounds, displays) {
  if (!bounds || !Array.isArray(displays) || !displays.length) return false;
  for (const d of displays) {
    const a = d && (d.workArea || d.bounds);
    if (!a) continue;
    const links = Math.max(bounds.x, a.x);
    const rechts = Math.min(bounds.x + bounds.width, a.x + a.width);
    const oben = Math.max(bounds.y, a.y);
    const unten = Math.min(bounds.y + bounds.height, a.y + a.height);
    // Titelzeile (obere 40 px) muss auf dem Bildschirm sein, damit man das Fenster greifen kann
    const titelOben = bounds.y >= a.y - 8 && bounds.y + 40 <= a.y + a.height;
    if (rechts - links >= 160 && unten - oben >= 120 && titelOben) return true;
  }
  return false;
}

/** Ordner der Fenster-Dateien prüfen und den Pfad einer Datei bauen (nur aus dem Zufallswert). */
function dateiPfad(ordner, nonce, art, plattform = process.platform) {
  if (typeof ordner !== 'string' || !ordner) throw new Error('Fenster-Ordner fehlt');
  if (typeof nonce !== 'string' || !NONCE_RE.test(nonce)) throw new Error('Zufallswert ungültig');
  if (art !== 'da' && art !== 'zu') throw new Error('Art ungültig');
  return pfadModul(plattform).join(ordner, `${nonce}.${art}`);
}

/** Quittung der Ziel-App: das Fenster ist sichtbar. */
function quittungSchreiben({ ordner, nonce, app, pid = process.pid, plattform = process.platform, jetzt = () => new Date() }) {
  if (!katalogEintrag(app)) throw new Error('Unbekannte App');
  jsonAtomarSchreiben(dateiPfad(ordner, nonce, 'da', plattform), { v: FENSTER_VERSION, app, pid: Number.isInteger(pid) ? pid : null, zeit: jetzt().toISOString() }, 0o644);
}

/** Quittung lesen und prüfen → { app, pid } oder null. */
function quittungLesen({ ordner, nonce, plattform = process.platform }) {
  let datei;
  try {
    datei = dateiPfad(ordner, nonce, 'da', plattform);
  } catch {
    return null;
  }
  const r = kleineJsonDateiLesen(datei, 4096);
  if (!r.ok) return null;
  const d = r.daten;
  if (d.v !== FENSTER_VERSION || !katalogEintrag(d.app)) return null;
  const pid = Number.isInteger(d.pid) && d.pid > 0 && d.pid < 2 ** 31 ? d.pid : null;
  return Object.freeze({ app: d.app, pid });
}

/** Melden, dass das vordere Fenster geschlossen wurde (an die App, die sich mit diesem Zufallswert versteckt hat). */
function geschlossenMelden({ ordner, nonce, plattform = process.platform, jetzt = () => new Date() }) {
  jsonAtomarSchreiben(dateiPfad(ordner, nonce, 'zu', plattform), { v: FENSTER_VERSION, zeit: jetzt().toISOString() }, 0o644);
}

/** Wurde das vordere Fenster geschlossen? */
function istGeschlossen({ ordner, nonce, plattform = process.platform }) {
  try {
    const st = fs.lstatSync(dateiPfad(ordner, nonce, 'zu', plattform));
    return st.isFile();
  } catch {
    return false;
  }
}

/** Dateien einer Übergabe entfernen (Fehler egal). */
function uebergabeEntfernen({ ordner, nonce, plattform = process.platform }) {
  for (const art of ['da', 'zu']) {
    try {
      fs.rmSync(dateiPfad(ordner, nonce, art, plattform), { force: true });
    } catch {
      /* egal */
    }
  }
}

/** Alte Dateien (älter als maxAlterMs) entfernen – nur Namen im Format <32 hex>.da/.zu. */
function alteEntfernen({ ordner, maxAlterMs = 24 * 3600 * 1000, plattform = process.platform, jetzt = Date.now } = {}) {
  let namen;
  try {
    namen = fs.readdirSync(ordner);
  } catch {
    return 0;
  }
  let n = 0;
  for (const name of namen.slice(0, 2000)) {
    if (!DATEI_RE.test(name)) continue;
    const p = pfadModul(plattform).join(ordner, name);
    try {
      const st = fs.lstatSync(p);
      if (st.isFile() && jetzt() - st.mtimeMs > maxAlterMs) {
        fs.rmSync(p, { force: true });
        n++;
      }
    } catch {
      /* egal */
    }
  }
  return n;
}

/** Läuft der Prozess noch? (process.kill mit Signal 0 – nur Prüfung) */
function prozessLebt(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return !!(err && err.code === 'EPERM');
  }
}

module.exports = {
  FENSTER_VERSION,
  ZUSTAND,
  GRENZEN,
  nonceNeu,
  uebergabeBauen,
  uebergabePruefen,
  uebergabeAusArgv,
  lageSichtbar,
  quittungSchreiben,
  quittungLesen,
  geschlossenMelden,
  istGeschlossen,
  uebergabeEntfernen,
  alteEntfernen,
  prozessLebt,
};
