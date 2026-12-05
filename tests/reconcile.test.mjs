import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcile } from '../lib.mjs';

// Antwortform von GET /api/v1/eegs/{id}/members in eegabrechnung (memberWithMeterPoints)
const target = (id, nr, meters = []) => ({ id, mitglieds_nr: nr, name: 'X', meter_points: meters.map(m => ({ id: 'mp-' + m, meter_id: m, direction: 'CONSUMPTION' })) });

test('matches eegabrechnung mitglieds_nr', () => {
  const r = reconcile([{ participantNumber: 'W21SLA0001', meters: [] }], [target('1', 'W21SLA0001')]);
  assert.equal(r.matched, 1);
  assert.equal(r.matches[0].method, 'memberNumber');
});

test('meter fallback via meter_points[].meter_id', () => {
  const r = reconcile([{ participantNumber: 'A', meters: [{ meteringPoint: 'at123' }] }], [target('1', 'OTHER', ['AT123'])]);
  assert.equal(r.matched, 1);
  assert.equal(r.matches[0].method, 'meteringPoint');
});

test('reports meters missing in target', () => {
  const r = reconcile([{ participantNumber: 'A', meters: [{ meteringPoint: 'AT1' }, { meteringPoint: 'AT2' }] }], [target('1', 'A', ['AT1'])]);
  assert.deepEqual(r.matches[0].metersMissingInTarget, ['AT2']);
});

test('conflicting identities blocked', () => {
  const r = reconcile([{ participantNumber: 'A', meters: [{ meteringPoint: 'AT123' }] }], [target('1', 'A'), target('2', 'B', ['AT123'])]);
  assert.equal(r.ambiguousCount, 1);
  assert.equal(r.matched, 0);
});

test('name-only never matches', () => {
  const r = reconcile([{ participantNumber: 'A', firstname: 'Test', meters: [] }], [{ id: '1', name1: 'Test' }]);
  assert.equal(r.matched, 0);
  assert.equal(r.unmatchedCount, 1);
});
