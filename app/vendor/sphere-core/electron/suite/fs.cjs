'use strict';
// Dateizugriff des Verbund-Kerns – in Electron OHNE die ASAR-Sonderbehandlung (gleich wie electron/update/fs.cjs).
//
// Electron behandelt im normalen «fs» jede Datei namens *.asar als Archiv bzw. Ordner. Die Ordner-Version jeder
// Electron-App enthält resources\app.asar: Beim Entpacken meldet fs «Invalid package …\app.asar» (die Datei entsteht
// erst), eine fertige app.asar erscheint beim Prüfen und Kopieren als Ordner. «original-fs» ist das unveränderte fs von
// Node (mit promises, Streams, constants). Ausserhalb von Electron (Node, Tests) gibt es nur node:fs.
// Der Modulname steht in einer Variablen, damit Bündler (esbuild) ihn nicht auflösen wollen.

const ORIGINAL_FS = 'original-fs';

function load() {
  if (process.versions && process.versions.electron) {
    try {
      return require(ORIGINAL_FS);
    } catch {
      /* ältere Electron-Varianten ohne original-fs: dann node:fs */
    }
  }
  return require('node:fs');
}

module.exports = load();
