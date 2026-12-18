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

// Funktionserhalt im Brandfall – Vergleich mit dem Dätwyler QB-Tool 2024 (Blatt «Berechnung» und
// «Querschnitt ist gegeben», Beispielwerte aus dem Tool)
const FE_BASIS = { netz: '3', leiter: '3LNPE', last: { mode: 'P', P_kW: 15, cosphi: 0.8, eta: 1 }, basis: 'IB', schutz: { typ: 'gG', In: 'auto' }, material: 'cu', isolation: 'pvc', verlegeart: 'C', haeufung: { methode: 'tab21', anordnung: 1, anzahl: 1 }, ik: { modus: 'keine' } };

test('Funktionserhalt: Mindestquerschnitte wie Dätwyler-Tool (150 m, 40 m heiss, 4,5 %)', () => {
  const r = rechne({ ...FE_BASIS, laenge: 150, fe: { aktiv: true, laenge: 40, duMax: 4.5, faktoren: 'worst', klasse: '' } });
  near(r.Ib, 27.063293868263706, 1e-9, 'I_B');
  const k = Object.fromEntries(r.fe.classes.map((x) => [x.k, x]));
  near(k.E30.F, 1.9893333333333334, 1e-12, 'Faktor E30');
  near(k.E60.F, 2.1253333333333337, 1e-12, 'Faktor E60');
  near(k.E90.F, 2.208, 1e-12, 'Faktor E90');
  near(k.E30.Smin, 10.7183908045977, 1e-9, 'Mindestquerschnitt E30');
  near(k.E60.Smin, 11.451149425287356, 1e-9, 'Mindestquerschnitt E60');
  near(k.E90.Smin, 11.89655172413793, 1e-9, 'Mindestquerschnitt E90');
  assert.deepEqual(r.fe.classes.map((x) => x.Sstd), [16, 16, 16]);
  // nur Anzeige: beeinflusst die Empfehlung nicht
  const ohne = rechne({ ...FE_BASIS, laenge: 150 });
  assert.equal(r.rec.S, ohne.rec.S);
  assert.equal(r.sel.okFire, null);
});

test('Funktionserhalt: Spannungsfall bei gegebenem Querschnitt wie Dätwyler-Tool (16 mm², 100 m, 25 m heiss)', () => {
  const r = rechne({ ...FE_BASIS, laenge: 100, querschnitt: 16, fe: { aktiv: true, laenge: 25, duMax: 4.5 } });
  assert.equal(r.sel.S, 16);
  near(r.sel.du20 / 100 * 400, 4.0409482758620685, 1e-9, 'ΔU 20 °C in V');
  near(r.sel.feDu.E30, 1.9472319504310342, 1e-9, 'Δu E30 %');
  near(r.sel.feDu.E60, 2.0760371767241374, 1e-9, 'Δu E60 %');
  near(r.sel.feDu.E90, 2.1543305495689658, 1e-9, 'Δu E90 %');
});

test('Funktionserhalt: Anforderung E90 ist Nachweis – Empfehlung mindestens Mindestquerschnitt', () => {
  const ohne = rechne({ ...FE_BASIS, laenge: 150 });
  const r = rechne({ ...FE_BASIS, laenge: 150, fe: { aktiv: true, laenge: 40, duMax: 4.5, klasse: 'E90' } });
  assert.ok(ohne.rec.S < 16, 'ohne Funktionserhalt kleiner');
  assert.equal(r.rec.S, 16);
  assert.ok(r.governing.includes('Funktionserhalt E90'));
  const z = r.rows.find((x) => x.S === 10);
  assert.equal(z.okFire, false);
  assert.equal(z.okAll, false);
  // manuell zu klein gewählt → Warnung
  const m = rechne({ ...FE_BASIS, laenge: 150, querschnitt: 10, fe: { aktiv: true, laenge: 40, duMax: 4.5, klasse: 'E90' } });
  assert.ok(m.warn.some((w) => w.includes('Funktionserhalt E90')));
});

