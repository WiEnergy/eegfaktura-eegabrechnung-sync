#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { requireWriteGate, atomicJson } from './safety.mjs';
import { peopleOf, meterMap, normRaw, mapReading, matrix, reconcile, dayWindows, toMillis, dataFingerprint } from './lib.mjs';

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const BATCH_METERS = 50;

const cfg = JSON.parse(fs.readFileSync(process.env.SYNC_CONFIG || '/app/config.json', 'utf8'));
// "validate" war bisher erlaubt, aber ohne eigene Funktion -> wie preview behandeln.
const mode = !cfg.mode || cfg.mode === 'validate' ? 'preview' : cfg.mode;
const base = (cfg.sourceBase || 'https://eegfaktura.at').replace(/\/$/, '');
const dest = (cfg.targetBase || 'http://app-eegabrechnung-api-1:8080').replace(/\/$/, '');
const out = cfg.outputDir || '/app/output';

for (const key of ['EEGFAKTURA_USER', 'EEGFAKTURA_PASS', 'EEGABRECHNUNG_EMAIL', 'EEGABRECHNUNG_PASSWORD'])
  if (!process.env[key]) throw Error(`${key} missing`);
if (!['preview', 'import'].includes(mode)) throw Error(`Unsupported mode ${mode} (preview|import)`);
if (!Array.isArray(cfg.communities) || !cfg.communities.length) throw Error('No communities configured');
fs.mkdirSync(out, { recursive: true });

const basic = 'Basic ' + Buffer.from(`${process.env.EEGFAKTURA_USER}:${process.env.EEGFAKTURA_PASS}`).toString('base64');
const auth = tenant => ({ Authorization: basic, 'X-Tenant': tenant, Accept: 'application/json', 'Content-Type': 'application/json' });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// retry: nur fuer Anfragen, deren Wiederholung keine Daten veraendern kann.
// Der schreibende Upload wird NIE automatisch wiederholt (Ausgang nach Timeout ungewiss).
async function api(url, { retry = true, timeout = 120_000, ...options } = {}) {
  const attempts = retry ? 3 : 1;
  for (let i = 0; i < attempts; i++) {
    let r;
    try {
      r = await fetch(url, { signal: AbortSignal.timeout(timeout), ...options });
    } catch (e) {
      if (i < attempts - 1) { await sleep(3000 * (i + 1)); continue; }
      throw Error(`${e.name === 'TimeoutError' ? 'Timeout' : 'Network error'} ${url}: ${e.message}`);
    }
    const txt = await r.text();
    if (r.ok) { try { return JSON.parse(txt); } catch { return txt; } }
    if ((r.status === 429 || r.status >= 500) && i < attempts - 1) { await sleep(3000 * (i + 1)); continue; }
    throw Error(`${r.status} ${url}: ${txt.slice(0, 350)}`);
  }
}

function xlsxForm(file) {
  const form = new FormData();
  // Feldname ist im Go-Handler fest "file".
  form.append('file', new Blob([fs.readFileSync(file)], { type: XLSX_TYPE }), path.basename(file));
  return form;
}

async function saveXlsx(table, file) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Energiedaten');
  for (const line of table) ws.addRow(line);
  await wb.xlsx.writeFile(file);
}

const report = {
  createdAt: new Date().toISOString(),
  mode,
  writeEnabled: mode === 'import',
  status: 'running',
  communities: [],
  warnings: [],
};
if (cfg.mapping?.generation?.residual == null) report.warnings.push('Generation residual channel not mapped: generation community share will be 0 in eegabrechnung');
if (!Object.keys(cfg.mapping?.quality?.qovToLevel || {}).length) report.warnings.push('QOV quality mapping empty: eegabrechnung stores L0');
report.warnings.push('Stammdaten writes not enabled (read-only reconciliation)');

