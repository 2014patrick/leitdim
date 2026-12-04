// LeitDim – automatische Updates über GitHub Releases (Ordner- und portable Version).
// Identisch in app/ und admin/ (Test).
//
// Ablauf: neuestes Release in 2014patrick/leitdim-releases lesen → nur neuere Versionen → Datei für Variante und
// Architektur im Hintergrund laden (Grösse und SHA-256 geprüft) → mit dem gemeinsamen Update-Kern bereitlegen
// (Ordner-Version: vorab in %TEMP% entpackt und geprüft) → beim Beenden einspielen (main.js, nach dem Speichern).
// Eingespielt wird ohne PowerShell und ohne Konsolenprogramm:
//   portabel: ein zweiter Prozess der App (Helfer) wartet, bis LeitDim beendet ist, und tauscht die EXE
//   Ordner:   die neue Version startet aus %TEMP% als Helfer und ersetzt im Programmordner ihre eigenen Dateien
// Lizenz, Einstellungen und Projekte liegen nicht im Programmordner und bleiben unberührt. Das Ergebnis steht in
// update-status.json und wird beim nächsten Start einmal gemeldet. Einzelheiten: vendor/sphere-core/electron/update.
'use strict';
const { app, net } = require('electron');
const crypto = require('crypto');
const fsp = require('fs/promises');
const path = require('path');
const upd = require('./vendor/sphere-core/electron/update/index.cjs');

const REPO = '2014patrick/leitdim-releases';
const DOWNLOAD_PAGE = `https://github.com/${REPO}/releases/latest`;
const API_LATEST = `https://api.github.com/repos/${REPO}/releases/latest`;
const ASSET_URL_PREFIX = `https://github.com/${REPO}/releases/download/`;
const MIN_SIZE = 1e6;
const MAX_SIZE = 800e6;
const IDLE_TIMEOUT_MS = 90000; // Download bricht ab, wenn so lange nichts mehr kommt

function cmpVer(a, b) {
  const pa = String(a).replace(/^v/, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b).replace(/^v/, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0); }
  return 0;
}

/** Name der Datei im Release: LeitDim-1.2.3-portable-x64.exe bzw. LeitDim-1.2.3-x64-Ordner.zip */
function assetName(prefix, version, mode, arch) {
  return mode === 'portable' ? `${prefix}-${version}-portable-${arch}.exe` : `${prefix}-${version}-${arch}-Ordner.zip`;
}

const reEsc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Aufräumen beim Start: geladene Updates, die nicht neuer sind als die laufende Version, halbe Downloads, Alt-Skript. */
function cleanupRules(prefix, dir) {
  return [
    { dir, match: new RegExp(`^${reEsc(prefix)}-(?<version>\\d+\\.\\d+\\.\\d+)-(?:portable-(?:x64|arm64)\\.exe|(?:x64|arm64)-Ordner\\.zip)(?:\\.(?<partial>part))?$`) },
    { dir, match: /^installieren\.ps1$/, minAgeMs: 60000 }, // nie ausgeführtes Skript der Versionen bis 1.2.1
  ];
}

/**
 * prefix: 'LeitDim' oder 'LeitDim-Lizenzen' (Dateinamen im Release) · appId: 'leitdim' bzw. 'leitdim-lizenzen'
 * (Helfer-Schalter, nie ändern) · folderAsset: true, wenn es eine Ordner-Version (ZIP) gibt.
 * Die übrigen Angaben sind nur für Tests (Standard: Electron und der laufende Prozess).
 *
 * Reihenfolge in main.js: startup() vor dem ersten Fenster (Ergebnis des letzten Updates, danach aufräumen),
 * check() beim Start und alle 6 Stunden, startInstall() beim Beenden.
 */
