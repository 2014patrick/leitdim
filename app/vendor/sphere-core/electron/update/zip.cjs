'use strict';
// ZIP-Archive sicher entpacken (für die Ordner-Version) – nur mit Node-Bordmitteln, ohne PowerShell oder tar.
// Unterstützt: «stored» und «deflate», ZIP64, Datendeskriptoren, UTF-8-Namen, «\» und «/» als Trenner
// (ältere Compress-Archive-Versionen schreiben «\»).
// Abgelehnt: Pfade ausserhalb des Ziels, Laufwerksangaben, Datenströme («:»), verschlüsselte Einträge,
// Verknüpfungen und Sonderdateien, doppelte Namen, falsche CRC-32, zu grosse oder zu viele Einträge.

const fs = require('./fs.cjs'); // in Electron: original-fs (ohne ASAR-Sonderbehandlung)
const fsp = fs.promises;
const path = require('node:path');
const zlib = require('node:zlib');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const SIG_EOCD = 0x06054b50;
const SIG_Z64_LOCATOR = 0x07064b50;
const SIG_Z64_EOCD = 0x06064b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;
const MAX16 = 0xffff;
const MAX32 = 0xffffffff;

let table = null;
/** CRC-32 (ZIP) in JavaScript – Ersatz, falls zlib.crc32 fehlt. */
function crc32Js(buf, crc = 0) {
  if (!table) {
    table = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c;
    }
  }
  let c = ~crc;
  for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

const crc32 = typeof zlib.crc32 === 'function' ? (buf, crc = 0) => zlib.crc32(buf, crc) : crc32Js;

function fail(msg) {
  throw new Error(`Update-Archiv: ${msg}`);
}

async function readAt(fh, pos, len) {
  const buf = Buffer.alloc(len);
  let off = 0;
  while (off < len) {
    const { bytesRead } = await fh.read(buf, off, len - off, pos + off);
    if (!bytesRead) fail('unerwartetes Dateiende');
    off += bytesRead;
  }
  return buf;
}

function u64(buf, off) {
  const v = buf.readBigUInt64LE(off);
  if (v > BigInt(Number.MAX_SAFE_INTEGER)) fail('Wert zu gross');
  return Number(v);
}

function findExtra(extra, id) {
  let p = 0;
  while (p + 4 <= extra.length) {
    const kind = extra.readUInt16LE(p);
    const len = extra.readUInt16LE(p + 2);
    if (p + 4 + len > extra.length) break;
    if (kind === id) return extra.subarray(p + 4, p + 4 + len);
    p += 4 + len;
  }
  return null;
}

function decodeName(buf, flags) {
  if (flags & 0x800) return buf.toString('utf8');
  if (buf.every((b) => b < 0x80)) return buf.toString('latin1');
  // Ohne UTF-8-Kennzeichen: viele Werkzeuge schreiben trotzdem UTF-8; sonst Latin-1
  const s = buf.toString('utf8');
  return s.includes('�') ? buf.toString('latin1') : s;
}

const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
const BAD_CHARS = /[<>:"|?*\u0000-\u001f]/;

/** Prüft einen Namen aus dem Archiv und gibt die Pfadteile zurück. */
function safeParts(name) {
  if (typeof name !== 'string' || !name.length || name.length > 1024) fail('Name ungültig');
  const isDir = /[\\/]$/.test(name);
  const trimmed = isDir ? name.slice(0, -1) : name;
  const parts = trimmed.split(/[\\/]/);
  for (const part of parts) {
    if (!part) fail(`Pfad ungültig («${name}»)`); // führender oder doppelter Trenner → absolut oder unklar
    if (part === '.' || part === '..') fail(`Pfad ausserhalb des Ziels («${name}»)`);
    if (BAD_CHARS.test(part)) fail(`unzulässiges Zeichen im Namen («${name}»)`);
    if (/[. ]$/.test(part)) fail(`Name endet mit Punkt oder Leerzeichen («${name}»)`);
    if (RESERVED.test(part)) fail(`reservierter Name («${name}»)`);
    if (part.length > 255) fail('Name zu lang');
  }
  return { parts, isDir };
}

async function findEndRecord(fh, size) {
  if (size < 22) fail('keine ZIP-Datei');
  const len = Math.min(size, 22 + MAX16);
  const start = size - len;
  const buf = await readAt(fh, start, len);
  for (let i = len - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) !== SIG_EOCD) continue;
    if (i + 22 + buf.readUInt16LE(i + 20) !== len) continue; // Kommentar muss genau bis zum Dateiende reichen
    return { pos: start + i, rec: buf.subarray(i, i + 22) };
  }
  return fail('keine ZIP-Datei (Inhaltsverzeichnis fehlt)');
}