test('Funktionserhalt: praxisnahe Faktoren wie Tabelle Dätwyler (50:50 → 1,79 / 2,67)', () => {
  const r = rechne({ ...FE_BASIS, laenge: 100, fe: { aktiv: true, laenge: 50, duMax: 4.5, faktoren: 'praxis' } });
  const k = Object.fromEntries(r.fe.classes.map((x) => [x.k, x.F]));
  near(k.E30, 1.79, 0.006, 'E30 50:50');
  near(k.E90, 2.67, 0.006, 'E90 50:50');
  const w = rechne({ ...FE_BASIS, laenge: 100, fe: { aktiv: true, laenge: 10, duMax: 4.5 } });
  const kw = Object.fromEntries(w.fe.classes.map((x) => [x.k, x.F]));
  near(kw.E30, 1.37, 0.006, 'Worst Case E30 90:10');
  near(kw.E90, 1.45, 0.006, 'Worst Case E90 90:10');
});

test('Funktionserhalt: ohne Länge ganze Leitung heiss, Länge > L begrenzt, Al nicht berechnet, Vorbelastung zählt', () => {
  const g = rechne({ ...FE_BASIS, laenge: 80, fe: { aktiv: true, laenge: '', duMax: 4.5 } });
  assert.equal(g.fe.p, 1);
  near(g.fe.classes[0].F, 4.71, 1e-12, 'F100 E30');
  const l = rechne({ ...FE_BASIS, laenge: 80, fe: { aktiv: true, laenge: 120, duMax: 4.5 } });
  assert.equal(l.fe.p, 1);
  assert.ok(l.warn.some((w) => w.includes('grösser als die Leitungslänge')));
  const al = rechne({ ...FE_BASIS, material: 'al', laenge: 80, fe: { aktiv: true, laenge: 40, duMax: 4.5, klasse: 'E30' } });
  assert.equal(al.fe.cu, false);
  assert.ok(al.rows.every((x) => x.okFire === undefined));
  assert.ok(al.warn.some((w) => w.includes('nicht geprüft')));
  const v = rechne({ ...FE_BASIS, laenge: 150, du: { vor: 1.5 }, fe: { aktiv: true, laenge: 40, duMax: 4.5 } });
  near(v.fe.classes[0].Smin, 10.7183908045977 * 4.5 / 3, 1e-9, 'E30 mit 1,5 % Vorbelastung');
  near(v.sel.feDu.E30, 1.5 + v.sel.du20 * v.fe.classes[0].F, 1e-12, 'Δu Brand inkl. Vorbelastung');
  const zu = rechne({ ...FE_BASIS, laenge: 150, du: { vor: 5 }, fe: { aktiv: true, laenge: 40, duMax: 4.5 } });
  assert.equal(zu.fe.classes[0].Smin, Infinity);
  assert.equal(zu.fe.classes[0].Sstd, null);
  // ausgeschaltet: keine Felder, keine Änderung
  const aus = rechne({ ...FE_BASIS, laenge: 150, fe: { aktiv: false, klasse: 'E90' } });
  assert.equal(aus.sel.okFire, undefined);
  assert.equal(aus.rec.S, rechne({ ...FE_BASIS, laenge: 150 }).rec.S);
});

test('Funktionserhalt: Wechselstrom 230 V (Faktor 2) und parallele Leiter', () => {
  const r = rechne({ ...FE_BASIS, netz: '1', leiter: 'LNPE', last: { mode: 'I', I_B: 10, cosphi: 1 }, laenge: 50, fe: { aktiv: true, laenge: 50, duMax: 4.5 } });
  // S = 2 · 10 · 50 · 1 · 4,71 / (58 · 0,045 · 230)
  near(r.fe.classes[0].Smin, (2 * 10 * 50 * 4.71) / (58 * 0.045 * 230), 1e-9, 'E30 1-phasig');
  const p = rechne({ ...FE_BASIS, laenge: 150, parallel: 2, fe: { aktiv: true, laenge: 40, duMax: 4.5 } });
  near(p.fe.classes[0].Smin, 10.7183908045977 / 2, 1e-9, 'pro Leiter bei 2 parallel');
});
