// Update-Ablauf von LeitDim ohne Electron und ohne Windows: neueste Version lesen, laden, prüfen, bereitlegen,
// beim Beenden einspielen (Auftrag an den Helfer), Ergebnis beim nächsten Start, Aufräumen.
// Plattform, Prozessstart und Netz werden ersetzt; der Tausch selbst läuft im letzten Test mit einem echten
// Helfer-Prozess (Kern aus app/vendor/sphere-core).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
// In Electron (ELECTRON_RUN_AS_NODE=1 electron tests/update-ablauf.test.js) hält das normale fs *.asar für Archive –
// die Tests legen resources/app.asar an und brauchen darum dort original-fs (wie der Kern).
const fs = process.versions.electron ? require('original-fs') : require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const Module = require('module');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const CORE = path.join(ROOT, 'app/vendor/sphere-core/electron/update/index.cjs');

// updater.js lädt «electron» – alles Nötige wird im Test übergeben.
const origLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === 'electron') return { app: { getPath: () => os.tmpdir(), getVersion: () => '0.0.0', isPackaged: false }, net: {} };
  return origLoad.call(this, req, ...rest);
};
const { createUpdater, cleanupRules } = require(path.join(ROOT, 'app/updater.js'));
const core = require(CORE);

const REL = 'https://api.github.com/repos/2014patrick/leitdim-releases/releases/latest';
const DL = 'https://github.com/2014patrick/leitdim-releases/releases/download/';
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const big = (tag) => Buffer.concat([Buffer.from(tag), crypto.randomBytes(1100000)]); // > 1 MB (Mindestgrösse)

/** Minimales ZIP («stored») wie Compress-Archive: ein Ordner oben, darin die EXE. */
function makeZip(entries) {
  const parts = [];
  const central = [];
  let off = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const data = e.data || Buffer.alloc(0);
    const crc = data.length ? zlib.crc32(data) : 0;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x800, 6);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(name.length, 26);
    parts.push(lh, name, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x800, 8);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(e.name.endsWith('/') ? 0x10 : 0, 38); ch.writeUInt32LE(off, 42);
    central.push(ch, name);
    off += 30 + name.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, end]);
}

