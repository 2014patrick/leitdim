'use strict';
// Katalog aller bekannten Sphere-Apps – eingebaut im Code, dazu die zentrale, signierte App-Liste.
//
// Namen, Beschreibungen, Farben, Download-Seiten, Programmnamen und Installationsorte kommen IMMER von hier.
// Registrierungsdateien, Registry-Einträge oder Links können den Katalog nie erweitern oder überschreiben:
// eine App, die hier fehlt, erscheint nirgends und wird nie gestartet.
//
// Zentrale App-Liste (ab Verbund 1.2, Patrick 07.12.2026: «wieso ist der Kern nicht irgendwie zentral geregelt?»):
// Der Workflow «Katalog» im Repo sphere-office veröffentlicht diese Liste (KATALOG_VERSION) als sphere-katalog.json im
// Release «katalog» von sphere-office-releases, signiert mit dem Update-Schlüssel von Sphere Office (Ed25519, mit dem
// Vorsatz «Sphere-Katalog-v1\n» – eine Katalog-Signatur gilt nie als Update-Signatur und umgekehrt). Jede App holt sie
// bei der Update-Prüfung (katalogAktualisieren, über den eigenen Netzzugang: nur GitHub) und legt sie unverändert in
// %LOCALAPPDATA%\Sphere Interactive\Katalog ab. Beim Start liest der Kern sie von dort, prüft die Signatur JEDES MAL
// (der Ordner ist für jedes Programm des Benutzers beschreibbar) und nimmt sie nur, wenn sie gültig und neuer als die
// eingebaute Liste ist – sonst gilt die eingebaute. Die zentrale Liste kann Apps hinzufügen und Einträge ändern, aber
// nie eingebaute Einträge entfernen (eine App findet sich so immer selbst). Neue Apps erscheinen damit in allen
// Leisten, ohne dass jede App neu veröffentlicht werden muss (wirksam beim nächsten Start der App).
//
// leiste:  'immer'       in der App-Leiste, auch wenn nicht installiert (grau mit «Installieren»)
//          'installiert' nur wenn auf dem PC gefunden
//          'nie'         nie (geplant, oder Werkzeug mit Adminrechten wie Tabula/PC-Wartung)
// beschreibung: Untertitel der Kachel – höchstens 15 Zeichen (sonst abgeschnitten)
// taste:   feste Ziffer für Alt+1 … Alt+9 (unabhängig davon, was installiert ist)
// ordner:  Standard-Installationsordner unter %LOCALAPPDATA%\Programs bzw. %ProgramFiles% (ohne Rückfrage vertraut).
//          electron-builder (NSIS one-click, pro Benutzer) nimmt den Paketnamen (z. B. «zenit»), Inno/NSIS eigene Namen.
// anzeigename/herausgeber: Uninstall-Eintrag (HKCU) – DisplayName (auch «Name 1.2.3») und Publisher müssen passen.
// store:   Produkt-ID im Microsoft Store (9…, 12 Zeichen, aus dem Partner Center) oder null. Steht nur in der eingebauten
//          Liste (die zentrale Liste hat das Feld nicht, damit ältere Apps sie weiter annehmen). Benutzt wird sie erst, wenn
//          die App in der Liste «im Store live» steht (storelive.cjs, ab Verbund 1.5): dann öffnet «Installieren» die
//          Store-Seite und die GitHub-Version leitet auf die Store-Version um (storewechsel.cjs).
// alias:   Ausführungs-Alias der Store-Version, immer «sphere-<id>.exe» (abgeleitet, docs/store.md).

const crypto = require('node:crypto');
const fs = require('./fs.cjs');
const { sphereOrdner, pfadModul, binaerAtomarSchreiben } = require('./pfade.cjs');
const KATALOG_SCHLUESSEL = require('./katalog-schluessel.cjs');

/**
 * Version der eingebauten Liste (JJJJMMTTnn). Bei JEDER Änderung an ROH erhöhen – der Workflow «Katalog» in
 * sphere-office veröffentlicht die Liste nur mit einer höheren Version, und Apps nehmen nur neuere Listen an.
 */
const KATALOG_VERSION = 2026121801;
/** Feste Adresse der zentralen Liste (Release «katalog» in sphere-office-releases, nie «latest»). */
const ZENTRAL_URL = 'https://github.com/2014patrick/sphere-office-releases/releases/download/katalog/sphere-katalog.json';
const ZENTRAL_PRAEFIX = Buffer.from('Sphere-Katalog-v1\n', 'utf8');
const ZENTRAL_MAX_BYTES = 256 * 1024;

