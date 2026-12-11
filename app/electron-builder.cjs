// electron-builder-Konfiguration für LeitDim
// Unter Windows (GitHub-VM) setzt electron-builder Icon/Version selbst; unter Linux übernimmt build/afterPack.js.
const onWindows = process.platform === 'win32';
module.exports = {
  appId: 'com.patrickthommen.leitdim',
  productName: 'LeitDim',
  copyright: '© 2026 Patrick Thommen',
  directories: { output: 'dist', buildResources: 'build' },
  // Nur der Code des Update-Kerns kommt ins Paket – nie ci/, scripts/ oder SPHERE-CORE.json der Kopie.
  // Vom Verbund-Kern nur der Datenordner (daten.cjs mit pfade.cjs und fs.cjs) – LeitDim hat keine App-Leiste.
  files: [
    'main.js', 'preload.js', 'lizenz.js', 'updater.js', 'renderer/**/*', 'vendor/sphere-core/electron/update/**/*',
    'vendor/sphere-core/electron/suite/daten.cjs', 'vendor/sphere-core/electron/suite/pfade.cjs', 'vendor/sphere-core/electron/suite/fs.cjs',
    'package.json',
  ],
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
  // Microsoft Store (sphere-core docs/store.md): `npm run dist:store` baut unsignierte .appx – Microsoft signiert sie bei
  // der Einreichung. Manifest aus dem Katalog des Kerns (scripts/store-manifest.mjs → build/appx-manifest.xml, Alias
  // sphere-leitdim.exe), Bilder aus build/icon.png (scripts/store-bilder.py → build/appx/).
  // Identität: Publisher des Partner-Center-Kontos «Sphere Interactive»; Name «LeitDim» reserviert (11.12.2026, Store-ID 9N5Q9WZPSG5P); identityName wie im Partner Center.
  appx: {
    artifactName: 'LeitDim-Store-${arch}.${ext}',
    customManifestPath: 'appx-manifest.xml',
    identityName: 'SphereInteractive.LeitDim',
    publisher: 'CN=99284301-38C6-45B5-9F9A-A3E4F61ED54B',
    publisherDisplayName: 'Sphere Interactive',
    applicationId: 'LeitDim',
    displayName: 'LeitDim',
    backgroundColor: 'transparent',
    languages: ['de-CH', 'de-DE', 'en-US'],
    minVersion: '10.0.17763.0',
    maxVersionTested: '10.0.26100.0',
  },
  afterPack: onWindows ? undefined : './build/afterPack.js',
  publish: null,
};