/** Ersatz für net.fetch: GitHub-API und Download (Release-Liste wie von GitHub). */
function fakeGithub({ version = '1.2.3', files = {}, status = 200, digest = true, digestOverride = {}, urlBase = DL } = {}) {
  const calls = [];
  const assets = Object.entries(files).map(([name, data]) => ({
    name,
    size: data.length,
    state: 'uploaded',
    digest: digest ? `sha256:${digestOverride[name] || sha(data)}` : null,
    browser_download_url: `${urlBase}v${version}/${name}`,
  }));
  const fetch = async (url, opts) => {
    calls.push(url);
    assert.ok(opts && opts.headers && /^LeitDim(-Lizenzen)?\//.test(opts.headers['User-Agent']), 'User-Agent fehlt');
    if (url === REL) {
      if (status !== 200) return new Response('{"message":"Not Found"}', { status });
      return new Response(JSON.stringify({ tag_name: `v${version}`, draft: false, prerelease: false, body: 'Notizen', assets }), { status: 200 });
    }
    const name = decodeURIComponent(url.split('/').pop());
    if (url.startsWith(urlBase) && files[name]) return new Response(files[name], { status: 200 });
    return new Response('nicht gefunden', { status: 404 });
  };
  return { fetch, calls, downloads: () => calls.filter((u) => u !== REL).length };
}

/** Prozessstart ersetzen: «Helfer» quittiert sofort und gibt den Auftrag zurück. */
function fakeLaunch() {
  const started = [];
  const launch = async (file, args) => {
    const flag = args[0].slice(0, args[0].indexOf('=') + 1);
    const jobFile = core.helperJobFromArgv(args, flag);
    const job = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
    started.push({ file, args, flag, job });
    fs.writeFileSync(job.marker, 'ok');
    return 4242;
  };
  return { launch, started };
}

function setup({ mode, current = '1.2.2', prefix = 'LeitDim', appId = 'leitdim', folderAsset = true }) {
  const dir = tmp('leitdim-upd-');
  const userData = path.join(dir, 'daten');
  const tempDir = path.join(dir, 'temp');
  fs.mkdirSync(userData);
  fs.mkdirSync(tempDir);
  const o = { prefix, appId, folderAsset, currentVersion: current, userData, tempDir, platform: 'win32', isPackaged: true, arch: 'x64', log: () => {} };
  if (mode === 'portable') {
    const prog = path.join(dir, 'Meine Programme');
    fs.mkdirSync(prog);
    const exe = path.join(prog, `${prefix}-${current}-portable-x64.exe`);
    fs.writeFileSync(exe, 'alte Version');
    Object.assign(o, { env: { PORTABLE_EXECUTABLE_FILE: exe }, execPath: path.join(tempDir, 'nsAB12.tmp', 'app', `${prefix}.exe`), target: exe });
  } else {
    const prog = path.join(dir, 'LeitDim Ordner');
    fs.mkdirSync(path.join(prog, 'resources'), { recursive: true });
    fs.writeFileSync(path.join(prog, 'LeitDim.exe'), 'alte Version');
    fs.writeFileSync(path.join(prog, 'resources', 'app.asar'), 'alter Code');
    Object.assign(o, { env: {}, execPath: path.join(prog, 'LeitDim.exe'), target: prog });
  }
  return { dir, userData, tempDir, o };
}

test('Portabel: neuere Version wird geladen, geprüft, bereitgelegt und beim Beenden dem Helfer übergeben', async () => {
  const { userData, o } = setup({ mode: 'portable' });
  const neu = big('LeitDim 1.2.3 portabel');
  const gh = fakeGithub({ files: { 'LeitDim-1.2.3-portable-x64.exe': neu, 'LeitDim-1.2.3-portable-arm64.exe': big('arm'), 'LeitDim-1.2.3-x64-Ordner.zip': big('zip') } });
  const l = fakeLaunch();
  const states = [];
  const u = createUpdater({ ...o, fetch: gh.fetch, launch: l.launch, onState: (s) => states.push(s.state) });
  assert.equal(u.mode, 'portable');
  u.startup();
  const st = await u.check();
  assert.equal(st.state, 'ready', st.error);
  assert.equal(st.latest, '1.2.3');
  assert.ok(states.includes('downloading') && states.includes('preparing'));
  const file = path.join(userData, 'updates', 'LeitDim-1.2.3-portable-x64.exe');
  assert.deepEqual(fs.readFileSync(file), neu);
  assert.ok(!fs.existsSync(file + '.part'));
  assert.ok(u.hasPending());
  // nochmals prüfen: nichts Neues laden, bleibt bereit
  assert.equal((await u.check()).state, 'ready');
  assert.equal(gh.downloads(), 1);

  const r = await u.startInstall({ relaunch: false });
  assert.deepEqual(r, { started: true, mode: 'portable' });
  assert.equal(l.started.length, 1);
  const { file: exe, flag, job } = l.started[0];
  assert.equal(exe, o.execPath); // die App selbst als Helfer
  assert.equal(flag, '--leitdim-update-helfer=');
  assert.equal(job.mode, 'portable');
  assert.equal(job.target, o.target);
  assert.equal(job.newFile, file);
  assert.equal(job.sha256, sha(neu));
  assert.equal(job.size, neu.length);
  assert.equal(job.relaunch, false);
  assert.equal(job.backup, path.join(path.dirname(o.target), '.LeitDim-1.2.2-portable-x64.vorherige-version.exe'));
  const status = core.readStatus(path.join(userData, core.STATUS_FILE));
  assert.equal(status.state, 'started');
  assert.equal(status.to, '1.2.3');
  assert.ok(!u.hasPending());
});

test('Lizenzverwaltung: eigener Name und Helfer-Schalter, nur portabel', async () => {
  const { o } = setup({ mode: 'portable', prefix: 'LeitDim-Lizenzen', appId: 'leitdim-lizenzen', folderAsset: false });
  const neu = big('Lizenzen 1.2.3');
  const gh = fakeGithub({ files: { 'LeitDim-Lizenzen-1.2.3-portable-x64.exe': neu, 'LeitDim-1.2.3-portable-x64.exe': big('app') } });
  const l = fakeLaunch();
  const u = createUpdater({ ...o, fetch: gh.fetch, launch: l.launch });
  assert.equal((await u.check()).state, 'ready');
  assert.equal((await u.startInstall({})).started, true);
  assert.equal(l.started[0].flag, '--leitdim-lizenzen-update-helfer=');
  assert.equal(l.started[0].job.sha256, sha(neu));
  // ohne portable EXE (entpackt gestartet) gibt es für die Lizenzverwaltung keine automatischen Updates
  const { o: o2 } = setup({ mode: 'ordner', prefix: 'LeitDim-Lizenzen', appId: 'leitdim-lizenzen', folderAsset: false });
  const u2 = createUpdater({ ...o2, fetch: gh.fetch });
  assert.equal(u2.mode, null);
  assert.equal((await u2.check()).state, 'unsupported');
});

test('Ordner-Version: ZIP wird geladen, vorab entpackt und geprüft; die NEUE Version wird der Helfer', async () => {
  const { tempDir, o } = setup({ mode: 'ordner' });
  const exeNeu = big('LeitDim.exe 1.2.3');
  const zip = makeZip([
    { name: 'LeitDim/' },
    { name: 'LeitDim/LeitDim.exe', data: exeNeu },
    { name: 'LeitDim/resources/' },
    { name: 'LeitDim/resources/app.asar', data: Buffer.from('neuer Code') },
    { name: 'LeitDim/Beispiel MFH Sonnenweg 12.leitdim', data: Buffer.from('{}') },
  ]);
  const gh = fakeGithub({ files: { 'LeitDim-1.2.3-x64-Ordner.zip': zip, 'LeitDim-1.2.3-portable-x64.exe': big('portabel') } });
  const l = fakeLaunch();
  const u = createUpdater({ ...o, fetch: gh.fetch, launch: l.launch });
  assert.equal(u.mode, 'ordner');
  const st = await u.check();
  assert.equal(st.state, 'ready', st.error);
  const p = u.core.pending();
  assert.equal(p.mode, 'ordner');
  assert.ok(p.newDir.startsWith(path.join(tempDir, 'leitdim-update-staging')));
  assert.deepEqual(fs.readFileSync(path.join(p.newDir, 'LeitDim.exe')), exeNeu);

  const r = await u.startInstall({ relaunch: false });
  assert.equal(r.started, true);
  const { file, job } = l.started[0];
  assert.equal(file, path.join(p.newDir, 'LeitDim.exe')); // läuft nicht aus dem Programmordner
  assert.equal(job.mode, 'ordner');
  assert.equal(job.target, o.target);
  assert.equal(job.exeName, 'LeitDim.exe');
  assert.deepEqual(job.keep, []);
  assert.equal(job.backup, path.join(o.target, '.LeitDim.vorherige-version'));
  assert.doesNotThrow(() => core.validateJob(job));
});

test('Nicht neuer, noch kein Release, fehlende Datei: nichts laden', async () => {
  const { o } = setup({ mode: 'portable' });
  for (const [gh, want] of [
    [fakeGithub({ version: '1.2.2', files: { 'LeitDim-1.2.2-portable-x64.exe': big('a') } }), 'current'],
    [fakeGithub({ version: '1.1.9', files: { 'LeitDim-1.1.9-portable-x64.exe': big('a') } }), 'current'],
    [fakeGithub({ status: 404 }), 'current'],
    [fakeGithub({ files: { 'LeitDim-1.2.3-x64-Ordner.zip': big('nur zip') } }), 'noasset'],
  ]) {
    const u = createUpdater({ ...o, fetch: gh.fetch });
    const st = await u.check();
    assert.equal(st.state, want);
    assert.equal(gh.downloads(), 0);
    assert.ok(!u.hasPending());
  }
  // ohne Paket (Entwicklung) und ausserhalb von Windows: gar nicht erst fragen
  const gh = fakeGithub({ files: { 'LeitDim-1.2.3-portable-x64.exe': big('a') } });
  assert.equal((await createUpdater({ ...o, isPackaged: false, fetch: gh.fetch }).check()).state, 'dev');
  assert.equal((await createUpdater({ ...o, platform: 'linux', fetch: gh.fetch }).check()).state, 'unsupported');
  assert.equal(gh.calls.length, 0);
});

test('Falsche Prüfsumme oder fremde Download-Adresse: verworfen, nichts bereit, nicht dauernd neu laden', async () => {
  const { userData, o } = setup({ mode: 'portable' });
  const name = 'LeitDim-1.2.3-portable-x64.exe';
  const gh = fakeGithub({ files: { [name]: big('x') }, digestOverride: { [name]: 'a'.repeat(64) } });
  const u = createUpdater({ ...o, fetch: gh.fetch });
  let st = await u.check();
  assert.equal(st.state, 'error');
  assert.match(st.error, /Prüfsumme/);
  assert.ok(!u.hasPending());
  assert.deepEqual(fs.readdirSync(path.join(userData, 'updates')), []);
  st = await u.check(); // automatische Prüfung: dieselbe Version nicht nochmals laden
  assert.equal(st.state, 'error');
  assert.equal(gh.downloads(), 1);
  await u.check({ manual: true }); // «Nach Updates suchen»: nochmals versuchen
  assert.equal(gh.downloads(), 2);

  const fremd = fakeGithub({ files: { [name]: big('y') }, urlBase: 'https://example.com/download/' });
  const u2 = createUpdater({ ...o, fetch: fremd.fetch });
  st = await u2.check();
  assert.equal(st.state, 'error');
  assert.match(st.error, /Download-Adresse/);
  assert.equal(fremd.downloads(), 0);
});

test('Abgebrochener Download hinterlässt nichts; schon geladene Datei wird nicht nochmals geladen', async () => {
  const { userData, o } = setup({ mode: 'portable' });
  const name = 'LeitDim-1.2.3-portable-x64.exe';
  const data = big('ganz');
  const gh = fakeGithub({ files: { [name]: data } });
  let cut = true;
  const fetch = async (url, opts) => {
    if (url !== REL && cut) return new Response(data.subarray(0, 1000), { status: 200 }); // Verbindung bricht ab
    return gh.fetch(url, opts);
  };
  const u = createUpdater({ ...o, fetch });
  let st = await u.check({ manual: true });
  assert.equal(st.state, 'error');
  assert.match(st.error, /unvollständig/);
  assert.deepEqual(fs.readdirSync(path.join(userData, 'updates')), []);
  cut = false;
  st = await u.check({ manual: true });
  assert.equal(st.state, 'ready');
  // neue Sitzung: Datei liegt schon da (Einspielen klappte nicht) → ohne Download wieder bereit
  const before = gh.downloads();
  const u2 = createUpdater({ ...o, fetch: gh.fetch });
  assert.equal((await u2.check()).state, 'ready');
  assert.equal(gh.downloads(), before);
});

test('Schreibgeschützter Programmordner: Hinweis «von Hand installieren», Datei bleibt', { skip: process.getuid && process.getuid() === 0 ? 'als root nicht prüfbar' : false }, async () => {
  const { o } = setup({ mode: 'ordner' });
  const zip = makeZip([{ name: 'LeitDim/LeitDim.exe', data: big('neu') }]);
  const gh = fakeGithub({ files: { 'LeitDim-1.2.3-x64-Ordner.zip': zip } });
  fs.chmodSync(o.target, 0o555);
  try {
    const u = createUpdater({ ...o, fetch: gh.fetch });
    const st = await u.check();
    assert.equal(st.state, 'manual');
    assert.match(st.error, /schreibgeschützt/);
    assert.ok(!u.hasPending());
  } finally {
    fs.chmodSync(o.target, 0o755);
  }
});

test('Beim Start: Ergebnis des letzten Updates einmal melden (mit Download-Seite), danach aufräumen', async () => {
  const { userData, o } = setup({ mode: 'ordner', current: '1.2.3' });
  const statusFile = path.join(userData, core.STATUS_FILE);
  core.writeStatus(statusFile, { from: '1.2.2', to: '1.2.3', mode: 'ordner', at: Date.now() - 5000, state: 'done' });
  const updates = path.join(userData, 'updates');
  fs.mkdirSync(updates);
  const keep = ['LeitDim-1.2.4-x64-Ordner.zip', 'fremd.txt', 'LeitDim-Lizenzen-1.2.1-portable-x64.exe'];
  const weg = ['LeitDim-1.2.3-x64-Ordner.zip', 'LeitDim-1.2.2-portable-x64.exe', 'LeitDim-1.2.4-x64-Ordner.zip.part', 'installieren.ps1'];
  for (const f of [...keep, ...weg]) fs.writeFileSync(path.join(updates, f), 'x');
  const alt = (Date.now() - 3600000) / 1000;
  fs.utimesSync(path.join(updates, 'installieren.ps1'), alt, alt);
  const states = [];
  const u = createUpdater({ ...o, isPackaged: false, onState: (s) => states.push(s) });
  const r = u.startup();
  assert.deepEqual(r, { ok: true, version: '1.2.3', from: '1.2.2', error: null, downloadPage: 'https://github.com/2014patrick/leitdim-releases/releases/latest' });
  assert.ok(!fs.existsSync(statusFile), 'Status nur einmal');
  assert.equal(u.getState().lastResult.version, '1.2.3');
  await u.check(); // wartet auf das Aufräumen
  assert.deepEqual(fs.readdirSync(updates).sort(), keep.slice().sort());
  const d = u.dismissResult();
  assert.equal(d.lastResult, null);
  assert.equal(states.at(-1).lastResult, null);

  // Fehlschlag: alte Version läuft noch → Fehler mit Grund
  const { userData: ud2, o: o2 } = setup({ mode: 'portable', current: '1.2.2' });
  core.writeStatus(path.join(ud2, core.STATUS_FILE), { from: '1.2.2', to: '1.2.3', mode: 'portable', at: Date.now() - 5000, state: 'failed', error: 'Die alte EXE ist noch gesperrt (EBUSY)' });
  const r2 = createUpdater({ ...o2, isPackaged: false }).startup();
  assert.equal(r2.ok, false);
  assert.equal(r2.version, '1.2.3');
  assert.match(r2.error, /EBUSY/);
  // nichts gemeldet ohne Status
  assert.equal(createUpdater({ ...o2, isPackaged: false }).startup(), null);
});

test('Aufräum-Regeln treffen nur eigene Dateien', () => {
  const [r] = cleanupRules('LeitDim', '/x');
  for (const n of ['LeitDim-1.2.3-portable-x64.exe', 'LeitDim-1.2.3-portable-arm64.exe', 'LeitDim-1.2.3-x64-Ordner.zip', 'LeitDim-1.2.3-arm64-Ordner.zip.part']) assert.match(n, r.match, n);
  for (const n of ['LeitDim-Lizenzen-1.2.3-portable-x64.exe', 'LeitDim.exe', 'LeitDim-1.2.3-x64-Ordner.zip.bak', 'Projekt-1.2.3-x64-Ordner.zip']) assert.doesNotMatch(n, r.match, n);
  const [a] = cleanupRules('LeitDim-Lizenzen', '/x');
  assert.match('LeitDim-Lizenzen-1.2.3-portable-x64.exe', a.match);
  assert.doesNotMatch('LeitDim-1.2.3-portable-x64.exe', a.match);
});

test('Update-Test der Build-Server: lokale Ordner-ZIP wird bereitgelegt und das Ergebnis geschrieben', async () => {
  const { dir, o } = setup({ mode: 'ordner' });
  const zip = path.join(dir, 'update test.zip');
  fs.writeFileSync(zip, makeZip([{ name: 'LeitDim/LeitDim.exe', data: Buffer.from('gleiche Version') }]));
  const out = path.join(dir, 'ergebnis.json');
  const u = createUpdater({ ...o, fetch: () => { throw new Error('kein Netz im Test'); } });
  const r = await u.prepareTest({ file: zip, out });
  assert.equal(r.ok, true, r.error);
  const j = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(j.mode, 'ordner');
  assert.equal(j.appId, 'leitdim');
  assert.equal(j.helperFlag, '--leitdim-update-helfer=');
  assert.equal(j.staged.version, '1.2.2');
  assert.ok(u.hasPending());
});

function withTimeout(p, ms, what) {
  let t;
  return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`${what}: Zeitüberschreitung`)), ms); })]).finally(() => clearTimeout(t));
}

