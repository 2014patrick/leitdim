'use strict';
// Kleine Hilfen für den Update-Kern – ohne Electron, unter Linux testbar.

const crypto = require('node:crypto');
const fs = require('./fs.cjs'); // in Electron: original-fs (ohne ASAR-Sonderbehandlung)
const fsp = fs.promises;
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** App-Kennung für Dateinamen und den Helfer-Schalter, z. B. «zenit» oder «support-desk». */
function assertAppId(appId) {
  if (typeof appId !== 'string' || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(appId)) {
    throw new Error('appId ungültig (nur a–z, 0–9 und «-», höchstens 40 Zeichen)');
  }
  return appId;
}

/** Version im Format 1.2.3 (ohne Vorabversion). */
function isValidVersion(v) {
  return typeof v === 'string' && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(v);
}

/** Vergleicht Versionen wie 1.2.3. Ergebnis <0, 0 oder >0. */
function compareVersions(a, b) {
  const pa = String(a).split('.').map((n) => parseInt(n, 10));
  const pb = String(b).split('.').map((n) => parseInt(n, 10));
  for (let i = 0; i < 3; i++) {
    const x = Number.isFinite(pa[i]) ? pa[i] : 0;
    const y = Number.isFinite(pb[i]) ? pb[i] : 0;
    if (x !== y) return x - y;
  }
  return 0;
}

async function retry(fn, tries, delayMs) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      if (i < tries - 1) await sleep(delayMs);
    }
  }
  throw last;
}

/** Läuft der Prozess noch? (EPERM = läuft, gehört aber jemand anderem) */
function isRunning(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

/** Wartet, bis ein Prozess beendet ist. true = beendet, false = Zeitlimit erreicht. */
async function waitForExit(pid, timeoutMs = 120000, isAlive = isRunning, stepMs = 250) {
  const end = Date.now() + timeoutMs;
  while (isAlive(pid)) {
    if (Date.now() > end) return false;
    await sleep(stepMs);
  }
  return true;
}

/** Wartet, bis eine Datei existiert (Quittung des Helfers). */
async function waitForFile(file, timeoutMs, stepMs = 100) {
  const end = Date.now() + timeoutMs;
  while (Date.now() <= end) {
    if (fs.existsSync(file)) return true;
    await sleep(stepMs);
  }
  return fs.existsSync(file);
}

async function sha256File(file) {
  const h = crypto.createHash('sha256');
  await new Promise((resolve, reject) => {
    fs.createReadStream(file)
      .on('data', (c) => h.update(c))
      .on('end', resolve)
      .on('error', reject);
  });
  return h.digest('hex');
}

// Konsolenprogramme nie losgelöst starten: Mit DETACHED_PROCESS bekommen sie unter Windows keine Konsole und
// beenden sich sofort, ohne etwas zu tun (nodejs/node#51018). Losgelöst starten wir nur Fensterprogramme
// (die App selbst, ihr Setup, die portable EXE).
const CONSOLE_PROGRAMS = /^(powershell|pwsh|cmd|conhost|cscript|wscript|mshta|rundll32|reg|schtasks|attrib|robocopy|xcopy|tar|taskkill|msiexec)(\.exe)?$/i;

/** Startet ein Fensterprogramm losgelöst (überlebt den eigenen Prozess). Ergebnis: PID. */
function launchDetached(file, args = [], opts = {}) {
  return new Promise((resolve, reject) => {
    if (typeof file !== 'string' || !path.isAbsolute(file)) {
      reject(new Error('Programmpfad ungültig'));
      return;
    }
    if (CONSOLE_PROGRAMS.test(path.basename(file))) {
      reject(new Error(`${path.basename(file)} darf nicht losgelöst gestartet werden`));
      return;
    }
    let child;
    try {
      child = spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: false, cwd: path.dirname(file), ...opts });
    } catch (e) {
      reject(e);
      return;
    }
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve(child.pid);
    });
  });
}

/** Versteckt eine Datei oder einen Ordner (Windows: attrib +h, nicht losgelöst, mit Zeitlimit). */
function hideFile(file, { platform = process.platform, run = spawnSync } = {}) {
  if (platform !== 'win32') return false;
  try {
    const sys = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
    const r = run(path.join(sys, 'System32', 'attrib.exe'), ['+h', file], { windowsHide: true, stdio: 'ignore', timeout: 10000 });
    return !!r && r.status === 0;
  } catch {
    return false;
  }
}

/** Entfernt die Windows-Markierung «aus dem Internet» (Zone.Identifier) – nie eine SmartScreen-Rückfrage. */
async function removeZoneIdentifier(file, { platform = process.platform } = {}) {
  if (platform !== 'win32' || !file) return false;
  try {
    await fsp.unlink(file + ':Zone.Identifier');
    return true;
  } catch {
    return false; // keine Markierung (ENOENT) oder nicht möglich – nicht kritisch
  }
}

const norm = (p) => path.resolve(p).toLowerCase();

/** Gleicher Ordner? (unter Windows ohne Gross/Klein) */
function sameDir(a, b) {
  return norm(a) === norm(b);
}

/** Liegt child innerhalb von parent (oder ist es parent)? */
function isInside(child, parent) {
  const rel = path.relative(norm(parent), norm(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** JSON atomar schreiben (erst .tmp, dann umbenennen). */
function writeJsonAtomic(file, data, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), mode ? { mode } : undefined);
  fs.renameSync(tmp, file);
}

/** Protokoll klein halten: über maxBytes wird es zu «.alt» (ersetzt die vorherige). */
function rotateLog(file, maxBytes = 512 * 1024) {
  try {
    if (fs.statSync(file).size > maxBytes) fs.renameSync(file, file + '.alt');
  } catch {
    /* kein Protokoll oder nicht möglich – egal */
  }
}

module.exports = {
  sleep,
  assertAppId,
  isValidVersion,
  compareVersions,
  retry,
  isRunning,
  waitForExit,
  waitForFile,
  sha256File,
  CONSOLE_PROGRAMS,
  launchDetached,
  hideFile,
  removeZoneIdentifier,
  sameDir,
  isInside,
  writeJsonAtomic,
  rotateLog,
};
