#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { requireWriteGate, atomicJson } from './safety.mjs';
import { planMasterdata, earliestDate, buildMemberUpdate, planFactorChange, buildMeterDeregistration, buildMeterRegistrationFix, buildMeterUpdate, resolveTargetEeg } from './masterdata.mjs';
import { viennaDate, viennaMidnight } from './lib.mjs';
import { api, eegfakturaAuth } from './http.mjs';
import { vollerMesswert } from './gewichtung.mjs';
import { tagesfaktorenSammeln, faktorverlaufAnwenden } from './faktorverlauf.mjs';
import { peopleOf, meterMap, normRaw, mapReading, matrix, reconcile, dayWindows, toMillis, dataFingerprint, splitByTimestamps, probeRows, timestampFormatFromPreview, chooseProbeMeter, shiftDay } from './lib.mjs';

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const BATCH_METERS = 50;

const cfg = JSON.parse(fs.readFileSync(process.env.SYNC_CONFIG || '/app/config.json', 'utf8'));
// Vom Scheduler gesetzte Uebersteuerungen fuer einen einzelnen Lauf.
const env = process.env;
if (env.SYNC_MODE) cfg.mode = env.SYNC_MODE;
if (env.SYNC_DAYS) cfg.days = Number(env.SYNC_DAYS);
// Tage je Abruf/Datei: kleiner = weniger Speicher (grosse Gemeinschaften, Nachladen ganzer Monate)
if (env.SYNC_BATCH_DAYS) cfg.batchDays = Number(env.SYNC_BATCH_DAYS);
if (env.SYNC_START_DATE !== undefined) cfg.startDate = env.SYNC_START_DATE || null;
if (env.SYNC_END_DATE !== undefined) cfg.endDate = env.SYNC_END_DATE || null;
// Einmaliges Ueberschreiben vorhandener Werte, z. B. fuer einen Korrekturlauf (nie im Scheduler).
if (env.SYNC_FACTOR_HISTORY) cfg.masterdata = { ...(cfg.masterdata || {}), factorHistory: env.SYNC_FACTOR_HISTORY };
// Nur Teilnahmefaktor-Verlauf korrigieren: Messwerte lesen, aber keine XLSX, keine Import-Vorschau, kein Import
// (spart Speicher und Zeit beim Korrekturlauf ueber die ganze Historie).
const factorOnly = env.SYNC_FACTOR_ONLY === '1';
if (env.SYNC_CONFLICT_MODE) cfg.write = { ...(cfg.write || {}), conflictMode: env.SYNC_CONFLICT_MODE };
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
  conflictMode: cfg.write?.conflictMode,
  status: 'running',
  communities: [],
  warnings: [],
};
if (cfg.mapping?.generation?.residual == null) report.warnings.push('Generation residual channel not mapped: generation community share will be 0 in eegabrechnung');
if (!Object.keys(cfg.mapping?.quality?.qovToLevel || {}).length) report.warnings.push('QOV quality mapping empty: eegabrechnung stores L0');
if (!(mode === 'import' && cfg.masterdata?.create === true)) report.warnings.push('Stammdaten: nur Plan, nichts angelegt (masterdata.create / mode import)');

