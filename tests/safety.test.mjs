import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePreview, requireWriteGate } from '../safety.mjs';

const p = { total_rows: 2, new_rows: 2, identical_rows: 0, conflict_rows: 0, skipped_meters: 0, skipped_transition: 0 };
const row = { meter: 'AT001', direction: 'CONSUMPTION', ts: '2026-12-01T00:00:00.000Z', total: 1, community: 0.2, self: 0.2, quality: 'L1' };
const verified = { verifiedQualityMapping: true, verifiedTimezone: true, verifiedGenerationMapping: true, verifiedMemberReconciliation: true, conflictMode: 'skip' };

test('clean preview passes', () => assert.equal(validatePreview(p, 2), true));
test('count mismatch blocks', () => assert.throws(() => validatePreview(p, 3)));
test('inconsistent counts block', () => assert.throws(() => validatePreview({ ...p, new_rows: 1 }, 2), /inconsistent/));
test('skipped meters block', () => assert.throws(() => validatePreview({ ...p, skipped_meters: 1 }, 2)));
test('conflicts block', () => assert.throws(() => validatePreview({ ...p, new_rows: 1, conflict_rows: 1 }, 2)));

test('write requires explicit approvals', () => assert.throws(() => requireWriteGate({ mode: 'import', write: {} }, [row, row], p)));

test('write requires valid conflictMode', () => {
  process.env.SYNC_WRITE_CONFIRM = 'YES';
  try {
    assert.throws(() => requireWriteGate({ mode: 'import', write: { ...verified, conflictMode: 'replace' } }, [row, row], p), /conflictMode/);
    assert.equal(requireWriteGate({ mode: 'import', write: verified }, [row, row], p), true);
  } finally { delete process.env.SYNC_WRITE_CONFIRM; }
});

test('write blocked without confirm env', () =>
  assert.throws(() => requireWriteGate({ mode: 'import', write: verified }, [row, row], p), /SYNC_WRITE_CONFIRM/));

test('conflicts allowed only with conflictMode overwrite', () => {
  process.env.SYNC_WRITE_CONFIRM = 'YES';
  const conflict = { ...p, new_rows: 1, conflict_rows: 1 };
  try {
    assert.throws(() => requireWriteGate({ mode: 'import', write: verified }, [row, row], conflict), /conflict/);
    assert.equal(requireWriteGate({ mode: 'import', write: { ...verified, conflictMode: 'overwrite' } }, [row, row], conflict), true);
  } finally { delete process.env.SYNC_WRITE_CONFIRM; }
});
