import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { parseEda, analyze, parseWall } from '../compare-lib.mjs';
import { viennaMidnight } from '../lib.mjs';

const C = 'AT0010000000000000001000000000001', G = 'AT0010000000000000001000000000002';
const pad = n => String(n).padStart(2, '0');
// Wiener Wandzeit als Text wie im EDA-Portal-Export
const wallText = ms => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Vienna', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return `${p.day}.${p.month}.${p.year} ${p.hour}:${p.minute}:00`;
};

// Zwei Tage ueber den Wechsel auf Winterzeit (25-Stunden-Tag)
const start = viennaMidnight('2026-10-25'), end = viennaMidnight('2026-10-27');
const stamps = []; for (let t = start; t < end; t += 900_000) stamps.push(t);
const cons = t => { const total = 0.1 + (t / 900_000 % 7) / 100; return [total, total * 0.4, total * 0.3]; };
// Erzeuger: EEGFaktura-Kanaele [gesamt, unbekannt, restueberschuss]
const gen = t => { const total = 0.5 + (t / 900_000 % 5) / 50; return [total, 0.123, total * 0.6]; };
const qovOf = t => (t / 900_000) % 10 === 0 ? 2 : 1;

function rawFixture() {
  const raw = new Map([[C, new Map()], [G, new Map()]]);
  for (const t of stamps) {
    raw.get(C).set(t, { value: cons(t), qov: [qovOf(t), qovOf(t), qovOf(t)] });
    raw.get(G).set(t, { value: gen(t), qov: [qovOf(t), 1, 1] });
  }
  return raw;
}

function edaRows() {
  const L = q => (q === 2 ? 'L2' : 'L1');
  const rows = [
    ['MeteringpointID', C, 'MM', C, 'MM', C, 'MM', G, 'MM', G, 'MM', G, 'MM'],
    ['Metercode', 'Gesamtverbrauch lt. Messung (bei Teilnahme gem. Erzeugung) [KWH]', '', 'Anteil gemeinschaftliche Erzeugung [KWH]', '', 'Eigendeckung gemeinschaftliche Erzeugung [KWH]', '',
      'Gesamte gemeinschaftliche Erzeugung [KWH]', '', 'Restüberschuss bei EG und je ZP [KWH]', '', 'Erzeugung lt. Messung entsprechend dem Teilnahmefaktor [KWH]', ''],
    ['direction', 'CONSUMPTION', '', 'CONSUMPTION', '', 'CONSUMPTION', '', 'GENERATION', '', 'GENERATION', '', 'GENERATION', ''],
  ];
  for (const t of stamps) {
    const c = cons(t), g = gen(t), q = L(qovOf(t));
    rows.push([wallText(t), c[0], q, c[1], q, c[2], q, g[0], q, g[2], q, g[0] * 0.9, q]);
  }
  return rows;
}

test('EDA timestamps parsed as Vienna time incl. the repeated October hour', () => {
  const eda = parseEda(edaRows());
  assert.equal(eda.times.length, stamps.length);
  assert.deepEqual(eda.times.map(t => t.vienna), stamps);
  assert.equal(eda.columns.length, 6);
  assert.deepEqual(eda.columns.map(c => c.kind), ['total', 'community', 'self', 'total', 'residual', 'other']);
});

test('detects channels, timing and qov mapping', () => {
  const r = analyze(parseEda(edaRows()), rawFixture(), new Map([[C, 'CONSUMPTION'], [G, 'GENERATION']]));
  assert.equal(r.timing.mode, 'vienna');
  assert.equal(r.timing.shift, 0);
  assert.deepEqual(r.suggestion.mapping.consumption, { total: 0, community: 1, self: 2 });
  assert.deepEqual(r.suggestion.mapping.generation, { total: 0, residual: 2 });
  assert.deepEqual(r.suggestion.mapping.quality.qovToLevel, { 1: 'L1', 2: 'L2' });
  assert.equal(r.suggestion.timestampsMatchAsIs, true);
});

test('detects interval-end timestamps as +15 min shift', () => {
  const shifted = new Map([...rawFixture()].map(([m, s]) => [m, new Map([...s].map(([t, v]) => [t + 900_000, v]))]));
  const r = analyze(parseEda(edaRows()), shifted, new Map([[C, 'CONSUMPTION'], [G, 'GENERATION']]));
  assert.equal(r.timing.mode, 'vienna');
  assert.equal(r.timing.shift, 15);
  assert.equal(r.suggestion.timestampsMatchAsIs, false);
});

test('works on a real XLSX roundtrip with date cells', async () => {
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('Energiedaten');
  const rows = edaRows();
  rows.forEach((r, i) => {
    if (i < 3) return ws.addRow(r);
    const [d, m, y, h, mi] = r[0].match(/\d+/g).map(Number);
    ws.addRow([new Date(Date.UTC(y, m - 1, d, h, mi)), ...r.slice(1)]);
  });
  const buf = await wb.xlsx.writeBuffer();
  const back = new ExcelJS.Workbook(); await back.xlsx.load(buf);
  const parsed = [];
  back.getWorksheet('Energiedaten').eachRow({ includeEmpty: true }, (row, n) => { parsed[n - 1] = row.values.slice(1); });
  const eda = parseEda(parsed);
  assert.deepEqual(eda.times.map(t => t.vienna), stamps);
});

test('parseWall formats', () => {
  assert.equal(parseWall('01.12.2026 00:15:00'), Date.UTC(2026, 11, 1, 0, 15));
  assert.equal(parseWall('2026-12-01 00:15'), Date.UTC(2026, 11, 1, 0, 15));
  assert.equal(parseWall('Summe'), null);
  assert.equal(pad(3), '03');
});
