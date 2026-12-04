'use strict';
// Der eigentliche Tausch – läuft im Helfer, nachdem die alte App beendet ist.
//   portabel: eine EXE ersetzen (alte bleibt versteckt als Sicherung daneben)
//   Ordner:   die Einträge der neuen Version ersetzen; alles andere im Ordner (Daten, fremde Dateien) bleibt
// Grundsatz: Nichts wird verändert, bevor die neue Version am Zielort nochmals geprüft ist. Klappt ein Schritt
// nicht, kommt der alte Zustand zurück. Jeder Fehler wird als { ok: false, error } gemeldet, nie geworfen.

const fs = require('./fs.cjs'); // in Electron: original-fs (ohne ASAR-Sonderbehandlung)
const fsp = fs.promises;
const path = require('node:path');
const { validateJob } = require('./job.cjs');
const { hashTree: defaultHashTree, copyTree: defaultCopyTree } = require('./tree.cjs');
const { sleep, retry, isRunning, waitForExit, sha256File, hideFile, removeZoneIdentifier, sameDir } = require('./util.cjs');

const codeOf = (e) => (e && (e.code || e.message)) || 'unbekannt';
const MIN_REST_MS = 60000; // so viel Zeit muss vor dem kritischen Schritt noch bleiben (Notbremse des Helfers)

function defaults(opts) {
  return {
    log: () => {},
    isAlive: isRunning,
    hide: (f) => hideFile(f),
    unblock: (f) => removeZoneIdentifier(f),
    rename: fsp.rename,
    waitMs: 120000,
    retryDelayMs: 500,
    settleMs: 800,
    now: Date.now,
    mustFinishBy: null,
    ...opts,
  };
}

async function waitForPids(job, o) {
  for (const pid of job.waitPids) {
    if (!pid) continue;
    const ended = await waitForExit(pid, o.waitMs, o.isAlive);
    o.log(ended ? `Prozess ${pid} ist beendet` : `Prozess ${pid} läuft nach ${Math.round(o.waitMs / 1000)} s noch – versuche es trotzdem`);
  }
  await sleep(o.settleMs);
}

const tooLate = (o) => !!o.mustFinishBy && o.now() > o.mustFinishBy - MIN_REST_MS;

async function verifyFile(file, size, sha256) {
  let st;
  try {
    st = await fsp.stat(file);
  } catch {
    return 'Die heruntergeladene neue Version fehlt';
  }
  if (st.size !== size) return 'Die neue Version hat die falsche Grösse';
  if ((await sha256File(file)) !== sha256) return 'Die Prüfsumme der neuen Version stimmt nicht';
  return null;
}

/** Portabel: tauscht die EXE (job.target) gegen job.newFile. */
async function runPortableSwap(job, opts = {}) {
  const o = defaults(opts);
  try {
    validateJob(job);
  } catch (e) {
    return { ok: false, error: e.message };
  }
  await waitForPids(job, o);

  const bad = await verifyFile(job.newFile, job.size, job.sha256);
  if (bad) return { ok: false, error: bad };
  o.log('Neue Version geprüft (Grösse + SHA-256)');

  // Liegt die neue EXE woanders (z. B. %TEMP% auf einem anderen Laufwerk), zuerst neben die alte kopieren und dort
  // nochmals prüfen – der Tausch selbst ist dann ein reines Umbenennen im selben Ordner.
  let source = job.newFile;
  const base = path.basename(job.target, path.extname(job.target));
  const near = path.join(path.dirname(job.target), `.${base}.neue-version.exe`);
  if (!sameDir(path.dirname(job.newFile), path.dirname(job.target))) {
    try {
      await fsp.rm(near, { force: true });
      await fsp.copyFile(job.newFile, near);
    } catch (e) {
      await fsp.rm(near, { force: true }).catch(() => {});
      return { ok: false, error: `Die neue Version liess sich nicht in den Programmordner kopieren (${codeOf(e)})` };
    }
    const badNear = await verifyFile(near, job.size, job.sha256);
    if (badNear) {
      await fsp.rm(near, { force: true }).catch(() => {});
      return { ok: false, error: badNear };
    }
    source = near;
  }

  if (tooLate(o)) {
    if (source === near) await fsp.rm(near, { force: true }).catch(() => {});
    return { ok: false, error: 'Zu wenig Zeit für einen sicheren Tausch – Update abgebrochen' };
  }

  try {
    await retry(async () => {
      await fsp.rm(job.backup, { force: true });
      await o.rename(job.target, job.backup);
    }, 60, o.retryDelayMs);
  } catch (e) {
    if (source === near) await fsp.rm(near, { force: true }).catch(() => {});
    return { ok: false, error: `Die alte EXE ist noch gesperrt (${codeOf(e)})` };
  }
  o.log('Alte Version als Sicherung beiseitegelegt');
  try {
    await retry(() => o.rename(source, job.target), 20, o.retryDelayMs);
  } catch (e) {
    o.log(`Neue Version konnte nicht an ihren Platz (${codeOf(e)}) – alte Version kommt zurück`);
    try {
      await retry(() => o.rename(job.backup, job.target), 40, o.retryDelayMs);
      o.log('Alte Version wiederhergestellt');
    } catch (e2) {
      o.log(`Wiederherstellen fehlgeschlagen (${codeOf(e2)}) – die alte Version liegt als ${job.backup}`);
    }
    if (source === near) await fsp.rm(near, { force: true }).catch(() => {});
    return { ok: false, error: `Die neue Version konnte nicht an ihren Platz (${codeOf(e)})` };
  }
  if (source !== job.newFile) await fsp.rm(job.newFile, { force: true }).catch(() => {});
  await o.unblock(job.target);
  if (job.keepBackup === false) await fsp.rm(job.backup, { force: true }).catch(() => {});
  else o.hide(job.backup);
  o.log('Neue Version ist an ihrem Platz');
  return { ok: true };
}

