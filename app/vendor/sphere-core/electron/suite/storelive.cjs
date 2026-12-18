'use strict';
// Liste «im Microsoft Store live» (ab Verbund 1.5, Patrick 14.12.2026: «Ich will ja aber alte voll auf Store Version
// umleiten»).
//
// Die Store-IDs stehen im eingebauten Katalog (katalog.cjs, `store`), sobald der Name im Partner Center reserviert ist.
// Benutzt werden sie aber erst, wenn die App in DIESER Liste steht – also ihre Store-Seite wirklich öffentlich ist:
//   - «Installieren» in der App-Leiste öffnet die Store-Seite (sonst Sphere Office bzw. die Download-Seite),
//   - die GitHub-Version leitet auf die Store-Version um (storewechsel.cjs).
// So landet nie jemand auf einer leeren Store-Seite, und eine App wird umgeschaltet, ohne dass sie neu veröffentlicht
// werden muss: Der Workflow «Katalog» in sphere-office veröffentlicht die Liste (STORE_LIVE_VERSION, STORE_LIVE_ROH) als
// sphere-store-live.json neben sphere-katalog.json, signiert mit dem Update-Schlüssel von Sphere Office und dem Vorsatz
// «Sphere-Store-Live-v1\n» (gilt nie als Katalog- oder Update-Signatur). Jede App holt sie bei der Update-Prüfung
// (storeLiveAktualisieren), legt sie in %LOCALAPPDATA%\Sphere Interactive\Katalog ab und liest sie beim Start (Signatur
// JEDES Mal geprüft). Gilt nur, wenn neuer als die eingebaute Liste.
//
// Ein Eintrag gilt nur, wenn die App im eingebauten Katalog steht UND dieselbe Store-ID hat – eine signierte Liste kann
// also nie auf eine fremde Store-Seite umleiten. Unbekannte Apps (neuer als dieser Kern) werden übergangen.
// Format (signiert): { format: 'sphere-store-live', version: JJJJMMTTnn, apps: [{ id, store }] }

const crypto = require('node:crypto');
const fs = require('./fs.cjs');
const { sphereOrdner, pfadModul, binaerAtomarSchreiben } = require('./pfade.cjs');
const { EINGEBAUT } = require('./katalog.cjs');
const KATALOG_SCHLUESSEL = require('./katalog-schluessel.cjs');

/** Version der eingebauten Liste (JJJJMMTTnn) – bei jeder Änderung an STORE_LIVE_ROH erhöhen. */
const STORE_LIVE_VERSION = 2026121401;
/**
 * Apps, deren Store-Seite öffentlich ist (geprüft im Partner Center UND unter apps.microsoft.com/detail/<ID>).
 * Erst eintragen, wenn die Version im Store die Daten der GitHub-Version weiterführt (docs/store.md «Wechsel»).
 */
const STORE_LIVE_ROH = Object.freeze([]);
const STORE_LIVE_URL = 'https://github.com/2014patrick/sphere-office-releases/releases/download/katalog/sphere-store-live.json';
const PRAEFIX = Buffer.from('Sphere-Store-Live-v1\n', 'utf8');
const MAX_BYTES = 64 * 1024;
const STORE_ID_RE = /^9[A-Z0-9]{11}$/;

const nurSchluessel = (o, liste) => Object.keys(o).sort().join(',') === [...liste].sort().join(',');
const strengBase64 = (t) => typeof t === 'string' && t.length > 0 && t.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(t);

/** IDs der Liste → Menge der gültigen IDs (nur Apps mit derselben Store-ID im eingebauten Katalog). */
function gueltigeIds(apps, katalog) {
  const nachId = new Map(katalog.map((e) => [e.id, e]));
  const ids = new Set();
  for (const a of apps) {
    const e = nachId.get(a.id);
    if (e && e.store && e.store === a.store) ids.add(a.id);
  }
  return ids;
}

/** Inhalt der eingebauten Liste (für den Workflow «Katalog» in sphere-office). */
function storeLiveExport({ katalog = EINGEBAUT } = {}) {
  const nachId = new Map(katalog.map((e) => [e.id, e]));
  const apps = STORE_LIVE_ROH.map((id) => {
    const e = nachId.get(id);
    if (!e || !e.store) throw new Error(`Store-Liste: ${id} hat keine Store-ID im Katalog`);
    return { id, store: e.store };
  });
  return { format: 'sphere-store-live', version: STORE_LIVE_VERSION, apps };
}

/**
 * Signierte Liste prüfen (Bytes von sphere-store-live.json). Gibt { version, ids: Set } zurück oder wirft. Prüft die
 * Signatur IMMER selbst.
 */
