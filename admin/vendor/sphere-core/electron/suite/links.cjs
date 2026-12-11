'use strict';
// Querverbindungen: einheitliches Schema für Links zwischen den Sphere-Apps.
//
//   <schema>://<aktion>?v=2&<feld>=<wert>&…        z. B. zenit://termin?v=2&titel=Sitzung&beginn=2026-12-08T14:30
//
// Grundsätze
// - Ein Link ist nur ein VORSCHLAG. Die Ziel-App öffnet einen vorausgefüllten Dialog; ausgeführt (gespeichert,
//   gesendet, gelöscht …) wird erst nach Bestätigung. Nur Aktionen mit harmlos:true (reines Anzeigen/Navigieren)
//   dürfen ohne Rückfrage ausgeführt werden.
// - Strenge Prüfung (v2): nur bekannte Felder, jedes Feld mit Typ und Höchstlänge, keine doppelten Felder.
//   Unsichtbare Steuerzeichen (Bidi-Umkehr, Null-Breite …) werden entfernt. Pfade nur lokal (nie \\server\…).
// - Kein Feld darf Daten aus dem PC hinausschicken oder Dateien anhängen (z. B. kein «anhang» bei Mail).
// - «quelle» ist eine Angabe des Absenders, keine geprüfte Herkunft – nur als Hinweis anzeigen.
// - v1 = die Links von Planwerk 1.x (planwerk://aufgabe?titel=…, planwerk://oeffnen?…) ohne Versionsfeld:
//   werden weiterhin gelesen (mit den alten Feldnamen title/description/…, nachsichtig wie Planwerk 1.x).
// - Mail nimmt «mailto:» (RFC 6068) an – mailtoBauen/mailtoLesen.

const { KATALOG, katalogEintrag, eintragFuerSchema } = require('./katalog.cjs');
const { windowsPfadPruefen } = require('./pfade.cjs');

const LINK_VERSION = 2;
const MAX_LINK = 8000;
const MAX_FELDER = 40;

class LinkFehler extends Error {
  constructor(code, meldung) {
    super(meldung);
    this.name = 'LinkFehler';
    this.code = code;
  }
}
const fehler = (code, meldung) => new LinkFehler(code, meldung);

// ------------------------------------------------------------------------------------------------ Text --
// Entfernt: C0/C1-Steuerzeichen (ausser Zeilenumbruch/Tab), weiches Trennzeichen, Bidi-Steuerung (U+202A–202E,
// U+2066–2069, LRM/RLM/ALM), Null-Breite-Leerzeichen, Wortverbinder, BOM. ZWJ/ZWNJ bleiben (Emoji, Schriften).
const WEG = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

