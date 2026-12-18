'use strict';
// Einspielen von Updates für die Electron-Apps unter Windows – ohne PowerShell, ohne cmd, ohne conhost.
//
// Warum: Node startet «detached» Kindprozesse unter Windows mit DETACHED_PROCESS. Konsolenprogramme wie
// powershell.exe bekommen dann keine Konsole und beenden sich sofort, ohne ihr Skript auszuführen
// (nodejs/node#51018): Das Update wird geladen, aber nie eingespielt. Fensterprogramme (Setup, die App selbst)
// sind davon nicht betroffen – nur sie werden losgelöst gestartet.
//
//   installer: das geprüfte NSIS-Setup wird direkt mit «--updated /S [--force-run]» gestartet. Es beendet die App,
//              ersetzt die Programmdateien, behält die Daten und startet die App mit «--updated» neu.
//   portable:  die App startet sich selbst ein zweites Mal als Helfer (siehe helper.cjs) und wartet auf dessen
//              Quittung. Der Helfer wartet auf App und Portable-Hülle, tauscht die EXE, startet neu.
//   ordner:    die geladene ZIP wird vorab in %TEMP% entpackt und geprüft. Beim Beenden startet die App die NEUE
//              Version von dort als Helfer; er ersetzt im Programmordner die Einträge der neuen Version.
//
// Das Ergebnis steht in der Status-Datei und wird beim nächsten Start einmal gemeldet (evaluateLastUpdate).
// Herunterladen, Manifest, Signatur und Texte bleiben Sache der App.

const crypto = require('node:crypto');
const fs = require('./fs.cjs'); // in Electron: original-fs (ohne ASAR-Sonderbehandlung)
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');
const {
  assertAppId,
  isValidVersion,
  compareVersions,
  waitForFile,
  sha256File,
  launchDetached,
  sameDir,
  writeJsonAtomic,
} = require('./util.cjs');
const { readStatus, writeStatus, evaluateStatus, installRunning, exeLocked } = require('./status.cjs');
const { defaultHelperFlag, validateRelaunchArgs, validateJob, isNsisLaunchDir, isSafeCleanupDir, isSimpleName } = require('./job.cjs');
const { extractZip } = require('./zip.cjs');
const { hashTree } = require('./tree.cjs');

const MODES = ['installer', 'portable', 'ordner'];
const STAGING_NAME = /^\d{1,4}\.\d{1,4}\.\d{1,4}-[0-9a-f]{8}$/;

/** 'installed' (so heisst es in Zenit) ist gleichbedeutend mit 'installer'. */
function normalizeMode(m) {
  if (m === 'installed') return 'installer';
  return MODES.includes(m) ? m : null;
}

/** Liegt dir direkt in einem Temp-Ordner (%TEMP%\<Name>)? So sieht der feste Entpack-Ordner der portablen Hülle aus. */
function inTempRoot(dir, env, tempDir) {
  const roots = [tempDir, env && env.TEMP, env && env.TMP].filter((r) => typeof r === 'string' && path.isAbsolute(r));
  return roots.some((r) => sameDir(path.dirname(dir), r));
}

/**
 * Welche Variante läuft? portable (aus der eigenen portablen Hülle), installer (Deinstaller neben der EXE),
 * ordner (entpackte Ordner-Version, nur wenn die App sie anbietet) – sonst keine automatischen Updates.
 *
 * «portabel» nur, wenn DIESE Instanz aus dem Entpack-Ordner läuft, den ihre portable Hülle bei jedem Start anlegt
 * (%TEMP%\nsXXXX.tmp\app\, electron-builder portable.unpackDirName: true) UND die Hülle PORTABLE_EXECUTABLE_FILE
 * gesetzt hat. Sonst ist die Variable geerbt: Eine portable App hat diese App gestartet – direkt, über ein Setup oder
 * über den Browser. Ihr Pfad gehört zur ANDEREN App; ein Update würde deren EXE ersetzen. Dann zählt die eigene
 * Installation (Deinstaller bzw. Ordner-Version), und das Ergebnis trägt «inherited: true».
 * Eine portable Hülle ohne eigene Angabe oder mit festem Entpack-Ordner (%TEMP%\<Name>, unpackDirName fehlt) bekommt
 * keine automatischen Updates (kind 'portable', mode null) – ein Ordner in %TEMP% ist nie eine «Ordner-Version».
 */
