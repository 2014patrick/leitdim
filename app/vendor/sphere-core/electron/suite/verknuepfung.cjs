'use strict';
// Verknüpfungen (sphere-link v1) – verallgemeinert aus Planwerk 1.1 (electron/integrations.js), byte-genau kompatibel.
//
// Datenaustausch zwischen zwei Apps über verschlüsselte Dateien im gemeinsamen, lokalen Ordner
//   %LOCALAPPDATA%\Sphere Interactive\Verknuepfungen\<von>-<an>.slk
// Format: "SLNK" | Version (1 Byte) | IV (12) | TAG (16) | AES-256-GCM(JSON),  AAD = "sphere-link:v<version>:<von>:<an>"
// Der Schlüssel (256 Bit) entsteht in der sendenden App und wird EINMAL von Hand als Verknüpfungscode in die
// andere App eingefügt («SL1-ZENIT-ABCD-…»). Ohne Code kann niemand die Dateien lesen oder unbemerkt fälschen;
// eine Datei für Orbit passt nicht für Zenit (AAD), vertauschte Richtungen fallen auf.
//
// Versionen: Byte 4 der Datei und «v» im Inhalt. Diese Fassung kennt nur v1. Leser lehnen unbekannte Versionen mit
// einer klaren Meldung ab (code 'version'), statt Unsinn zu lesen. Eine spätere v2 bekommt Byte 2 und AAD «…:v2:…».

const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('./fs.cjs');
const { binaerAtomarSchreiben, verknuepfungsOrdner, alterVerknuepfungsOrdner, istStorePaket } = require('./pfade.cjs');

const MAGIC = Buffer.from('SLNK');
const VERSION = 1;
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const KANAL_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MAX_DATEI = 32 * 1024 * 1024;

class VerknuepfungsFehler extends Error {
  constructor(code, meldung) {
    super(meldung);
    this.name = 'VerknuepfungsFehler';
    this.code = code;
  }
}
const fehler = (code, meldung) => new VerknuepfungsFehler(code, meldung);

function idPruefen(id, was) {
  if (typeof id !== 'string' || !KANAL_ID.test(id)) throw fehler('id', `${was} ungültig`);
  return id;
}

function schluesselPruefen(k) {
  if (!Buffer.isBuffer(k) || k.length !== 32) throw fehler('schluessel', 'Schlüssel muss 32 Byte lang sein');
  return k;
}

/** Neuer zufälliger Schlüssel (256 Bit). */
const neuerSchluessel = () => crypto.randomBytes(32);

const aad = (von, an) => Buffer.from(`sphere-link:v${VERSION}:${von}:${an}`);

/** Verschlüsselt inhalt (JSON) für die Richtung von → an. Genau wie seal() in Planwerk 1.1. */
function versiegeln(schluessel, von, an, inhalt) {
  schluesselPruefen(schluessel);
  idPruefen(von, 'Absender');
  idPruefen(an, 'Empfänger');
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', schluessel, iv);
  c.setAAD(aad(von, an));
  const ct = Buffer.concat([c.update(Buffer.from(JSON.stringify(inhalt), 'utf8')), c.final()]);
  return Buffer.concat([MAGIC, Buffer.from([VERSION]), iv, c.getAuthTag(), ct]);
}

/** Entschlüsselt eine Verknüpfungsdatei (wirft VerknuepfungsFehler: format, version, schluessel). */
function oeffnen(schluessel, von, an, buf) {
  schluesselPruefen(schluessel);
  idPruefen(von, 'Absender');
  idPruefen(an, 'Empfänger');
  if (!Buffer.isBuffer(buf) || buf.length < 33 || !buf.subarray(0, 4).equals(MAGIC)) throw fehler('format', 'Keine Verknüpfungsdatei');
  if (buf[4] !== VERSION) throw fehler('version', `Verknüpfungsdatei Version ${buf[4]} – bitte die App aktualisieren`);
  let klar;
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', schluessel, buf.subarray(5, 17));
    d.setAAD(aad(von, an));
    d.setAuthTag(buf.subarray(17, 33));
    klar = Buffer.concat([d.update(buf.subarray(33)), d.final()]);
  } catch {
    throw fehler('schluessel', 'Datei passt nicht zum Verknüpfungscode (anderer Code, andere Richtung oder verändert)');
  }
  try {
    return JSON.parse(klar.toString('utf8'));
  } catch {
    throw fehler('format', 'Inhalt nicht lesbar');
  }
}

// ------------------------------------------------------------------------------------------------ Codes --
function b32(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of buf) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/** Verknüpfungscode zum Einfügen in die andere App: «SL1-ZENIT-ABCD-…» (13 Vierergruppen, wie Planwerk 1.1). */
function codeErzeugen(ziel, schluessel) {
  idPruefen(ziel, 'Ziel');
  schluesselPruefen(schluessel);
  return `SL1-${ziel.toUpperCase()}-${b32(schluessel).match(/.{1,4}/g).join('-')}`;
}

/**
 * Liest einen eingefügten Verknüpfungscode. Tolerant bei Gross/Klein, Leerzeichen und den Verwechslungen O→0, I/L→1
 * (Crockford). ziel: nur Codes für diese App annehmen (sonst klare Meldung «Code ist für Orbit, nicht für Zenit»).
 * Ergebnis { version: 1, ziel, schluessel } – wirft VerknuepfungsFehler.
 */
