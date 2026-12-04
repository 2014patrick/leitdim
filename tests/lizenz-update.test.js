// Schnelle Tests ohne Electron: Lizenzschlüssel, Sperrliste, Update-Namen und Konsistenz zwischen App und Lizenzverwaltung.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

// updater.js lädt «electron» – für den Test reicht ein Platzhalter.
const origLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === 'electron') return { app: { getPath: () => os.tmpdir(), getVersion: () => '0.0.0' }, net: {} };
  return origLoad.call(this, req, ...rest);
};

const lizenz = require(path.join(ROOT, 'app/lizenz.js'));
const updater = require(path.join(ROOT, 'app/updater.js'));
const { cmpVer } = updater;

test('App und Lizenzverwaltung verwenden identische lizenz.js und updater.js', () => {
  assert.equal(read('app/lizenz.js'), read('admin/lizenz.js'));
  assert.equal(read('app/updater.js'), read('admin/updater.js'));
});

test('Öffentlicher Schlüssel in lizenz.js = lizenzen/public-key.pem', () => {
  const pem = read('lizenzen/public-key.pem').trim();
  assert.equal(lizenz.PUBLIC_KEY.trim(), pem);
  const k = crypto.createPublicKey(pem);
  assert.equal(k.asymmetricKeyType, 'ed25519');
});

test('Lizenz signieren und prüfen (mit Testschlüssel), Manipulation wird erkannt', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const priv = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const pub = publicKey.export({ type: 'spki', format: 'pem' });
  const payload = { v: 1, id: lizenz.makeId(), n: 'Test Person', f: 'Testfirma', e: 'test@example.ch', ed: 'pro', ia: '2026-12-01', ex: null };
  const key = lizenz.sign(payload, priv);
  assert.match(key, /^LD1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);

  const ok = lizenz.verify(key, pub);
  assert.equal(ok.ok, true);
  assert.equal(ok.payload.n, 'Test Person');

  // aus E-Mail-Text mit Zeilenumbrüchen herauslösen
  const imText = `Hallo\n\nDein Schlüssel:\n${key.slice(0, 40)}\n${key.slice(40)}\n\nGruss`;
  assert.equal(lizenz.verify(lizenz.normalise(imText), pub).ok, true);
  assert.equal(lizenz.normalise(`Schlüssel: ${key} Danke!`), key);
  assert.equal(lizenz.normalise(`${key}\nGruss Patrick`), key);

  // Ein Zeichen im Inhalt ändern → ungültig
  const [pre, body, sig] = key.split('.');
  const kaputt = `${pre}.${body.slice(0, -2)}${body.slice(-2) === 'AA' ? 'BB' : 'AA'}.${sig}`;
  assert.equal(lizenz.verify(kaputt, pub).ok, false);

  // Fremder Schlüssel → ungültig mit dem eingebauten öffentlichen Schlüssel
  assert.equal(lizenz.verify(key, lizenz.PUBLIC_KEY).ok, false);
});

test('Ablaufdatum', () => {
  assert.equal(lizenz.isExpired({ ex: null }), false);
  assert.equal(lizenz.isExpired({ ex: '2020-01-01' }), true);
  assert.equal(lizenz.isExpired({ ex: '2999-12-31' }), false);
});

test('Sperrliste lizenzen/gesperrt.json hat das erwartete Format', () => {
  const s = JSON.parse(read('lizenzen/gesperrt.json'));
  assert.equal(s.format, 1);
  assert.ok(Array.isArray(s.gesperrt));
  assert.deepEqual(lizenz.parseBanList(s), s.gesperrt.map((x) => (typeof x === 'string' ? x : x.id)));
});

test('Sperrliste lesen: IDs als Text oder Objekt, unbekanntes Format wird abgelehnt (bisherige Liste gilt weiter)', () => {
  assert.deepEqual(lizenz.parseBanList({ format: 1, gesperrt: ['ABCD-EFGH', { id: 'JKLM-NPQR', datum: '2026-12-01', grund: 'Test' }] }), ['ABCD-EFGH', 'JKLM-NPQR']);
  assert.deepEqual(lizenz.parseBanList({ format: 1, gesperrt: [] }), []);
  assert.deepEqual(lizenz.parseBanList({ format: 1, gesperrt: ['ABCD-EFGH', null, 42, { grund: 'ohne ID' }, '  '] }), ['ABCD-EFGH']);
  for (const kaputt of [null, {}, [], 'text', { gesperrt: [] }, { format: 2, gesperrt: [] }, { format: 1 }, { format: 1, gesperrt: 'ABCD-EFGH' }]) {
    assert.throws(() => lizenz.parseBanList(kaputt), /unbekanntes Format/, JSON.stringify(kaputt));
  }
});

