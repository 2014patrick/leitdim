'use strict';
// Link-Protokoll (zenit://, planwerk://, folio://) pro Benutzer registrieren – HKCU\Software\Classes\<schema>.
//
// Befehl: "<exe>" -- "%1"   («--»: Chromium wertet danach keine Schalter mehr aus; ein Link mit eingeschleustem
// «" --gpu-launcher=…» bleibt so ein gewöhnliches Argument. Electron blockiert zusätzlich Schalter nach einem Link.)
//
// Regeln
// - Nur Windows, nur gepackte Versionen (installer/portable/ordner), nur Apps mit Schema im Katalog.
// - Installierte Version: trägt sich immer ein (auch über ältere Einträge ohne «--»).
// - Portable/Ordner-Version: nur, wenn kein anderes, noch vorhandenes Programm eingetragen ist – so gewinnt die
//   installierte Version und zwei Kopien wechseln sich nicht bei jedem Start ab.
// - Mail registriert kein eigenes Schema und übernimmt nie «mailto:» (Standard-Mail-App wählt der Benutzer in
//   Windows; Programme können das ohnehin nicht mehr setzen).
// Innerhalb des Verbunds braucht es die Registrierung nicht: der Verbund startet die geprüfte EXE direkt.

const fs = require('./fs.cjs');
const { katalogEintrag } = require('./katalog.cjs');
const { lokalerPfadPruefen, gleicherPfad } = require('./pfade.cjs');

const PROTOKOLL_ARGUMENTE = Object.freeze(['--']);

/** Befehlszeile für HKCU\Software\Classes\<schema>\shell\open\command (auch für Nicht-Electron-Apps). */
function protokollBefehl(exe) {
  const p = lokalerPfadPruefen(exe, { plattform: 'win32', endungen: ['.exe'] });
  if (!p.ok) throw new Error(`Programmpfad ungültig (${p.grund})`);
  return `"${p.pfad}" -- "%1"`;
}

/**
 * Registriert das Link-Protokoll der eigenen App (Electron: app.setAsDefaultProtocolClient → HKCU).
 * Ergebnis { registriert: boolean, grund }.
 */
async function protokollRegistrieren({ electronApp, app, exe, art, plattform = process.platform, existiert = fs.existsSync }) {
  const e = katalogEintrag(app);
  if (!e || !e.schema) return { registriert: false, grund: 'kein Link-Schema' };
  if (plattform !== 'win32') return { registriert: false, grund: 'nur unter Windows' };
  if (!['installer', 'portable', 'ordner'].includes(art)) return { registriert: false, grund: 'keine gepackte Version' };
  const p = lokalerPfadPruefen(exe, { plattform, endungen: ['.exe'] });
  if (!p.ok || !e.exeMuster.test(p.pfad.split('\\').pop()) || !existiert(p.pfad)) return { registriert: false, grund: 'Programm ungültig' };
  try {
    if (electronApp.isDefaultProtocolClient(e.schema, p.pfad, [...PROTOKOLL_ARGUMENTE])) return { registriert: true, grund: 'schon eingetragen' };
  } catch {
    /* dann neu eintragen */
  }
  if (art !== 'installer') {
    let info = null;
    try {
      info = await electronApp.getApplicationInfoForProtocol(`${e.schema}://`);
    } catch {
      info = null;
    }
    const anderes = info && typeof info.path === 'string' && info.path && !gleicherPfad(info.path, p.pfad, plattform);
    if (anderes && lokalerPfadPruefen(info.path, { plattform }).ok && existiert(info.path)) {
      return { registriert: false, grund: 'andere Version ist eingetragen' };
    }
  }
  let ok = false;
  try {
    ok = electronApp.setAsDefaultProtocolClient(e.schema, p.pfad, [...PROTOKOLL_ARGUMENTE]) === true;
  } catch {
    ok = false;
  }
  return { registriert: ok, grund: ok ? 'eingetragen' : 'fehlgeschlagen' };
}

/** Entfernt die Registrierung, wenn sie auf dieses Programm zeigt. */
function protokollEntfernen({ electronApp, app, exe, plattform = process.platform }) {
  const e = katalogEintrag(app);
  if (!e || !e.schema || plattform !== 'win32') return false;
  try {
    return electronApp.removeAsDefaultProtocolClient(e.schema, exe, [...PROTOKOLL_ARGUMENTE]) === true;
  } catch {
    return false;
  }
}

module.exports = { PROTOKOLL_ARGUMENTE, protokollBefehl, protokollRegistrieren, protokollEntfernen };
