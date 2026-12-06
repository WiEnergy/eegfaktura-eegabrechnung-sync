import test from 'node:test';
import assert from 'node:assert/strict';
import { nextDailyRun, planRun } from '../lib.mjs';

test('next run at 05:30 Vienna, today or tomorrow', () => {
  const before = Date.UTC(2026, 11, 6, 3, 0);  // 04:00 Wien
  assert.equal(new Date(nextDailyRun(before, '05:30')).toISOString(), '2026-12-06T04:30:00.000Z');
  const after = Date.UTC(2026, 11, 6, 10, 0);  // 11:00 Wien
  assert.equal(new Date(nextDailyRun(after, '05:30')).toISOString(), '2026-12-07T04:30:00.000Z');
});

test('next run respects summer time', () => {
  assert.equal(new Date(nextDailyRun(Date.UTC(2026, 6, 1, 0, 0), '05:30')).toISOString(), '2026-07-01T03:30:00.000Z');
  // Nacht der Umstellung auf Sommerzeit
  assert.equal(new Date(nextDailyRun(Date.UTC(2026, 2, 28, 12, 0), '05:30')).toISOString(), '2026-03-29T03:30:00.000Z');
});

test('invalid time rejected', () => assert.throws(() => nextDailyRun(Date.now(), '25:00')));

test('daily plan and monthly backfill', () => {
  assert.deepEqual(planRun('2026-12-06', { days: 14 }), { kind: 'daily', days: 14 });
  assert.deepEqual(planRun('2026-12-05', {}), { kind: 'backfill', startDate: '2026-11-01', endDate: '2026-12-05' });
  assert.deepEqual(planRun('2027-01-05', {}), { kind: 'backfill', startDate: '2026-12-01', endDate: '2027-01-05' });
  assert.deepEqual(planRun('2026-12-05', { backfillDay: 0 }), { kind: 'daily', days: 14 });
});