function sauber(wert, mehrzeilig = false) {
  let t = String(wert);
  if (typeof t.toWellFormed === 'function') t = t.toWellFormed();
  t = t.normalize('NFC').replace(/\r\n?/g, '\n').replace(WEG, '');
  if (!mehrzeilig) return t.replace(/[\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim();
  return t
    .replace(/\t/g, '    ')
    .replace(/[ \u00a0]+$/gm, '')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();
}

/** Kürzt auf max UTF-16-Einheiten (mit «…»), ohne ein Ersatzpaar zu teilen. */
function kuerzen(t, max) {
  if (t.length <= max) return t;
  let n = Math.max(0, max - 1);
  const c = t.charCodeAt(n - 1);
  if (c >= 0xd800 && c <= 0xdbff) n--;
  return t.slice(0, n).trimEnd() + '…';
}

// --------------------------------------------------------------------------------------------- Feldtypen --
const F = Object.freeze({
  text: (max, pflicht = false) => Object.freeze({ typ: 'text', max, pflicht }),
  mehrzeilig: (max) => Object.freeze({ typ: 'mehrzeilig', max, pflicht: false }),
  datum: () => Object.freeze({ typ: 'datum', pflicht: false }),
  zeitpunkt: () => Object.freeze({ typ: 'zeitpunkt', pflicht: false }),
  ja: () => Object.freeze({ typ: 'ja', pflicht: false }),
  emails: (max) => Object.freeze({ typ: 'emails', max, pflicht: false }),
  verweis: () => Object.freeze({ typ: 'verweis', pflicht: false }),
  id: (pflicht = false) => Object.freeze({ typ: 'id', pflicht }),
  app: () => Object.freeze({ typ: 'app', pflicht: false }),
  datei: (endungen, pflicht = false) => Object.freeze({ typ: 'datei', endungen: Object.freeze(endungen), pflicht }),
  zahl: (min, max) => Object.freeze({ typ: 'zahl', min, max, pflicht: false }),
});

const DATUM_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ZEIT_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const EMAIL_RE = /^(?!\.)(?!.*\.\.)[A-Za-z0-9._%+'-]{1,64}(?<!\.)@(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+(?:[A-Za-z]{2,63}|xn--[A-Za-z0-9-]{1,59})$/;

function datumGueltig(j, m, t) {
  if (j < 1900 || j > 2199 || m < 1 || m > 12 || t < 1) return false;
  const d = new Date(Date.UTC(j, m - 1, t));
  return d.getUTCFullYear() === j && d.getUTCMonth() === m - 1 && d.getUTCDate() === t;
}

function datumLesen(s) {
  const m = DATUM_RE.exec(s);
  return m && datumGueltig(+m[1], +m[2], +m[3]) ? s : null;
}

function zeitpunktLesen(s) {
  if (DATUM_RE.test(s)) return datumLesen(s);
  const m = ZEIT_RE.exec(s);
  if (!m || !datumGueltig(+m[1], +m[2], +m[3]) || +m[4] > 23 || +m[5] > 59) return null;
  return s;
}

/** Eine E-Mail-Adresse (nur die Adresse, ohne Namen; Domain in ASCII/Punycode). */
function emailGueltig(a) {
  return typeof a === 'string' && a.length <= 254 && EMAIL_RE.test(a);
}

function emailsLesen(wert, max) {
  const roh = Array.isArray(wert) ? wert : String(wert).split(/[,;]/);
  const out = [];
  const gesehen = new Set();
  for (const r of roh) {
    const a = String(r).trim();
    if (!a) continue;
    if (!emailGueltig(a)) return { fehler: `ungültige E-Mail-Adresse «${kuerzen(sauber(a), 60)}»` };
    const k = a.toLowerCase();
    if (gesehen.has(k)) continue;
    gesehen.add(k);
    out.push(a);
  }
  if (out.length > max) return { fehler: `mehr als ${max} Adressen` };
  return { wert: out };
}

/** Rückverweis: https/http (ohne Zugangsdaten), mailto oder ein harmloser Sphere-Link (z. B. planwerk://oeffnen). */
function verweisLesen(s) {
  if (typeof s !== 'string' || !s || s.length > 2000 || /[\s\u0000-\u001f\u007f]/.test(s)) return null;
  const schema = (/^([A-Za-z][A-Za-z0-9+.-]*):/.exec(s) || [])[1];
  if (!schema) return null;
  const k = schema.toLowerCase();
  if (k === 'https' || k === 'http') {
    let u;
    try {
      u = new URL(s);
    } catch {
      return null;
    }
    if (u.username || u.password || !u.hostname) return null;
    return u.href.length <= 2000 ? u.href : null;
  }
  if (k === 'mailto') {
    try {
      mailtoLesen(s);
      return s;
    } catch {
      return null;
    }
  }
  if (eintragFuerSchema(k)) {
    try {
      return linkLesen(s).harmlos ? s : null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Wert eines Feldes prüfen. modus:
 *   'streng' (Lesen v2): zu lange Texte und jeder ungültige Wert sind Fehler.
 *   'bauen'  (linkBauen): Texte werden gekürzt; jeder andere ungültige Wert ist ein Fehler.
 *   'v1'     (Planwerk-1.x-Links): nachsichtig wie Planwerk 1.x – Texte gekürzt, ungültige Nebenangaben weggelassen.
 */
function feldLesen(name, feld, roh, modus) {
  const streng = modus === 'streng';
  const v1 = modus === 'v1';
  switch (feld.typ) {
    case 'text':
    case 'mehrzeilig': {
      const t = sauber(roh, feld.typ === 'mehrzeilig');
      if (t.length > feld.max) {
        if (streng) throw fehler('feld', `«${name}» ist zu lang (höchstens ${feld.max} Zeichen)`);
        return kuerzen(t, feld.max);
      }
      return t;
    }
    case 'datum': {
      const d = datumLesen(String(roh));
      if (!d) throw fehler('feld', `«${name}»: Datum ungültig (JJJJ-MM-TT)`);
      return d;
    }
    case 'zeitpunkt': {
      const z = zeitpunktLesen(String(roh));
      if (!z) throw fehler('feld', `«${name}»: Zeitpunkt ungültig (JJJJ-MM-TT oder JJJJ-MM-TTTHH:MM)`);
      return z;
    }
    case 'ja': {
      if (roh === true || roh === false) return roh;
      const s = String(roh).toLowerCase();
      if (['1', 'ja', 'true'].includes(s)) return true;
      if (['0', 'nein', 'false'].includes(s)) return false;
      throw fehler('feld', `«${name}»: nur ja/nein`);
    }
    case 'emails': {
      const r = emailsLesen(roh, feld.max);
      if (r.fehler) throw fehler('feld', `«${name}»: ${r.fehler}`);
      return r.wert;
    }
    case 'verweis': {
      const v = verweisLesen(String(roh));
      if (v === null) {
        if (v1) return undefined;
        throw fehler('feld', `«${name}»: nur https-, mailto- oder harmlose Sphere-Links`);
      }
      return v;
    }
    case 'id': {
      const s = String(roh);
      if (!ID_RE.test(s)) {
        if (v1 && !feld.pflicht) return undefined;
        throw fehler('feld', `«${name}»: Kennung ungültig`);
      }
      return s;
    }
    case 'app': {
      const s = String(roh);
      if (!katalogEintrag(s)) {
        if (v1) return undefined;
        throw fehler('feld', `«${name}»: unbekannte App`);
      }
      return s;
    }
    case 'datei': {
      const r = windowsPfadPruefen(String(roh), { endungen: feld.endungen });
      if (!r.ok) throw fehler('feld', `«${name}»: kein gültiger lokaler Pfad (${r.grund})`);
      return r.pfad;
    }
    case 'zahl': {
      const s = String(roh);
      if (!/^\d{1,9}$/.test(s) || +s < feld.min || +s > feld.max) throw fehler('feld', `«${name}»: Zahl ${feld.min}–${feld.max}`);
      return +s;
    }
    default:
      throw fehler('feld', `«${name}»: unbekannter Typ`);
  }
}

// ---------------------------------------------------------------------------------------------- Schema --
function terminPruefen(w) {
  const tag = (z) => z.length === 10;
  if (w.ende !== undefined && w.beginn === undefined) throw fehler('feld', '«ende» ohne «beginn»');
  if (w.beginn !== undefined) {
    if (w.ganztag === true && !tag(w.beginn)) throw fehler('feld', 'ganztägig, aber «beginn» mit Uhrzeit');
    if (w.ganztag === false && tag(w.beginn)) throw fehler('feld', '«beginn» ohne Uhrzeit, aber nicht ganztägig');
    if (w.ende !== undefined) {
      if (tag(w.beginn) !== tag(w.ende)) throw fehler('feld', '«beginn» und «ende» unterschiedlich genau');
      if (w.ende < w.beginn) throw fehler('feld', '«ende» liegt vor «beginn»');
      const ms = Date.parse(w.ende.length === 10 ? `${w.ende}T00:00Z` : `${w.ende}Z`) - Date.parse(w.beginn.length === 10 ? `${w.beginn}T00:00Z` : `${w.beginn}Z`);
      if (ms > 366 * 864e5) throw fehler('feld', 'Termin länger als ein Jahr');
    }
  } else if (w.ganztag !== undefined) {
    throw fehler('feld', '«ganztag» ohne «beginn»');
  }
}

function deepFreeze(o) {
  for (const v of Object.values(o)) if (v && typeof v === 'object' && !Object.isFrozen(v)) deepFreeze(v);
  return Object.freeze(o);
}

/**
 * Alle Link-Aktionen. harmlos: darf ohne Rückfrage ausgeführt werden (nur Anzeigen/Navigieren).
 * altKompatibel: verstehen auch App-Versionen ohne Verbund-Anmeldung (Planwerk 1.x).
 */
const SCHEMA = deepFreeze({
  zenit: {
    termin: {
      beschreibung: 'Neuer Termin',
      harmlos: false,
      altKompatibel: false,
      felder: {
        titel: F.text(300, true),
        beginn: F.zeitpunkt(),
        ende: F.zeitpunkt(),
        ganztag: F.ja(),
        ort: F.text(300),
        notiz: F.mehrzeilig(5000),
        teilnehmer: F.emails(100),
        link: F.verweis(),
        quelle: F.app(),
      },
      pruefen: terminPruefen,
    },
    oeffnen: {
      beschreibung: 'Kalender öffnen',
      harmlos: true,
      altKompatibel: false,
      felder: { datum: F.datum(), termin: F.id() },
    },
  },
  planwerk: {
    aufgabe: {
      beschreibung: 'Neue Aufgabe',
      harmlos: false,
      altKompatibel: true,
      felder: { titel: F.text(300, true), notiz: F.mehrzeilig(5000), faellig: F.datum(), link: F.verweis(), quelle: F.app() },
      v1: { hosts: ['aufgabe', 'task'], alias: { title: 'titel', beschreibung: 'notiz', description: 'notiz', source: 'quelle' } },
    },
    oeffnen: {
      beschreibung: 'Aufgabe öffnen',
      harmlos: true,
      altKompatibel: true,
      felder: { aufgabe: F.id(true), projekt: F.id() },
      v1: { hosts: ['oeffnen', 'open'], alias: { task: 'aufgabe', project: 'projekt' } },
    },
  },
  folio: {
    oeffnen: {
      beschreibung: 'PDF öffnen',
      harmlos: false,
      altKompatibel: false,
      felder: { datei: F.datei(['.pdf'], true), seite: F.zahl(1, 99999) },
    },
  },
  raster: {
    oeffnen: {
      beschreibung: 'Tabelle öffnen',
      harmlos: false,
      altKompatibel: false,
      // blatt: Blattname (wie in Excel höchstens 31 Zeichen), zelle: z. B. «B12» (Raster prüft die Form)
      felder: { datei: F.datei(['.xlsx', '.xlsm', '.csv'], true), blatt: F.text(31), zelle: F.text(12) },
    },
  },
  feder: {
    oeffnen: {
      beschreibung: 'Dokument öffnen',
      harmlos: false,
      altKompatibel: false,
      felder: { datei: F.datei(['.docx'], true) },
    },
  },
  prisma: {
    oeffnen: {
      beschreibung: 'Präsentation öffnen',
      harmlos: false,
      altKompatibel: false,
      // folie: Nummer der Folie (1 …), zu der Prisma nach dem Öffnen springt
      felder: { datei: F.datei(['.pptx'], true), folie: F.zahl(1, 9999) },
    },
  },
  griffel: {
    oeffnen: {
      beschreibung: 'Datei öffnen',
      harmlos: false,
      altKompatibel: false,
      // datei: jede Textdatei (keine Endungsliste – Griffel öffnet alles als Text, Binärdateien schreibgeschützt),
      // zeile: Zeilennummer (1 …), zu der Griffel nach dem Öffnen springt
      felder: { datei: F.datei(null, true), zeile: F.zahl(1, 99999999) },
    },
  },
  kontor: {
    oeffnen: {
      // Dokument (Rechnung, Offerte …) anzeigen – nur Navigation, Kontor fragt trotzdem nach («Dokument öffnen?»)
      beschreibung: 'Dokument öffnen',
      harmlos: false,
      altKompatibel: false,
      // nummer: Dokumentnummer (z. B. R-2026-0042), firma: Kennung der Firma in Kontor (bei mehreren Firmen)
      felder: { nummer: F.id(true), firma: F.id() },
    },
  },
});

/** Aktionen einer App laut Schema (z. B. ['termin', 'oeffnen']). */
const aktionenVon = (app) => Object.keys(SCHEMA[app] || {});

/** Schema einer Aktion oder null. */
function aktionsSchema(app, aktion) {
  const s = SCHEMA[app];
  return s && Object.prototype.hasOwnProperty.call(s, aktion) ? s[aktion] : null;
}

// ---------------------------------------------------------------------------------------------- Lesen --
/**
 * Prüft einen Link streng und gibt die Absicht zurück – oder wirft LinkFehler (code + deutsche Meldung).
 * app: nur Links für diese App annehmen (z. B. 'zenit').
 */
function linkLesen(roh, { app = null } = {}) {
  if (typeof roh !== 'string' || !roh) throw fehler('format', 'Kein Link');
  if (roh.length > MAX_LINK) throw fehler('zu-lang', 'Der Link ist zu lang');
  if (/[\s\u0000-\u001f\u007f]/.test(roh)) throw fehler('format', 'Der Link enthält Leer- oder Steuerzeichen');
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//.exec(roh);
  if (!m) throw fehler('format', 'Kein App-Link');
  const eintrag = eintragFuerSchema(m[1]);
  if (!eintrag || !SCHEMA[eintrag.id]) throw fehler('schema', 'Link für eine unbekannte App');
  if (app && eintrag.id !== app) throw fehler('schema', `Link für ${eintrag.name}, nicht für ${(katalogEintrag(app) || {}).name || app}`);
  let u;
  try {
    u = new URL(roh);
  } catch {
    throw fehler('format', 'Link nicht lesbar');
  }
  if (u.username || u.password || u.port || u.hash) throw fehler('format', 'Link mit unerlaubten Teilen (Zugangsdaten, Port, #)');
  if (u.pathname !== '' && u.pathname !== '/') throw fehler('format', 'Link mit unerlaubtem Pfad');
  const host = u.hostname.toLowerCase();
  if (!/^[a-z]{1,30}$/.test(host)) throw fehler('aktion', 'Aktion fehlt oder ist ungültig');

  const paare = [...u.searchParams];
  if (paare.length > MAX_FELDER) throw fehler('zu-lang', 'Zu viele Angaben im Link');
  const vWerte = paare.filter(([k]) => k === 'v').map(([, v]) => v);
  if (vWerte.length > 1) throw fehler('format', 'Version doppelt');
  let version = 1;
  if (vWerte.length) {
    if (!/^\d{1,3}$/.test(vWerte[0])) throw fehler('format', 'Version ungültig');
    version = +vWerte[0];
    if (version > LINK_VERSION) throw fehler('version', `Link aus einer neueren Version – bitte ${eintrag.name} aktualisieren`);
    if (version !== LINK_VERSION) throw fehler('version', 'Link-Version wird nicht unterstützt');
  }

  let aktion = null;
  let spec = null;
  if (version === 1) {
    for (const [k, s] of Object.entries(SCHEMA[eintrag.id])) {
      if (s.v1 && s.v1.hosts.includes(host)) {
        aktion = k;
        spec = s;
      }
    }
    if (!spec) throw fehler('version', 'Link ohne Versionsangabe (v=2)');
  } else {
    spec = aktionsSchema(eintrag.id, host);
    aktion = host;
    if (!spec) throw fehler('aktion', `${eintrag.name} kennt die Aktion «${host}» nicht`);
  }

  const streng = version === LINK_VERSION;
  const werte = {};
  const gesehen = new Set();
  for (const [kRoh, v] of paare) {
    if (kRoh === 'v') continue;
    const k = version === 1 && spec.v1.alias[kRoh] ? spec.v1.alias[kRoh] : kRoh;
    if (!Object.prototype.hasOwnProperty.call(spec.felder, k)) {
      if (streng) throw fehler('unbekannt', `Unbekannte Angabe «${kuerzen(sauber(kRoh), 30)}»`);
      continue; // v1: wie Planwerk 1.x – unbekannte Angaben übergehen
    }
    if (gesehen.has(k)) {
      if (streng) throw fehler('format', `Angabe «${k}» doppelt`);
      continue; // v1: erster Wert gilt (wie searchParams.get)
    }
    gesehen.add(k);
    if (v === '') continue;
    const w = feldLesen(k, spec.felder[k], v, streng ? 'streng' : 'v1');
    if (w !== undefined && !(typeof w === 'string' && !w)) werte[k] = w;
  }
  for (const [k, f] of Object.entries(spec.felder)) {
    if (f.pflicht && (werte[k] === undefined || werte[k] === '')) throw fehler('pflicht', `«${k}» fehlt`);
  }
  if (spec.pruefen) spec.pruefen(werte);
  if (aktion === 'termin' && werte.beginn && werte.beginn.length === 10 && werte.ganztag === undefined) werte.ganztag = true;
  for (const v of Object.values(werte)) if (Array.isArray(v)) Object.freeze(v);
  return Object.freeze({
    app: eintrag.id,
    aktion,
    version,
    harmlos: !!spec.harmlos,
    werte: Object.freeze(werte),
    quelle: werte.quelle || null,
  });
}

// ---------------------------------------------------------------------------------------------- Bauen --
const enc = (s) => encodeURIComponent(s);

function zusammensetzen(schema, aktion, felder) {
  return `${schema}://${aktion}?v=${LINK_VERSION}` + felder.map(([k, v]) => `&${k}=${enc(v)}`).join('');
}

/**
 * Baut einen gültigen Link (v2). Texte werden bereinigt und bei Bedarf gekürzt; ungültige Adressen, Daten oder
 * Pfade sind Fehler (LinkFehler). Unbekannte Felder sind Programmierfehler (LinkFehler 'unbekannt').
 * Ergebnis höchstens MAX_LINK Zeichen – lange Texte werden dafür weiter gekürzt. Prüft das Ergebnis mit linkLesen.
 */
function linkBauen(app, aktion, werte = {}) {
  const eintrag = katalogEintrag(app);
  const spec = eintrag && aktionsSchema(app, aktion);
  if (!spec || !eintrag.schema) throw fehler('aktion', `Unbekannte Aktion ${app}/${aktion}`);
  if (!werte || typeof werte !== 'object' || Array.isArray(werte)) throw fehler('format', 'Werte fehlen');
  const felder = [];
  for (const k of Object.keys(werte)) {
    const v = werte[k];
    if (!Object.prototype.hasOwnProperty.call(spec.felder, k)) throw fehler('unbekannt', `Unbekanntes Feld «${k}» für ${app}/${aktion}`);
    if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) continue;
    const f = spec.felder[k];
    const w = feldLesen(k, f, v, 'bauen');
    if (w === undefined || w === '' || (Array.isArray(w) && !w.length)) continue;
    felder.push([k, Array.isArray(w) ? w.join(',') : typeof w === 'boolean' ? (w ? '1' : '0') : String(w)]);
  }
  for (const [k, f] of Object.entries(spec.felder)) {
    if (f.pflicht && !felder.some(([n]) => n === k)) throw fehler('pflicht', `«${k}» fehlt`);
  }
  let url = zusammensetzen(eintrag.schema, aktion, felder);
  // Zu lang? Längsten kürzbaren Text schrittweise kürzen.
  for (let runde = 0; url.length > MAX_LINK && runde < 60; runde++) {
    let best = -1;
    for (let i = 0; i < felder.length; i++) {
      const t = spec.felder[felder[i][0]].typ;
      if ((t === 'text' || t === 'mehrzeilig') && (best < 0 || enc(felder[i][1]).length > enc(felder[best][1]).length)) best = i;
    }
    if (best < 0) break;
    const alt = felder[best][1];
    felder[best] = [felder[best][0], kuerzen(alt, Math.max(1, Math.floor(alt.length * 0.8)))];
    url = zusammensetzen(eintrag.schema, aktion, felder);
  }
  if (url.length > MAX_LINK) throw fehler('zu-lang', 'Der Link wird zu lang');
  linkLesen(url, { app }); // Rundlauf: was wir bauen, muss die Ziel-App annehmen
  return url;
}

/** Kurze Beschreibung einer Absicht für Rückfragen, z. B. «Neuer Termin «Sitzung» (laut Link aus Mail)». */
function absichtBeschreiben(a) {
  if (!a || !SCHEMA[a.app]) return '';
  const spec = SCHEMA[a.app][a.aktion];
  let t = spec ? spec.beschreibung : a.aktion;
  if (a.werte && a.werte.titel) t += ` «${kuerzen(a.werte.titel, 80)}»`;
  if (a.werte && a.werte.datei) t += `: ${a.werte.datei.split('\\').pop()}`;
  if (a.werte && a.werte.nummer) t += ` ${a.werte.nummer}`;
  const q = a.quelle && katalogEintrag(a.quelle);
  if (q) t += ` (laut Link aus ${q.name})`;
  return t;
}

// --------------------------------------------------------------------------------------------- mailto --
/**
 * mailto-Link für Mail (RFC 6068): an/cc/bcc (Adressen), betreff (eine Zeile), text (mehrzeilig, CRLF).
 * Nie Anhänge oder andere Kopfzeilen. Mail öffnet damit nur ein vorausgefülltes Fenster – gesendet wird von Hand.
 */
function mailtoBauen({ an = [], cc = [], bcc = [], betreff = '', text = '' } = {}) {
  const liste = (w, name) => {
    const r = emailsLesen(w || [], 100);
    if (r.fehler) throw fehler('feld', `«${name}»: ${r.fehler}`);
    return r.wert;
  };
  const a = liste(an, 'an');
  const c = liste(cc, 'cc');
  const b = liste(bcc, 'bcc');
  if (a.length + c.length + b.length > 100) throw fehler('feld', 'mehr als 100 Adressen');
  let sub = kuerzen(sauber(betreff || ''), 300);
  let body = kuerzen(sauber(text || '', true), 5000);
  const addr = (x) => {
    const i = x.lastIndexOf('@');
    return `${enc(x.slice(0, i))}@${x.slice(i + 1)}`;
  };
  const bauen = () => {
    const p = [];
    if (c.length) p.push(`cc=${c.map(addr).join(',')}`);
    if (b.length) p.push(`bcc=${b.map(addr).join(',')}`);
    if (sub) p.push(`subject=${enc(sub)}`);
    if (body) p.push(`body=${enc(body.replace(/\n/g, '\r\n'))}`);
    return `mailto:${a.map(addr).join(',')}${p.length ? '?' + p.join('&') : ''}`;
  };
  let url = bauen();
  for (let r = 0; url.length > MAX_LINK && body && r < 60; r++) {
    body = kuerzen(body, Math.max(1, Math.floor(body.length * 0.8)));
    url = bauen();
  }
  if (url.length > MAX_LINK) throw fehler('zu-lang', 'Der mailto-Link wird zu lang');
  return url;
}

/** Liest einen mailto-Link streng: nur an/to, cc, bcc, subject, body. Andere Kopfzeilen werden übergangen. */
function mailtoLesen(roh) {
  if (typeof roh !== 'string' || roh.length > MAX_LINK || !/^mailto:/i.test(roh) || /[\s\u0000-\u001f\u007f]/.test(roh)) {
    throw fehler('format', 'Kein gültiger mailto-Link');
  }
  let u;
  try {
    u = new URL(roh);
  } catch {
    throw fehler('format', 'mailto-Link nicht lesbar');
  }
  let pfad;
  try {
    pfad = decodeURIComponent(u.pathname || '');
  } catch {
    throw fehler('format', 'mailto-Link nicht lesbar');
  }
  const ignoriert = [];
  const sammeln = (w, name) => {
    const r = emailsLesen(w, 100);
    if (r.fehler) throw fehler('feld', `«${name}»: ${r.fehler}`);
    return r.wert;
  };
  const an = sammeln(pfad, 'an');
  const cc = [];
  const bcc = [];
  let betreff = '';
  let text = '';
  for (const [kRoh, v] of u.searchParams) {
    const k = kRoh.toLowerCase();
    if (k === 'to') an.push(...sammeln(v, 'to'));
    else if (k === 'cc') cc.push(...sammeln(v, 'cc'));
    else if (k === 'bcc') bcc.push(...sammeln(v, 'bcc'));
    else if (k === 'subject') betreff = kuerzen(sauber(v), 300);
    else if (k === 'body') text = kuerzen(sauber(v, true), 5000);
    else ignoriert.push(kuerzen(sauber(kRoh), 30));
  }
  if (an.length + cc.length + bcc.length > 100) throw fehler('feld', 'mehr als 100 Adressen');
  return Object.freeze({ an, cc, bcc, betreff, text, ignoriert });
}

/** Alle Schemata, die der Verbund kennt (für das Durchsuchen der Befehlszeile). */
const SCHEMATA = Object.freeze(KATALOG.filter((e) => e.schema && SCHEMA[e.id]).map((e) => e.schema));

module.exports = {
  LINK_VERSION,
  MAX_LINK,
  SCHEMA,
  SCHEMATA,
  LinkFehler,
  linkLesen,
  linkBauen,
  absichtBeschreiben,
  mailtoBauen,
  mailtoLesen,
  aktionenVon,
  aktionsSchema,
  emailGueltig,
  sauber,
  kuerzen,
};
