'use strict';
// Der Update-Helfer: ein zweiter Prozess der App ohne Fenster («<exe> --<app>-update-helfer=<auftrag.json>»).
//   portabel: die alte App startet sich selbst als Helfer (aus ihrem Entpack-Ordner %TEMP%\nsXXXX.tmp\app)
//   Ordner:   die alte App startet die NEUE Version aus ihrem entpackten Ordner in %TEMP% als Helfer – so läuft
//             nichts aus dem Programmordner, der ersetzt wird
// Der Helfer schreibt sofort eine Quittung, wartet, bis die alte App beendet ist, prüft und tauscht, notiert das
// Ergebnis in der Status-Datei und startet die App mit «--updated» neu.

const fs = require('./fs.cjs'); // in Electron: original-fs (ohne ASAR-Sonderbehandlung)
const os = require('node:os');
const path = require('node:path');
const { helperJobFromArgv, defaultHelperFlag, validateRelaunchArgs } = require('./job.cjs');
const { runPortableSwap, runFolderSwap } = require('./swap.cjs');
const { writeStatus } = require('./status.cjs');
const { launchDetached, rotateLog, assertAppId } = require('./util.cjs');

/** Der Helfer muss so viel früher starten, als die App auf ihn wartet – sonst hat sie schon aufgegeben. */
const LATE_MARGIN_MS = 3000;

/**
 * Prozess-Einstieg des Helfers. Gibt das Ergebnis zurück ({ ok, error? }) und wirft nie.
 * Schreibt zuerst die Quittung (marker), damit die alte App weiss, dass der Helfer läuft.
 */
async function runUpdateHelperProcess(jobFile, opts = {}) {
  const launch = opts.launch || launchDetached;
  const now = opts.now || Date.now;
  const pid = opts.pid || process.pid;
  let job = null;
  let logFile = opts.logFile || path.join(os.tmpdir(), 'sphere-update.log');
  const log = (m) => {
    try {
      fs.appendFileSync(logFile, `${new Date(now()).toISOString()} ${m}\n`);
    } catch {
      /* egal */
    }
  };
  let result = { ok: false, error: 'Helfer konnte den Auftrag nicht lesen' };
  let active = false; // erst nach der Quittung ist der Helfer für Status und Neustart zuständig
  let mode = 'portable';
  try {
    job = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
    if (typeof job?.log === 'string' && path.isAbsolute(job.log)) logFile = job.log;
    rotateLog(logFile);
    mode = job?.mode === 'ordner' ? 'ordner' : 'portable';
    if (Number.isFinite(job?.deadline) && now() > job.deadline - LATE_MARGIN_MS) {
      // Die App hat schon aufgegeben (und die alte Version evtl. neu gestartet) – nichts mehr anfassen
      result = { ok: false, error: 'Helfer zu spät gestartet', late: true };
      log(`Update ${job.from || '?'} → ${job.to || '?'} (${mode}): Helfer zu spät gestartet – nichts verändert`);
    } else {
      if (typeof job?.marker !== 'string' || !path.isAbsolute(job.marker)) throw new Error('Update-Auftrag: Quittung fehlt');
      fs.writeFileSync(job.marker, String(pid));
      active = true;
      log(`Update ${job.from || '?'} → ${job.to || '?'} (${mode}): Helfer läuft (PID ${pid})`);
      const swap = opts.swap || (mode === 'ordner' ? runFolderSwap : runPortableSwap);
      result = await swap(job, { log, mustFinishBy: opts.mustFinishBy || null, ...(opts.swapOptions || {}) });
      log(result.ok ? 'Update eingespielt' : `Update nicht eingespielt: ${result.error}`);
    }
  } catch (e) {
    result = { ok: false, error: e.message };
    log(`Fehler: ${e.message}`);
  }
  if (active && job?.status) {
    writeStatus(job.status, {
      from: job.from || null,
      to: job.to || null,
      mode,
      at: Number.isFinite(job.at) ? job.at : now(),
      state: result.ok ? 'done' : 'failed',
      error: result.ok ? null : result.error,
      cleanupDir: mode === 'portable' ? job.helperDir || null : null,
      stagingDir: mode === 'ordner' ? job.stagingDir || null : null,
      ...(Array.isArray(job.relaunchArgs) && job.relaunchArgs.length ? { relaunchArgs: job.relaunchArgs } : {}),
    });
  }
  try {
    if (active && job?.relaunch) {
      const exe = mode === 'ordner' ? path.join(String(job.target), String(job.exeName)) : String(job.target);
      if (path.isAbsolute(exe) && fs.existsSync(exe)) {
        let extra = [];
        try {
          extra = validateRelaunchArgs(job.relaunchArgs);
        } catch {
          extra = [];
        }
        await launch(exe, result.ok ? ['--updated', ...extra] : extra);
        log(result.ok ? 'App neu gestartet (neue Version)' : 'App neu gestartet (bisherige Version)');
      }
    }
  } catch (e) {
    log(`Neustart fehlgeschlagen: ${e.message}`);
  }
  try {
    fs.rmSync(jobFile, { force: true });
  } catch {
    /* egal */
  }
  return result;
}

/**
 * Für main.js, ganz am Anfang (vor der Einzelinstanz-Sperre): Ist dieser Prozess ein Update-Helfer, wird er hier
 * eingerichtet (eigener Temp-Datenordner, keine GPU, Notbremse) und beendet sich nach getaner Arbeit selbst.
 * Rückgabe true = Helfer-Modus: die App darf dann NICHTS weiter tun (kein Fenster, keine Sperre, keine Daten).
 */
function runHelperModeIfRequested(app, opts = {}) {
  const flag = opts.helperFlag || defaultHelperFlag(assertAppId(opts.appId));
  const jobFile = helperJobFromArgv(opts.argv || process.argv, flag);
  if (!jobFile) return false;
  const maxRuntimeMs = Number.isFinite(opts.maxRuntimeMs) ? opts.maxRuntimeMs : 10 * 60000;
  const run = opts.run || runUpdateHelperProcess;
  let tmp = null;
  try {
    tmp = fs.mkdtempSync(path.join(opts.tmpRoot || os.tmpdir(), `${opts.appId || 'sphere'}-update-helfer-`));
    app.setPath('userData', tmp);
    app.setPath('crashDumps', path.join(tmp, 'absturzberichte'));
  } catch {
    // Ohne eigenen Datenordner würde der Helfer den Ordner der laufenden App mitbenutzen – lieber nicht starten.
    // Die App merkt das (keine Quittung) und meldet es.
    app.exit(4);
    return true;
  }
  try {
    app.disableHardwareAcceleration(); // kein GPU-Prozess nötig
  } catch {
    /* egal */
  }
  const brake = setTimeout(() => app.exit(3), maxRuntimeMs); // Notbremse: der Helfer bleibt nie hängen
  if (brake && typeof brake.unref === 'function') brake.unref();
  const mustFinishBy = Date.now() + maxRuntimeMs;
  // Erst nach «ready» arbeiten: dann ist der Prozess fertig gestartet (portabel: bevor die alte EXE ihren
  // Entpack-Ordner aufräumt, aus dem auch der Helfer läuft).
  Promise.resolve()
    .then(() => app.whenReady())
    .then(() => run(jobFile, { mustFinishBy }))
    .catch(() => {})
    .finally(() => {
      try {
        fs.rmSync(tmp, { recursive: true, force: true });
      } catch {
        /* egal */
      }
      app.exit(0);
    });
  return true;
}

module.exports = { LATE_MARGIN_MS, runUpdateHelperProcess, runHelperModeIfRequested };