async function syncCommunity(cfgCommunity, bearer, eegs) {
  if (!cfgCommunity.tenant) throw Error('Missing tenant');
  // Ziel-EEG und Gemeinschafts-ID automatisch ueber die gemeinschaft_id in eegabrechnung finden.
  const target = resolveTargetEeg(cfgCommunity, eegs);
  const c = { ...cfgCommunity, targetEegId: String(target.eeg.id), ecId: target.ecId };
  const safe = c.tenant.replace(/[^A-Za-z0-9_-]/g, '_');
  const eegPath = `${dest}/api/v1/eegs/${encodeURIComponent(c.targetEegId)}`;

  // Letzter Wiener Kalendertag mit gueltigem Messwert (Qualitaet gemappt) in den 14 Tagen bis einschliesslich `bis`.
  const letzterDatentag = async (meter, bis) => {
    if (!bis || !meta.get(meter)) return null;
    const from = viennaMidnight(shiftDay(bis, -14)), to = viennaMidnight(shiftDay(bis, 1));
    const raw = await api(`${base}/energystore/query/rawdata`, { method: 'POST', headers: auth(c.tenant),
      body: JSON.stringify({ ecId: c.ecId || c.tenant, cps: [{ meteringPoint: meter }], start: from, end: to }) });
    let last = null;
    for (const mt of normRaw(raw)) {
      if (mt.meter !== meter) continue;
      for (const d of mt.data) {
        const ts = toMillis(d.ts);
        if (ts < from || ts >= to) continue;
        let r = null;
        try { r = mapReading(meter, d, meta.get(meter), cfg.mapping); } catch {}
        if (r) { const day = viennaDate(ts); if (!last || day > last) last = day; }
      }
    }
    return last;
  };
  const master = await api(`${base}/api/master/masterdata`, { headers: auth(c.tenant) });
  const people = peopleOf(master), meta = meterMap(people);
  // SYNC_METERS=AT…,AT… -> Messwerte nur fuer diese Zaehlpunkte holen (gezieltes Nachladen, andere bleiben unberuehrt)
  const nurZp = (env.SYNC_METERS || '').split(',').map(x => x.trim().toUpperCase()).filter(Boolean);
  const meters = [...meta.keys()].filter(m => !nurZp.length || nurZp.includes(m));
  if (nurZp.length && meters.length < nurZp.length) report.warnings.push(`${cfgCommunity.tenant}: SYNC_METERS: ${nurZp.filter(m => !meta.has(m)).join(', ')} in EEGFaktura nicht gefunden`);
  fs.writeFileSync(path.join(out, `${safe}-master.json`), JSON.stringify(master, null, 2), { mode: 0o600 });
  const entry = { tenant: c.tenant, targetEegId: c.targetEegId, targetEegName: target.eeg.name, resolvedBy: target.how, ecId: c.ecId, participants: people.length, meters: meters.length, batches: [] };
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
      const plan = planMasterdata(people, members, { defaultNameStyle: cfg.masterdata?.nameStyle || 'first_last' });
      // Abmeldedatum aus den Messwerten: eegabrechnung erwartet den letzten aktiven Tag (inklusive). Ob EEGFaktura mit
      // inactiveSince diesen oder den ersten inaktiven Tag meint, spielt so keine Rolle: es zaehlt der letzte Tag mit
      // gueltigen Werten in den 14 Tagen bis inactiveSince.
      plan.fixDeregistration ||= [];
      for (const dr of [...plan.deregister, ...plan.fixDeregistration]) {
        try { dr.datum = await letzterDatentag(dr.meter, dr.date || dr.inactiveSince); }
        catch (e) { dr.datumFehler = e.message; }
      }
      plan.fixDeregistration = plan.fixDeregistration.filter(f => !f.datum || f.datum !== f.from);
      if (plan.summary) plan.summary.fixDeregistration = plan.fixDeregistration.length;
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
            const mp = await api(`${eegPath}/members/${encodeURIComponent(memberId)}/meter-points`, { method: 'POST', headers: { ...bearer, 'Content-Type': 'application/json' }, body: JSON.stringify(cmp.payload), retry: false });
            created.meters++;
            const pf = Number(cmp.partFact);
            if (mp?.id && Number.isFinite(pf) && pf >= 1 && pf < 100) plan.setFactors.push({ memberNo: cmp.memberNo, meter: cmp.payload.zaehlpunkt, meterPointId: mp.id, factor: pf, previous: null });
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
      const json = { ...bearer, 'Content-Type': 'application/json' };
      const writeAllowed = () => {
        if (process.env.SYNC_WRITE_CONFIRM !== 'YES') throw Error('SYNC_WRITE_CONFIRM must be YES');
        if (cfg.write?.verifiedMasterdataPlan !== true) throw Error('write.verifiedMasterdataPlan not set; check masterdata-plan.json first');
      };
      // Zaehlpunkte abmelden, die in EEGFaktura inaktiv sind (nur ohne eigene EDA-Anbindung sinnvoll).
      if (mode === 'import' && cfg.masterdata?.deregister === true && plan.deregister.length) {
        writeAllowed();
        const done = { meters: 0, failed: [] };
        for (const dr of plan.deregister) {
          try {
            if (!dr.datum) throw Error(`kein gueltiger Messwert in den 14 Tagen bis ${dr.date}; Abmeldedatum bitte pruefen`);
            const current = await api(`${eegPath}/meter-points/${encodeURIComponent(dr.meterPointId)}`, { headers: bearer });
            const body = buildMeterDeregistration(current, dr.datum);
            await api(`${eegPath}/meter-points/${encodeURIComponent(dr.meterPointId)}`, { method: 'PUT', headers: json, body: JSON.stringify(body), retry: false });
            done.meters++;
          } catch (e) { done.failed.push({ meter: dr.meter, error: e.message }); }
        }
        entry.masterdata.deregistered = done;
        if (done.failed.length) report.warnings.push(`${c.tenant}: ${done.failed.length} Zaehlpunkte konnten nicht abgemeldet werden`);
      }
      // Bereits gesetztes Abmeldedatum weicht vom letzten Tag mit Werten ab -> angleichen.
      if (mode === 'import' && cfg.masterdata?.deregister === true && plan.fixDeregistration.length) {
        writeAllowed();
        const done = { meters: 0, failed: [] };
        for (const fd of plan.fixDeregistration) {
          try {
            if (!fd.datum) throw Error(`kein gueltiger Messwert in den 14 Tagen bis ${fd.inactiveSince}`);
            const current = await api(`${eegPath}/meter-points/${encodeURIComponent(fd.meterPointId)}`, { headers: bearer });
            const body = buildMeterUpdate(current, { abgemeldet_am: fd.datum });
            delete body.registriert_seit;
            await api(`${eegPath}/meter-points/${encodeURIComponent(fd.meterPointId)}`, { method: 'PUT', headers: json, body: JSON.stringify(body), retry: false });
            done.meters++;
          } catch (e) { done.failed.push({ meter: fd.meter, error: e.message }); }
        }
        entry.masterdata.deregistrationFixed = done;
        if (done.failed.length) report.warnings.push(`${c.tenant}: ${done.failed.length} Abmeldedaten konnten nicht korrigiert werden: ${done.failed.map(f => `${f.meter} (${f.error})`).join(', ')}`);
      }
      // Registrierungsdatum auf den frueheren Wert aus EEGFaktura vorziehen.
      if (mode === 'import' && cfg.masterdata?.fixRegistration === true && plan.fixRegistration.length) {
        writeAllowed();
        const done = { meters: 0, failed: [] };
        for (const fr of plan.fixRegistration) {
          try {
            const current = await api(`${eegPath}/meter-points/${encodeURIComponent(fr.meterPointId)}`, { headers: bearer });
            await api(`${eegPath}/meter-points/${encodeURIComponent(fr.meterPointId)}`, { method: 'PUT', headers: json, body: JSON.stringify(buildMeterRegistrationFix(current, fr.to)), retry: false });
            done.meters++;
          } catch (e) { done.failed.push({ meter: fr.meter, error: e.message }); }
        }
        entry.masterdata.registrationFixed = done;
        if (done.failed.length) report.warnings.push(`${c.tenant}: ${done.failed.length} Registrierungsdaten konnten nicht korrigiert werden`);
      }
      // Teilnahmefaktoren aus EEGFaktura uebernehmen (Verlauf bleibt erhalten).
      if (mode === 'import' && cfg.masterdata?.factors === true && plan.setFactors.length) {
        writeAllowed();
        const done = { meters: 0, failed: [] };
        const parts = await api(`${eegPath}/participations`, { headers: bearer });
        const list = Array.isArray(parts) ? parts : Array.isArray(parts?.items) ? parts.items : Array.isArray(parts?.data) ? parts.data : [];
        const today = viennaDate(Date.now());
        for (const f of plan.setFactors) {
          try {
            for (const op of planFactorChange(list, f.meterPointId, f.factor, today))
              await api(`${eegPath}${op.path}`, { method: op.method, headers: json, body: JSON.stringify(op.body), retry: false });
            done.meters++;
          } catch (e) { done.failed.push({ meter: f.meter, error: e.message }); }
        }
        entry.masterdata.factorsSet = done;
        if (done.failed.length) report.warnings.push(`${c.tenant}: ${done.failed.length} Teilnahmefaktoren konnten nicht gesetzt werden`);
      }
    } catch (e) {
      entry.masterdataError = e.message;
      report.warnings.push(`${c.tenant}: Stammdaten: ${e.message}`);
    }
  }

  // Zaehlpunkte, die eegabrechnung kennt (nach dem Anlegen neu gelesen). Messwerte anderer Zaehlpunkte
  // werden herausgenommen und gemeldet, statt die ganze Datei zu blockieren.
  let knownMeters = null;
  const targetMeters = new Map();
  const earliestReg = new Map(), beforeReg = {};
  try {
    const tm = await api(`${eegPath}/members`, { headers: bearer });
    const list = Array.isArray(tm) ? tm : Array.isArray(tm?.members) ? tm.members : Array.isArray(tm?.data) ? tm.data : [];
    for (const m of list) for (const mp of m.meter_points || []) {
      const id = String(mp.meter_id || mp.zaehlpunkt || '').trim().toUpperCase();
      const prev = targetMeters.get(id);
      if (!prev || (prev.abgemeldet_am && !mp.abgemeldet_am)) targetMeters.set(id, mp);
    }
    knownMeters = new Set(targetMeters.keys());
    for (const m of list) for (const mp of m.meter_points || []) {
      const id = String(mp.meter_id || mp.zaehlpunkt || '').trim().toUpperCase();
      const reg = mp.registriert_seit ? String(mp.registriert_seit).slice(0, 10) : null;
      // fruehestes Registrierungsdatum ueber alle Eintraege (Mieterwechsel) -> davor nimmt eegabrechnung nichts an
      if (reg && (!earliestReg.has(id) || reg < earliestReg.get(id))) earliestReg.set(id, reg);
    }
  } catch (e) { report.warnings.push(`${c.tenant}: Zaehlpunkte in eegabrechnung nicht lesbar (${e.message}); keine Vorfilterung`); }
  const unknownTotal = {};

  // Fehlt die Energierichtung in EEGFaktura (Datenfehler dort), die aus eegabrechnung verwenden.
  const noDirection = {};
  for (const [id, m] of meta) {
    if (['CONSUMPTION', 'GENERATION'].includes(m.direction)) continue;
    const tdir = String(targetMeters.get(id)?.direction || targetMeters.get(id)?.energierichtung || '').toUpperCase();
    if (['CONSUMPTION', 'GENERATION'].includes(tdir)) {
      m.direction = tdir;
      report.warnings.push(`${c.tenant}: ${id} ohne Energierichtung in EEGFaktura; ${tdir} aus eegabrechnung verwendet`);
    }
  }

  // Zeitstempelformat: per Probe-Vorschau ermitteln, wie eegabrechnung Zeiten ohne Zone liest.
  let tsFormat = null, tsFormatError = null;
  const wanted = cfg.xlsxTimestamps || 'auto';
  try {
    const probeDay = shiftDay(viennaDate(Date.now()), -1);
    const probeMeter = chooseProbeMeter([...meta.keys()], targetMeters, probeDay);
    if (!probeMeter) throw Error('kein in eegabrechnung aktiver Zaehlpunkt fuer die Zeitzonen-Probe');
    const probeFile = path.join(out, `${safe}-zeitzonen-probe.xlsx`);
    await saveXlsx(matrix(probeRows(probeMeter, meta.get(probeMeter).direction, probeDay), { tsFormat: 'plain' }), probeFile);
    const detected = timestampFormatFromPreview(await api(`${eegPath}/import/energiedaten/preview`, { method: 'POST', headers: bearer, body: xlsxForm(probeFile) }), probeDay);
    fs.unlinkSync(probeFile);
    if (wanted !== 'auto' && wanted !== detected) throw Error(`xlsxTimestamps "${wanted}" passt nicht zu eegabrechnung (erkannt: "${detected}")`);
    tsFormat = detected;
    entry.xlsxTimestamps = detected;
  } catch (e) {
    tsFormatError = e.message;
    report.warnings.push(`${c.tenant}: ${e.message}`);
  }

  const journalFile = path.join(out, `${safe}-import-journal.json`);
  // "startDate": "auto" -> vollstaendige Erstuebertragung ab dem fruehesten Aktivierungsdatum.
  const startDate = cfg.startDate === 'auto' ? earliestDate(people) : cfg.startDate;
  if (cfg.startDate === 'auto') {
    entry.startDate = startDate;
    if (!startDate) report.warnings.push(`${c.tenant}: kein Aktivierungsdatum in EEGFaktura gefunden; startDate auto -> letzte ${cfg.days || 7} Tage`);
  }
  const processFile = async (rows, file, batch) => {
    const missingResidual = rows.filter(r => r.direction === 'GENERATION' && r.residual === null).length;
    const missingQuality = rows.filter(r => !r.quality).length;
    batch.validation = { generationRows: rows.filter(r => r.direction === 'GENERATION').length, missingResidual, missingQuality };
    if (missingResidual) report.warnings.push(`${batch.file}: ${missingResidual} generation rows without residual; NOT billable`);
    if (missingQuality) report.warnings.push(`${batch.file}: ${missingQuality} rows without verified quality; NOT billable`);

    if (!tsFormat) throw Error(`Zeitstempelformat unbekannt (${tsFormatError || 'keine Probe'}); Datei nicht verarbeitet`);
    await saveXlsx(matrix(rows, { tsFormat }), file);
    batch.preview = await api(`${eegPath}/import/energiedaten/preview`, { method: 'POST', headers: bearer, body: xlsxForm(file) });
    if (batch.preview?.total_rows !== rows.length) report.warnings.push(`${batch.file}: preview count ${batch.preview?.total_rows} != ${rows.length}`);
    if (batch.preview?.skipped_meters) report.warnings.push(`${batch.file}: ${batch.preview.skipped_meters} meters unknown in eegabrechnung`);
    if (mode !== 'import') return;
    // Nichts Neues und nichts Abweichendes: nicht erneut importieren
    if (batch.preview?.new_rows === 0 && batch.preview?.conflict_rows === 0 && batch.preview?.total_rows === rows.length) { batch.import = { skipped: 'identisch' }; return; }

    // Freigabe-/Vorschaupruefung: blockierte Datei ueberspringen, die anderen weiter importieren.
    // Unsichere Zustaende (pending, Uploadfehler) brechen weiterhin den ganzen Lauf ab.
    try { requireWriteGate(cfg, rows, batch.preview); } catch (e) {
      batch.blocked = e.message;
      report.warnings.push(`${batch.file}: import blocked: ${e.message}`);
      return;
    }
    const digest = dataFingerprint(c.targetEegId, rows, { tsFormat });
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

  // Teilnahmefaktor je Zaehlpunkt und Tag aus den (gewichteten) EEGFaktura-Werten, fuer factorHistory
  const tfTage = new Map();
  for (const win of dayWindows({ days: cfg.days, batchDays: cfg.batchDays, startDate, endDate: cfg.endDate })) {
    const range = { from: new Date(win.from).toISOString(), to: new Date(win.to).toISOString() };
    const fail = (batch, e) => {
      batch.error = e.message;
      report.warnings.push(`${batch.file}: ${e.message}`);
      if (mode === 'import') throw e; // im Importmodus beim ersten Fehler anhalten
    };
    let rows = [];
    const skipped = {};
    const unknownInWindow = {};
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
          if (knownMeters && !knownMeters.has(meter.meter)) {
            const n = meter.data.filter(d => { const t = toMillis(d.ts); return t >= win.from && t < win.to; }).length;
            if (n) { unknownInWindow[meter.meter] = (unknownInWindow[meter.meter] || 0) + n; unknownTotal[meter.meter] = (unknownTotal[meter.meter] || 0) + n; }
            continue;
          }
          for (const d of meter.data) {
            // Halboffenes Fenster [from,to): ein inklusives API-Ende wuerde sonst das
            // Grenzintervall doppelt (in zwei Paketen) liefern.
            const ts = toMillis(d.ts);
            if (ts < win.from || ts >= win.to) { outside++; continue; }
            const reg = earliestReg.get(meter.meter);
            if (reg && ts < viennaMidnight(reg)) {
              const b = beforeReg[meter.meter] ||= { registriert_seit: reg, firstReading: new Date(ts).toISOString().slice(0, 10), count: 0, mitWert: 0 };
              if (new Date(ts).toISOString().slice(0, 10) < b.firstReading) b.firstReading = new Date(ts).toISOString().slice(0, 10);
              b.count++;
              // EEGFaktura liefert fuer die Zeit vor der Aktivierung meist leere Werte (0) -> nur echte Werte melden
              try {
                const r = ['CONSUMPTION', 'GENERATION'].includes(meta.get(meter.meter).direction) ? mapReading(meter.meter, d, meta.get(meter.meter), cfg.mapping) : null;
                if (r && Number(r.total) > 0) {
                  b.mitWert++;
                  const dd = new Date(ts).toISOString().slice(0, 10);
                  if (!b.ersterWert || dd < b.ersterWert) b.ersterWert = dd;
                  if (!b.letzterWert || dd > b.letzterWert) b.letzterWert = dd;
                }
              } catch {}
              continue;
            }
            if (!['CONSUMPTION', 'GENERATION'].includes(meta.get(meter.meter).direction)) {
              noDirection[meter.meter] = (noDirection[meter.meter] || 0) + 1;
              continue; // ohne Richtung nicht abbildbar; nicht die ganze Gemeinschaft abbrechen
            }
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
    // vor der fullTotal-Umrechnung: hier sind die Werte noch mit dem Teilnahmefaktor gewichtet
    tagesfaktorenSammeln(rows, tfTage, meta);
    if (factorOnly) { entry.batches.push({ ...fetchInfo, rows: rows.length, factorOnly: true }); rows = null; continue; }

    // Bezug: gewichteten Gesamtwert aus EEGFaktura auf den vollen Messwert (G.01) zurückrechnen – so speichert
    // eegabrechnung den eigenen EDA-Import. Abschalten: mapping.consumption.fullTotal = false
    if (cfg.mapping?.consumption?.fullTotal !== false) {
      const g = vollerMesswert(rows, meta);
      for (const [m, u] of Object.entries(g.umgerechnet)) {
        const e = (entry.fullTotal ||= {})[m] ||= { tage: 0, faktor: u.faktor };
        e.tage += u.tage;
        e.faktor = u.faktor;
      }
      if (Object.keys(g.unklar).length) report.warnings.push(`${c.tenant} ${win.label}: Teilnahmefaktor nicht aus den Werten bestimmbar, Gesamtverbrauch unverändert: ${Object.entries(g.unklar).map(([m, d]) => `${m.slice(-8)} (${d.length} Tage)`).join(', ')}`);
    }
    
    const groups = splitByTimestamps(rows);
    for (const [g, groupRows] of groups.entries()) {
      const name = `${safe}-${win.label}${groups.length > 1 ? `-${g + 1}` : ''}.xlsx`;
      const batch = { file: name, ...range, rows: groupRows.length, meters: new Set(groupRows.map(r => r.meter)).size };
      if (g === 0 && Object.keys(skipped).length) batch.skippedByQuality = skipped;
      if (g === 0 && Object.keys(unknownInWindow).length) batch.skippedUnknownMeters = unknownInWindow;
      if (g === 0 && fetchInfo.ignoredOutsideWindow) batch.ignoredOutsideWindow = fetchInfo.ignoredOutsideWindow;
      entry.batches.push(batch);
      try { await processFile(groupRows, path.join(out, name), batch); } catch (e) { fail(batch, e); }
    }
  }
  if (Object.keys(unknownTotal).length)
    report.warnings.push(`${c.tenant}: Messwerte von ${Object.keys(unknownTotal).length} Zaehlpunkten nicht uebertragen, da in eegabrechnung unbekannt: ${Object.entries(unknownTotal).map(([m, n]) => `${m} (${n})`).join(', ')}`);
  entry.unknownMeters = unknownTotal;
  if (Object.keys(noDirection).length) {
    entry.metersWithoutDirection = noDirection;
    report.warnings.push(`${c.tenant}: Messwerte ohne Energierichtung (weder EEGFaktura noch eegabrechnung) nicht uebertragen: ${Object.entries(noDirection).map(([m, n]) => `${m} (${n})`).join(', ')}`);
  }
  if (Object.keys(beforeReg).length) {
    entry.readingsBeforeRegistration = beforeReg;
    const echt = Object.entries(beforeReg).filter(([, b]) => b.mitWert > 0);
    const leer = Object.keys(beforeReg).length - echt.length;
    if (echt.length)
      report.warnings.push(`${c.tenant}: Messwerte (> 0) vor dem Registrierungsdatum in eegabrechnung nicht uebertragen: ${echt.map(([m, b]) => `${m} (${b.mitWert} Werte > 0 von ${b.ersterWert} bis ${b.letzterWert}, registriert_seit ${b.registriert_seit})`).join(', ')}`);
    if (leer) entry.leereWerteVorRegistrierung = leer; // nur Nullwerte vor der Aktivierung: kein Hinweis noetig
  }
  try {
    await faktorverlaufAnwenden({ tfTage, eegPath, bearer, cfg, mode, report, entry, tenant: c.tenant, api, earliestReg, meta });
  } catch (e) {
    report.warnings.push(`${c.tenant}: Teilnahmefaktor-Verlauf: ${e.message}`);
  }
  console.log(`${c.tenant}: ${people.length} participants, ${meters.length} meters, ${entry.batches.reduce((a, b) => a + b.rows, 0)} readings`);
}

let exitCode = 0;
try {
  // Anmeldung wiederverwenden: eegabrechnung begrenzt Logins (429 bei vielen Laeufen hintereinander).
  const tokenFile = path.join(out, '.eegabrechnung-token.json');
  let token = null;
  try {
    const t = JSON.parse(fs.readFileSync(tokenFile, 'utf8'));
    if (t.token && t.exp > Date.now() + 10 * 60e3) {
      await api(`${dest}/api/v1/eegs`, { headers: { Authorization: `Bearer ${t.token}` }, retry: false });
      token = t.token;
    }
  } catch { token = null; }
  if (!token) {
    const login = await api(`${dest}/api/v1/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, retry: false,
      body: JSON.stringify({ email: process.env.EEGABRECHNUNG_EMAIL, password: process.env.EEGABRECHNUNG_PASSWORD }),
    });
    if (!login?.token) throw Error('Target login returned no token');
    token = login.token;
    let exp = Date.now() + 30 * 60e3;
    try { const p = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()); if (p.exp) exp = p.exp * 1000; } catch {}
    try { fs.writeFileSync(tokenFile, JSON.stringify({ token, exp }), { mode: 0o600 }); } catch {}
  }
  const bearer = { Authorization: `Bearer ${token}` };
  const list = await api(`${dest}/api/v1/eegs`, { headers: bearer });
  const eegs = Array.isArray(list) ? list : Array.isArray(list?.eegs) ? list.eegs : Array.isArray(list?.data) ? list.data : [];
  // Jede Gemeinschaft fuer sich: ein Fehler bei einer haelt die anderen nicht auf.
  // SYNC_ONLY=RC106901,RC107213 -> nur diese Gemeinschaften (z. B. fuer gezieltes Nachladen)
  const only = (env.SYNC_ONLY || '').split(',').map(x => x.trim().toUpperCase()).filter(Boolean);
  for (const c of cfg.communities.filter(x => !only.length || only.includes(String(x.tenant).toUpperCase()))) {
    try { await syncCommunity(c, bearer, eegs); } catch (e) {
      const existing = report.communities.find(x => x.tenant === c.tenant);
      if (existing) existing.error = e.message; else report.communities.push({ tenant: c.tenant, error: e.message, batches: [] });
      report.warnings.push(`${c.tenant}: ${e.message}`);
      console.error(`${c.tenant}: ${e.message}`);
    }
  }
  const failed = report.communities.flatMap(c => c.batches).filter(b => b.error || b.blocked).length + report.communities.filter(c => c.error).length;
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