function storeLivePruefen(bytes, { schluessel = KATALOG_SCHLUESSEL, katalog = EINGEBAUT } = {}) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  if (!buf.length || buf.length > MAX_BYTES) throw new Error('Store-Liste: Datei leer oder zu gross');
  let huelle;
  try {
    huelle = JSON.parse(buf.toString('utf8'));
  } catch {
    throw new Error('Store-Liste: Datei ist kein JSON');
  }
  if (!huelle || typeof huelle !== 'object' || Array.isArray(huelle) || !nurSchluessel(huelle, ['format', 'daten', 'signatur']) || huelle.format !== 'sphere-store-live-signiert') {
    throw new Error('Store-Liste: Hülle ungültig');
  }
  if (!strengBase64(huelle.daten) || !strengBase64(huelle.signatur)) throw new Error('Store-Liste: Hülle ungültig (Base64)');
  const daten = Buffer.from(huelle.daten, 'base64');
  const sig = Buffer.from(huelle.signatur, 'base64');
  if (sig.length !== 64 || !daten.length || daten.toString('base64') !== huelle.daten) throw new Error('Store-Liste: Signatur ungültig');
  let ok = false;
  try {
    ok = crypto.verify(null, Buffer.concat([PRAEFIX, daten]), crypto.createPublicKey(schluessel), sig);
  } catch {
    ok = false;
  }
  if (!ok) throw new Error('Store-Liste: Signatur stimmt nicht');
  let inhalt;
  try {
    inhalt = JSON.parse(daten.toString('utf8'));
  } catch {
    throw new Error('Store-Liste: Inhalt ist kein JSON');
  }
  if (!inhalt || typeof inhalt !== 'object' || Array.isArray(inhalt) || !nurSchluessel(inhalt, ['format', 'version', 'apps']) || inhalt.format !== 'sphere-store-live') {
    throw new Error('Store-Liste: Inhalt ungültig');
  }
  if (!Number.isSafeInteger(inhalt.version) || inhalt.version < 2026000000 || inhalt.version > 2099123199) throw new Error('Store-Liste: Version ungültig');
  if (!Array.isArray(inhalt.apps) || inhalt.apps.length > 100) throw new Error('Store-Liste: Liste ungültig');
  const gesehen = new Set();
  for (const a of inhalt.apps) {
    if (!a || typeof a !== 'object' || Array.isArray(a) || !nurSchluessel(a, ['id', 'store'])) throw new Error('Store-Liste: Eintrag ungültig');
    if (typeof a.id !== 'string' || !/^[a-z][a-z0-9-]{1,30}$/.test(a.id) || typeof a.store !== 'string' || !STORE_ID_RE.test(a.store)) {
      throw new Error('Store-Liste: Eintrag ungültig');
    }
    if (gesehen.has(a.id)) throw new Error('Store-Liste: App doppelt');
    gesehen.add(a.id);
  }
  return { version: inhalt.version, ids: gueltigeIds(inhalt.apps, katalog) };
}

/** Ablage (für alle Apps gemeinsam): %LOCALAPPDATA%\Sphere Interactive\Katalog\sphere-store-live.json */
const storeLiveDatei = (o = {}) => pfadModul(o.plattform).join(sphereOrdner(o), 'Katalog', 'sphere-store-live.json');

/** Abgelegte Liste lesen und prüfen – nie eine Ausnahme, bei jedem Problem null. */
function storeLiveLesen({ datei = storeLiveDatei(), ...o } = {}) {
  try {
    const st = fs.lstatSync(datei);
    if (!st.isFile() || st.size > MAX_BYTES) return null;
    return storeLivePruefen(fs.readFileSync(datei), o);
  } catch {
    return null;
  }
}

const EINGEBAUT_IDS = gueltigeIds(storeLiveExport().apps, EINGEBAUT);
const ABGELEGT = (() => {
  if (process.env.SPHERE_KATALOG_NUR_EINGEBAUT === '1') return null; // nur für Tests des Kerns
  const z = storeLiveLesen();
  return z && z.version > STORE_LIVE_VERSION ? z : null;
})();
/** Geltende Liste: abgelegt (gültig und neuer) oder eingebaut. */
const STORE_LIVE = Object.freeze({ version: ABGELEGT ? ABGELEGT.version : STORE_LIVE_VERSION, zentral: !!ABGELEGT, ids: ABGELEGT ? ABGELEGT.ids : EINGEBAUT_IDS });

/** Ist die App im Microsoft Store öffentlich (laut geltender Liste)? */
const istStoreLive = (id) => typeof id === 'string' && STORE_LIVE.ids.has(id);

/**
 * Liste holen und ablegen (bei der Update-Prüfung, wie katalogAktualisieren). Abgelegt wird nur eine gültige Liste,
 * die neuer ist als die eingebaute und als die schon abgelegte. Gilt ab dem nächsten Start. Wirft bei Fehlern.
 */
async function storeLiveAktualisieren({ holen, datei = storeLiveDatei(), schluessel = KATALOG_SCHLUESSEL } = {}) {
  if (typeof holen !== 'function') throw new Error('Store-Liste: holen fehlt');
  const bytes = Buffer.from(await holen(STORE_LIVE_URL, { maxBytes: MAX_BYTES }));
  const neu = storeLivePruefen(bytes, { schluessel });
  const abgelegt = storeLiveLesen({ datei, schluessel });
  const bisher = Math.max(STORE_LIVE_VERSION, abgelegt ? abgelegt.version : 0);
  if (neu.version <= bisher) return { neu: false, version: bisher };
  binaerAtomarSchreiben(datei, bytes, 0o644);
  return { neu: true, version: neu.version };
}

/** Signierte Hülle bauen (nur für den Workflow «Katalog» und für Tests – der private Schlüssel liegt nie in einer App). */
function storeLiveSignieren(inhalt, privaterSchluessel) {
  const daten = Buffer.from(JSON.stringify(inhalt), 'utf8');
  const sig = crypto.sign(null, Buffer.concat([PRAEFIX, daten]), crypto.createPrivateKey(privaterSchluessel));
  return Buffer.from(JSON.stringify({ format: 'sphere-store-live-signiert', daten: daten.toString('base64'), signatur: sig.toString('base64') }) + '\n', 'utf8');
}

module.exports = {
  STORE_LIVE,
  STORE_LIVE_VERSION,
  STORE_LIVE_ROH,
  STORE_LIVE_URL,
  istStoreLive,
  storeLiveExport,
  storeLivePruefen,
  storeLiveLesen,
  storeLiveDatei,
  storeLiveAktualisieren,
  storeLiveSignieren,
};
