#!/usr/bin/env node
// Dauerbetrieb: startet sync.mjs taeglich zur eingestellten Wiener Uhrzeit, solange EEGFaktura fuehrend ist.
//   config.json -> "schedule": { "dailyAt": "05:30", "days": 14, "backfillDay": 5, "mode": "preview", "runOnStart": false }
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { nextDailyRun, planRun, viennaDate } from './lib.mjs';
import { atomicJson } from './safety.mjs';

const configFile = process.env.SYNC_CONFIG || '/app/config.json';
const here = path.dirname(fileURLToPath(import.meta.url));
const readCfg = () => JSON.parse(fs.readFileSync(configFile, 'utf8'));
const log = msg => console.log(`${new Date().toISOString()} ${msg}`);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function runSync(plan, schedule) {
  const env = { ...process.env, SYNC_MODE: schedule.mode || 'preview' };
  delete env.SYNC_CONFLICT_MODE; // Ueberschreiben nie automatisch
  if (plan.kind === 'backfill') { env.SYNC_START_DATE = plan.startDate; env.SYNC_END_DATE = plan.endDate; }
  else { env.SYNC_DAYS = String(plan.days); env.SYNC_START_DATE = ''; env.SYNC_END_DATE = ''; }
  return new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(here, 'sync.mjs')], { env, stdio: 'inherit' });
    child.on('exit', code => resolve(code ?? 1));
    child.on('error', e => { log(`spawn failed: ${e.message}`); resolve(1); });
  });
}

async function notify(url, payload) {
  if (!url) return;
  try {
    await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(15_000) });
  } catch (e) { log(`webhook failed: ${e.message}`); }
}

async function once(outDir, schedule) {
  const plan = planRun(viennaDate(Date.now()), schedule);
  log(`run ${plan.kind} mode=${schedule.mode || 'preview'} ${plan.kind === 'backfill' ? `${plan.startDate}..${plan.endDate}` : `last ${plan.days} days`}`);
  const code = await runSync(plan, schedule);
  let report = {};
  try { report = JSON.parse(fs.readFileSync(path.join(outDir, 'report.json'), 'utf8')); } catch {}
  const summary = {
    at: new Date().toISOString(), plan, exitCode: code, status: report.status || 'unknown',
    imported: (report.communities || []).flatMap(c => c.batches).filter(b => b.import && !b.import.skipped).length,
    blocked: (report.communities || []).flatMap(c => c.batches).filter(b => b.blocked || b.error).length,
    warnings: report.warnings || [], error: report.error,
  };
  log(`finished exit=${code} status=${summary.status} imported=${summary.imported} blocked=${summary.blocked}`);
  if (code === 3) log('skipped: another sync was running');
  else if (summary.status !== 'ok' || schedule.notifyAlways) await notify(schedule.webhookUrl, summary);
  return summary;
}

let last = null;
let first = true;
for (;;) {
  let cfg;
  try { cfg = readCfg(); } catch (e) { log(`config error: ${e.message}; retry in 10 min`); await sleep(600_000); continue; }
  const schedule = cfg.schedule || {};
  const outDir = cfg.outputDir || '/app/output';
  const stateFile = path.join(outDir, 'scheduler-state.json');
  if (first && schedule.runOnStart) last = await once(outDir, schedule);
  first = false;
  const next = nextDailyRun(Date.now(), schedule.dailyAt);
  try { atomicJson(stateFile, { nextRun: new Date(next).toISOString(), schedule, lastRun: last }); } catch {}
  log(`next run ${new Date(next).toISOString()} (${schedule.dailyAt || '05:30'} Vienna)`);
  // In Etappen schlafen, damit Aenderungen an config.json (z. B. Uhrzeit) spaetestens nach 1 h greifen.
  while (Date.now() < next) {
    await sleep(Math.min(next - Date.now(), 3600_000));
    try { const c = readCfg(); if ((c.schedule?.dailyAt || '05:30') !== (schedule.dailyAt || '05:30')) break; } catch {}
  }
  if (Date.now() < next) continue;
  // Konfiguration direkt vor dem Lauf neu lesen (z. B. geaenderter Modus).
  let current = cfg;
  try { current = readCfg(); } catch (e) { log(`config error before run, using previous: ${e.message}`); }
  last = await once(current.outputDir || outDir, current.schedule || {});
}
