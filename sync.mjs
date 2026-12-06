#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { requireWriteGate, atomicJson } from './safety.mjs';
import { planMasterdata, earliestDate, buildMemberUpdate } from './masterdata.mjs';
import { api, eegfakturaAuth } from './http.mjs';
import { peopleOf, meterMap, normRaw, mapReading, matrix, reconcile, dayWindows, toMillis, dataFingerprint, splitByTimestamps } from './lib.mjs';

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const BATCH_METERS = 50;

const cfg = JSON.parse(fs.readFileSync(process.env.SYNC_CONFIG || '/app/config.json', 'utf8'));
// Vom Scheduler gesetzte Uebersteuerungen fuer einen einzelnen Lauf.
const env = process.env;
if (env.SYNC_MODE) cfg.mode = env.SYNC_MODE;
if (env.SYNC_DAYS) cfg.days = Number(env.SYNC_DAYS);
if (env.SYNC_START_DATE !== undefined) cfg.startDate = env.SYNC_START_DATE || null;
if (env.SYNC_END_DATE !== undefined) cfg.endDate = env.SYNC_END_DATE || null;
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

// Sperrdatei: Scheduler und manueller Lauf duerfen nicht gleichzeitig schreiben.
const lockFile = path.join(out, '.sync.lock');
try {
  const age = Date.now() - fs.statSync(lockFile).mtimeMs;
  if (age < 6 * 3600e3) { console.error(`Another sync is running (lock ${Math.round(age / 60e3)} min old): ${lockFile}`); process.exit(3); }
  fs.unlinkSync(lockFile); // veraltete Sperre nach Absturz
} catch (e) { if (e.code !== 'ENOENT') throw e; }
fs.writeFileSync(lockFile, String(process.pid), { flag: 'wx' });
const releaseLock = () => { try { fs.unlinkSync(lockFile); } catch {} };
process.on('exit', releaseLock);