async function rmDirRetry(dir, o) {
  await retry(async () => {
    await fsp.rm(dir, { recursive: true, force: true });
    if (fs.existsSync(dir)) throw Object.assign(new Error('Ordner noch da'), { code: 'EBUSY' });
  }, 10, o.retryDelayMs);
}

async function freeBytes(dir, statfs) {
  if (!statfs) return null;
  try {
    const s = await statfs(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
}

/**
 * Ordner-Version: ersetzt im Programmordner job.target genau die Einträge der neuen Version (job.newDir).
 * 1. neue Version in den Arbeitsordner im Programmordner kopieren (gleiches Laufwerk) und dort prüfen
 * 2. alte Einträge in die Sicherung verschieben (Programmdatei zuerst – ist sie gesperrt, passiert nichts)
 * 3. neue Einträge an ihren Platz verschieben (Programmdatei zuletzt)
 * Bei einem Fehler in 2. oder 3. wird alles zurückverschoben. Daten (job.keep) und fremde Dateien bleiben.
 */
async function runFolderSwap(job, opts = {}) {
  const o = defaults({ copyTree: defaultCopyTree, hashTree: defaultHashTree, statfs: fsp.statfs, ...opts });
  try {
    validateJob(job);
    if (job.mode !== 'ordner') throw new Error('Update-Auftrag: keine Ordner-Version');
  } catch (e) {
    return { ok: false, error: e.message };
  }
  await waitForPids(job, o);

  const exeKey = job.exeName.toLowerCase();
  const backupName = path.basename(job.backup);
  const workName = path.basename(job.work);
  const isProtected = new Set([...(job.keep || []), backupName, workName].map((n) => n.toLowerCase()));

  let tst;
  try {
    tst = await fsp.stat(job.target);
  } catch {
    tst = null;
  }
  if (!tst || !tst.isDirectory()) return { ok: false, error: 'Der Programmordner fehlt' };
  if (!fs.existsSync(path.join(job.target, job.exeName))) return { ok: false, error: `${job.exeName} fehlt im Programmordner` };

  // 1. Neue Version neben die alte kopieren und dort prüfen
  const dropWork = () => fsp.rm(job.work, { recursive: true, force: true }).catch(() => {});
  try {
    await rmDirRetry(job.work, o); // Rest eines abgebrochenen Versuchs
  } catch (e) {
    return { ok: false, error: `Ein alter Arbeitsordner lässt sich nicht entfernen (${codeOf(e)})` };
  }
  const free = await freeBytes(job.target, o.statfs);
  if (free !== null && free < job.size + 50 * 1024 * 1024) {
    return { ok: false, error: `Zu wenig Speicherplatz im Programmordner (${Math.round(free / 1048576)} MB frei, ${Math.round(job.size / 1048576) + 50} MB nötig)` };
  }
  try {
    await o.copyTree(job.newDir, job.work);
  } catch (e) {
    await dropWork();
    return { ok: false, error: `Die neue Version liess sich nicht in den Programmordner kopieren (${codeOf(e)})` };
  }
  let h;
  try {
    h = await o.hashTree(job.work);
  } catch (e) {
    await dropWork();
    return { ok: false, error: `Die neue Version liess sich nicht prüfen (${codeOf(e)})` };
  }
  if (h.sha256 !== job.sha256 || h.size !== job.size || h.files !== job.files) {
    await dropWork();
    return { ok: false, error: 'Die Prüfsumme der neuen Version stimmt nicht' };
  }
  o.log(`Neue Version geprüft (${h.files} Dateien, SHA-256)`);

  const entries = (await fsp.readdir(job.work)).sort();
  if (!entries.some((e) => e.toLowerCase() === exeKey)) {
    await dropWork();
    return { ok: false, error: `${job.exeName} fehlt in der neuen Version` };
  }
  const clash = entries.find((e) => isProtected.has(e.toLowerCase()));
  if (clash) {
    await dropWork();
    return { ok: false, error: `Die neue Version enthält einen geschützten Namen («${clash}») – Update abgebrochen` };
  }
  const exeFirst = [...entries.filter((e) => e.toLowerCase() === exeKey), ...entries.filter((e) => e.toLowerCase() !== exeKey)];
  const exeLast = [...exeFirst.slice(1), exeFirst[0]];

  // Alte Sicherung durch eine leere ersetzen
  try {
    await rmDirRetry(job.backup, o);
    await fsp.mkdir(job.backup);
  } catch (e) {
    await dropWork();
    return { ok: false, error: `Die alte Sicherung lässt sich nicht ersetzen (${codeOf(e)})` };
  }
  if (tooLate(o)) {
    await dropWork();
    return { ok: false, error: 'Zu wenig Zeit für einen sicheren Tausch – Update abgebrochen' };
  }

  const moved = [];
  const placed = [];
  const putBackOld = async () => {
    let ok = true;
    for (const name of moved.slice().reverse()) {
      try {
        await retry(() => o.rename(path.join(job.backup, name), path.join(job.target, name)), 40, o.retryDelayMs);
      } catch (e) {
        ok = false;
        o.log(`Wiederherstellen von «${name}» fehlgeschlagen (${codeOf(e)}) – liegt in ${job.backup}`);
      }
    }
    return ok;
  };
  const takeBackNew = async () => {
    for (const name of placed.slice().reverse()) {
      try {
        await retry(() => o.rename(path.join(job.target, name), path.join(job.work, name)), 40, o.retryDelayMs);
      } catch (e) {
        o.log(`Zurücknehmen von «${name}» fehlgeschlagen (${codeOf(e)})`);
      }
    }
  };

  // 2. Alte Einträge beiseitelegen
  for (const name of exeFirst) {
    const from = path.join(job.target, name);
    if (!fs.existsSync(from)) continue;
    try {
      await retry(() => o.rename(from, path.join(job.backup, name)), name.toLowerCase() === exeKey ? 60 : 20, o.retryDelayMs);
      moved.push(name);
    } catch (e) {
      o.log(`«${name}» ist gesperrt (${codeOf(e)}) – alte Version kommt zurück`);
      const back = await putBackOld();
      if (back) o.log('Alte Version wiederhergestellt');
      await dropWork();
      return { ok: false, error: `Die alte Version ist noch gesperrt (${codeOf(e)}: ${name})` };
    }
  }
  o.log('Alte Version als Sicherung beiseitegelegt');

  // 3. Neue Einträge an ihren Platz
  for (const name of exeLast) {
    try {
      await retry(() => o.rename(path.join(job.work, name), path.join(job.target, name)), 20, o.retryDelayMs);
      placed.push(name);
    } catch (e) {
      o.log(`«${name}» konnte nicht an seinen Platz (${codeOf(e)}) – alte Version kommt zurück`);
      await takeBackNew();
      const back = await putBackOld();
      if (back) o.log('Alte Version wiederhergestellt');
      await dropWork();
      return { ok: false, error: `Die neue Version konnte nicht an ihren Platz (${codeOf(e)}: ${name})` };
    }
  }
  await dropWork();
  await o.unblock(path.join(job.target, job.exeName));
  if (job.keepBackup === false) await fsp.rm(job.backup, { recursive: true, force: true }).catch(() => {});
  else o.hide(job.backup);
  o.log('Neue Version ist an ihrem Platz');
  return { ok: true };
}

module.exports = { runPortableSwap, runFolderSwap };
