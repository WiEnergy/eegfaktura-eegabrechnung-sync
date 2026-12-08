// Bezug: gewichteter Gesamtwert aus EEGFaktura -> voller Messwert (G.01) wie beim EDA-Import von eegabrechnung.
import test from 'node:test';
import assert from 'node:assert/strict';
import { faktorAusWerten, vollerMesswert } from '../gewichtung.mjs';

const QH = 900_000;
const start = Date.UTC(2026, 9, 31, 23, 0); // 1.11.2026 00:00 Wien
const wh = (t) => 80 + ((t * 37) % 211) + (t % 7);

function zeilen(meter, direction, faktorJeTag, tage = 4) {
  const rows = [];
  for (let t = 0; t < tage * 96; t++) {
    const f = faktorJeTag(Math.floor(t / 96));
    rows.push({ meter, direction, ts: new Date(start + t * QH).toISOString(), total: wh(t) * f / 1000, community: 0.01, self: 0.005, quality: 'L1' });
  }
  return rows;
}

test('Faktor aus den Werten', () => {
  const x = Array.from({ length: 96 }, (_, t) => wh(t) * 0.53 / 1000);
  assert.equal(faktorAusWerten(x, 53), 0.53);
  assert.equal(faktorAusWerten(x.map((v) => v / 0.53), 53), 1);
  assert.equal(faktorAusWerten([0.001, 0.002], 50), null);
});

test('gewichteter Bezug wird zurückgerechnet, auch mit Faktorwechsel', () => {
  const rows = zeilen('AT1', 'CONSUMPTION', (d) => (d < 2 ? 0.6 : 0.35));
  const meta = new Map([['AT1', { direction: 'CONSUMPTION', factor: 35 }]]);
  const res = vollerMesswert(rows, meta);
  rows.forEach((r, t) => assert.equal(r.total, wh(t) / 1000));
  assert.deepEqual(res.umgerechnet.AT1, { tage: 4, faktor: 0.35 });
  assert.equal(rows[0].self, 0.005, 'Eigendeckung bleibt');
});

test('voller Messwert, Faktor 100 % und Einspeisung bleiben unverändert', () => {
  const voll = zeilen('AT2', 'CONSUMPTION', () => 1);
  const ein = zeilen('AT3', 'GENERATION', () => 0.5);
  const vorher = [...voll, ...ein].map((r) => r.total);
  const res = vollerMesswert([...voll, ...ein], new Map([['AT2', { factor: 60 }], ['AT3', { factor: 50 }]]));
  assert.deepEqual([...voll, ...ein].map((r) => r.total), vorher);
  assert.deepEqual(res.umgerechnet, {});
});
