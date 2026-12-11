'use strict';
// Uninstall-Einträge pro Benutzer (HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall) lesen – ohne
// Zusatzmodule. «reg export» schreibt eine .reg-Datei in UTF-16: so kommen Umlaute in Pfaden (C:\Users\Jürg\…)
// richtig an. «reg query» gibt bei umgeleiteter Ausgabe die OEM-Codepage aus (CP850 …) – dafür gibt es in Node
// keinen Decoder.
// reg.exe ist ein Konsolenprogramm: es wird nie losgelöst gestartet (wie im Update-Kern), sondern normal mit
// Zeitlimit und verstecktem Fenster, das Ergebnis landet in einer eigenen Temp-Datei, die danach gelöscht wird.

const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const fs = require('./fs.cjs');
const { windowsPfadPruefen } = require('./pfade.cjs');

const UNINSTALL_SCHLUESSEL = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall';
const MAX_EXPORT = 16 * 1024 * 1024;

/** Text einer .reg-Datei (UTF-16 mit BOM, sonst UTF-8). */
function regTextDekodieren(buf) {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.subarray(3).toString('utf8');
  return buf.toString('utf8');
}

function zeichenketteLesen(s, start) {
  // s[start] === '"' – liest bis zum schliessenden Anführungszeichen, \\ und \" als Escape
  let out = '';
  for (let i = start + 1; i < s.length; i++) {
    const c = s[i];
    if (c === '\\' && i + 1 < s.length) {
      out += s[i + 1];
      i++;
    } else if (c === '"') {
      return { wert: out, ende: i + 1 };
    } else {
      out += c;
    }
  }
  return null;
}

function hexBytes(s) {
  const t = s.replace(/[\s\\]/g, '');
  if (!t) return Buffer.alloc(0);
  if (!/^[0-9a-fA-F]{2}(,[0-9a-fA-F]{2})*,?$/.test(t)) return null;
  return Buffer.from(t.split(',').filter(Boolean).map((h) => parseInt(h, 16)));
}

const ohneNull = (s) => s.replace(/\u0000+$/, '');

function datenLesen(roh) {
  if (roh.startsWith('"')) {
    const z = zeichenketteLesen(roh, 0);
    return z ? { typ: 'REG_SZ', wert: z.wert } : null;
  }
  let m = /^dword:([0-9a-fA-F]{8})$/.exec(roh);
  if (m) return { typ: 'REG_DWORD', wert: parseInt(m[1], 16) };
  m = /^hex(?:\(([0-9a-fA-F]+)\))?:(.*)$/s.exec(roh);
  if (m) {
    const art = m[1] === undefined ? 3 : parseInt(m[1], 16);
    const b = hexBytes(m[2]);
    if (!b) return null;
    if (art === 2) return { typ: 'REG_EXPAND_SZ', wert: ohneNull(b.toString('utf16le')) };
    if (art === 1) return { typ: 'REG_SZ', wert: ohneNull(b.toString('utf16le')) };
    if (art === 7) return { typ: 'REG_MULTI_SZ', wert: ohneNull(b.toString('utf16le')).split('\u0000') };
    if (art === 0xb && b.length === 8) return { typ: 'REG_QWORD', wert: b.readBigUInt64LE(0) };
    return { typ: 'REG_BINARY', wert: b };
  }
  return null;
}

/**
 * Liest eine .reg-Datei (Windows Registry Editor Version 5.00). Ergebnis: Map Schlüssel → Map Name → { typ, wert }.
 * Name «» = Standardwert («@»). Löschzeilen und Unbekanntes werden übergangen.
 */
function regDateiParsen(text) {
  const schluessel = new Map();
  const zeilen = String(text).split(/\r?\n/);
  let aktuell = null;
  for (let i = 0; i < zeilen.length; i++) {
    let z = zeilen[i];
    if (!z.trim() || z.startsWith(';')) continue;
    if (z.startsWith('[')) {
      const ende = z.lastIndexOf(']');
      const name = ende > 0 ? z.slice(1, ende) : '';
      if (!name || name.startsWith('-')) {
        aktuell = null;
        continue;
      }
      aktuell = new Map();
      schluessel.set(name, aktuell);
      continue;
    }
    if (!aktuell) continue;
    // Fortsetzungszeilen (lange Hex-Werte enden mit «\»)
    while (/=hex(?:\([0-9a-fA-F]+\))?:/.test(z) && /\\\s*$/.test(z) && i + 1 < zeilen.length) {
      z = z.replace(/\\\s*$/, '') + zeilen[++i].trim();
    }
    let name;
    let rest;
    if (z.startsWith('@=')) {
      name = '';
      rest = z.slice(2);
    } else if (z.startsWith('"')) {
      const n = zeichenketteLesen(z, 0);
      if (!n || z[n.ende] !== '=') continue;
      name = n.wert;
      rest = z.slice(n.ende + 1);
    } else {
      continue;
    }
    if (rest === '-') continue;
    const d = datenLesen(rest);
    if (d) aktuell.set(name, d);
  }
  return schluessel;
}

