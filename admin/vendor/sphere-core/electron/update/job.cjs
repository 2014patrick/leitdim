'use strict';
// Update-Auftrag für den Helfer (portabel und Ordner) – Format v1.
// Wichtig: Bei der Ordner-Version liest die NEUE Version den Auftrag, den die ALTE geschrieben hat.
// Das Format darf darum nur erweitert, nie verschärft werden (siehe Test «Auftrag aus Kern 1.0.0»).

const os = require('node:os');
const path = require('node:path');
const { assertAppId, sameDir, isInside } = require('./util.cjs');

/** Standard-Schalter des Helfers, z. B. «--zenit-update-helfer=». Pro App fest – nie ändern. */
function defaultHelperFlag(appId) {
  return `--${assertAppId(appId)}-update-helfer=`;
}

function checkFlag(flag) {
  if (typeof flag !== 'string' || !/^--[a-z0-9][a-z0-9-]{2,60}=$/.test(flag)) throw new Error('Helfer-Schalter ungültig');
  return flag;
}

/** Auftragsdatei aus der Befehlszeile («--<app>-update-helfer=C:\…\auftrag.json») oder null. */
function helperJobFromArgv(argv, flag) {
  checkFlag(flag);
  const a = (argv || []).find((x) => typeof x === 'string' && x.startsWith(flag));
  if (!a) return null;
  const file = a.slice(flag.length).replace(/^"(.*)"$/, '$1');
  return file && path.isAbsolute(file) ? file : null;
}

const SIMPLE_NAME = /^[^\\/:*?"<>|\u0000-\u001f]{1,255}$/;

function isSimpleName(n) {
  return typeof n === 'string' && SIMPLE_NAME.test(n) && n !== '.' && n !== '..' && !/[. ]$/.test(n);
}

/** Zusätzliche Schalter für den Neustart, z. B. ['--versteckt']. */
function validateRelaunchArgs(args) {
  if (args === undefined || args === null) return [];
  if (!Array.isArray(args) || args.length > 10) throw new Error('Neustart-Schalter ungültig');
  for (const a of args) {
    if (typeof a !== 'string' || !/^--[A-Za-z0-9][A-Za-z0-9-]*(=[^"\r\n\u0000]{0,200})?$/.test(a)) throw new Error('Neustart-Schalter ungültig');
  }
  return args.slice();
}

const abs = (v) => typeof v === 'string' && path.isAbsolute(v);

function checkCommon(job) {
  for (const k of ['log', 'marker']) if (!abs(job[k])) throw new Error(`Update-Auftrag: Pfad ungültig (${k})`);
  if (job.status !== undefined && job.status !== null && !abs(job.status)) throw new Error('Update-Auftrag: Pfad ungültig (status)');
  if (!/^[0-9a-f]{64}$/.test(job.sha256 || '') || !Number.isInteger(job.size) || job.size < 1) throw new Error('Update-Auftrag: Prüfsumme fehlt');
  if (!Array.isArray(job.waitPids) || job.waitPids.some((p) => !Number.isInteger(p))) throw new Error('Update-Auftrag: Prozesse ungültig');
  validateRelaunchArgs(job.relaunchArgs);
}

function validatePortable(job) {
  for (const k of ['target', 'newFile', 'backup']) {
    if (!abs(job[k])) throw new Error(`Update-Auftrag: Pfad ungültig (${k})`);
    if (!/\.exe$/i.test(job[k])) throw new Error(`Update-Auftrag: keine EXE (${k})`);
  }
  checkCommon(job);
  if (!sameDir(path.dirname(job.backup), path.dirname(job.target))) throw new Error('Update-Auftrag: Sicherung muss neben der EXE liegen');
  if (sameDir(job.newFile, job.target) || sameDir(job.backup, job.target)) throw new Error('Update-Auftrag: neue und alte EXE sind dieselbe Datei');
  return job;
}

function validateFolder(job) {
  for (const k of ['target', 'newDir', 'backup', 'work']) if (!abs(job[k])) throw new Error(`Update-Auftrag: Pfad ungültig (${k})`);
  checkCommon(job);
  if (!isSimpleName(job.exeName) || !/\.exe$/i.test(job.exeName)) throw new Error('Update-Auftrag: Programmdatei ungültig');
  if (!sameDir(path.dirname(job.backup), job.target) || !sameDir(path.dirname(job.work), job.target)) throw new Error('Update-Auftrag: Sicherung und Arbeitsordner müssen im Programmordner liegen');
  if (sameDir(job.backup, job.work)) throw new Error('Update-Auftrag: Sicherung und Arbeitsordner sind derselbe Ordner');
  if (!path.basename(job.backup).startsWith('.') || !path.basename(job.work).startsWith('.')) throw new Error('Update-Auftrag: Sicherung und Arbeitsordner müssen mit «.» beginnen');
  if (isInside(job.newDir, job.target) || isInside(job.target, job.newDir)) throw new Error('Update-Auftrag: neue Version darf nicht im Programmordner liegen');
  if (!Number.isInteger(job.files) || job.files < 1) throw new Error('Update-Auftrag: Dateizahl fehlt');
  const keep = job.keep === undefined || job.keep === null ? [] : job.keep;
  if (!Array.isArray(keep) || keep.length > 50 || !keep.every(isSimpleName)) throw new Error('Update-Auftrag: geschützte Namen ungültig');
  const reserved = [job.exeName, path.basename(job.backup), path.basename(job.work)].map((n) => n.toLowerCase());
  if (keep.some((k) => reserved.includes(k.toLowerCase()))) throw new Error('Update-Auftrag: geschützter Name kollidiert mit der App');
  return job;
}

/** Prüft einen Auftrag. Ohne «mode» ist es ein portabler Auftrag (wie in Zenit 1.4). */
function validateJob(job) {
  if (!job || typeof job !== 'object' || job.v !== 1) throw new Error('Update-Auftrag ungültig');
  const mode = job.mode === undefined ? 'portable' : job.mode;
  if (mode === 'portable') return validatePortable(job);
  if (mode === 'ordner') return validateFolder(job);
  throw new Error('Update-Auftrag: unbekannte Art');
}

/**
 * Läuft die App aus einem Entpack-Ordner, den die portable EXE bei JEDEM Start neu anlegt
 * (%TEMP%\nsXXXX.tmp\app)? Nur dann kollidiert der Helfer nie mit dem Neustart (electron-builder:
 * portable.unpackDirName: true). Ein fester Ordner (Standard: einer pro Build, oder ein Name) würde beim
 * Neustart derselben Version überschrieben, während der Helfer noch daraus läuft.
 */
function isNsisLaunchDir(dir) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return false;
  return path.basename(dir).toLowerCase() === 'app' && /^ns[A-Za-z0-9]+\.tmp$/i.test(path.basename(path.dirname(dir)));
}

/** Darf dieser Ordner (Entpack-Ordner des alten portablen Helfers) gelöscht werden? Nur <tmp>\nsXXXX.tmp\app. */
function isSafeCleanupDir(dir, tmpRoot = os.tmpdir()) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return false;
  const rel = path.relative(path.resolve(tmpRoot), path.resolve(dir));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
  const parts = rel.split(/[\\/]/);
  return parts.length === 2 && /^ns[A-Za-z0-9]+\.tmp$/i.test(parts[0]) && parts[1] === 'app';
}

module.exports = {
  defaultHelperFlag,
  helperJobFromArgv,
  isSimpleName,
  validateRelaunchArgs,
  validateJob,
  isNsisLaunchDir,
  isSafeCleanupDir,
};
