// Einbau des gemeinsamen Update-Kerns, Paket-Inhalt, Workflow und Veröffentlichung – ohne Electron prüfbar.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const APPS = [
  { dir: 'app', appId: 'leitdim', prefix: 'LeitDim', exe: 'LeitDim.exe' },
  { dir: 'admin', appId: 'leitdim-lizenzen', prefix: 'LeitDim-Lizenzen', exe: 'LeitDim Lizenzen.exe' },
];

test('Kopien des Update-Kerns in app/ und admin/ sind unverändert', async () => {
  for (const a of APPS) {
    const sync = await import(pathToFileURL(path.join(ROOT, a.dir, 'vendor/sphere-core/scripts/sync.mjs')).href);
    const r = sync.checkCopy({ app: ROOT, dest: `${a.dir}/vendor/sphere-core` });
    assert.equal(r.ok, true, `${a.dir}: ${r.problems.join(', ')}`);
    assert.ok(fs.existsSync(path.join(ROOT, a.dir, 'vendor/sphere-core/ci/windows-update-test.ps1')));
  }
  // beide Kopien vom selben Stand
  assert.equal(read('app/vendor/sphere-core/SPHERE-CORE.json'), read('admin/vendor/sphere-core/SPHERE-CORE.json').replace(/admin\/vendor/g, 'app/vendor'));
});

test('Paket: Kern-Code drin, Prüfskripte und Notizen nicht; portable EXE mit eigenem Entpack-Ordner', () => {
  for (const a of APPS) {
    const cfg = require(path.join(ROOT, a.dir, 'electron-builder.cjs'));
    assert.equal(cfg.portable.unpackDirName, true, `${a.dir}: portable.unpackDirName muss true sein`);
    assert.ok(cfg.files.includes('vendor/sphere-core/electron/update/**/*'), a.dir);
    for (const f of cfg.files) {
      assert.doesNotMatch(f, /vendor\/sphere-core\/(ci|scripts)|SPHERE-CORE\.json|\.md|docs|^vendor\/\*|^\*\*/, `${a.dir}: ${f}`);
    }
    assert.ok(cfg.files.includes('updater.js') && cfg.files.includes('main.js'));
  }
});