function codeLesen(text, { ziel = null } = {}) {
  if (typeof text !== 'string' || text.length > 200) throw fehler('code', 'Kein Verknüpfungscode');
  const s = text.normalize('NFKC').toUpperCase().replace(/\s+/g, '').replace(/[\u2010-\u2015\u2212]/g, '-');
  const teile = s.split('-').filter(Boolean);
  if (teile.length < 15 || !/^SL\d+$/.test(teile[0])) throw fehler('code', 'Kein Verknüpfungscode (beginnt mit «SL1-»)');
  if (teile[0] !== 'SL1') throw fehler('version', 'Verknüpfungscode aus einer neueren Version – bitte die App aktualisieren');
  const gruppen = teile.slice(-13);
  const name = teile.slice(1, -13).join('-').toLowerCase();
  if (!KANAL_ID.test(name)) throw fehler('code', 'Verknüpfungscode unvollständig');
  if (ziel !== null && name !== ziel) throw fehler('ziel', `Dieser Code ist für «${name}», nicht für «${ziel}»`);
  const zeichen = gruppen.join('').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (zeichen.length !== 52 || gruppen.some((g) => g.length !== 4)) throw fehler('code', 'Verknüpfungscode unvollständig oder vertippt');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of zeichen) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) throw fehler('code', `Unerlaubtes Zeichen «${ch}» im Verknüpfungscode`);
    value = ((value << 5) | i) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  // 52 × 5 = 260 Bit: 256 Bit Schlüssel + 4 Füllbits, die 0 sein müssen (fängt viele Tippfehler am Ende ab).
  if (out.length !== 32 || (value & ((1 << bits) - 1)) !== 0) throw fehler('code', 'Verknüpfungscode vertippt');
  return Object.freeze({ version: 1, ziel: name, schluessel: Buffer.from(out) });
}

// ---------------------------------------------------------------------------------------------- Kanäle --
/** Datei eines Kanals: <ordner>\<von>-<an>.slk */
function kanalDatei(ordner, von, an) {
  return path.join(ordner, `${idPruefen(von, 'Absender')}-${idPruefen(an, 'Empfänger')}.slk`);
}

/**
 * Schreibt den Kanal von → an atomar (tmp + fsync + umbenennen, nur für den Benutzer lesbar).
 * Ohne eigenen Ordner: am gemeinsamen Ort (Verbund 1.3) und – ausser im Store-Paket – auch am alten, damit Apps mit
 * älterem Kern den Kanal weiter lesen.
 */
function kanalSchreiben({ ordner, von, an, schluessel, inhalt }) {
  const daten = versiegeln(schluessel, von, an, inhalt);
  if (ordner) {
    const datei = kanalDatei(ordner, von, an);
    binaerAtomarSchreiben(datei, daten);
    return datei;
  }
  const datei = kanalDatei(verknuepfungsOrdner(), von, an);
  binaerAtomarSchreiben(datei, daten);
  if (!istStorePaket()) {
    try {
      binaerAtomarSchreiben(kanalDatei(alterVerknuepfungsOrdner(), von, an), daten);
    } catch {
      /* alter Ort nur zur Sicherheit */
    }
  }
  return datei;
}

/**
 * Liest den Kanal von → an. Ergebnis { ok: true, inhalt, geaendert } oder { ok: false, grund, meldung }.
 * grund: 'fehlt' | 'keine-datei' (Symlink/Ordner) | 'zu-gross' | 'format' | 'version' | 'schluessel'
 */
function kanalLesen({ ordner, von, an, schluessel, maxBytes = MAX_DATEI }) {
  if (!ordner) {
    // gemeinsamer Ort zuerst, sonst der alte (Kanal von einer App mit älterem Kern) – der neuere gewinnt
    const neu = kanalLesen({ ordner: verknuepfungsOrdner(), von, an, schluessel, maxBytes });
    const alt = kanalLesen({ ordner: alterVerknuepfungsOrdner(), von, an, schluessel, maxBytes });
    if (neu.ok && alt.ok) return alt.geaendert > neu.geaendert ? alt : neu;
    if (neu.ok || neu.grund !== 'fehlt') return neu;
    return alt;
  }
  const datei = kanalDatei(ordner, von, an);
  let st;
  try {
    st = fs.lstatSync(datei);
  } catch {
    return { ok: false, grund: 'fehlt', meldung: 'Noch keine Daten' };
  }
  if (!st.isFile()) return { ok: false, grund: 'keine-datei', meldung: 'Keine gewöhnliche Datei' };
  if (st.size > maxBytes) return { ok: false, grund: 'zu-gross', meldung: 'Datei zu gross' };
  try {
    return { ok: true, inhalt: oeffnen(schluessel, von, an, fs.readFileSync(datei)), geaendert: st.mtimeMs };
  } catch (e) {
    return { ok: false, grund: e.code || 'format', meldung: e.message };
  }
}

/** Kanal-Datei entfernen (Verknüpfung ausgeschaltet). */
function kanalEntfernen({ ordner, von, an }) {
  const liste = ordner ? [ordner] : [verknuepfungsOrdner(), alterVerknuepfungsOrdner()];
  let ok = true;
  for (const o of liste) {
    try {
      fs.rmSync(kanalDatei(o, von, an), { force: true });
    } catch {
      ok = false;
    }
  }
  return ok;
}

module.exports = {
  SLK_VERSION: VERSION,
  VerknuepfungsFehler,
  neuerSchluessel,
  versiegeln,
  oeffnen,
  codeErzeugen,
  codeLesen,
  kanalDatei,
  kanalSchreiben,
  kanalLesen,
  kanalEntfernen,
};
