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
const { cmpVer } = require(path.join(ROOT, 'app/updater.js'));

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
  assert.equal(app.portable.artifactName, 'LeitDim-${version}-portable-${arch}.exe');
  assert.equal(admin.portable.artifactName, 'LeitDim-Lizenzen-${version}-portable-${arch}.exe');
  const upd = read('app/updater.js');
  assert.match(upd, /\$\{prefix\}-\$\{[^}]+\}-portable-\$\{[^}]+\}\.exe/);
  assert.match(upd, /\$\{prefix\}-\$\{[^}]+\}-\$\{[^}]+\}-Ordner\.zip/);
  assert.match(read('.github/workflows/build.yml'), /LeitDim-\$v-\$a-Ordner\.zip/);
});

test('App und Lizenzverwaltung haben dieselbe Version', () => {
  const a = JSON.parse(read('app/package.json'));
  const b = JSON.parse(read('admin/package.json'));
  assert.equal(a.version, b.version);
  assert.match(a.version, /^\d+\.\d+\.\d+$/);
});
