#!/usr/bin/env node
// Gemeinsamen Kern in eine App kopieren bzw. eine Kopie prüfen.
//
//   Kopieren (aus dem Kern-Repo):  node scripts/sync.mjs <app-repo> [--dest vendor/sphere-core] [--allow-dirty]
//   Prüfen (z. B. in der CI der App): node vendor/sphere-core/scripts/sync.mjs --check <app-repo> [--dest vendor/sphere-core]
//
// Kopiert werden electron/update/ (Code, Typen), ci/windows-update-test.ps1 und dieses Skript. Daneben entsteht
// SPHERE-CORE.json mit Version, Kern-Commit und SHA-256 je Datei (Zeilenenden vereinheitlicht, damit die Prüfung
// unter Windows und Linux gleich ausfällt). Die Kopie wird in der App nie von Hand geändert.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const MANIFEST = 'SPHERE-CORE.json';
export const DEFAULT_DEST = 'vendor/sphere-core';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = path.resolve(HERE, '..');
const HINT = 'Kopie des gemeinsamen Update-Kerns von Sphere Interactive. Nicht von Hand ändern: im Kern ändern, testen und neu kopieren. Prüfen: node <dest>/scripts/sync.mjs --check <app-repo>';

/** Liste der Kern-Dateien (relativ, mit «/»). */
export function coreFiles(source = SOURCE) {
  const list = [];
  for (const f of fs.readdirSync(path.join(source, 'electron', 'update')).sort()) {
    if (/^(package\.json|[a-z-]+\.cjs|index\.d\.c?ts)$/.test(f)) list.push(`electron/update/${f}`);
  }
  list.push('ci/windows-update-test.ps1', 'scripts/sync.mjs');
  return list;
}

/** SHA-256 mit vereinheitlichten Zeilenenden (CRLF → LF). */
export function hashText(buf) {
  const s = Buffer.from(buf).toString('latin1').replace(/\r\n/g, '\n');
  return crypto.createHash('sha256').update(Buffer.from(s, 'latin1')).digest('hex');
}

