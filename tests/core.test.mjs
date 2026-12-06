import test from 'node:test';
import assert from 'node:assert/strict';
import { normRaw, mapReading, matrix, meterMap, dataFingerprint, toMillis } from '../lib.mjs';

const id = 'AT0010000000000000001000007482627';
const d = { ts: 1794610800000, value: [0.037, 0.000027, 0.000027], qov: [1, 1, 1] };
const consumption = { consumption: { total: 0, community: 1, self: 2 }, quality: { qovToLevel: {} } };

test('raw channels and qov preserved', () => {
  const n = normRaw({ [id]: { data: [d] } });
  assert.deepEqual(n[0].data[0].value, d.value);
  assert.deepEqual(n[0].data[0].qov, d.qov);
});

test('consumption three columns match report layout', () => {
  const m = matrix([mapReading(id, d, { direction: 'CONSUMPTION' }, consumption)]);
  assert.equal(m[0][0], 'MeteringpointID');
  assert.equal(m[1][0], 'Metercode');
  assert.equal(m[2][0], 'direction');
  assert.deepEqual(m[3].slice(1), d.value);
});

test('generation residual not fabricated', () => {
  const r = mapReading(id, d, { direction: 'GENERATION' }, { generation: { total: 0, residual: null } });
  assert.equal(r.residual, null);
  assert.equal(matrix([r])[1].length, 2);
});

test('invalid channel index fails', () =>
  assert.throws(() => mapReading(id, d, { direction: 'GENERATION' }, { generation: { total: 0, residual: 4 } })));

test('missing total mapping fails instead of writing empty (=0) cells', () =>
  assert.throws(() => mapReading(id, d, { direction: 'CONSUMPTION' }, {}), /total must be a channel index/));

test('null channel value fails instead of becoming 0', () =>
  assert.throws(() => mapReading(id, { ...d, value: [0.1, null, 0] }, { direction: 'CONSUMPTION' }, consumption), /Missing community/));

test('quality mapped from qov of total channel', () => {
  const r = mapReading(id, d, { direction: 'CONSUMPTION' }, { ...consumption, quality: { qovToLevel: { 1: 'L1' } } });
  assert.equal(r.quality, 'L1');
  const m = matrix([r]);
  assert.deepEqual(m[0].slice(1, 3), [id, 'MM']);
  assert.equal(m[3][2], 'L1');
});

test('timestamps written as UTC wall time', () => {
  const m = matrix([mapReading(id, { ...d, ts: Date.UTC(2026, 2, 29, 1, 0) }, { direction: 'CONSUMPTION' }, consumption)]);
  assert.equal(m[3][0], '2026-03-29 01:00:00');
});

test('seconds and ISO strings accepted, unaligned rejected', () => {
  assert.equal(toMillis(1794610800), 1794610800000);
  assert.equal(toMillis('2026-12-01T00:15:00Z'), Date.UTC(2026, 11, 1, 0, 15));
  assert.throws(() => toMillis(1794610800001), /15-min/);
});

test('missing interval rejected', () => {
  const row = { meter: 'AT001', direction: 'CONSUMPTION', ts: '2026-12-01T00:00:00.000Z', total: 1, community: 0.2, self: 0.2, quality: '' };
  assert.throws(() => matrix([row, { ...row, meter: 'AT002', ts: '2026-12-01T00:15:00.000Z' }]), /Missing interval/);
});

test('partially missing community channel rejected', () => {
  const row = { meter: 'AT001', direction: 'CONSUMPTION', ts: '2026-12-01T00:00:00.000Z', total: 1, community: 0.2, self: 0.2, quality: '' };
  assert.throws(() => matrix([row, { ...row, ts: '2026-12-01T00:15:00.000Z', community: null }]), /incomplete/);
});

