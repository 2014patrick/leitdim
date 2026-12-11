'use strict';
// Links und Dateien aus der Befehlszeile – beim ersten Start und von der zweiten Instanz (Electron
// «second-instance»). Der Verbund startet Apps immer mit «--» vor dem Link bzw. Pfad: danach wertet Chromium keine
// Schalter mehr aus (ein manipulierter Link kann so nie «--irgendwas» einschleusen).
//
// Absichten werden nur gesammelt und an die Oberfläche gegeben – nie hier ausgeführt. Höchstens 10 warten,
// gleiche Absichten innert 3 s nur einmal (Schutz vor Link-Fluten).

const { LINK_VERSION, MAX_LINK, linkLesen } = require('./links.cjs');
const { katalogEintrag } = require('./katalog.cjs');
const { lokalerPfadPruefen, istGewoehnlicheDatei } = require('./pfade.cjs');

const MAX_LINKS_PRO_AUFRUF = 5;

// Meldungen ohne Inhalt des Links (Titel, Adressen … können privat sein und landen sonst in Protokollen).
const ALLGEMEIN = Object.freeze({
  format: 'Link nicht lesbar',
  'zu-lang': 'Link zu lang',
  schema: 'Link für eine andere App',
  aktion: 'Unbekannte Aktion im Link',
  unbekannt: 'Unbekannte Angabe im Link',
  feld: 'Ungültige Angabe im Link',
  pflicht: 'Angabe fehlt im Link',
});

/** Argumente, die wie ein Link für eines der Schemata aussehen (ohne Programmpfad argv[0]). */
function linkArgumente(argv, schemata) {
  const s = (schemata || []).map((x) => x.toLowerCase() + '://');
  const out = [];
  for (const a of (argv || []).slice(1)) {
    if (typeof a !== 'string' || a.length > MAX_LINK + 100) continue;
    const k = a.slice(0, 40).toLowerCase();
    if (s.some((p) => k.startsWith(p))) out.push(a);
    if (out.length >= MAX_LINKS_PRO_AUFRUF) break;
  }
  return out;
}

/**
 * Geprüfte Absichten für die eigene App aus der Befehlszeile.
 * Ergebnis { absichten: Absicht[], fehler: { meldung, code }[] } – Fehler ohne Link-Inhalt (kann privat sein).
 */
function absichtenAusArgv(argv, { app }) {
  const e = katalogEintrag(app);
  const absichten = [];
  const fehler = [];
  if (!e || !e.schema) return { absichten, fehler };
  for (const roh of linkArgumente(argv, [e.schema])) {
    try {
      absichten.push(linkLesen(roh, { app }));
    } catch (err) {
      const code = (err && err.code) || 'format';
      fehler.push({ code, meldung: code === 'version' ? err.message : ALLGEMEIN[code] || ALLGEMEIN.format });
    }
  }
  return { absichten, fehler };
}

/**
 * Lokale Dateien aus der Befehlszeile (z. B. PDF für Folio). Nur gültige lokale Pfade mit passender Endung, die
 * als gewöhnliche Datei existieren (keine Symlinks, nie UNC). Schalter (-x, --x) und Links werden übergangen.
 */
function dateienAusArgv(argv, { endungen, plattform = process.platform, maxBytes = 2 * 1024 * 1024 * 1024 } = {}) {
  const out = [];
  for (const a of (argv || []).slice(1)) {
    if (typeof a !== 'string' || !a || a.startsWith('-') || /^[a-z][a-z0-9+.-]+:\/\//i.test(a)) continue;
    const p = lokalerPfadPruefen(a, { plattform, endungen });
    if (!p.ok) continue;
    if (istGewoehnlicheDatei(p.pfad, { maxBytes })) out.push(p.pfad);
    if (out.length >= MAX_LINKS_PRO_AUFRUF) break;
  }
  return out;
}

/** Warteschlange für Absichten (höchstens max, gleiche innert doppeltMs nur einmal). */
class AbsichtenPuffer {
  constructor({ max = 10, doppeltMs = 3000, jetzt = Date.now } = {}) {
    this.max = max;
    this.doppeltMs = doppeltMs;
    this.jetzt = jetzt;
    this.liste = [];
    this.zuletzt = new Map();
  }

  hinzufuegen(absicht) {
    if (!absicht) return false;
    const k = JSON.stringify(absicht);
    const t = this.jetzt();
    for (const [key, zeit] of this.zuletzt) if (t - zeit > this.doppeltMs) this.zuletzt.delete(key);
    if (this.zuletzt.has(k)) return false;
    this.zuletzt.set(k, t);
    this.liste.push(absicht);
    while (this.liste.length > this.max) this.liste.shift();
    return true;
  }

  nehmen() {
    return this.liste.splice(0);
  }

  get anzahl() {
    return this.liste.length;
  }
}

/**
 * Verbindet die zweite Instanz (Electron) mit dieser: Fenster nach vorne, Links und Dateien als Absichten.
 * Wertet zuerst die eigene Befehlszeile aus (erster Start mit Link). Die Einzelinstanz-Sperre selbst
 * (requestSingleInstanceLock) bleibt Sache der App (Update-Helfer, Selbsttest, «--quit» …).
 *   beiAbsicht(absicht)   – geprüfter Link für diese App
 *   beiDatei(pfad)        – geprüfte Datei (nur mit endungen)
 *   beiFehler({ code, meldung }) – ungültiger Link (ohne Inhalt)
 * Ergebnis: Funktion zum Lösen der Verbindung.
 */
function zweiteInstanzVerbinden(electronApp, { app, zeigen = () => {}, beiAbsicht = () => {}, beiDatei = () => {}, beiFehler = () => {}, endungen = null, argv = process.argv, plattform = process.platform } = {}) {
  const auswerten = (args) => {
    const r = absichtenAusArgv(args, { app });
    for (const f of r.fehler) beiFehler(f);
    for (const a of r.absichten) beiAbsicht(a);
    if (endungen && endungen.length) for (const d of dateienAusArgv(args, { endungen, plattform })) beiDatei(d);
  };
  const handler = (_event, args) => {
    try {
      zeigen();
    } catch {
      /* egal */
    }
    auswerten(Array.isArray(args) ? args : []);
  };
  electronApp.on('second-instance', handler);
  auswerten(argv);
  return () => electronApp.removeListener('second-instance', handler);
}

module.exports = { LINK_VERSION, linkArgumente, absichtenAusArgv, dateienAusArgv, AbsichtenPuffer, zweiteInstanzVerbinden };
