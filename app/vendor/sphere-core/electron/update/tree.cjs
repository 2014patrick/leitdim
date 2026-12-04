'use strict';
// Ordner prüfen und kopieren (Ordner-Version): Prüfsumme über alle Dateien und Unterordner, Kopie ohne
// Verknüpfungen. Reihenfolge und Format der Prüfsumme sind fest (Auftragsformat v1).

const crypto = require('node:crypto');
const fs = require('./fs.cjs'); // in Electron: original-fs (ohne ASAR-Sonderbehandlung)
const fsp = fs.promises;
const path = require('node:path');
const { sha256File } = require('./util.cjs');

const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

async function walk(dir, rel, out) {
  const ents = await fsp.readdir(dir, { withFileTypes: true });
  ents.sort(byName);
  for (const e of ents) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    const full = path.join(dir, e.name);
    if (e.isSymbolicLink()) throw new Error(`Verknüpfung im Update nicht erlaubt («${r}»)`);
    if (e.isDirectory()) {
      out.push({ type: 'D', rel: r });
      await walk(full, r, out);
    } else if (e.isFile()) {
      out.push({ type: 'F', rel: r, full });
    } else {
      throw new Error(`Unbekannter Dateityp im Update («${r}»)`);
    }
  }
}

/**
 * Prüfsumme eines Ordners: SHA-256 über die sortierte Liste aller Unterordner und Dateien
 * (Name, Grösse, SHA-256 je Datei). Ergebnis: { sha256, size, files, dirs }.
 */
async function hashTree(root) {
  const st = await fsp.lstat(root);
  if (!st.isDirectory()) throw new Error('Kein Ordner');
  const items = [];
  await walk(root, '', items);
  const h = crypto.createHash('sha256');
  let size = 0;
  let files = 0;
  let dirs = 0;
  for (const it of items) {
    if (it.type === 'D') {
      dirs++;
      h.update(`D\t${JSON.stringify(it.rel)}\n`);
      continue;
    }
    const fst = await fsp.stat(it.full);
    const sum = await sha256File(it.full);
    size += fst.size;
    files++;
    h.update(`F\t${JSON.stringify(it.rel)}\t${fst.size}\t${sum}\n`);
  }
  return { sha256: h.digest('hex'), size, files, dirs };
}

/** Kopiert src nach dest (dest darf noch nicht existieren). Verknüpfungen und Sonderdateien → Fehler. */
async function copyTree(src, dest) {
  await fsp.mkdir(dest);
  const ents = await fsp.readdir(src, { withFileTypes: true });
  for (const e of ents) {
    const s = path.join(src, e.name);
    const d = path.join(dest, e.name);
    if (e.isSymbolicLink()) throw new Error(`Verknüpfung im Update nicht erlaubt («${e.name}»)`);
    if (e.isDirectory()) await copyTree(s, d);
    else if (e.isFile()) await fsp.copyFile(s, d, fs.constants.COPYFILE_EXCL);
    else throw new Error(`Unbekannter Dateityp im Update («${e.name}»)`);
  }
}

module.exports = { hashTree, copyTree };