/** Liest das Inhaltsverzeichnis (ohne zu entpacken). */
async function readDirectory(fh, size, limits) {
  const end = await findEndRecord(fh, size);
  const r = end.rec;
  let disk = r.readUInt16LE(4);
  let cdDisk = r.readUInt16LE(6);
  let countDisk = r.readUInt16LE(8);
  let count = r.readUInt16LE(10);
  let cdSize = r.readUInt32LE(12);
  let cdOffset = r.readUInt32LE(16);
  let cdLimit = end.pos;
  if (count === MAX16 || countDisk === MAX16 || cdSize === MAX32 || cdOffset === MAX32 || disk === MAX16 || cdDisk === MAX16) {
    if (end.pos < 20) fail('ZIP64-Angaben fehlen');
    const loc = await readAt(fh, end.pos - 20, 20);
    if (loc.readUInt32LE(0) !== SIG_Z64_LOCATOR) fail('ZIP64-Angaben fehlen');
    if (loc.readUInt32LE(4) !== 0 || loc.readUInt32LE(16) > 1) fail('mehrteilige Archive werden nicht unterstützt');
    const z64Pos = u64(loc, 8);
    if (z64Pos + 56 > end.pos - 20) fail('ZIP64-Angaben beschädigt');
    const z = await readAt(fh, z64Pos, 56);
    if (z.readUInt32LE(0) !== SIG_Z64_EOCD) fail('ZIP64-Angaben beschädigt');
    disk = z.readUInt32LE(16);
    cdDisk = z.readUInt32LE(20);
    countDisk = u64(z, 24);
    count = u64(z, 32);
    cdSize = u64(z, 40);
    cdOffset = u64(z, 48);
    cdLimit = z64Pos;
  }
  if (disk !== 0 || cdDisk !== 0 || countDisk !== count) fail('mehrteilige Archive werden nicht unterstützt');
  if (count > limits.maxEntries) fail(`zu viele Einträge (${count})`);
  if (cdOffset + cdSize > cdLimit || cdSize > 64 * 1024 * 1024) fail('Inhaltsverzeichnis beschädigt');
  const cd = await readAt(fh, cdOffset, cdSize);

  const entries = [];
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > cd.length || cd.readUInt32LE(p) !== SIG_CENTRAL) fail('Inhaltsverzeichnis beschädigt');
    const madeBy = cd.readUInt16LE(p + 4);
    const flags = cd.readUInt16LE(p + 8);
    const method = cd.readUInt16LE(p + 10);
    const crc = cd.readUInt32LE(p + 16);
    let compSize = cd.readUInt32LE(p + 20);
    let fileSize = cd.readUInt32LE(p + 24);
    const nameLen = cd.readUInt16LE(p + 28);
    const extraLen = cd.readUInt16LE(p + 30);
    const commentLen = cd.readUInt16LE(p + 32);
    let diskStart = cd.readUInt16LE(p + 34);
    const extAttr = cd.readUInt32LE(p + 38);
    let offset = cd.readUInt32LE(p + 42);
    const next = p + 46 + nameLen + extraLen + commentLen;
    if (next > cd.length) fail('Inhaltsverzeichnis beschädigt');
    const nameBuf = cd.subarray(p + 46, p + 46 + nameLen);
    const extra = cd.subarray(p + 46 + nameLen, p + 46 + nameLen + extraLen);
    if (fileSize === MAX32 || compSize === MAX32 || offset === MAX32 || diskStart === MAX16) {
      const z = findExtra(extra, 0x0001);
      if (!z) fail('ZIP64-Angaben eines Eintrags fehlen');
      let q = 0;
      const take8 = () => {
        if (q + 8 > z.length) fail('ZIP64-Angaben eines Eintrags beschädigt');
        const v = u64(z, q);
        q += 8;
        return v;
      };
      if (fileSize === MAX32) fileSize = take8();
      if (compSize === MAX32) compSize = take8();
      if (offset === MAX32) offset = take8();
      if (diskStart === MAX16) {
        if (q + 4 > z.length) fail('ZIP64-Angaben eines Eintrags beschädigt');
        diskStart = z.readUInt32LE(q);
        q += 4;
      }
    }
    if (diskStart !== 0) fail('mehrteilige Archive werden nicht unterstützt');
    entries.push({ name: decodeName(nameBuf, flags), madeBy, flags, method, crc, compSize, size: fileSize, offset, extAttr });
    p = next;
  }
  return { entries, cdOffset };
}