/** %NAME% in REG_EXPAND_SZ mit Umgebungsvariablen ersetzen (unbekannte bleiben stehen). */
function erweitern(s, env = process.env) {
  return s.replace(/%([A-Za-z0-9_()]{1,40})%/g, (ganz, n) => {
    const k = Object.keys(env).find((x) => x.toLowerCase() === n.toLowerCase());
    return k && typeof env[k] === 'string' ? env[k] : ganz;
  });
}

/** Uninstall-Einträge aus einer gelesenen .reg-Datei (nur Text-Werte, die der Verbund braucht). */
function deinstallationsEintraegeAus(karte, { env = process.env } = {}) {
  const out = [];
  for (const [schluessel, werte] of karte) {
    if (!/\\Uninstall\\[^\\]+$/i.test(schluessel)) continue;
    const text = (n) => {
      const w = werte.get(n);
      if (!w || (w.typ !== 'REG_SZ' && w.typ !== 'REG_EXPAND_SZ') || typeof w.wert !== 'string') return null;
      const v = w.typ === 'REG_EXPAND_SZ' ? erweitern(w.wert, env) : w.wert;
      return v.length <= 2048 ? v : null;
    };
    const anzeigename = text('DisplayName');
    if (!anzeigename) continue;
    out.push(
      Object.freeze({
        schluessel: schluessel.split('\\').pop(),
        anzeigename,
        version: text('DisplayVersion'),
        herausgeber: text('Publisher'),
        ort: text('InstallLocation'),
        symbol: text('DisplayIcon'),
        deinstallieren: text('UninstallString'),
      }),
    );
  }
  return out;
}

function regExe(env = process.env) {
  const sys = env.SystemRoot || env.SYSTEMROOT || env.windir || 'C:\\Windows';
  const r = windowsPfadPruefen(sys, { ordner: true });
  return path.win32.join(r.ok ? r.pfad : 'C:\\Windows', 'System32', 'reg.exe');
}

function standardAusfuehren(datei, args, optionen) {
  return new Promise((resolve, reject) => {
    execFile(datei, args, optionen, (err, stdout, stderr) => (err ? reject(Object.assign(err, { stderr })) : resolve({ stdout, stderr })));
  });
}

/**
 * Liest die Uninstall-Einträge des Benutzers (nur Windows). Bei jedem Fehler: leere Liste (der Verbund findet
 * Apps dann über ihre Registrierung und die Standard-Orte).
 */
async function deinstallationsEintraege({
  plattform = process.platform,
  env = process.env,
  ausfuehren = standardAusfuehren,
  tmp = os.tmpdir(),
  zeitlimitMs = 15000,
} = {}) {
  if (plattform !== 'win32') return [];
  let dir;
  try {
    dir = fs.mkdtempSync(path.join(tmp, 'sphere-verbund-'));
    const datei = path.join(dir, 'uninstall.reg');
    await ausfuehren(regExe(env), ['export', UNINSTALL_SCHLUESSEL, datei, '/y'], { windowsHide: true, timeout: zeitlimitMs, maxBuffer: 1024 * 1024 });
    const st = fs.lstatSync(datei);
    if (!st.isFile() || st.size > MAX_EXPORT) return [];
    return deinstallationsEintraegeAus(regDateiParsen(regTextDekodieren(fs.readFileSync(datei))), { env });
  } catch {
    return [];
  } finally {
    if (dir) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* egal */
      }
    }
  }
}

module.exports = {
  UNINSTALL_SCHLUESSEL,
  regTextDekodieren,
  regDateiParsen,
  deinstallationsEintraegeAus,
  deinstallationsEintraege,
  erweitern,
  regExe,
};
