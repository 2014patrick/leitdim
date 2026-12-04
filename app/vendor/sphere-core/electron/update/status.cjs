'use strict';
// Status-Datei im Datenordner der App: Ob ein Update geklappt hat, steht nach dem Neustart darin und wird einmal
// gemeldet (auch wenn etwas schiefging – dann mit dem Weg zum Installer von Hand).
// Format (v1, auch von Zenit 1.4 so geschrieben – nur erweitern, nie ändern):
//   { v: 1, from, to, mode, at, state: 'started'|'done'|'failed', error?, cleanupDir?, stagingDir?, relaunchArgs? }

const fs = require('./fs.cjs'); // in Electron: original-fs (ohne ASAR-Sonderbehandlung)
const path = require('node:path');
const { compareVersions } = require('./util.cjs');

const STATUS_FILE = 'update-status.json';
const MAX_AGE_MS = 14 * 86400000;

function readStatus(file) {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    return s && typeof s === 'object' && s.v === 1 ? s : null;
  } catch {
    return null;
  }
}

function writeStatus(file, status) {
  if (!file) return false;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify({ v: 1, ...status }, null, 2));
    fs.renameSync(file + '.tmp', file);
    return true;
  } catch {
    return false; // nicht kritisch: dann gibt es nur keine Meldung beim nächsten Start
  }
}

/**
 * Wertet beim Start aus, ob das letzte Update geklappt hat. null = nichts anzuzeigen.
 * Einträge älter als 14 Tage (oder aus der Zukunft) werden still verworfen.
 */
function evaluateStatus(status, currentVersion, now = Date.now(), compare = compareVersions) {
  if (!status || typeof status.to !== 'string' || !Number.isFinite(status.at)) return null;
  if (now - status.at > MAX_AGE_MS || status.at > now + 3600000) return null;
  const reached = compare(currentVersion, status.to) >= 0;
  const res = reached
    ? { ok: true, version: status.to, from: status.from || null }
    : { ok: false, version: status.to, from: status.from || null, error: status.error || null, mode: status.mode || null };
  if (Array.isArray(status.relaunchArgs) && status.relaunchArgs.length && status.relaunchArgs.every((a) => typeof a === 'string')) {
    res.relaunchArgs = status.relaunchArgs.slice(0, 10);
  }
  return res;
}

module.exports = { STATUS_FILE, readStatus, writeStatus, evaluateStatus };