/** Prüft alle Einträge (Namen, Art, Grössen, Doppelte) und bereitet sie zum Entpacken vor. */
function planEntries(entries, limits) {
  const files = [];
  const dirs = new Map(); // key → parts
  const fileKeys = new Set();
  let total = 0;
  const keyOf = (parts) => parts.join('/').normalize('NFC').toLowerCase();
  const addDirs = (parts, upto) => {
    for (let i = 1; i <= upto; i++) {
      const sub = parts.slice(0, i);
      dirs.set(keyOf(sub), sub);
    }
  };
  for (const e of entries) {
    const { parts, isDir: slashDir } = safeParts(e.name);
    if (e.flags & 0x0001 || e.flags & 0x0040 || e.flags & 0x2000) fail(`verschlüsselter Eintrag («${e.name}»)`);
    const host = e.madeBy >>> 8;
    let isDir = slashDir;
    if (host === 3) {
      const type = (e.extAttr >>> 16) & 0o170000;
      if (type === 0o120000) fail(`Verknüpfung im Archiv («${e.name}»)`);
      if (type !== 0 && type !== 0o100000 && type !== 0o040000) fail(`Sonderdatei im Archiv («${e.name}»)`);
      if (type === 0o040000) isDir = true;
    } else if (host === 0 || host === 10 || host === 11 || host === 14) {
      if (e.extAttr & 0x400) fail(`Verknüpfung im Archiv («${e.name}»)`);
      if (e.extAttr & 0x10) isDir = true;
    }
    if (isDir) {
      if (e.size !== 0) fail(`Ordner mit Inhalt im Verzeichnis («${e.name}»)`);
      addDirs(parts, parts.length);
      continue;
    }
    if (e.method !== 0 && e.method !== 8) fail(`Kompressionsart ${e.method} nicht unterstützt («${e.name}»)`);
    if (e.method === 0 && e.compSize !== e.size) fail(`Grössenangaben widersprüchlich («${e.name}»)`);
    if (e.size > limits.maxEntryBytes) fail(`Eintrag zu gross («${e.name}»)`);
    total += e.size;
    if (total > limits.maxTotalBytes) fail('Inhalt zu gross');
    const key = keyOf(parts);
    if (fileKeys.has(key)) fail(`doppelter Eintrag («${e.name}»)`);
    fileKeys.add(key);
    addDirs(parts, parts.length - 1);
    files.push({ ...e, parts, rel: parts.join('/') });
  }
  for (const key of fileKeys) if (dirs.has(key)) fail(`Datei und Ordner mit gleichem Namen («${key}»)`);
  return { files, dirs: [...dirs.values()], total };
}