test('Downloads, Updates und Sperrliste kommen aus dem öffentlichen Repo leitdim-releases', () => {
  assert.equal(lizenz.REPO, '2014patrick/leitdim-releases');
  assert.equal(lizenz.SPERRLISTE_URL, 'https://raw.githubusercontent.com/2014patrick/leitdim-releases/main/lizenzen/gesperrt.json');
  assert.equal(updater.REPO, '2014patrick/leitdim-releases');
  assert.equal(updater.DOWNLOAD_PAGE, 'https://github.com/2014patrick/leitdim-releases/releases/latest');
  // Oberflächen: Download-Seite und Lizenz-E-Mail zeigen auf den neuen Ort
  assert.ok(read('app/renderer/app.js').includes("'https://github.com/2014patrick/leitdim-releases/releases/latest'"));
  assert.ok(read('admin/renderer/admin.js').includes("'https://github.com/2014patrick/leitdim-releases/releases/latest'"));
  // Kein alter Ort mehr für Updates, Sperrliste oder Downloads (der Code-Repo-Name nur noch für Tag und Build-Läufe)
  for (const f of ['app/main.js', 'app/updater.js', 'app/lizenz.js', 'app/renderer/app.js', 'admin/updater.js', 'admin/lizenz.js', 'admin/renderer/admin.js']) {
    assert.doesNotMatch(read(f), /2014patrick\/leitdim(?!-releases)/, f);
  }
  const adm = read('admin/main.js');
  assert.match(adm, /const CODE_REPO = '2014patrick\/leitdim';/);
  assert.match(adm, /\/repos\/\$\{CODE_REPO\}\/git\/refs/); // Version = Tag im Code-Repo
  assert.match(adm, /\/repos\/\$\{REPO\}\/contents\/\$\{BAN_PATH\}/); // Sperrliste im Releases-Repo
  assert.doesNotMatch(adm, /\/repos\/\$\{REPO\}\/git\/refs/);
});

test('Versionsvergleich für Updates', () => {
  assert.ok(cmpVer('1.2.1', '1.2.0') > 0);
  assert.ok(cmpVer('1.10.0', '1.9.9') > 0);
  assert.equal(cmpVer('1.2.0', '1.2.0'), 0);
  assert.ok(cmpVer('1.2.0', '1.3.0') < 0);
});

test('Dateinamen der Builds passen zu dem, was der Updater sucht', () => {
  const app = require(path.join(ROOT, 'app/electron-builder.cjs'));
  const admin = require(path.join(ROOT, 'admin/electron-builder.cjs'));
  const fill = (pat, v, arch) => pat.replace('${version}', v).replace('${arch}', arch);
  for (const arch of ['x64', 'arm64']) {
    assert.equal(fill(app.portable.artifactName, '1.2.3', arch), updater.assetName('LeitDim', '1.2.3', 'portable', arch));
    assert.equal(fill(admin.portable.artifactName, '1.2.3', arch), updater.assetName('LeitDim-Lizenzen', '1.2.3', 'portable', arch));
  }
  assert.equal(updater.assetName('LeitDim', '1.2.3', 'ordner', 'x64'), 'LeitDim-1.2.3-x64-Ordner.zip');
  const wf = read('.github/workflows/build.yml');
  assert.match(wf, /LeitDim-\$v-\$a-Ordner\.zip/); // so baut der Workflow die Ordner-Version
  // und genau diese Namen prüft er vor dem Veröffentlichen
  assert.ok(wf.includes('for n in "LeitDim-$V-$a-Ordner.zip" "LeitDim-$V-portable-$a.exe" "LeitDim-Lizenzen-$V-portable-$a.exe"'));
});

test('App und Lizenzverwaltung haben dieselbe Version', () => {
  const a = JSON.parse(read('app/package.json'));
  const b = JSON.parse(read('admin/package.json'));
  assert.equal(a.version, b.version);
  assert.match(a.version, /^\d+\.\d+\.\d+$/);
});