const RELEASES = (repo) => `https://github.com/2014patrick/${repo}/releases/latest`;
const SPHERE = Object.freeze(['Sphere Interactive']);
const PATRICK = Object.freeze(['Patrick Thommen', 'Sphere Interactive']);

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Erlaubte Programmnamen: «Zenit.exe», «Zenit-x64.exe», «Planwerk-1.1.0-portable.exe», «Zenit (1).exe» … */
function muster(name) {
  const n = escapeRe(name).replace(/ /g, '[ _-]');
  return new RegExp(`^${n}(?:[ ._-][A-Za-z0-9 ._()-]{0,60})?\\.exe$`, 'i');
}

const ROH = [
  // ---------------------------------------------------------------- Sphere Office
  {
    id: 'zenit', store: '9PH1RLJVXFS6', name: 'Zenit', beschreibung: 'Kalender', gruppe: 'office', leiste: 'immer', taste: 1, farbe: '#9CB5CE',
    schema: 'zenit', technik: 'electron', exe: 'Zenit.exe', exeMuster: muster('Zenit'), ordner: ['zenit'],
    anzeigename: ['Zenit'], herausgeber: SPHERE, download: RELEASES('zenit-releases'),
  },
  {
    // Mail nimmt Links als «mailto:» an (eigene Verarbeitung seit 1.0) – kein eigenes Schema.
    id: 'mail', store: '9P17KJ3NRF5D', name: 'Mail', beschreibung: 'E-Mail', gruppe: 'office', leiste: 'immer', taste: 2, farbe: '#8FB6DD',
    schema: null, technik: 'electron', exe: 'Mail.exe', exeMuster: /^Mail\.exe$/i, ordner: ['mail'],
    anzeigename: ['Mail'], herausgeber: SPHERE, download: RELEASES('mail-releases'),
  },
  {
    id: 'planwerk', store: '9PL9J6FLW3ZD', name: 'Planwerk', beschreibung: 'Projekte', gruppe: 'office', leiste: 'immer', taste: 3,
    farbe: '#E8A530', schema: 'planwerk', technik: 'electron', exe: 'Planwerk.exe', exeMuster: muster('Planwerk'),
    ordner: ['planwerk'], anzeigename: ['Planwerk'], herausgeber: SPHERE, download: RELEASES('planwerk-releases'),
  },
  {
    // Veröffentlicht seit 0.1.1 (folio-releases, signiert): immer in der Leiste, sonst grau mit «Installieren».
    id: 'folio', store: '9P7J4FPKQRQC', name: 'Folio', beschreibung: 'PDF und Pläne', gruppe: 'office', leiste: 'immer', taste: 4,
    farbe: '#3FB6C3', schema: 'folio', technik: 'electron', exe: 'Folio.exe', exeMuster: muster('Folio'), ordner: ['folio'],
    anzeigename: ['Folio'], herausgeber: SPHERE, download: RELEASES('folio-releases'),
    // ab Folio 0.8.0: XPS/OXPS öffnen (als PDF umgewandelt) und Anmerkungen austauschen (XFDF/FDF)
    dateien: ['.pdf', '.xps', '.oxps', '.xfdf', '.fdf'],
  },
  {
    // Tabellen (wie Excel). Veröffentlicht seit 0.1.0 (05.12.2026, raster-releases, signiert): immer in der Leiste,
    // sonst grau mit «Installieren».
    id: 'raster', store: '9P92Z491C2PK', name: 'Raster', beschreibung: 'Tabellen', gruppe: 'office', leiste: 'immer', taste: 5,
    farbe: '#2FA46F', schema: 'raster', technik: 'electron', exe: 'Raster.exe', exeMuster: muster('Raster'),
    ordner: ['raster'], anzeigename: ['Raster'], herausgeber: SPHERE, download: RELEASES('raster-releases'),
    dateien: ['.xlsx', '.xlsm', '.csv'],
  },
  {
    // Texte (wie Word). Veröffentlicht seit 0.1.0 (05.12.2026, feder-releases, signiert): immer in der Leiste,
    // sonst grau mit «Installieren».
    id: 'feder', store: '9PHDK6MB34N7', name: 'Feder', beschreibung: 'Texte', gruppe: 'office', leiste: 'immer', taste: 6,
    farbe: '#2C5BD0', schema: 'feder', technik: 'electron', exe: 'Feder.exe', exeMuster: muster('Feder'),
    ordner: ['feder'], anzeigename: ['Feder'], herausgeber: SPHERE, download: RELEASES('feder-releases'), dateien: ['.docx'],
  },
  {
    // Präsentationen (wie PowerPoint). Veröffentlicht seit 0.1.0 (05.12.2026, prisma-releases, signiert): immer in
    // der Leiste, sonst grau mit «Installieren».
    id: 'prisma', store: '9MWN18X5NJFC', name: 'Prisma', beschreibung: 'Präsentationen', gruppe: 'office', leiste: 'immer', taste: 7,
    farbe: '#E5603F', schema: 'prisma', technik: 'electron', exe: 'Prisma.exe', exeMuster: muster('Prisma'),
    ordner: ['prisma'], anzeigename: ['Prisma'], herausgeber: SPHERE, download: RELEASES('prisma-releases'), dateien: ['.pptx'],
  },
  {
    // Texteditor (wie Notepad++). Veröffentlicht seit 0.1.1 (05.12.2026, griffel-releases, signiert): immer in der
    // Leiste, sonst grau mit «Installieren». Keine Ziffer (1–9 sind vergeben). Öffnet jede Textdatei – aus dem Explorer
    // prüft Griffel die Befehlszeile selbst (dateienAusArgv ohne Endungsliste, nie UNC); «dateien» hier sind nur die
    // Endungen, die andere Apps mit oeffnenMit an Griffel geben dürfen.
    id: 'griffel', store: '9P9SQRH3GZMF', name: 'Griffel', beschreibung: 'Texteditor', gruppe: 'office', leiste: 'immer', taste: null,
    farbe: '#7C93AB', schema: 'griffel', technik: 'electron', exe: 'Griffel.exe', exeMuster: muster('Griffel'),
    ordner: ['griffel'], anzeigename: ['Griffel'], herausgeber: SPHERE, download: RELEASES('griffel-releases'),
    dateien: ['.txt', '.log', '.ini', '.cfg', '.json', '.xml', '.csv', '.md', '.bat', '.cmd', '.ps1', '.reg'],
  },
  {
    // Rechnungen, Offerten, Mahnungen mit QR-Rechnung. Keine Ziffer (1–9 sind vergeben). Veröffentlicht seit 05.12.2026
    // (0.1.1): immer in der Leiste, nicht installiert grau mit «Installieren». Öffnet keine Dateien (eigener Tresor).
    id: 'kontor', store: '9NP5TPQMT1QF', name: 'Kontor', beschreibung: 'Rechnungen', gruppe: 'office', leiste: 'immer', taste: null,
    farbe: '#B23A6B', schema: 'kontor', technik: 'electron', exe: 'Kontor.exe', exeMuster: muster('Kontor'),
    ordner: ['kontor'], anzeigename: ['Kontor'], herausgeber: SPHERE, download: RELEASES('kontor-releases'),
  },
  {
    // Im Verbund ohne gemeinsame Entsperrung: nur Leiste/Start; Passwörter nur einzeln über Bastion (docs/verbund.md).
    id: 'bastion', name: 'Bastion', beschreibung: 'Passwörter', gruppe: 'office', leiste: 'immer', taste: 8,
    farbe: '#7C6CFF', schema: null, technik: 'rust', exe: 'Bastion.exe', exeMuster: muster('Bastion'), ordner: ['Bastion'],
    anzeigename: ['Bastion'], herausgeber: SPHERE, download: RELEASES('bastion-releases'),
  },
  // ---------------------------------------------------------------- weitere Sphere-Apps (nur wenn installiert)
  {
    // Office-Installer (Schritt 4, Repo sphere-office). «Installieren» in der Leiste öffnet ihn mit --auswahl=<id>,
    // wenn er da ist (geprüfte Downloads), sonst die Download-Seite der App.
    id: 'sphere-office', name: 'Sphere Office', beschreibung: 'Apps verwalten', gruppe: 'weitere', leiste: 'installiert',
    taste: null, farbe: '#9CB5CE', schema: null, technik: 'electron', exe: 'Sphere Office.exe', exeMuster: muster('Sphere Office'),
    ordner: ['sphere-office'], anzeigename: ['Sphere Office'], herausgeber: SPHERE, download: null,
  },
  {
    id: 'orbit', store: '9NDZTZF5XQ23', name: 'Orbit', beschreibung: 'Zeiterfassung', gruppe: 'weitere', leiste: 'installiert', taste: 9,
    farbe: '#96AFC8', schema: null, technik: 'go', exe: 'Orbit.exe', exeMuster: muster('Orbit'), ordner: ['Orbit'],
    anzeigename: ['Orbit'], herausgeber: SPHERE, download: RELEASES('orbit-releases'),
  },
  {
    id: 'komma', store: '9ND34SH4VW4H', name: 'Komma', beschreibung: 'Rechtschreibung', gruppe: 'weitere', leiste: 'installiert', taste: null,
    farbe: '#1ED69A', schema: null, technik: 'go', exe: 'Komma.exe', exeMuster: muster('Komma'), ordner: ['Komma'],
    anzeigename: ['Komma'], herausgeber: SPHERE, download: RELEASES('komma-releases'),
  },
  {
    id: 'abendrot', store: '9N8WK8MW4SGV', name: 'Abendrot', beschreibung: 'Bildschirmfarbe', gruppe: 'weitere', leiste: 'installiert', taste: null,
    farbe: '#E2A15C', schema: null, technik: 'dotnet', exe: 'Abendrot.exe', exeMuster: muster('Abendrot'),
    ordner: ['Sphere Interactive\\Abendrot', 'Abendrot'], anzeigename: ['Abendrot'], herausgeber: SPHERE,
    download: RELEASES('abendrot-updates'),
  },
  {
    id: 'batzen', name: 'Batzen', beschreibung: 'Finanzen', gruppe: 'weitere', leiste: 'installiert', taste: null,
    farbe: '#C9A84A', schema: null, technik: 'electron', exe: 'Batzen.exe', exeMuster: muster('Batzen'), ordner: ['batzen'],
    anzeigename: ['Batzen'], herausgeber: PATRICK, download: RELEASES('batzen-releases'),
  },
  {
    id: 'leitdim', store: '9N5Q9WZPSG5P', name: 'LeitDim', beschreibung: 'Leitungen', gruppe: 'weitere', leiste: 'installiert',
    taste: null, farbe: '#3E9BE0', schema: null, technik: 'electron', exe: 'LeitDim.exe', exeMuster: muster('LeitDim'),
    ordner: ['leitdim'], anzeigename: ['LeitDim'], herausgeber: PATRICK, download: RELEASES('leitdim-releases'),
  },
  {
    id: 'support-center', store: '9P7NF4BCS0L5', name: 'Support Center', beschreibung: 'Support', gruppe: 'weitere', leiste: 'installiert',
    taste: null, farbe: '#E8A530', schema: null, technik: 'electron', exe: 'Support Center.exe',
    exeMuster: muster('Support Center'), ordner: ['support-center'], anzeigename: ['Support Center'], herausgeber: SPHERE,
    download: RELEASES('support-center-releases'),
  },
  {
    id: 'support-desk', name: 'Support Desk', beschreibung: 'Support-Team', gruppe: 'weitere', leiste: 'installiert',
    taste: null, farbe: '#E8A530', schema: null, technik: 'electron', exe: 'Support Desk.exe', exeMuster: muster('Support Desk'),
    ordner: ['support-desk'], anzeigename: ['Support Desk'], herausgeber: SPHERE, download: null,
  },
  {
    id: 'batzen-lizenzen', name: 'Batzen Lizenzen', beschreibung: 'Lizenzen', gruppe: 'weitere', leiste: 'installiert',
    taste: null, farbe: '#C9A84A', schema: null, technik: 'electron', exe: 'Batzen Lizenzen.exe',
    exeMuster: muster('Batzen Lizenzen'), ordner: ['batzen-lizenzen'], anzeigename: ['Batzen Lizenzen'], herausgeber: PATRICK,
    download: null,
  },
  {
    id: 'leitdim-lizenzen', name: 'LeitDim Lizenzen', beschreibung: 'Lizenzen', gruppe: 'weitere', leiste: 'installiert',
    taste: null, farbe: '#3E9BE0', schema: null, technik: 'electron', exe: 'LeitDim Lizenzen.exe',
    exeMuster: muster('LeitDim Lizenzen'), ordner: ['leitdim-lizenzen'], anzeigename: ['LeitDim Lizenzen'],
    herausgeber: PATRICK, download: null,
  },
  // Werkzeuge mit Adminrechten: nie aus der Leiste starten (sie verlangen UAC, ein Start über spawn scheitert ohnehin).
  {
    id: 'tabula', name: 'Tabula', beschreibung: 'PC aufsetzen', gruppe: 'weitere', leiste: 'nie', taste: null, farbe: '#C9A84A',
    schema: null, technik: 'electron', exe: 'Tabula.exe', exeMuster: muster('Tabula'), ordner: ['tabula'],
    anzeigename: ['Tabula'], herausgeber: PATRICK, download: null, adminrechte: true,
  },
  {
    id: 'pc-wartung', name: 'PC-Wartung', beschreibung: 'Wartung', gruppe: 'weitere', leiste: 'nie', taste: null,
    farbe: '#E8A530', schema: null, technik: 'dotnet', exe: 'PC-Wartung.exe', exeMuster: muster('PC-Wartung'), ordner: [],
    anzeigename: ['PC-Wartung'], herausgeber: SPHERE, download: null, adminrechte: true,
  },
];

