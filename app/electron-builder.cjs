// electron-builder-Konfiguration für LeitDim
// Unter Windows (GitHub-VM) setzt electron-builder Icon/Version selbst; unter Linux übernimmt build/afterPack.js.
const onWindows = process.platform === 'win32';
module.exports = {
  appId: 'com.patrickthommen.leitdim',
  productName: 'LeitDim',
  copyright: '© 2026 Patrick Thommen',
  directories: { output: 'dist', buildResources: 'build' },
  // Nur der Code des Update-Kerns kommt ins Paket – nie ci/, scripts/ oder SPHERE-CORE.json der Kopie.
  files: ['main.js', 'preload.js', 'lizenz.js', 'updater.js', 'renderer/**/*', 'vendor/sphere-core/electron/update/**/*', 'package.json'],
  asar: true,
  electronLanguages: ['de', 'en-US'],
  win: {
    target: ['dir', 'portable'],
    icon: 'build/icon.ico',
    signAndEditExecutable: onWindows,
  },
  portable: {
    artifactName: 'LeitDim-${version}-portable-${arch}.exe',
    // true = bei jedem Start ein eigener Entpack-Ordner (%TEMP%\nsXXXX.tmp\app). Pflicht für den Update-Helfer:
    // mit einem festen Ordner würde der Neustart ihn überschreiben, während der Helfer noch daraus läuft.
    unpackDirName: true,
    splashImage: 'build/splash.bmp',
  },
  afterPack: onWindows ? undefined : './build/afterPack.js',
  publish: null,
};