async function syncCommunity(c, bearer, eegs) {
  if (!c.tenant || !c.targetEegId) throw Error('Missing tenant/targetEegId');
  if (!eegs.some(e => String(e.id) === String(c.targetEegId))) throw Error('Target EEG not found: ' + c.targetEegId);
  const safe = c.tenant.replace(/[^A-Za-z0-9_-]/g, '_');
  const eegPath = `${dest}/api/v1/eegs/${encodeURIComponent(c.targetEegId)}`;

  const master = await api(`${base}/api/master/masterdata`, { headers: auth(c.tenant) });
  const people = peopleOf(master), meta = meterMap(people), meters = [...meta.keys()];
  fs.writeFileSync(path.join(out, `${safe}-master.json`), JSON.stringify(master, null, 2), { mode: 0o600 });
  const entry = { tenant: c.tenant, targetEegId: c.targetEegId, participants: people.length, meters: meters.length, batches: [] };
  report.communities.push(entry);

  try {
    const members = await api(`${eegPath}/members`, { headers: bearer });
    const diff = reconcile(people, members);
    entry.masterReconciliation = { sourceCount: diff.sourceCount, targetCount: diff.targetCount, matched: diff.matched, ambiguous: diff.ambiguousCount, unmatched: diff.unmatchedCount };
    fs.writeFileSync(path.join(out, `${safe}-reconciliation.json`), JSON.stringify(diff, null, 2), { mode: 0o600 });
    if (diff.ambiguousCount || diff.unmatchedCount) report.warnings.push(`${c.tenant}: ${diff.unmatchedCount} unmatched, ${diff.ambiguousCount} ambiguous members`);
  } catch (e) {
    entry.reconciliationError = e.message;
    report.warnings.push(`${c.tenant}: member reconciliation unavailable`);
  }

  const journalFile = path.join(out, `${safe}-import-journal.json`);
  for (const win of dayWindows({ days: cfg.days, batchDays: cfg.batchDays, startDate: cfg.startDate, endDate: cfg.endDate })) {
    const file = path.join(out, `${safe}-${win.label}.xlsx`);
    const batch = { file: path.basename(file), from: new Date(win.from).toISOString(), to: new Date(win.to).toISOString(), rows: 0 };
    entry.batches.push(batch);
    try {
      const rows = [];
      let outside = 0;
      for (let i = 0; i < meters.length; i += BATCH_METERS) {
        const cps = meters.slice(i, i + BATCH_METERS).map(meteringPoint => ({ meteringPoint }));
        const raw = await api(`${base}/energystore/query/rawdata`, {
          method: 'POST', headers: auth(c.tenant),
          body: JSON.stringify({ ecId: c.ecId || c.tenant, cps, start: win.from, end: win.to }),
        });
        for (const meter of normRaw(raw)) {
          if (!meta.has(meter.meter)) throw Error('Unexpected meter ' + meter.meter);
          for (const d of meter.data) {
            // Halboffenes Fenster [from,to): ein inklusives API-Ende wuerde sonst das
            // Grenzintervall doppelt (in zwei Paketen) liefern.
            const ts = toMillis(d.ts);
            if (ts < win.from || ts >= win.to) { outside++; continue; }
            rows.push(mapReading(meter.meter, d, meta.get(meter.meter), cfg.mapping));
          }
        }
      }
      batch.rows = rows.length;
      if (outside) batch.ignoredOutsideWindow = outside;
      if (!rows.length) { batch.warning = 'No readings returned'; continue; }

      const missingResidual = rows.filter(r => r.direction === 'GENERATION' && r.residual === null).length;
      const missingQuality = rows.filter(r => !r.quality).length;
      batch.validation = { generationRows: rows.filter(r => r.direction === 'GENERATION').length, missingResidual, missingQuality };
      if (missingResidual) report.warnings.push(`${c.tenant} ${win.label}: ${missingResidual} generation rows without residual; NOT billable`);
      if (missingQuality) report.warnings.push(`${c.tenant} ${win.label}: ${missingQuality} rows without verified quality; NOT billable`);

      const table = matrix(rows);
      await saveXlsx(table, file);

      batch.preview = await api(`${eegPath}/import/energiedaten/preview`, { method: 'POST', headers: bearer, body: xlsxForm(file) });
      if (batch.preview?.total_rows !== rows.length) report.warnings.push(`${c.tenant} ${win.label}: preview count ${batch.preview?.total_rows} != ${rows.length}`);
      if (batch.preview?.skipped_meters) report.warnings.push(`${c.tenant} ${win.label}: ${batch.preview.skipped_meters} meters unknown in eegabrechnung`);
      if (mode !== 'import') continue;

      requireWriteGate(cfg, rows, batch.preview);
      const digest = dataFingerprint(c.targetEegId, rows);
      const journal = fs.existsSync(journalFile) ? JSON.parse(fs.readFileSync(journalFile, 'utf8')) : {};
      if (journal[digest]?.status === 'done') { batch.import = { skipped: 'already imported', sha256: digest }; continue; }
      if (journal[digest]?.status === 'pending') throw Error(`Uncertain previous import ${digest}. Inspect journal and eegabrechnung before retry`);
      atomicJson(journalFile, { ...journal, [digest]: { status: 'pending', file: batch.file, at: new Date().toISOString() } });
      const response = await api(`${eegPath}/import/energiedaten?mode=${encodeURIComponent(cfg.write.conflictMode)}`, {
        method: 'POST', headers: bearer, body: xlsxForm(file), retry: false, timeout: 600_000,
      });
      atomicJson(journalFile, { ...journal, [digest]: { status: 'done', file: batch.file, at: new Date().toISOString(), response } });
      batch.import = { ...response, sha256: digest };
    } catch (e) {
      batch.error = e.message;
      report.warnings.push(`${c.tenant} ${win.label}: ${e.message}`);
      if (mode === 'import') throw e; // im Importmodus beim ersten Fehler anhalten
    }
  }
  console.log(`${c.tenant}: ${people.length} participants, ${meters.length} meters, ${entry.batches.reduce((a, b) => a + b.rows, 0)} readings`);
}

let exitCode = 0;
try {
  const login = await api(`${dest}/api/v1/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, retry: false,
    body: JSON.stringify({ email: process.env.EEGABRECHNUNG_EMAIL, password: process.env.EEGABRECHNUNG_PASSWORD }),
  });
  if (!login?.token) throw Error('Target login returned no token');
  const bearer = { Authorization: `Bearer ${login.token}` };
  const list = await api(`${dest}/api/v1/eegs`, { headers: bearer });
  const eegs = Array.isArray(list) ? list : Array.isArray(list?.eegs) ? list.eegs : Array.isArray(list?.data) ? list.data : [];
  for (const c of cfg.communities) await syncCommunity(c, bearer, eegs);
  const failed = report.communities.flatMap(c => c.batches).filter(b => b.error).length;
  report.status = failed ? 'completed_with_errors' : 'ok';
  if (failed) exitCode = 2;
} catch (e) {
  report.status = 'failed';
  report.error = e.message;
  console.error(e.message);
  exitCode = 1;
} finally {
  report.finishedAt = new Date().toISOString();
  atomicJson(path.join(out, 'report.json'), report);
}
const imported = report.communities.flatMap(c => c.batches).filter(b => b.import && !b.import.skipped).length;
console.log(mode === 'import' ? `Import finished (${report.status}); ${imported} files imported` : `Preview finished (${report.status}); no data imported`);
process.exitCode = exitCode;
