import fs from 'node:fs';

// Konfliktbehandlung von eegabrechnung (handler/import.go, ImportEnergieDaten):
// Query-Parameter ?mode=skip|overwrite. Ohne Angabe ueberschreibt der Server!
export const CONFLICT_MODES = ['skip', 'overwrite'];

export function validatePreview(preview, expected, { allowConflicts = false } = {}) {
  if (!preview || typeof preview !== 'object') throw Error('Preview missing');
  for (const key of ['total_rows', 'new_rows', 'identical_rows', 'conflict_rows', 'skipped_meters', 'skipped_transition'])
    if (!Number.isInteger(preview[key]) || preview[key] < 0) throw Error('Invalid preview field ' + key);
  if (preview.total_rows !== expected) throw Error(`Preview count ${preview.total_rows} != source ${expected}`);
  if (preview.new_rows + preview.identical_rows + preview.conflict_rows !== preview.total_rows) throw Error('Preview row counts inconsistent');
  if (preview.skipped_meters || preview.skipped_transition) throw Error('Preview skips rows; import blocked');
  if (preview.conflict_rows && !allowConflicts) throw Error('Existing readings conflict; import blocked');
  return true;
}

export function requireWriteGate(cfg, rows, preview) {
  if (cfg.mode !== 'import') throw Error('Import mode not enabled');
  if (process.env.SYNC_WRITE_CONFIRM !== 'YES') throw Error('SYNC_WRITE_CONFIRM must be YES');
  const w = cfg.write || {};
  if (w.verifiedQualityMapping !== true) throw Error('Quality mapping not verified');
  if (w.verifiedTimezone !== true) throw Error('Timezone/interval semantics not verified');
  if (w.verifiedGenerationMapping !== true) throw Error('Generation mapping not verified');
  if (w.verifiedMemberReconciliation !== true) throw Error('Member reconciliation not verified');
  if (!CONFLICT_MODES.includes(w.conflictMode)) throw Error('write.conflictMode must be "skip" or "overwrite"');
  if (rows.some(r => !r.quality)) throw Error('Unmapped quality in readings');
  if (rows.some(r => r.direction === 'GENERATION' && r.residual === null)) throw Error('Generation residual missing');
  // Konflikte nur bei ausdruecklichem Ueberschreiben zulassen (einmalig per SYNC_CONFLICT_MODE=overwrite).
  validatePreview(preview, rows.length, { allowConflicts: w.conflictMode === 'overwrite' });
  return true;
}

export function atomicJson(file, data) {
  const temp = file + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(temp, file);
}