test('Echt (Ordner-Version): Helfer-Prozess wartet auf LeitDim, ersetzt die Programmdateien, Daten und fremde Dateien bleiben', async () => {
  const { dir, userData, tempDir, o } = setup({ mode: 'ordner' });
  const prog = o.target;
  fs.writeFileSync(path.join(prog, 'Beispiel MFH Sonnenweg 12.leitdim'), 'altes Beispiel');
  fs.writeFileSync(path.join(prog, 'Mein Projekt.leitdim'), 'meine Daten');
  const exeNeu = big('LeitDim.exe 1.2.3');
  const zip = makeZip([
    { name: 'LeitDim/LeitDim.exe', data: exeNeu },
    { name: 'LeitDim/resources/app.asar', data: Buffer.from('neuer Code') },
    { name: 'LeitDim/Beispiel MFH Sonnenweg 12.leitdim', data: Buffer.from('neues Beispiel') },
  ]);
  const gh = fakeGithub({ files: { 'LeitDim-1.2.3-x64-Ordner.zip': zip } });
  // «LeitDim» läuft noch: Platzhalter-Prozess, den der Helfer abwarten muss
  const appProc = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  await new Promise((r) => appProc.once('spawn', r));
  // Helfer: verhält sich wie LeitDim im Helfer-Modus; der Neustart wird nur notiert
  const helper = path.join(dir, 'helfer.cjs');
  const record = path.join(dir, 'neustart.jsonl');
  fs.writeFileSync(helper, `const fs = require('fs');
const core = require(${JSON.stringify(CORE)});
const job = core.helperJobFromArgv(process.argv, '--leitdim-update-helfer=');
core.runUpdateHelperProcess(job, { launch: async (f, a) => fs.appendFileSync(${JSON.stringify(record)}, JSON.stringify({ f, a }) + '\\n'), swapOptions: { retryDelayMs: 20, settleMs: 50 } })
  .then((r) => { fs.writeFileSync(${JSON.stringify(record)} + '.ergebnis', JSON.stringify(r)); process.exit(0); });
`);
  let helperDone;
  const launch = async (file, args) => {
    assert.equal(path.basename(file), 'LeitDim.exe');
    const child = spawn(process.execPath, [helper, ...args], { stdio: 'ignore' });
    helperDone = new Promise((r) => child.once('exit', r));
    await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
    return child.pid;
  };
  try {
    const u = createUpdater({ ...o, fetch: gh.fetch, launch, pid: appProc.pid });
    assert.equal((await u.check()).state, 'ready');
    const r = await withTimeout(u.startInstall({ relaunch: true }), 20000, 'Quittung');
    assert.deepEqual(r, { started: true, mode: 'ordner' });
    await new Promise((res) => setTimeout(res, 300));
    assert.equal(fs.readFileSync(path.join(prog, 'LeitDim.exe'), 'utf8'), 'alte Version', 'nichts anfassen, solange LeitDim läuft');
    appProc.kill();
    await withTimeout(helperDone, 30000, 'Helfer');
  } finally {
    appProc.kill();
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(record + '.ergebnis', 'utf8')), { ok: true });
  assert.deepEqual(fs.readFileSync(path.join(prog, 'LeitDim.exe')), exeNeu);
  assert.equal(fs.readFileSync(path.join(prog, 'resources', 'app.asar'), 'utf8'), 'neuer Code');
  assert.equal(fs.readFileSync(path.join(prog, 'Beispiel MFH Sonnenweg 12.leitdim'), 'utf8'), 'neues Beispiel');
  assert.equal(fs.readFileSync(path.join(prog, 'Mein Projekt.leitdim'), 'utf8'), 'meine Daten');
  const backup = path.join(prog, '.LeitDim.vorherige-version');
  assert.equal(fs.readFileSync(path.join(backup, 'LeitDim.exe'), 'utf8'), 'alte Version');
  assert.equal(fs.readFileSync(path.join(backup, 'Beispiel MFH Sonnenweg 12.leitdim'), 'utf8'), 'altes Beispiel');
  assert.ok(!fs.existsSync(path.join(prog, '.LeitDim.neue-version')));
  const relaunch = fs.readFileSync(record, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(relaunch, [{ f: path.join(prog, 'LeitDim.exe'), a: ['--updated'] }]);
  // Nächster Start der neuen Version: einmal «ist jetzt auf Version 1.2.3»
  const u2 = createUpdater({ ...o, currentVersion: '1.2.3', fetch: gh.fetch });
  const res = u2.startup();
  assert.equal(res.ok, true);
  assert.equal(res.version, '1.2.3');
  assert.equal(res.from, '1.2.2');
  assert.ok(fs.readdirSync(path.join(tempDir, 'leitdim-update-staging')).length <= 1); // Vorbereitungsordner: wird später entfernt
  assert.ok(fs.existsSync(userData));
});