function createUpdater(opts) {
  const { prefix, appId, folderAsset, log = () => {}, onState } = opts;
  const fetchFn = opts.fetch || ((url, o) => net.fetch(url, o));
  const isPackaged = opts.isPackaged !== undefined ? !!opts.isPackaged : app.isPackaged;
  const current = opts.currentVersion || app.getVersion();
  const userData = opts.userData || app.getPath('userData');
  const arch = (opts.arch || process.arch) === 'arm64' ? 'arm64' : 'x64';
  const dir = path.join(userData, 'updates');
  const ua = `${prefix}/${current}`;
  const d = upd.detectMode({ isPackaged, execPath: opts.execPath, env: opts.env, uninstaller: null, ordner: !!folderAsset });
  const core = upd.createUpdateCore({
    appId,
    currentVersion: current,
    mode: d.mode,
    target: d.target,
    exeName: d.mode === 'ordner' ? d.exeName : undefined,
    keep: [],
    statusFile: path.join(userData, upd.STATUS_FILE),
    cleanupRules: cleanupRules(prefix, dir),
    platform: opts.platform,
    execPath: opts.execPath,
    pid: opts.pid,
    ppid: opts.ppid,
    tempDir: opts.tempDir,
    launch: opts.launch,
    log: { warn: (...a) => log('Update: ' + a.join(' ')), info: (...a) => log('Update: ' + a.join(' ')) },
  });
  const mode = d.mode;
  let state = { state: 'idle' };
  let lastResult = null;
  let busy = false;
  let lastProgress = -1;
  let cleaned = Promise.resolve();
  let failed = null; // { version, error } – in dieser Sitzung nicht nochmals laden (ausser «Nach Updates suchen»)

  const publicState = () => ({ ...state, current, mode, supported: core.supported(), lastResult });
  const set = (s) => {
    state = s;
    try { if (onState) onState(publicState()); } catch (e) { /* Oberfläche zu – egal */ }
  };

  /** Beim Start (vor dem ersten Fenster): Ergebnis des letzten Updates einmal auswerten, danach aufräumen. */
  function startup() {
    let r = null;
    try { r = core.evaluateLastUpdate(); } catch (e) { log('Update-Status nicht lesbar: ' + e.message); }
    if (r) {
      lastResult = { ok: !!r.ok, version: r.version, from: r.from || null, error: r.ok ? null : r.error || null, downloadPage: DOWNLOAD_PAGE };
      log(r.ok ? `Update auf ${r.version} eingespielt (von ${r.from || '?'})` : `Update auf ${r.version} nicht eingespielt: ${r.error || 'unbekannt'}`);
    }
    // erst NACH der Auswertung: sie schützt die Ordner, aus denen der Helfer eben noch lief
    cleaned = core.cleanupDownloads().then((list) => { if (list.length) log(`Update: ${list.length} alte Datei(en) aufgeräumt`); }).catch(() => {});
    return lastResult;
  }

  async function getJson(url) {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 30000);
    try {
      const r = await fetchFn(url, { headers: { 'User-Agent': ua, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }, cache: 'no-store', signal: ac.signal });
      if (r.status === 404) return null; // noch keine Version veröffentlicht
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } finally {
      clearTimeout(t);
    }
  }

  /** Lädt url nach file (über file.part), prüft die Grösse und gibt den SHA-256 zurück. */
  async function download(url, file, size, version) {
    const part = file + '.part';
    await fsp.rm(part, { force: true });
    const ac = new AbortController();
    let idle = null;
    const arm = () => { clearTimeout(idle); idle = setTimeout(() => ac.abort(), IDLE_TIMEOUT_MS); };
    const hash = crypto.createHash('sha256');
    let got = 0;
    let fh = null;
    try {
      arm();
      const r = await fetchFn(url, { headers: { 'User-Agent': ua, Accept: 'application/octet-stream' }, cache: 'no-store', signal: ac.signal });
      if (!r.ok || !r.body) throw new Error(`Download HTTP ${r.status}`);
      fh = await fsp.open(part, 'w');
      const reader = r.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        arm();
        got += value.length;
        if (got > size) throw new Error('Download grösser als angekündigt – abgebrochen');
        hash.update(value);
        await fh.write(value);
        const p = Math.floor((got / size) * 100);
        if (p !== lastProgress) { lastProgress = p; set({ state: 'downloading', latest: version, progress: p }); }
      }
      await fh.sync();
      await fh.close();
      fh = null;
      if (got !== size) throw new Error('Download unvollständig');
      await fsp.rm(file, { force: true });
      await fsp.rename(part, file);
      return hash.digest('hex');
    } catch (e) {
      if (fh) await fh.close().catch(() => {});
      await fsp.rm(part, { force: true }).catch(() => {});
      throw e && e.name === 'AbortError' ? new Error('Download abgebrochen (keine Antwort vom Server)') : e;
    } finally {
      clearTimeout(idle);
    }
  }

  /** Neueste Version suchen, laden, prüfen und bereitlegen. Gibt den Zustand zurück, wirft nie. */
  async function check({ manual = false } = {}) {
    if (busy || core.hasPending()) return publicState(); // läuft schon bzw. liegt schon bereit
    busy = true;
    try {
      await cleaned;
      if (!isPackaged) { set({ state: 'dev' }); return publicState(); }
      if (!core.supported()) { set({ state: 'unsupported' }); return publicState(); }
      set({ state: 'checking' });
      const rel = await getJson(API_LATEST);
      const tag = rel && !rel.draft && !rel.prerelease ? String(rel.tag_name || '') : '';
      const ver = tag.replace(/^v/, '');
      if (!ver) { set({ state: 'current', latest: null }); log(`Update: noch keine Version in ${REPO}`); return publicState(); }
      if (!upd.isValidVersion(ver)) throw new Error(`Unbekannte Versionsangabe «${tag.slice(0, 30)}»`);
      if (upd.compareVersions(ver, current) <= 0) { set({ state: 'current', latest: ver }); log(`Update: aktuell (${current}, neueste ${ver})`); return publicState(); }
      if (failed && failed.version === ver && !manual) { set({ state: 'error', latest: ver, error: failed.error }); return publicState(); }

      const name = assetName(prefix, ver, mode, arch);
      const asset = (rel.assets || []).find((a) => a && a.name === name && (!a.state || a.state === 'uploaded'));
      if (!asset) { set({ state: 'noasset', latest: ver }); log(`Update ${ver}: Datei ${name} fehlt im Release`); return publicState(); }
      if (!Number.isInteger(asset.size) || asset.size < MIN_SIZE || asset.size > MAX_SIZE) throw new Error(`Update ${ver}: Dateigrösse ungültig`);
      const url = String(asset.browser_download_url || '');
      if (!url.startsWith(ASSET_URL_PREFIX)) throw new Error(`Update ${ver}: Download-Adresse unerwartet`);
      const want = /^sha256:[0-9a-f]{64}$/.test(asset.digest || '') ? asset.digest.slice(7) : null;
      if (!want) log(`Update ${ver}: GitHub liefert keine Prüfsumme – nur die Grösse wird geprüft`);

      await fsp.mkdir(dir, { recursive: true });
      const file = path.join(dir, name);
      // Schon geladen (z. B. weil das Einspielen beim letzten Mal nicht klappte)? Dann nicht nochmals laden.
      let sum = null;
      const st = await fsp.stat(file).catch(() => null);
      if (st && st.isFile() && st.size === asset.size) {
        sum = await upd.sha256File(file);
        if (want && sum !== want) { await fsp.rm(file, { force: true }); sum = null; }
      }
      if (!sum) {
        lastProgress = -1;
        set({ state: 'downloading', latest: ver, progress: 0 });
        log(`Update ${ver}: lade ${name} (${Math.round(asset.size / 1e6)} MB)`);
        sum = await download(url, file, asset.size, ver);
        if (want && sum !== want) {
          await fsp.rm(file, { force: true });
          failed = { version: ver, error: 'Prüfsumme des Downloads stimmt nicht – Update verworfen' };
          throw new Error(failed.error);
        }
      }
      set({ state: 'preparing', latest: ver });
      try {
        await core.stage({ file, version: ver, sha256: sum, size: asset.size }); // Ordner: entpacken + prüfen
      } catch (e) {
        if (/schreibgeschützt/i.test(e.message)) {
          // z. B. Ordner-Version unter C:\Programme: Datei behalten, Benutzer installiert von Hand
          set({ state: 'manual', latest: ver, error: e.message });
          log(`Update ${ver}: ${e.message}`);
          return publicState();
        }
        await fsp.rm(file, { force: true }).catch(() => {});
        failed = { version: ver, error: e.message };
        throw e;
      }
      failed = null;
      set({ state: 'ready', latest: ver, notes: String(rel.body || '').slice(0, 4000) });
      log(`Update ${ver}: geprüft und bereit, wird beim Schliessen eingespielt (${mode})`);
    } catch (e) {
      const msg = e && e.name === 'AbortError' ? 'Keine Antwort von GitHub' : (e && e.message) || String(e);
      set({ state: 'error', latest: state.latest, error: msg });
      log('Update-Fehler: ' + msg);
    } finally {
      busy = false;
    }
    return publicState();
  }

  return {
    startup,
    check,
    dismissResult: () => { lastResult = null; set(state); return publicState(); },
    getState: publicState,
    hasPending: () => core.hasPending(),
    /** Beim Beenden (nach dem Speichern, nie beim Herunterfahren): { started, mode?, error? } */
    startInstall: (o) => core.startInstall(o),
    /** Nur Build-Server: Update-Test aus der echten App (--sphere-update-test=… mit SPHERE_UPDATE_TEST_OUT). */
    prepareTest: (req) => upd.prepareUpdateTest(core, req),
    mode,
    core,
  };
}

module.exports = { createUpdater, cmpVer, assetName, cleanupRules, REPO, DOWNLOAD_PAGE };
