import test from 'node:test';
import assert from 'node:assert/strict';
import { dayWindows, viennaMidnight } from '../lib.mjs';

test('Vienna midnight in winter and summer time', () => {
  assert.equal(new Date(viennaMidnight('2026-12-01')).toISOString(), '2026-11-30T23:00:00.000Z');
  assert.equal(new Date(viennaMidnight('2026-07-01')).toISOString(), '2026-06-30T22:00:00.000Z');
  // DST-Wechseltage: 23 bzw. 25 Stunden
  assert.equal(viennaMidnight('2026-03-30') - viennaMidnight('2026-03-29'), 23 * 3600e3);
  assert.equal(viennaMidnight('2026-10-26') - viennaMidnight('2026-10-25'), 25 * 3600e3);
});

test('default window ends at today 00:00 Vienna (incomplete day excluded)', () => {
  const now = Date.UTC(2026, 11, 5, 22, 30); // 23:30 Wiener Zeit
  const w = dayWindows({ days: 7, batchDays: 7, now });
  assert.equal(w.length, 1);
  assert.equal(w[0].label, '2026-11-28');
  assert.equal(w[0].to, viennaMidnight('2026-12-05'));
});

test('batches are contiguous, non-overlapping and capped at end', () => {
  const w = dayWindows({ startDate: '2026-10-01', endDate: '2026-10-20', batchDays: 7 });
  assert.deepEqual(w.map(x => x.label), ['2026-10-01', '2026-10-08', '2026-10-15']);
  for (let i = 1; i < w.length; i++) assert.equal(w[i].from, w[i - 1].to);
  assert.equal(w.at(-1).to, viennaMidnight('2026-10-20'));
});

test('invalid range rejected', () =>
  assert.throws(() => dayWindows({ startDate: '2026-10-05', endDate: '2026-10-05' })));