async function writeEntry(zipFile, e, dataStart, outFile) {
  if (e.compSize === 0) {
    if (e.size !== 0 || e.crc !== 0) fail(`Eintrag beschädigt («${e.rel}»)`);
    await fsp.writeFile(outFile, Buffer.alloc(0), { flag: 'wx' });
    return;
  }
  let got = 0;
  let crc = 0;
  const check = new Transform({
    transform(chunk, _enc, cb) {
      got += chunk.length;
      if (got > e.size) {
        cb(new Error(`Update-Archiv: Eintrag grösser als angegeben («${e.rel}»)`));
        return;
      }
      crc = crc32(chunk, crc);
      cb(null, chunk);
    },
  });
  const src = fs.createReadStream(zipFile, { start: dataStart, end: dataStart + e.compSize - 1 });
  const out = fs.createWriteStream(outFile, { flags: 'wx' });
  const stages = e.method === 8 ? [src, zlib.createInflateRaw(), check, out] : [src, check, out];
  await pipeline(...stages);
  if (got !== e.size) fail(`Eintrag unvollständig («${e.rel}»)`);
  if (crc !== e.crc) fail(`Prüfsumme (CRC-32) falsch («${e.rel}»)`);
}

/**
 * Entpackt zipFile nach destDir (muss fehlen oder leer sein). Nichts landet ausserhalb von destDir.
 * Bei einem Fehler bleibt destDir halb gefüllt zurück – der Aufrufer räumt den Ordner weg.
 */
async function extractZip(zipFile, destDir, opts = {}) {
  const limits = {
    maxEntries: opts.maxEntries ?? 50000,
    maxTotalBytes: opts.maxTotalBytes ?? 4 * 1024 ** 3,
    maxEntryBytes: opts.maxEntryBytes ?? 2 * 1024 ** 3,
  };
  await fsp.mkdir(destDir, { recursive: true });
  if ((await fsp.readdir(destDir)).length) throw new Error('Zielordner zum Entpacken ist nicht leer');
  const fh = await fsp.open(zipFile, 'r');
  let plan;
  const starts = [];
  try {
    const st = await fh.stat();
    const dir = await readDirectory(fh, st.size, limits);
    plan = planEntries(dir.entries, limits);
    for (const e of plan.files) {
      if (e.offset + 30 > dir.cdOffset) fail(`Eintrag beschädigt («${e.rel}»)`);
      const h = await readAt(fh, e.offset, 30);
      if (h.readUInt32LE(0) !== SIG_LOCAL) fail(`Eintrag beschädigt («${e.rel}»)`);
      const dataStart = e.offset + 30 + h.readUInt16LE(26) + h.readUInt16LE(28);
      if (dataStart + e.compSize > dir.cdOffset) fail(`Eintrag beschädigt («${e.rel}»)`);
      starts.push(dataStart);
    }
  } finally {
    await fh.close();
  }
  const root = path.resolve(destDir);
  for (const parts of plan.dirs) await fsp.mkdir(path.join(root, ...parts), { recursive: true });
  for (let i = 0; i < plan.files.length; i++) {
    const e = plan.files[i];
    const out = path.join(root, ...e.parts);
    await fsp.mkdir(path.dirname(out), { recursive: true });
    await writeEntry(zipFile, e, starts[i], out);
  }
  return { files: plan.files.length, dirs: plan.dirs.length, bytes: plan.total };
}

/** Nur lesen: Liste der Einträge (für Tests und Diagnose). */
async function listZip(zipFile, opts = {}) {
  const limits = { maxEntries: opts.maxEntries ?? 50000, maxTotalBytes: opts.maxTotalBytes ?? 4 * 1024 ** 3, maxEntryBytes: opts.maxEntryBytes ?? 2 * 1024 ** 3 };
  const fh = await fsp.open(zipFile, 'r');
  try {
    const st = await fh.stat();
    const { entries } = await readDirectory(fh, st.size, limits);
    return entries.map((e) => ({ name: e.name, size: e.size, compSize: e.compSize, method: e.method }));
  } finally {
    await fh.close();
  }
}

module.exports = { extractZip, listZip, crc32, crc32Js };