function detectMode({ isPackaged, execPath = process.execPath, env = process.env, uninstaller = null, ordner = false, exists = fs.existsSync, tempDir = os.tmpdir(), windowsStore = process.windowsStore } = {}) {
  const exeName = path.basename(execPath);
  if (!isPackaged) return { mode: null, kind: 'dev', target: null, exeName, dir: null };
  const dir = path.dirname(execPath);
  // Microsoft Store (MSIX): Updates kommen nur über den Store – kein eigener Update-Weg (mode null), das Paket ist
  // schreibgeschützt. Vor allem anderen: eine geerbte PORTABLE_EXECUTABLE_FILE ändert daran nichts.
  if (windowsStore === true) return { mode: null, kind: 'store', target: null, exeName, dir };
  const raw = env ? env.PORTABLE_EXECUTABLE_FILE : undefined;
  const portable = typeof raw === 'string' && path.isAbsolute(raw) && /\.exe$/i.test(raw) ? raw : null;
  const launchDir = isNsisLaunchDir(dir);
  if (portable && launchDir) return { mode: 'portable', kind: 'portable', target: portable, exeName: path.basename(portable), dir: path.dirname(portable) };
  const extra = portable ? { inherited: true } : {};
  if (uninstaller && exists(path.join(dir, uninstaller))) return { mode: 'installer', kind: 'installed', target: execPath, exeName, dir, ...extra };
  if (launchDir || (portable && inTempRoot(dir, env, tempDir))) return { mode: null, kind: 'portable', target: null, exeName, dir, ...extra };
  if (ordner) return { mode: 'ordner', kind: 'ordner', target: dir, exeName, dir, ...extra };
  return { mode: null, kind: 'unpacked', target: null, exeName, dir, ...extra };
}