const auth = eegfakturaAuth();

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
if (!(mode === 'import' && cfg.masterdata?.create === true)) report.warnings.push('Stammdaten: nur Plan, nichts angelegt (masterdata.create / mode import)');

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

  // ---- Stammdaten: fehlende Mitglieder und Zaehlpunkte anlegen (vor den Messdaten) ----
  if (cfg.masterdata?.enabled !== false) {
    try {
      const members = await api(`${eegPath}/members`, { headers: bearer });
      const plan = planMasterdata(people, members);
      fs.writeFileSync(path.join(out, `${safe}-masterdata-plan.json`), JSON.stringify(plan, null, 2), { mode: 0o600 });
      entry.masterdata = { ...plan.summary };
      for (const b of plan.blockers) report.warnings.push(`${c.tenant}: ${b}`);
      if (plan.conflicts.length) report.warnings.push(`${c.tenant}: ${plan.conflicts.length} Stammdaten-Konflikte (siehe ${safe}-masterdata-plan.json)`);
      if (plan.diffs.length) report.warnings.push(`${c.tenant}: ${plan.diffs.length} Abweichungen bei bestehenden Stammdaten (nur gemeldet, nicht geaendert)`);
      const wantWrite = mode === 'import' && cfg.masterdata?.create === true;
      if (wantWrite && (plan.createMembers.length || plan.createMeters.length)) {
        if (process.env.SYNC_WRITE_CONFIRM !== 'YES') throw Error('SYNC_WRITE_CONFIRM must be YES');
        if (cfg.write?.verifiedMasterdataPlan !== true) throw Error('write.verifiedMasterdataPlan not set; check masterdata-plan.json first');
        const created = { members: 0, meters: 0, failed: [] };
        const newIds = new Map();
        for (const cm of plan.createMembers) {
          try {
            const res = await api(`${eegPath}/members`, { method: 'POST', headers: { ...bearer, 'Content-Type': 'application/json' }, body: JSON.stringify(cm.payload), retry: false });
            newIds.set(cm.memberNo, res?.id);
            created.members++;
          } catch (e) { created.failed.push({ memberNo: cm.memberNo, error: e.message }); }
        }
        for (const cmp of plan.createMeters) {
          const memberId = cmp.targetMemberId || newIds.get(cmp.memberNo);
          if (!memberId) { created.failed.push({ memberNo: cmp.memberNo, meter: cmp.payload.zaehlpunkt, error: 'Mitglied nicht angelegt' }); continue; }
          try {
            await api(`${eegPath}/members/${encodeURIComponent(memberId)}/meter-points`, { method: 'POST', headers: { ...bearer, 'Content-Type': 'application/json' }, body: JSON.stringify(cmp.payload), retry: false });
            created.meters++;
          } catch (e) { created.failed.push({ memberNo: cmp.memberNo, meter: cmp.payload.zaehlpunkt, error: e.message }); }
        }
        entry.masterdata.created = created;
        if (created.failed.length) report.warnings.push(`${c.tenant}: ${created.failed.length} Stammdaten konnten nicht angelegt werden`);
      }
      // Leere Beitritts-/Austrittsdaten in eegabrechnung aus EEGFaktura befuellen (optional).
      if (mode === 'import' && cfg.masterdata?.fillEmpty === true && plan.fillEmpty.length) {
        if (process.env.SYNC_WRITE_CONFIRM !== 'YES') throw Error('SYNC_WRITE_CONFIRM must be YES');
        if (cfg.write?.verifiedMasterdataPlan !== true) throw Error('write.verifiedMasterdataPlan not set; check masterdata-plan.json first');
        const filled = { members: 0, failed: [] };
        for (const f of plan.fillEmpty) {
          try {
            const current = await api(`${eegPath}/members/${encodeURIComponent(f.targetId)}`, { headers: bearer });
            const body = buildMemberUpdate(current, f.fields);
            await api(`${eegPath}/members/${encodeURIComponent(f.targetId)}`, { method: 'PUT', headers: { ...bearer, 'Content-Type': 'application/json' }, body: JSON.stringify(body), retry: false });
            filled.members++;
          } catch (e) { filled.failed.push({ memberNo: f.memberNo, error: e.message }); }
        }
        entry.masterdata.filled = filled;
        if (filled.failed.length) report.warnings.push(`${c.tenant}: ${filled.failed.length} Mitglieder konnten nicht ergaenzt werden`);
      }
    } catch (e) {
      entry.masterdataError = e.message;
      report.warnings.push(`${c.tenant}: Stammdaten: ${e.message}`);
    }
  }

  const journalFile = path.join(out, `${safe}-import-journal.json`);
  // "startDate": "auto" -> vollstaendige Erstuebertragung ab dem fruehesten Aktivierungsdatum.
  const startDate = cfg.startDate === 'auto' ? earliestDate(people) : cfg.startDate;
  if (cfg.startDate === 'auto') entry.startDate = startDate;
  const processFile = async (rows, file, batch) => {
    const missingResidual = rows.filter(r => r.direction === 'GENERATION' && r.residual === null).length;
    const missingQuality = rows.filter(r => !r.quality).length;
    batch.validation = { generationRows: rows.filter(r => r.direction === 'GENERATION').length, missingResidual, missingQuality };
    if (missingResidual) report.warnings.push(`${batch.file}: ${missingResidual} generation rows without residual; NOT billable`);
    if (missingQuality) report.warnings.push(`${batch.file}: ${missingQuality} rows without verified quality; NOT billable`);

    await saveXlsx(matrix(rows), file);
    batch.preview = await api(`${eegPath}/import/energiedaten/preview`, { method: 'POST', headers: bearer, body: xlsxForm(file) });
    if (batch.preview?.total_rows !== rows.length) report.warnings.push(`${batch.file}: preview count ${batch.preview?.total_rows} != ${rows.length}`);
    if (batch.preview?.skipped_meters) report.warnings.push(`${batch.file}: ${batch.preview.skipped_meters} meters unknown in eegabrechnung`);
    if (mode !== 'import') return;

    // Freigabe-/Vorschaupruefung: blockierte Datei ueberspringen, die anderen weiter importieren.
    // Unsichere Zustaende (pending, Uploadfehler) brechen weiterhin den ganzen Lauf ab.
    try { requireWriteGate(cfg, rows, batch.preview); } catch (e) {
      batch.blocked = e.message;
      report.warnings.push(`${batch.file}: import blocked: ${e.message}`);
      return;
    }
    const digest = dataFingerprint(c.targetEegId, rows);
    const journal = fs.existsSync(journalFile) ? JSON.parse(fs.readFileSync(journalFile, 'utf8')) : {};
    if (journal[digest]?.status === 'done') { batch.import = { skipped: 'already imported', sha256: digest }; return; }
    if (journal[digest]?.status === 'pending') throw Error(`Uncertain previous import ${digest}. Inspect journal and eegabrechnung before retry`);
    atomicJson(journalFile, { ...journal, [digest]: { status: 'pending', file: batch.file, at: new Date().toISOString() } });
    const response = await api(`${eegPath}/import/energiedaten?mode=${encodeURIComponent(cfg.write.conflictMode)}`, {
      method: 'POST', headers: bearer, body: xlsxForm(file), retry: false, timeout: 600_000,
    });
    atomicJson(journalFile, { ...journal, [digest]: { status: 'done', file: batch.file, at: new Date().toISOString(), response } });
    batch.import = { ...response, sha256: digest };
  };

  for (const win of dayWindows({ days: cfg.days, batchDays: cfg.batchDays, startDate, endDate: cfg.endDate })) {
    const range = { from: new Date(win.from).toISOString(), to: new Date(win.to).toISOString() };
    const fail = (batch, e) => {
      batch.error = e.message;
      report.warnings.push(`${batch.file}: ${e.message}`);
      if (mode === 'import') throw e; // im Importmodus beim ersten Fehler anhalten
    };
    let rows = [];
    const skipped = {};
    const fetchInfo = { file: `${safe}-${win.label}.xlsx`, ...range, rows: 0 };
    try {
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
            const row = mapReading(meter.meter, d, meta.get(meter.meter), cfg.mapping);
            if (row) rows.push(row);
            else {
              const totalIdx = meta.get(meter.meter).direction === 'GENERATION' ? cfg.mapping.generation.total : cfg.mapping.consumption.total;
              const k = 'qov ' + String(d.qov?.[totalIdx]);
              skipped[k] = (skipped[k] || 0) + 1;
            }
          }
        }
      }
      if (outside) fetchInfo.ignoredOutsideWindow = outside;
    } catch (e) {
      entry.batches.push(fetchInfo);
      fail(fetchInfo, e);
      continue;
    }
    if (!rows.length) { entry.batches.push({ ...fetchInfo, warning: 'No readings returned', skippedByQuality: skipped }); continue; }

    const groups = splitByTimestamps(rows);
    for (const [g, groupRows] of groups.entries()) {
      const name = `${safe}-${win.label}${groups.length > 1 ? `-${g + 1}` : ''}.xlsx`;
      const batch = { file: name, ...range, rows: groupRows.length, meters: new Set(groupRows.map(r => r.meter)).size };
      if (g === 0 && Object.keys(skipped).length) batch.skippedByQuality = skipped;
      if (g === 0 && fetchInfo.ignoredOutsideWindow) batch.ignoredOutsideWindow = fetchInfo.ignoredOutsideWindow;
      entry.batches.push(batch);
      try { await processFile(groupRows, path.join(out, name), batch); } catch (e) { fail(batch, e); }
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
  const failed = report.communities.flatMap(c => c.batches).filter(b => b.error || b.blocked).length;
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
  // Archiv fuer den Dauerbetrieb: die letzten 120 Berichte behalten.
  const archive = path.join(out, 'reports');
  fs.mkdirSync(archive, { recursive: true });
  atomicJson(path.join(archive, `report-${report.createdAt.replace(/[:.]/g, '-')}.json`), report);
  for (const old of fs.readdirSync(archive).filter(f => f.startsWith('report-')).sort().slice(0, -120)) fs.unlinkSync(path.join(archive, old));
}
const imported = report.communities.flatMap(c => c.batches).filter(b => b.import && !b.import.skipped).length;
console.log(mode === 'import' ? `Import finished (${report.status}); ${imported} files imported` : `Preview finished (${report.status}); no data imported`);
process.exitCode = exitCode;