test('meter in several participants keeps all member numbers', () => {
  const m = meterMap([
    { participantNumber: 'A', meters: [{ meteringPoint: id.toLowerCase(), direction: 'consumption' }] },
    { participantNumber: 'B', meters: [{ meteringPoint: id, direction: 'CONSUMPTION' }] },
  ]);
  assert.deepEqual(m.get(id).memberNos, ['A', 'B']);
  assert.throws(() => meterMap([
    { meters: [{ meteringPoint: id, direction: 'CONSUMPTION' }] },
    { meters: [{ meteringPoint: id, direction: 'GENERATION' }] },
  ]), /Conflicting/);
});

test('fingerprint depends on content, not on file creation time', () => {
  const r = mapReading(id, d, { direction: 'CONSUMPTION' }, consumption);
  assert.equal(dataFingerprint('eeg', [r]), dataFingerprint('eeg', [{ ...r }]));
  assert.notEqual(dataFingerprint('eeg', [r]), dataFingerprint('eeg', [{ ...r, total: 0.04 }]));
  assert.notEqual(dataFingerprint('eeg', [r]), dataFingerprint('other', [r]));
});

test('qov mapped to "skip" drops the interval', () => {
  const map = { ...consumption, quality: { qovToLevel: { 0: 'skip', 1: 'L1' } } };
  assert.equal(mapReading(id, { ...d, qov: [0, 0, 0] }, { direction: 'CONSUMPTION' }, map), null);
  assert.equal(mapReading(id, d, { direction: 'CONSUMPTION' }, map).quality, 'L1');
});

test('meters with gaps go into separate files, no zero-filled intervals', async () => {
  const { splitByTimestamps } = await import('../lib.mjs');
  const r = (meter, ts) => ({ meter, direction: 'CONSUMPTION', ts, total: 1, community: 0, self: 0, quality: 'L1' });
  const t1 = '2026-10-01T00:00:00.000Z', t2 = '2026-10-01T00:15:00.000Z';
  const groups = splitByTimestamps([r('A', t1), r('A', t2), r('B', t1), r('B', t2), r('C', t2)]);
  assert.equal(groups.length, 2);
  assert.deepEqual([...new Set(groups[0].map(x => x.meter))], ['A', 'B']);
  assert.deepEqual(groups[1].map(x => x.meter), ['C']);
  for (const g of groups) matrix(g); // jede Gruppe ist ohne Luecken darstellbar
});

test('timestamp format plain (UTC without zone) or z (explicit UTC)', () => {
  const r = mapReading(id, { ...d, ts: Date.UTC(2026, 9, 25, 1, 0) }, { direction: 'CONSUMPTION' }, consumption);
  assert.equal(matrix([r])[3][0], '2026-10-25 01:00:00');
  assert.equal(matrix([r], { tsFormat: 'z' })[3][0], '2026-10-25T01:00:00Z');
  assert.throws(() => matrix([r], { tsFormat: 'vienna' }));
});

test('timestamp format detected from probe preview on an active meter', async () => {
  const { probeRows, timestampFormatFromPreview, chooseProbeMeter } = await import('../lib.mjs');
  const m = matrix(probeRows(id, 'CONSUMPTION', '2026-12-05'));
  assert.equal(m[3][0], '2026-12-05 00:30:00');
  assert.equal(matrix(probeRows(id, 'GENERATION', '2026-12-05'))[1].length, 5); // Zeit, Gesamt, MM, Restueberschuss, MM
  assert.equal(timestampFormatFromPreview({ period_start: '2026-12-05' }, '2026-12-05'), 'plain');
  assert.equal(timestampFormatFromPreview({ period_start: '2026-12-04' }, '2026-12-05'), 'z');
  assert.throws(() => timestampFormatFromPreview({}, '2026-12-05'), /nicht eindeutig/);
  const targets = new Map([
    ['A', { registriert_seit: '2026-12-04T00:00:00Z' }],          // zu frisch
    ['B', { registriert_seit: '2025-01-01', abgemeldet_am: '2026-01-01' }], // abgemeldet
    ['C', { registriert_seit: '2026-04-13T00:00:00Z' }],
  ]);
  assert.equal(chooseProbeMeter(['A', 'B', 'C', 'D'], targets, '2026-12-05'), 'C');
  assert.equal(chooseProbeMeter(['A', 'B'], targets, '2026-12-05'), null);
});
