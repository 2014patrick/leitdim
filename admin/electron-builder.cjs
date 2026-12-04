// electron-builder-Konfiguration für die LeitDim-Lizenzverwaltung
const onWindows = process.platform === 'win32';
module.exports = {
  appId: 'com.patrickthommen.leitdim.lizenzen',
  productName: 'LeitDim Lizenzen',
  copyright: '© 2026 Patrick Thommen',
  directories: { output: 'dist', buildResources: 'build' },
  // Nur der Code des Update-Kerns kommt ins Paket – nie ci/, scripts/ oder SPHERE-CORE.json der Kopie.
  files: ['main.js', 'preload.js', 'lizenz.js', 'updater.js', 'renderer/**/*', 'vendor/sphere-core/electron/update/**/*', 'package.json'],
  asar: true,
  electronLanguages: ['de', 'en-US'],
  win: { target: ['portable'], icon: 'build/icon.ico', signAndEditExecutable: onWindows },
  // unpackDirName: true = eigener Entpack-Ordner pro Start (Pflicht für den Update-Helfer, siehe app/electron-builder.cjs)
  portable: { artifactName: 'LeitDim-Lizenzen-${version}-portable-${arch}.exe', unpackDirName: true },
  afterPack: onWindows ? undefined : './build/afterPack.js',
  publish: null,
};
