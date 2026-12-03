// Schnelle Tests ohne Electron: Rechenkern gegen bekannte Schul-/Musteraufgaben (WBZ, NIN 2025).
// Start: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
require(path.join(ROOT, 'app/renderer/data.js'));
require(path.join(ROOT, 'app/renderer/calc.js'));
const LD = globalThis.LD;

const near = (ist, soll, tol, was) =>
  assert.ok(Math.abs(ist - soll) <= tol, `${was}: ${ist} statt ${soll} (±${tol})`);

function rechne(inp) {
  const r = LD.compute(inp);
  assert.ok(r.ok, 'Berechnung fehlgeschlagen: ' + (r.error || ''));
  return r;
}

test('Muster 1a: PVC 3L+PE auf Wand, 38 A, 40 m → 6 mm²', () => {
  const r = rechne({ netz: '3', leiter: '3LPE', last: { mode: 'I', I_B: 38 }, basis: 'IB', schutz: { typ: 'gG', In: 160 }, material: 'cu', isolation: 'pvc', verlegeart: 'C', laenge: 40, haeufung: { methode: 'tab21', anordnung: 1, anzahl: 1 }, ik: { modus: 'keine' } });
  assert.equal(r.tableNo, 6);
  assert.equal(r.rec.S, 6);
  assert.equal(r.sel.Itab, 41);
  near(r.sel.du, 2.34, 0.02, 'Spannungsfall %');
});

test('Aufgabe 2: VPE 3L+N+PE Kanal B2, 20 Stromkreise, 12.5 A, 80 m → 4 mm²', () => {
  const r = rechne({ netz: '3', leiter: '3LNPE', last: { mode: 'I', I_B: 12.5 }, basis: 'IB', schutz: { typ: 'LS', char: 'C', In: 'auto' }, material: 'cu', isolation: 'xlpe', verlegeart: 'B2', laenge: 80, haeufung: { methode: 'tab21', anordnung: 1, anzahl: 20 } });
  assert.equal(r.tableNo, 7);
  assert.equal(r.kH, 0.38);
  assert.equal(r.In, 13);
  assert.equal(r.rec.S, 4);
});

test('Aufgabe 3: einadrig flach, 200 A, 40 °C, kG 0.85 → 95 mm², PE 50 mm²', () => {
  const r = rechne({ netz: '3', leiter: '3LPE', last: { mode: 'I' }, basis: 'IN', schutz: { typ: 'gG', In: 200 }, material: 'cu', isolation: 'pvc', verlegeart: 'F', fAnordnung: 'flat', temp: 40, kG: 0.85, laenge: 10, haeufung: { methode: 'tab21', anordnung: 4, anzahl: 4 } });
  assert.equal(r.tableNo, 12);
  assert.equal(r.kT, 0.87);
  assert.equal(r.kH, 0.77);
  assert.equal(r.rec.S, 95);
  assert.match(LD.cableDesignation(r, r.rec), /95 mm² \+ PE 50 mm²/);
});

test('Aufgabe 4: PVC Kanal B2, nicht gleichzeitig (kGH), 40 A → 16 mm²', () => {
  const r = rechne({ netz: '3', leiter: '3LNPE', last: { mode: 'I' }, basis: 'IN', schutz: { typ: 'gG', In: 40 }, material: 'cu', isolation: 'pvc', verlegeart: 'B2', laenge: 10, haeufung: { methode: 'tab38', anordnung: 1, anzahl: 20 } });
  assert.equal(r.kH, 0.7);
  assert.equal(r.rec.S, 16);
});

test('Aufgabe 5: gelochte Wanne mit 3 weiteren (E), 85 A → 35 mm²', () => {
  const r = rechne({ netz: '3', leiter: '3LPE', last: { mode: 'I', I_B: 85 }, basis: 'IB', schutz: { typ: 'gG', In: 100 }, material: 'cu', isolation: 'pvc', verlegeart: 'E', laenge: 10, haeufung: { methode: 'tab21', anordnung: 4, anzahl: 4 } });
  assert.equal(r.tableNo, 12);
  assert.equal(r.rec.S, 35);
});

test('Kurzschluss 16 mm², gG 160 A, Ik 1550 A → Leiter hält 3.24 s, Sicherung 0.97 s', () => {
  const r = rechne({ netz: '3', leiter: '3LPE', last: { mode: 'I', I_B: 58 }, basis: 'IB', schutz: { typ: 'gG', In: 160 }, material: 'cu', isolation: 'pvc', verlegeart: 'B2', laenge: 20, querschnitt: 16, kreisTyp: 'end', ik: { modus: 'ende', ikEnde: 1550 } });
  near(r.sel.IkK, 1023, 2, 'Ik korrigiert');
  near(r.sel.tCond, 3.24, 0.02, 'zulässige Zeit Leiter');
  near(r.sel.tTrip, 0.97, 0.03, 'Ausschaltzeit gG 160 A');
  assert.equal(r.sel.okShort, true);
});

test('MC1b: 6 mm² hält Kurzschluss nicht → 10 mm² massgebend', () => {
  const r = rechne({ netz: '3', leiter: '3LPE', last: { mode: 'I', I_B: 38 }, basis: 'IB', schutz: { typ: 'gG', In: 160 }, material: 'cu', isolation: 'pvc', verlegeart: 'C', laenge: 40, querschnitt: 6, kreisTyp: 'end', ik: { modus: 'ende', ikEnde: 1500 } });
  assert.equal(r.sel.okShort, false);
  assert.equal(r.rec.S, 10);
  assert.ok(r.governing.includes('Kurzschlussschutz'));
});

test('Steckdosenkreis C13 mit RCD: 2.5 mm², Fehlerschutz erfüllt', () => {
  const r = rechne({ netz: '1', leiter: 'LNPE', last: { mode: 'I', I_B: 10 }, basis: 'IN', schutz: { typ: 'LS', char: 'C', In: 13, icn_kA: 6 }, material: 'cu', isolation: 'pvc', verlegeart: 'B2', laenge: 25, kreisTyp: 'sd', rcd: { idn_mA: 30 }, haeufung: { methode: 'tab21', anordnung: 1, anzahl: 3 }, ik: { modus: 'anfang', ik1: 800, ikMax_kA: 5.1 } });
  assert.equal(r.tableNo, 4);
  assert.equal(r.rec.S, 2.5);
  assert.equal(r.sel.okFault, true);
  near(r.sel.du, 1.85, 0.02, 'Spannungsfall %');
});

test('gG-Kennlinien: Ausschaltströme 0.4 s / 5 s', () => {
  near(LD.fuseCurrentAt(16, 5), 47, 1, 'gG 16 A bei 5 s');
  near(LD.fuseCurrentAt(16, 0.4), 81, 1, 'gG 16 A bei 0.4 s');
  near(LD.fuseCurrentAt(63, 5), 212, 2, 'gG 63 A bei 5 s');
});

test('Beispielprojekt: alle Stromkreise rechnen ohne Fehler', () => {
  const p = JSON.parse(fs.readFileSync(path.join(ROOT, 'beispiel/Beispiel MFH Sonnenweg 12.leitdim'), 'utf8'));
  assert.ok(Array.isArray(p.circuits) && p.circuits.length > 0);
  for (const c of p.circuits) {
    const r = LD.compute(c, p.settings);
    assert.ok(r.ok, `Stromkreis «${c.name || c.bez || '?'}»: ${r.error || ''}`);
  }
});