const inside = (child, parent) => {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

function defaultGit(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function checkDest(appRoot, dest) {
  if (typeof dest !== 'string' || !dest || path.isAbsolute(dest)) throw new Error('--dest muss ein Pfad innerhalb der App sein');
  const destDir = path.resolve(appRoot, dest);
  if (destDir === appRoot || !inside(destDir, appRoot)) throw new Error('--dest muss innerhalb der App liegen');
  return destDir;
}

/** Kopiert den Kern nach <app>/<dest> und schreibt SPHERE-CORE.json. */
export function syncCore({ app, dest = DEFAULT_DEST, allowDirty = false, source = SOURCE, git = defaultGit } = {}) {
  if (!app) throw new Error('App-Repo fehlt');
  const appRoot = path.resolve(app);
  if (!fs.existsSync(appRoot) || !fs.statSync(appRoot).isDirectory()) throw new Error(`App-Repo nicht gefunden: ${appRoot}`);
  if (inside(appRoot, source) || inside(source, appRoot)) throw new Error('Ziel darf nicht der Kern selbst sein');
  if (!fs.existsSync(path.join(source, '.git'))) throw new Error('Kopieren geht nur aus dem Kern-Repo (nicht aus einer Kopie in einer App)');
  const destDir = checkDest(appRoot, dest);
  const commit = git(['rev-parse', 'HEAD'], source).trim();
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('Kern-Commit nicht lesbar');
  const dirty = git(['status', '--porcelain', '--', 'electron', 'ci', 'scripts'], source).trim();
  if (dirty && !allowDirty) throw new Error('Der Kern hat nicht committete Änderungen – zuerst testen und committen (oder --allow-dirty)');
  if (fs.existsSync(destDir)) {
    if (!fs.existsSync(path.join(destDir, MANIFEST))) throw new Error(`${dest} existiert und ist keine Kern-Kopie – nichts überschrieben`);
    fs.rmSync(destDir, { recursive: true, force: true });
  }
  const files = {};
  for (const rel of coreFiles(source)) {
    const from = path.join(source, ...rel.split('/'));
    const to = path.join(destDir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    files[rel] = hashText(fs.readFileSync(to));
  }
  const version = JSON.parse(fs.readFileSync(path.join(source, 'electron', 'update', 'package.json'), 'utf8')).version;
  const manifest = { format: 1, hinweis: HINT.replace('<dest>', dest), version, commit: dirty ? `${commit}+lokal` : commit, files };
  fs.writeFileSync(path.join(destDir, MANIFEST), JSON.stringify(manifest, null, 2) + '\n');
  return { destDir, manifest };
}

function listFiles(dir, rel = '') {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...listFiles(dir, r));
    else out.push(r);
  }
  return out;
}

/** Prüft, dass <app>/<dest> genau der Kopie aus SPHERE-CORE.json entspricht. */
export function checkCopy({ app, dest = DEFAULT_DEST } = {}) {
  const appRoot = path.resolve(app || '.');
  const destDir = checkDest(appRoot, dest);
  const problems = [];
  let m;
  try {
    m = JSON.parse(fs.readFileSync(path.join(destDir, MANIFEST), 'utf8'));
  } catch {
    return { ok: false, problems: [`${dest}/${MANIFEST} fehlt oder ist unlesbar`] };
  }
  if (!m || m.format !== 1 || !m.files || typeof m.files !== 'object') return { ok: false, problems: [`${MANIFEST}: unbekanntes Format`] };
  for (const [rel, sum] of Object.entries(m.files)) {
    if (rel.split('/').some((p) => !p || p === '..' || p === '.')) {
      problems.push(`${rel}: Pfad ungültig`);
      continue;
    }
    const f = path.join(destDir, ...rel.split('/'));
    if (!fs.existsSync(f)) problems.push(`${rel}: fehlt`);
    else if (hashText(fs.readFileSync(f)) !== sum) problems.push(`${rel}: von Hand geändert`);
  }
  for (const rel of listFiles(destDir)) {
    if (rel !== MANIFEST && !(rel in m.files)) problems.push(`${rel}: gehört nicht zur Kopie`);
  }
  return { ok: problems.length === 0, problems, version: m.version, commit: m.commit };
}

function parseArgs(argv) {
  const o = { check: false, allowDirty: false, dest: DEFAULT_DEST, app: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--check') o.check = true;
    else if (a === '--allow-dirty') o.allowDirty = true;
    else if (a === '--dest') o.dest = argv[++i];
    else if (a.startsWith('--dest=')) o.dest = a.slice(7);
    else if (a.startsWith('--')) throw new Error(`Unbekannte Option ${a}`);
    else if (!o.app) o.app = a;
    else throw new Error(`Zu viele Angaben: ${a}`);
  }
  return o;
}

function main() {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
    if (o.check) {
      const r = checkCopy({ app: o.app || '.', dest: o.dest });
      if (!r.ok) {
        console.error(`Kern-Kopie ${o.dest} ist NICHT in Ordnung:`);
        for (const p of r.problems) console.error(`  - ${p}`);
        process.exit(1);
      }
      console.log(`Kern-Kopie ${o.dest} in Ordnung (Version ${r.version}, Kern ${String(r.commit).slice(0, 12)})`);
      return;
    }
    if (!o.app) throw new Error('Aufruf: node scripts/sync.mjs <app-repo> [--dest vendor/sphere-core] [--allow-dirty]');
    const { destDir, manifest } = syncCore({ app: o.app, dest: o.dest, allowDirty: o.allowDirty });
    console.log(`Kern ${manifest.version} (${manifest.commit.slice(0, 12)}) nach ${destDir} kopiert: ${Object.keys(manifest.files).length} Dateien`);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