const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const DOWNLOAD_RE = /^https:\/\/(?:github\.com\/2014patrick\/[a-z0-9-]+\/releases\/latest|(?:www\.)?sphere-interactive\.com\/[A-Za-z0-9/_#?=&.-]*)$/;
const GRUPPEN = ['office', 'weitere'];
const LEISTE = ['immer', 'installiert', 'nie'];
const TECHNIK = ['electron', 'rust', 'go', 'dotnet'];

function einfrieren(e) {
  return Object.freeze({
    id: e.id,
    name: e.name,
    beschreibung: e.beschreibung,
    gruppe: e.gruppe,
    leiste: e.leiste,
    taste: e.taste == null ? null : e.taste,
    farbe: e.farbe,
    schema: e.schema || null,
    technik: e.technik,
    exe: e.exe,
    exeMuster: e.exeMuster,
    ordner: Object.freeze([...(e.ordner || [])]),
    anzeigename: Object.freeze([...(e.anzeigename || [])]),
    herausgeber: Object.freeze([...(e.herausgeber || [])]),
    download: e.download || null,
    dateien: Object.freeze([...(e.dateien || [])]),
    geplant: !!e.geplant,
    adminrechte: !!e.adminrechte,
    store: typeof e.store === 'string' ? e.store : null,
    alias: `sphere-${e.id}.exe`,
  });
}

/** Eingebaute Liste (eingefroren) – gilt immer, wenn keine gültige, neuere zentrale Liste da ist. */
const EINGEBAUT = Object.freeze(ROH.map(einfrieren));

/** Katalog-Eintrag zu einer ID oder null (nur exakte, bekannte IDs). */
function katalogEintrag(id) {
  return typeof id === 'string' && NACH_ID.has(id) ? NACH_ID.get(id) : null;
}

/** Katalog-Eintrag zu einem Link-Schema (z. B. «zenit») oder null. */
function eintragFuerSchema(schema) {
  if (typeof schema !== 'string') return null;
  const s = schema.toLowerCase();
  return KATALOG.find((e) => e.schema === s) || null;
}

/** Prüft den Katalog auf innere Widersprüche (für Tests und beim Laden). Wirft bei einem Fehler. */
function katalogPruefen(liste = KATALOG) {
  const ids = new Set();
  const tasten = new Set();
  const schemata = new Set();
  for (const e of liste) {
    if (!ID_RE.test(e.id)) throw new Error(`Katalog: ID ungültig: ${e.id}`);
    if (ids.has(e.id)) throw new Error(`Katalog: ID doppelt: ${e.id}`);
    ids.add(e.id);
    if (!e.name || typeof e.name !== 'string' || e.name.length > 40 || /[\u0000-\u001f\u007f-\u009f<>]/.test(e.name)) throw new Error(`Katalog: Name fehlt (${e.id})`);
    if (!e.beschreibung || typeof e.beschreibung !== 'string' || e.beschreibung.length > 15 || /[\u0000-\u001f\u007f-\u009f<>]/.test(e.beschreibung)) throw new Error(`Katalog: Beschreibung fehlt oder länger als 15 Zeichen (${e.id})`);
    if (!GRUPPEN.includes(e.gruppe)) throw new Error(`Katalog: Gruppe ungültig (${e.id})`);
    if (!LEISTE.includes(e.leiste)) throw new Error(`Katalog: leiste ungültig (${e.id})`);
    if (e.taste !== null) {
      if (!Number.isInteger(e.taste) || e.taste < 1 || e.taste > 9) throw new Error(`Katalog: Taste ungültig (${e.id})`);
      if (tasten.has(e.taste)) throw new Error(`Katalog: Taste doppelt (${e.id})`);
      tasten.add(e.taste);
    }
    if (!/^#[0-9A-Fa-f]{6}$/.test(e.farbe)) throw new Error(`Katalog: Farbe ungültig (${e.id})`);
    if (!TECHNIK.includes(e.technik)) throw new Error(`Katalog: Technik ungültig (${e.id})`);
    if (e.schema !== null) {
      if (!/^[a-z][a-z0-9-]{1,30}$/.test(e.schema) || ['http', 'https', 'file', 'mailto', 'javascript', 'data'].includes(e.schema)) {
        throw new Error(`Katalog: Schema ungültig (${e.id})`);
      }
      if (schemata.has(e.schema)) throw new Error(`Katalog: Schema doppelt (${e.id})`);
      schemata.add(e.schema);
    }
    if (!(e.exeMuster instanceof RegExp) || !e.exeMuster.test(e.exe)) throw new Error(`Katalog: Programmname passt nicht zum Muster (${e.id})`);
    if (typeof e.exe !== 'string' || e.exe.length > 80 || /[\\/:*?"<>|\u0000-\u001f]/.test(e.exe) || !/\.exe$/i.test(e.exe)) throw new Error(`Katalog: Programmname ungültig (${e.id})`);
    if (e.ordner.length > 4 || e.anzeigename.length > 4 || e.herausgeber.length > 4 || e.dateien.length > 40) throw new Error(`Katalog: zu viele Angaben (${e.id})`);
    for (const t of [...e.anzeigename, ...e.herausgeber]) {
      if (typeof t !== 'string' || !t || t.length > 80 || /[\u0000-\u001f\u007f-\u009f]/.test(t)) throw new Error(`Katalog: Anzeigename/Herausgeber ungültig (${e.id})`);
    }
    for (const o of e.ordner) {
      if (typeof o !== 'string' || !o || o.length > 80 || /(^|\\)\.\.?(\\|$)|[/:*?"<>|\u0000-\u001f]|^\\|\\$/.test(o)) throw new Error(`Katalog: Ordner ungültig (${e.id})`);
    }
    if (e.download !== null && !DOWNLOAD_RE.test(e.download)) throw new Error(`Katalog: Download-Seite ungültig (${e.id})`);
    if (e.leiste === 'immer' && !e.download) throw new Error(`Katalog: «immer» in der Leiste braucht eine Download-Seite (${e.id})`);
    if (e.adminrechte && e.leiste !== 'nie') throw new Error(`Katalog: Apps mit Adminrechten nie in der Leiste (${e.id})`);
    for (const d of e.dateien) if (!/^\.[a-z0-9]{1,8}$/.test(d)) throw new Error(`Katalog: Dateiendung ungültig (${e.id})`);
    if (e.store !== null && !/^9[A-Z0-9]{11}$/.test(e.store)) throw new Error(`Katalog: Store-ID ungültig (${e.id})`);
    if (e.store !== null && e.adminrechte) throw new Error(`Katalog: Apps mit Adminrechten gibt es nicht im Store (${e.id})`);
  }
  return true;
}

katalogPruefen(EINGEBAUT);

// ------------------------------------------------------------------------------------------ zentrale App-Liste

const FELDER = ['id', 'name', 'beschreibung', 'gruppe', 'leiste', 'taste', 'farbe', 'schema', 'technik', 'exe', 'exeGenau', 'ordner', 'anzeigename', 'herausgeber', 'download', 'dateien', 'geplant', 'adminrechte'];
const genauMuster = (exe) => new RegExp(`^${escapeRe(exe)}$`, 'i');
const namensMuster = (exe) => muster(exe.replace(/\.exe$/i, ''));

/** Eintrag → einfaches JSON (für die zentrale Liste). exeMuster wird als «genau» oder «Muster aus dem Namen» übertragen. */
function eintragAlsJson(e) {
  const genau = e.exeMuster.source === genauMuster(e.exe).source && e.exeMuster.flags === 'i';
  if (!genau && (e.exeMuster.source !== namensMuster(e.exe).source || e.exeMuster.flags !== 'i')) {
    throw new Error(`Katalog: Programm-Muster lässt sich nicht übertragen (${e.id})`);
  }
  return {
    id: e.id,
    name: e.name,
    beschreibung: e.beschreibung,
    gruppe: e.gruppe,
    leiste: e.leiste,
    taste: e.taste,
    farbe: e.farbe,
    schema: e.schema,
    technik: e.technik,
    exe: e.exe,
    exeGenau: genau,
    ordner: [...e.ordner],
    anzeigename: [...e.anzeigename],
    herausgeber: [...e.herausgeber],
    download: e.download,
    dateien: [...e.dateien],
    geplant: e.geplant,
    adminrechte: e.adminrechte,
  };
}

/** Die eingebaute Liste als Inhalt der zentralen Liste (für den Workflow «Katalog» in sphere-office). */
function katalogExport() {
  return { format: 'sphere-katalog', version: KATALOG_VERSION, apps: EINGEBAUT.map(eintragAlsJson) };
}

const istTextListe = (x, max) => Array.isArray(x) && x.length <= max && x.every((t) => typeof t === 'string');

/** Ein Eintrag aus der zentralen Liste → eingefrorener Eintrag. Wirft bei allem Unerwarteten (auch unbekannten Feldern). */
function eintragAusJson(j) {
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('Katalog: Eintrag ist kein Objekt');
  const keys = Object.keys(j);
  if (keys.length !== FELDER.length || keys.some((k) => !FELDER.includes(k))) throw new Error('Katalog: Felder eines Eintrags stimmen nicht');
  for (const k of ['id', 'name', 'beschreibung', 'gruppe', 'leiste', 'farbe', 'technik', 'exe']) {
    if (typeof j[k] !== 'string') throw new Error(`Katalog: ${k} ist kein Text`);
  }
  for (const k of ['exeGenau', 'geplant', 'adminrechte']) {
    if (typeof j[k] !== 'boolean') throw new Error(`Katalog: ${k} ist kein Ja/Nein`);
  }
  if (!(j.taste === null || Number.isInteger(j.taste))) throw new Error('Katalog: Taste ungültig');
  if (!(j.schema === null || typeof j.schema === 'string')) throw new Error('Katalog: Schema ungültig');
  if (!(j.download === null || typeof j.download === 'string')) throw new Error('Katalog: Download-Seite ungültig');
  if (!istTextListe(j.ordner, 4) || !istTextListe(j.anzeigename, 4) || !istTextListe(j.herausgeber, 4) || !istTextListe(j.dateien, 40)) {
    throw new Error('Katalog: Liste ungültig');
  }
  if (j.exe.length > 80) throw new Error('Katalog: Programmname zu lang');
  return einfrieren({ ...j, exeMuster: j.exeGenau ? genauMuster(j.exe) : namensMuster(j.exe) });
}

/**
 * Zentrale Einträge über die eingebaute Liste legen: gleiche ID ersetzt, neue kommen dazu, nichts fällt weg.
 * Die Store-ID kommt immer aus der eingebauten Liste (die zentrale hat das Feld nicht).
 */
function zusammenfuehren(eingebaut, zentral) {
  const ids = new Set(zentral.map((e) => e.id));
  const nachId = new Map(eingebaut.map((e) => [e.id, e]));
  const mitStore = zentral.map((e) => (nachId.has(e.id) && nachId.get(e.id).store && !e.store ? Object.freeze({ ...e, store: nachId.get(e.id).store }) : e));
  return Object.freeze([...mitStore, ...eingebaut.filter((e) => !ids.has(e.id))]);
}

const strengBase64 = (t) => typeof t === 'string' && t.length > 0 && t.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(t);
const nurSchluessel = (o, liste) => Object.keys(o).sort().join(',') === [...liste].sort().join(',');

/**
 * Signierte zentrale Liste prüfen (Bytes der Datei sphere-katalog.json). Gibt { version, liste } zurück – liste ist mit
 * der eingebauten zusammengeführt und geprüft wie diese – oder wirft. Prüft die Signatur IMMER selbst.
 */
function zentralePruefen(bytes, { schluessel = KATALOG_SCHLUESSEL, eingebaut = EINGEBAUT } = {}) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  if (!buf.length || buf.length > ZENTRAL_MAX_BYTES) throw new Error('Katalog: Datei leer oder zu gross');
  let huelle;
  try {
    huelle = JSON.parse(buf.toString('utf8'));
  } catch {
    throw new Error('Katalog: Datei ist kein JSON');
  }
  if (!huelle || typeof huelle !== 'object' || Array.isArray(huelle) || !nurSchluessel(huelle, ['format', 'daten', 'signatur']) || huelle.format !== 'sphere-katalog-signiert') {
    throw new Error('Katalog: Hülle ungültig');
  }
  if (!strengBase64(huelle.daten) || !strengBase64(huelle.signatur)) throw new Error('Katalog: Hülle ungültig (Base64)');
  const daten = Buffer.from(huelle.daten, 'base64');
  const sig = Buffer.from(huelle.signatur, 'base64');
  if (sig.length !== 64 || !daten.length || daten.toString('base64') !== huelle.daten) throw new Error('Katalog: Signatur ungültig');
  let ok = false;
  try {
    ok = crypto.verify(null, Buffer.concat([ZENTRAL_PRAEFIX, daten]), crypto.createPublicKey(schluessel), sig);
  } catch {
    ok = false;
  }
  if (!ok) throw new Error('Katalog: Signatur stimmt nicht');
  let inhalt;
  try {
    inhalt = JSON.parse(daten.toString('utf8'));
  } catch {
    throw new Error('Katalog: Inhalt ist kein JSON');
  }
  if (!inhalt || typeof inhalt !== 'object' || Array.isArray(inhalt) || !nurSchluessel(inhalt, ['format', 'version', 'apps']) || inhalt.format !== 'sphere-katalog') {
    throw new Error('Katalog: Inhalt ungültig');
  }
  if (!Number.isSafeInteger(inhalt.version) || inhalt.version < 2026000000 || inhalt.version > 2099123199) throw new Error('Katalog: Version ungültig');
  if (!Array.isArray(inhalt.apps) || !inhalt.apps.length || inhalt.apps.length > 100) throw new Error('Katalog: Liste ungültig');
  const liste = zusammenfuehren(eingebaut, inhalt.apps.map(eintragAusJson));
  katalogPruefen(liste);
  return { version: inhalt.version, liste };
}

/** Ablage der zentralen Liste (für alle Apps gemeinsam): %LOCALAPPDATA%\Sphere Interactive\Katalog\sphere-katalog.json */
const zentralDatei = (o = {}) => pfadModul(o.plattform).join(sphereOrdner(o), 'Katalog', 'sphere-katalog.json');

/** Abgelegte zentrale Liste lesen und prüfen – nie eine Ausnahme, bei jedem Problem null. */
function zentraleLesen({ datei = zentralDatei(), ...o } = {}) {
  try {
    const st = fs.lstatSync(datei);
    if (!st.isFile() || st.size > ZENTRAL_MAX_BYTES) return null;
    return zentralePruefen(fs.readFileSync(datei), o);
  } catch {
    return null;
  }
}

const ZENTRAL = (() => {
  if (process.env.SPHERE_KATALOG_NUR_EINGEBAUT === '1') return null; // nur für Tests des Kerns
  const z = zentraleLesen();
  return z && z.version > KATALOG_VERSION ? z : null;
})();

/** Alle bekannten Apps in Anzeige-Reihenfolge (eingefroren): zentrale Liste, wenn gültig und neuer, sonst eingebaut. */
const KATALOG = ZENTRAL ? ZENTRAL.liste : EINGEBAUT;
const NACH_ID = new Map(KATALOG.map((e) => [e.id, e]));
/** Woher die geltende Liste kommt (für Selbsttests und «Info»). */
const KATALOG_QUELLE = Object.freeze({ version: ZENTRAL ? ZENTRAL.version : KATALOG_VERSION, zentral: !!ZENTRAL, eingebaut: KATALOG_VERSION });

/**
 * Zentrale Liste holen und ablegen (bei der Update-Prüfung der App). holen(url, { maxBytes }) liefert die Bytes über
 * den Netzzugang der App (nur GitHub, geprüfte Weiterleitungen, Grössenlimit). Abgelegt wird nur eine gültige Liste,
 * die neuer ist als die eingebaute und als die schon abgelegte. Gilt ab dem nächsten Start. Gibt { neu, version }
 * zurück oder wirft (die App behandelt das wie eine gescheiterte Update-Prüfung: still, nächstes Mal wieder).
 */
async function katalogAktualisieren({ holen, datei = zentralDatei(), schluessel = KATALOG_SCHLUESSEL } = {}) {
  if (typeof holen !== 'function') throw new Error('Katalog: holen fehlt');
  const bytes = Buffer.from(await holen(ZENTRAL_URL, { maxBytes: ZENTRAL_MAX_BYTES }));
  const neu = zentralePruefen(bytes, { schluessel });
  const abgelegt = zentraleLesen({ datei, schluessel });
  const bisher = Math.max(KATALOG_VERSION, abgelegt ? abgelegt.version : 0);
  if (neu.version <= bisher) return { neu: false, version: bisher };
  binaerAtomarSchreiben(datei, bytes, 0o644);
  return { neu: true, version: neu.version };
}

/** Signierte Hülle bauen (nur für den Workflow «Katalog» und für Tests – der private Schlüssel liegt nie in einer App). */
function katalogSignieren(inhalt, privaterSchluessel) {
  const daten = Buffer.from(JSON.stringify(inhalt), 'utf8');
  const sig = crypto.sign(null, Buffer.concat([ZENTRAL_PRAEFIX, daten]), crypto.createPrivateKey(privaterSchluessel));
  return Buffer.from(JSON.stringify({ format: 'sphere-katalog-signiert', daten: daten.toString('base64'), signatur: sig.toString('base64') }) + '\n', 'utf8');
}

module.exports = {
  KATALOG,
  KATALOG_VERSION,
  KATALOG_QUELLE,
  EINGEBAUT,
  ZENTRAL_URL,
  katalogEintrag,
  eintragFuerSchema,
  katalogPruefen,
  katalogExport,
  zentralePruefen,
  zentraleLesen,
  zentralDatei,
  katalogAktualisieren,
  katalogSignieren,
  ID_RE,
  DOWNLOAD_RE,
};