test('Helfer-Modus ganz am Anfang von main.js, mit festem Schalter je App', () => {
  for (const a of APPS) {
    const src = read(`${a.dir}/main.js`);
    const helper = src.indexOf(`upd.runHelperModeIfRequested(app, { appId: '${a.appId}' })`);
    assert.ok(helper > 0, `${a.dir}: Helfer-Aufruf fehlt`);
    for (const later of ['requestSingleInstanceLock', 'app.whenReady', "process.on('uncaughtException'", 'registerIpc()', "require('./lizenz')", 'updateTestRequest(']) {
      const i = src.indexOf(later);
      assert.ok(i > helper, `${a.dir}: «${later}» steht vor dem Helfer-Aufruf`);
    }
    assert.match(src, /if \(!UPDATE_HELPER\) startApp\(\);/);
    // Einzelinstanz-Sperre, Fenster und IPC nur in startApp()
    const start = src.indexOf('function startApp()');
    assert.ok(start > 0 && src.indexOf('requestSingleInstanceLock') > start, `${a.dir}: Sperre ausserhalb von startApp()`);
    assert.ok(src.indexOf('app.whenReady') > start, `${a.dir}: whenReady ausserhalb von startApp()`);
    // Beenden: erst speichern/schliessen, dann einspielen – nie beim Herunterfahren, kein will-quit mehr
    assert.match(src, /app\.on\('before-quit'/);
    assert.match(src, /updater\.hasPending\(\) && !sessionEnding/);
    assert.match(src, /win\.on\('query-session-end'/);
    assert.doesNotMatch(src, /will-quit|installOnQuit/);
    // app.quit() nie im selben Durchlauf wie before-quit (sonst läuft die App ohne Fenster weiter)
    const dq = src.slice(src.indexOf('async function doQuit()'), src.indexOf('/* ---------- Update-Test'));
    assert.ok(/await new Promise\(\(r\) => setImmediate\(r\)\);[\s\S]*app\.quit\(\);\s*\}\s*$/.test(dq), `${a.dir}: setImmediate vor app.quit() in doQuit fehlt`);
    // Ergebnis des letzten Updates vor dem ersten Fenster
    assert.ok(src.indexOf('updater.startup()') > 0 && src.indexOf('updater.startup()') < src.indexOf('createWindow();', start), `${a.dir}: startup() nach createWindow()`);
    // Update-Test der Build-Server mit Temp-Datenordner
    assert.match(src, /if \(UPDATE_TEST\) app\.setPath\('userData'/);
    assert.match(src, /if \(UPDATE_TEST\) return runUpdateTest\(\);/);
  }
});

test('Kein PowerShell, kein Konsolenprogramm und kein eigener Prozessstart im Update-Weg', () => {
  for (const f of ['app/updater.js', 'admin/updater.js', 'app/main.js', 'admin/main.js']) {
    const code = read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, ''); // ohne Kommentare
    assert.doesNotMatch(code, /powershell|pwsh|cmd\.exe|conhost|robocopy|child_process|spawn\(|detached|\.ps1['"`]/i, f);
  }
});

test('Workflow: Push nur Linux, Windows nur bei Tag oder von Hand, Update-Test für beide Apps und alle Arten', () => {
  const wf = read('.github/workflows/build.yml');
  assert.match(wf, /workflow_dispatch:/);
  assert.match(wf, /tags: \['v\*'\]/);
  assert.match(wf, /\[\[ "\$GITHUB_EVENT_NAME" == "push" && "\$GITHUB_REF" == refs\/tags\/v\* \]\] && R=true/);
  assert.match(wf, /\[\[ "\$R" == "true" \|\| "\$GITHUB_EVENT_NAME" == "workflow_dispatch" \]\] && W=true/);
  assert.match(wf, /if: needs\.tests\.outputs\.windows == 'true'/);
  assert.match(wf, /if: needs\.tests\.outputs\.release == 'true'/);
  // Kern-Kopien in der Linux-CI geprüft
  assert.ok(wf.includes('node app/vendor/sphere-core/scripts/sync.mjs --check . --dest app/vendor/sphere-core'));
  assert.ok(wf.includes('node admin/vendor/sphere-core/scripts/sync.mjs --check . --dest admin/vendor/sphere-core'));
  // Update aus der echten App: LeitDim portabel + Ordner, Lizenzverwaltung portabel
  assert.ok(wf.includes('./app/vendor/sphere-core/ci/windows-update-test.ps1 -Mode portable -App "out/release/LeitDim-$env:VERSION-portable-${{ matrix.arch }}.exe" -AppId leitdim -ExeName LeitDim.exe'));
  assert.ok(wf.includes('./app/vendor/sphere-core/ci/windows-update-test.ps1 -Mode ordner -App "out/release/LeitDim-$env:VERSION-${{ matrix.arch }}-Ordner.zip" -AppId leitdim -ExeName LeitDim.exe -Version $env:VERSION'));
  assert.ok(wf.includes('./admin/vendor/sphere-core/ci/windows-update-test.ps1 -Mode portable -App "out/release/LeitDim-Lizenzen-$env:VERSION-portable-${{ matrix.arch }}.exe" -AppId leitdim-lizenzen -ExeName "LeitDim Lizenzen.exe"'));
  // Veröffentlichen in leitdim-releases mit eigenem Secret, Token nie ausgegeben
  assert.match(wf, /RELEASES_REPO: 2014patrick\/leitdim-releases/);
  assert.match(wf, /secrets\.RELEASES_TOKEN/);
  assert.doesNotMatch(wf, /echo[^\n]*\$\{?(GH_TOKEN|RELEASES_TOKEN|HIER_TOKEN)/);
  assert.ok(wf.includes('release-repo/README.md'));
  assert.ok(wf.includes('lizenzen/gesperrt.json'));
  // Übergang: zusätzlich hier nur, solange dieses Repo öffentlich ist
  assert.match(wf, /\.repository\.private/);
});

test('Release-Notizen 1.2.2: erste Zeile ist der WICHTIG-Hinweis mit dem neuen Download-Ort', () => {
  const first = read('release-notes/1.2.2.md').split('\n')[0];
  assert.equal(
    first,
    'WICHTIG für alle mit Version 1.2.1 oder älter: Dort klappt das automatische Einspielen von Updates unter Windows nicht – das Update wird geladen, aber nach dem Neustart ist wieder die alte Version da. Bitte die neue Version einmal von Hand installieren: LeitDim 1.2.2 von https://github.com/2014patrick/leitdim-releases/releases/latest herunterladen und starten. Deine Daten bleiben erhalten. Ab dieser Version kommen Updates wieder automatisch.',
  );
});

test('README für leitdim-releases: Download, Sperrliste, nur öffentliche Angaben', () => {
  const rr = read('release-repo/README.md');
  assert.match(rr, /https:\/\/github\.com\/2014patrick\/leitdim-releases\/releases\/latest/);
  assert.match(rr, /\(lizenzen\/gesperrt\.json\)/);
  assert.match(rr, /Version 1\.2\.1 oder älter/);
  for (const f of ['release-repo/README.md', 'release-notes/1.2.2.md']) {
    assert.doesNotMatch(read(f), /RELEASES_TOKEN|secret|vendor|sphere-core|workflow|github\.com\/2014patrick\/leitdim(?!-releases)/i, f);
  }
});

test('Microsoft Store (ab 1.3.0): AppX-Ziel, Manifest aus dem Kern, kein eigener Updater im Store', () => {
  const cfg = require(path.join(ROOT, 'app', 'electron-builder.cjs'));
  assert.equal(cfg.appx.customManifestPath, 'appx-manifest.xml');
  assert.equal(cfg.appx.identityName, 'SphereInteractive.LeitDim');
  assert.equal(cfg.appx.publisher, 'CN=99284301-38C6-45B5-9F9A-A3E4F61ED54B');
  assert.deepEqual(cfg.appx.languages, ['de-CH', 'de-DE', 'en-US']);
  for (const f of ['daten.cjs', 'pfade.cjs', 'fs.cjs']) assert.ok(cfg.files.includes(`vendor/sphere-core/electron/suite/${f}`), f);
  const m = read('app/build/appx-manifest.xml');
  assert.match(m, /Erzeugt von sphere-core scripts\/store-manifest\.mjs \(leitdim\)/);
  assert.match(m, /Alias="sphere-leitdim\.exe"/);
  assert.match(m, /<rescap:Capability Name="runFullTrust" \/>/);
  for (const b of ['StoreLogo.png', 'Square44x44Logo.png', 'Square150x150Logo.png', 'Wide310x150Logo.png']) assert.ok(fs.existsSync(path.join(ROOT, 'app/build/appx', b)), b);
  const src = read('app/main.js');
  assert.match(src, /detectMode\(\{ isPackaged: app\.isPackaged, ordner: true \}\)\.kind === 'store'/);
  assert.match(src, /if \(!SMOKE && !IM_STORE\) \{\s*updater = createUpdater/);
  assert.match(src, /update:get', \(\) => \(IM_STORE \? \{ state: 'store' \}/);
  const wf = read('.github/workflows/build.yml');
  assert.match(wf, /electron-builder --win appx --\$\{\{ matrix\.arch \}\}/);
  assert.match(wf, /Send-Assets \$env:GITHUB_REPOSITORY \$env:ALT_ID \$env:HIER_TOKEN 'out\/store'/);
  assert.doesNotMatch(wf, /Send-Assets \$env:RELEASES_REPO[^\n]*out\/store/, 'Store-Paket nie nach leitdim-releases');
});

test('Eigene Daten (ab 1.3.0): Lizenz und Sperrliste im Benutzerordner, einmal geprüft umgezogen', async () => {
  const src = read('app/main.js');
  assert.match(src, /datenOrdnerBereitstellen\(\{ name: 'LeitDim', von: app\.getPath\('userData'\), eintraege: DATEN_EINTRAEGE \}\)/);
  assert.match(src, /const DATEN_EINTRAEGE = \['lizenz\.json', 'sperrliste\.json'\];/);
  assert.match(src, /const licFile = \(\) => datenDatei\('lizenz\.json'\);/);
  assert.match(src, /const banFile = \(\) => datenDatei\('sperrliste\.json'\);/);
  assert.doesNotMatch(src, /getPath\('userData'\), 'lizenz\.json'/);
  // echter Umzug mit der Kopie des Kerns (wie beim ersten Start von 1.3.0)
  const os = require('os');
  const { datenOrdnerBereitstellen } = require(path.join(ROOT, 'app/vendor/sphere-core/electron/suite/daten.cjs'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-daten-'));
  const alt = path.join(home, 'AppData', 'Roaming', 'LeitDim');
  fs.mkdirSync(alt, { recursive: true });
  fs.writeFileSync(path.join(alt, 'lizenz.json'), '{"key":"abc"}');
  fs.writeFileSync(path.join(alt, 'leitdim.log'), 'bleibt');
  const r = await datenOrdnerBereitstellen({ name: 'LeitDim', von: alt, eintraege: ['lizenz.json', 'sperrliste.json'], o: { plattform: 'linux', home, env: {} } });
  assert.equal(r.status, 'umgezogen');
  assert.equal(r.ordner, path.join(home, '.sphere-interactive', 'LeitDim'));
  assert.equal(fs.readFileSync(path.join(r.ordner, 'lizenz.json'), 'utf8'), '{"key":"abc"}');
  assert.ok(!fs.existsSync(path.join(r.ordner, 'leitdim.log')));
  assert.equal(fs.readFileSync(path.join(alt, 'lizenz.json'), 'utf8'), '{"key":"abc"}', 'alter Ort bleibt');
});