async function canWrite(dir) {
  const probe = path.join(dir, `.schreibtest-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
  try {
    await fsp.writeFile(probe, 'ok', { flag: 'wx' });
    await fsp.rm(probe, { force: true });
    return true;
  } catch {
    return false;
  }
}

async function findAppRoot(dir, exeName) {
  const lower = exeName.toLowerCase();
  const names = await fsp.readdir(dir);
  if (names.some((n) => n.toLowerCase() === lower)) return dir;
  if (names.length === 1) {
    const sub = path.join(dir, names[0]);
    const st = await fsp.lstat(sub);
    if (st.isDirectory() && (await fsp.readdir(sub)).some((n) => n.toLowerCase() === lower)) return sub;
  }
  throw new Error(`Das Update-Archiv enthält kein ${exeName}`);
}

function checkRule(rule) {
  if (!rule || typeof rule !== 'object' || typeof rule.dir !== 'string' || !path.isAbsolute(rule.dir)) throw new Error('Aufräum-Regel: Ordner ungültig');
  if (!(rule.match instanceof RegExp)) throw new Error('Aufräum-Regel: Muster fehlt');
  const re = new RegExp(rule.match.source, rule.match.flags.replace(/[gy]/g, ''));
  const hasVersion = /\(\?<version>/.test(re.source);
  if (!hasVersion && !(rule.minAgeMs > 0)) throw new Error('Aufräum-Regel: ohne Version im Muster ist ein Mindestalter (minAgeMs) Pflicht');
  return { dir: rule.dir, re, minAgeMs: rule.minAgeMs > 0 ? rule.minAgeMs : 0 };
}

/**
 * Kern für eine App. Pflicht: appId, currentVersion. Für Updates zusätzlich mode + target (siehe detectMode).
 * Alles Äussere ist einstellbar (launch, platform, now, tempDir …), damit es unter Linux testbar ist.
 */
function createUpdateCore(cfg = {}) {
  const appId = assertAppId(cfg.appId);
  if (!isValidVersion(cfg.currentVersion)) throw new Error('currentVersion ungültig');
  const currentVersion = cfg.currentVersion;
  const mode = cfg.mode === null || cfg.mode === undefined ? null : normalizeMode(cfg.mode);
  if ((cfg.mode !== null && cfg.mode !== undefined) && !mode) throw new Error('mode ungültig (installer, portable oder ordner)');
  const modeLabel = mode ? String(cfg.mode) : null; // so steht es in der Status-Datei (Zenit: 'installed')
  const execPath = cfg.execPath || process.execPath;
  const target = mode && typeof cfg.target === 'string' && path.isAbsolute(cfg.target) ? cfg.target : null;
  const exeName = cfg.exeName || (mode === 'ordner' ? path.basename(execPath) : target ? path.basename(target) : null);
  if (mode === 'ordner' && (!isSimpleName(exeName) || !/\.exe$/i.test(exeName))) throw new Error('exeName ungültig');
  const keep = Array.isArray(cfg.keep) ? cfg.keep.slice() : [];
  if (keep.length > 50 || !keep.every(isSimpleName)) throw new Error('keep ungültig (nur einfache Namen)');
  const platform = cfg.platform || process.platform;
  const tempDir = cfg.tempDir || os.tmpdir();
  const statusFile = cfg.statusFile || null;
  const logFile = cfg.logFile || path.join(tempDir, `${appId}-update.log`);
  const helperFlag = cfg.helperFlag || defaultHelperFlag(appId);
  const stagingRoot = cfg.stagingRoot || path.join(tempDir, `${appId}-update-staging`);
  const pid = Number.isInteger(cfg.pid) ? cfg.pid : process.pid;
  const ppid = Number.isInteger(cfg.ppid) ? cfg.ppid : process.ppid;
  const launch = cfg.launch || launchDetached;
  // Läuft die Setup-Datei noch? (Windows: gesperrt). Unter Linux/Tests einstellbar.
  const isLocked = cfg.isLocked || ((file) => platform === 'win32' && exeLocked(file));
  const log = cfg.log || console;
  const now = cfg.now || Date.now;
  const keepBackup = cfg.keepBackup !== false;
  const schedule =
    cfg.schedule ||
    ((fn, ms) => {
      const t = setTimeout(fn, ms);
      if (t && typeof t.unref === 'function') t.unref();
    });
  const cleanupRules = Array.isArray(cfg.cleanupRules) ? cfg.cleanupRules.map(checkRule) : [];
  const exeBase = exeName ? path.basename(exeName, path.extname(exeName)) : null;
  const folderBackup = target && exeBase ? path.join(target, `.${exeBase}.vorherige-version`) : null;
  const folderWork = target && exeBase ? path.join(target, `.${exeBase}.neue-version`) : null;
  const targetBase = target ? path.basename(target, path.extname(target)) : null;

  let pending = null;
  let busy = false;
  const keepDirs = new Set(); // Ordner, deren Entfernen schon geplant ist
  const key = (p) => path.resolve(p).toLowerCase();

  const warn = (...a) => {
    try {
      if (log && typeof log.warn === 'function') log.warn(...a);
    } catch {
      /* egal */
    }
  };
  const supported = () => platform === 'win32' && !!mode && !!target;
  const publicPending = () => (pending ? { ...pending } : null);

  async function dropPending() {
    const old = pending;
    pending = null;
    if (old && old.stagingDir) await fsp.rm(old.stagingDir, { recursive: true, force: true }).catch(() => {});
  }

  /**
   * Ein heruntergeladenes, von der App schon geprüftes Update bereitlegen. Prüft Grösse/SHA-256 nochmals (wenn
   * angegeben). Ordner-Version: entpackt die ZIP nach %TEMP% und bildet die Prüfsumme über den Ordner.
   */
  async function stage({ file, version, sha256, size } = {}) {
    if (!mode || !target) throw new Error('Automatische Updates gibt es in dieser Variante nicht');
    if (!isValidVersion(version)) throw new Error('Update-Version ungültig');
    if (typeof file !== 'string' || !path.isAbsolute(file)) throw new Error('Update-Datei: Pfad ungültig');
    const st = await fsp.stat(file).catch(() => null);
    if (!st || !st.isFile()) throw new Error('Die heruntergeladene Datei fehlt');
    if (size !== undefined && size !== null && st.size !== size) throw new Error('Die heruntergeladene Datei hat die falsche Grösse');
    const sum = await sha256File(file);
    if (sha256 !== undefined && sha256 !== null && sum !== String(sha256).toLowerCase()) throw new Error('Die Prüfsumme der heruntergeladenen Datei stimmt nicht');
    if (mode !== 'ordner') {
      if (!/\.exe$/i.test(file)) throw new Error('Die Update-Datei ist keine EXE');
      await dropPending();
      pending = { mode, version, file, sha256: sum, size: st.size };
      return publicPending();
    }
    if (!(await canWrite(target))) throw new Error('Der Programmordner ist schreibgeschützt – das Update muss von Hand installiert werden');
    await fsp.mkdir(stagingRoot, { recursive: true });
    const stagingDir = path.join(stagingRoot, `${version}-${crypto.randomBytes(4).toString('hex')}`);
    try {
      await extractZip(file, stagingDir);
      const newDir = await findAppRoot(stagingDir, exeName);
      const prot = new Set([...keep, path.basename(folderBackup), path.basename(folderWork)].map((n) => n.toLowerCase()));
      const clash = (await fsp.readdir(newDir)).find((n) => prot.has(n.toLowerCase()));
      if (clash) throw new Error(`Das Update enthält einen geschützten Namen («${clash}»)`);
      const tree = await hashTree(newDir);
      await dropPending();
      pending = { mode, version, file, newDir, stagingDir, sha256: tree.sha256, size: tree.size, files: tree.files, archiveSha256: sum };
      return publicPending();
    } catch (e) {
      await fsp.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
      throw e;
    }
  }

  /** Nur für den Windows-Test im Build-Server: eine lokale Datei (Setup, EXE oder Ordner-ZIP) als Update bereitlegen. */
  function stageLocalFile(file, version = currentVersion) {
    return stage({ file, version });
  }

  async function launchHelper(job, data, exe, waitMs, base, fail) {
    const id = crypto.randomBytes(6).toString('hex');
    const jobFile = path.join(tempDir, `${appId}-update-${id}.json`);
    data.marker = path.join(tempDir, `${appId}-update-${id}.ok`);
    try {
      validateJob(data);
    } catch (e) {
      return fail(e.message);
    }
    writeStatus(statusFile, { ...base, state: 'started' });
    try {
      fs.mkdirSync(tempDir, { recursive: true });
      fs.writeFileSync(jobFile, JSON.stringify(data), { mode: 0o600 });
    } catch (e) {
      return fail(`Update-Auftrag liess sich nicht schreiben (${e.code || e.message})`);
    }
    try {
      await launch(exe, [`${helperFlag}${jobFile}`]);
    } catch (e) {
      fs.rmSync(jobFile, { force: true });
      return fail(`Update-Helfer liess sich nicht starten (${e.code || e.message})`);
    }
    const ok = await waitForFile(data.marker, waitMs);
    fs.rmSync(data.marker, { force: true });
    if (!ok) {
      fs.rmSync(jobFile, { force: true }); // ein verspäteter Helfer findet so keinen Auftrag mehr
      return fail('Der Update-Helfer hat sich nicht gemeldet');
    }
    pending = null;
    return { started: true, mode: job.mode };
  }

  /**
   * Spielt das bereitgelegte Update ein. Aufrufen beim Beenden, NACHDEM alle Daten gespeichert sind, und nie beim
   * Herunterfahren von Windows. Gibt erst zurück, wenn der nächste Schritt sicher läuft; sonst bleibt alles beim
   * Alten ({ started: false, error }) und der Fehler steht in der Status-Datei.
   */
  async function startInstall(opts = {}) {
    if (busy) return { started: false, error: 'Das Update wird schon eingespielt' };
    if (!pending) return { started: false, error: 'Kein Update bereit' };
    if (!supported()) return { started: false, error: 'Automatische Updates werden hier nicht unterstützt' };
    let relaunchArgs;
    try {
      relaunchArgs = validateRelaunchArgs(opts.relaunchArgs);
    } catch (e) {
      return { started: false, error: e.message };
    }
    busy = true;
    try {
      const job = pending;
      const relaunch = !!opts.relaunch;
      const at = now();
      const base = { from: currentVersion, to: job.version, mode: job.mode === 'installer' ? modeLabel : job.mode, at, ...(relaunchArgs.length ? { relaunchArgs } : {}) };
      const fail = (error) => {
        writeStatus(statusFile, { ...base, state: 'failed', error });
        warn('Update nicht gestartet:', error);
        return { started: false, mode: job.mode, error };
      };

      if (job.mode === 'installer') {
        if (!fs.existsSync(job.file)) {
          await dropPending();
          return { started: false, mode: job.mode, error: 'Die heruntergeladene Datei fehlt' };
        }
        writeStatus(statusFile, { ...base, state: 'started', file: job.file });
        try {
          await launch(job.file, ['--updated', '/S', ...(relaunch ? ['--force-run'] : [])]);
        } catch (e) {
          return fail(`Installer liess sich nicht starten (${e.code || e.message})`);
        }
        pending = null;
        return { started: true, mode: 'installer' };
      }

      if (job.mode === 'portable') {
        if (!fs.existsSync(job.file)) {
          await dropPending();
          return { started: false, mode: job.mode, error: 'Die heruntergeladene Datei fehlt' };
        }
        const helperDir = path.dirname(execPath);
        if (!isNsisLaunchDir(helperDir)) {
          return fail('Die portable EXE entpackt sich in einen festen Ordner – so lässt sie sich nicht sicher aktualisieren (electron-builder: portable.unpackDirName: true)');
        }
        const waitMs = Number.isFinite(opts.waitForHelperMs) ? opts.waitForHelperMs : 30000;
        const data = {
          v: 1,
          mode: 'portable',
          target,
          newFile: job.file,
          backup: path.join(path.dirname(target), `.${targetBase}.vorherige-version.exe`),
          sha256: job.sha256,
          size: job.size,
          waitPids: [pid, ppid].filter((p) => Number.isInteger(p) && p > 0),
          relaunch,
          relaunchArgs,
          log: logFile,
          status: statusFile,
          helperDir,
          keepBackup,
          deadline: at + waitMs,
          from: base.from,
          to: base.to,
          at,
        };
        return await launchHelper(job, data, execPath, waitMs, base, fail);
      }

      // Ordner-Version: die neue Version startet als Helfer aus ihrem vorbereiteten Ordner in %TEMP%
      const exeNew = path.join(job.newDir, exeName);
      if (!fs.existsSync(exeNew)) {
        await dropPending();
        return { started: false, mode: job.mode, error: 'Die vorbereitete neue Version fehlt' };
      }
      if (!(await canWrite(target))) return fail('Der Programmordner ist schreibgeschützt – das Update muss von Hand installiert werden');
      const waitMs = Number.isFinite(opts.waitForHelperMs) ? opts.waitForHelperMs : 60000;
      const data = {
        v: 1,
        mode: 'ordner',
        target,
        exeName,
        keep,
        newDir: job.newDir,
        stagingDir: job.stagingDir,
        backup: folderBackup,
        work: folderWork,
        sha256: job.sha256,
        size: job.size,
        files: job.files,
        waitPids: [pid].filter((p) => Number.isInteger(p) && p > 0),
        relaunch,
        relaunchArgs,
        log: logFile,
        status: statusFile,
        keepBackup,
        deadline: at + waitMs,
        from: base.from,
        to: base.to,
        at,
      };
      return await launchHelper(job, data, exeNew, waitMs, base, fail);
    } finally {
      busy = false;
    }
  }

  function isOwnStagingDir(dir) {
    return typeof dir === 'string' && path.isAbsolute(dir) && sameDir(path.dirname(dir), stagingRoot) && STAGING_NAME.test(path.basename(dir));
  }

  function removeLater(dir) {
    keepDirs.add(key(dir));
    schedule(() => {
      fsp
        .rm(dir, { recursive: true, force: true })
        .catch(() => {})
        .finally(() => keepDirs.delete(key(dir)));
    }, 60000);
  }

  /** Beim Start: Ergebnis des letzten Updates einmal auswerten (Daten, die Texte macht die App), dann vergessen. */
  /**
   * Beim Start, VOR dem ersten Fenster: Installiert das beim letzten Beenden gestartete Setup gerade noch?
   * Dann { version, from } – die App sagt «wird gerade aktualisiert» und beendet sich, statt einen Fehler zu melden
   * (das Setup würde sie sonst gleich beenden). Sonst null. Ändert nichts an der Status-Datei.
   */
  function installInProgress() {
    if (!statusFile) return null;
    const st = readStatus(statusFile);
    if (!installRunning(st, currentVersion, now(), isLocked)) return null;
    return { version: st.to, from: st.from || null };
  }

  function evaluateLastUpdate() {
    if (!statusFile) return null;
    const st = readStatus(statusFile);
    if (!st) return null;
    // Setup läuft noch: nichts melden und die Status-Datei behalten – die neue Version meldet danach den Erfolg.
    if (installRunning(st, currentVersion, now(), isLocked)) return null;
    const res = evaluateStatus(st, currentVersion, now());
    try {
      fs.rmSync(statusFile, { force: true });
    } catch {
      /* egal */
    }
    // Ordner, aus denen der Helfer lief: erst aufräumen, wenn er sicher beendet ist
    if (st.cleanupDir && isSafeCleanupDir(st.cleanupDir, tempDir)) removeLater(path.dirname(st.cleanupDir));
    if (st.stagingDir && isOwnStagingDir(st.stagingDir)) removeLater(st.stagingDir);
    return res;
  }

  /**
   * Beim Start: Reste wegräumen. Immer: eigene Auftrags-/Quittungsdateien (älter als 1 h), vorbereitete
   * Ordner-Versionen, Reste abgebrochener Tauschvorgänge (älter als 15 min). Dazu die Regeln der App:
   *   { dir, match: /…(?<version>\d+\.\d+\.\d+)…(?<partial>part)?…/, minAgeMs? }
   * Eine Datei wird gelöscht, wenn «partial» passt (halber Download), wenn «version» nicht neuer ist als die
   * laufende Version, oder – bei Mustern ohne Version – wenn sie älter als minAgeMs ist. Nur passende Namen.
   */
  async function cleanupDownloads(rules) {
    const list = Array.isArray(rules) ? rules.map(checkRule) : cleanupRules;
    const removed = [];
    const rm = async (p, recursive) => {
      try {
        await fsp.rm(p, { force: true, recursive: !!recursive });
        removed.push(p);
      } catch {
        /* nicht kritisch */
      }
    };
    const ageOf = async (p) => {
      const s = await fsp.stat(p).catch(() => null);
      return s ? now() - s.mtimeMs : null;
    };
    const own = new RegExp(`^${appId}-update-[0-9a-f]{12}\\.(json|ok)$`);
    for (const f of await fsp.readdir(tempDir).catch(() => [])) {
      if (!own.test(f)) continue;
      const age = await ageOf(path.join(tempDir, f));
      if (age !== null && age > 3600000) await rm(path.join(tempDir, f));
    }
    for (const d of await fsp.readdir(stagingRoot).catch(() => [])) {
      const full = path.join(stagingRoot, d);
      if (!STAGING_NAME.test(d)) continue;
      if (pending && pending.stagingDir && sameDir(pending.stagingDir, full)) continue;
      if (keepDirs.has(key(full))) continue;
      await rm(full, true);
    }
    const leftovers = [];
    if (mode === 'ordner' && folderWork) leftovers.push([folderWork, true]);
    if (mode === 'portable' && target) leftovers.push([path.join(path.dirname(target), `.${targetBase}.neue-version.exe`), false]);
    for (const [p, recursive] of leftovers) {
      const age = await ageOf(p);
      if (age !== null && age > 15 * 60000) await rm(p, recursive);
    }
    for (const rule of list) {
      for (const f of await fsp.readdir(rule.dir).catch(() => [])) {
        const m = rule.re.exec(f);
        if (!m) continue;
        const full = path.join(rule.dir, f);
        if (pending && pending.file && sameDir(pending.file, full)) continue;
        if (rule.minAgeMs) {
          const age = await ageOf(full);
          if (age === null || age < rule.minAgeMs) continue;
        }
        const g = m.groups || {};
        let del;
        if (g.partial) del = true;
        else if (g.version !== undefined) del = isValidVersion(g.version) && compareVersions(g.version, currentVersion) <= 0;
        else del = rule.minAgeMs > 0;
        if (del) await rm(full, true);
      }
    }
    return removed;
  }

  return {
    appId,
    currentVersion,
    mode,
    modeLabel,
    target,
    exeName,
    keep: keep.slice(),
    supported,
    stage,
    stageLocalFile,
    hasPending: () => !!pending,
    pending: publicPending,
    clearPending: dropPending,
    startInstall,
    evaluateLastUpdate,
    installInProgress,
    cleanupDownloads,
    paths: () => ({ statusFile, logFile, tempDir, stagingRoot, helperFlag }),
  };
}

// ---------- Update-Test aus der echten App (nur Build-Server) ----------

/** Einheitlicher Test-Schalter: «--sphere-update-test=<datei>», wirkt NUR mit SPHERE_UPDATE_TEST_OUT=<…\ergebnis.json>. */
const TEST_FLAG = '--sphere-update-test=';
const TEST_ENV = 'SPHERE_UPDATE_TEST_OUT';

function updateTestRequest(argv = process.argv, env = process.env) {
  const out = env && env[TEST_ENV];
  if (typeof out !== 'string' || !path.isAbsolute(out) || !/\.json$/i.test(out)) return null;
  const a = (argv || []).find((x) => typeof x === 'string' && x.startsWith(TEST_FLAG));
  if (!a) return null;
  const file = a.slice(TEST_FLAG.length).replace(/^"(.*)"$/, '$1');
  if (!file || !path.isAbsolute(file)) return null;
  return { file, out };
}

/**
 * Legt die Testdatei als Update bereit und schreibt das Ergebnis für das Prüfskript (ci/windows-update-test.ps1).
 * Danach beendet sich die App wie bei «Jetzt neu starten» (startInstall mit relaunch: true).
 */
async function prepareUpdateTest(core, request) {
  const out = { v: 1, ok: false, appId: core.appId, version: core.currentVersion, mode: core.mode, ...core.paths() };
  try {
    const p = await core.stageLocalFile(request.file);
    out.staged = { mode: p.mode, file: p.file, version: p.version };
    out.ok = core.supported();
    if (!out.ok) out.error = 'Updates werden in dieser Variante nicht unterstützt';
  } catch (e) {
    out.error = e.message;
  }
  try {
    writeJsonAtomic(request.out, out);
  } catch {
    /* das Prüfskript meldet dann «Ergebnis fehlt» */
  }
  return out;
}

module.exports = { normalizeMode, detectMode, createUpdateCore, TEST_FLAG, TEST_ENV, updateTestRequest, prepareUpdateTest };
