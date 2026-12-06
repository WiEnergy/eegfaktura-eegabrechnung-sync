#!/usr/bin/env node
// Nur lesend: vergleicht einen EDA-Energiedaten-Export oder einen EEGFaktura-Energy-Report (XLSX) mit den EEGFaktura-Rohdaten
// desselben Zeitraums und schlaegt das Kanal-/Qualitaets-Mapping vor. Schreibt nichts nach eegabrechnung.
//
//   docker compose run --rm eegfaktura-sync node compare.mjs /app/output/eda-export.xlsx [TENANT]
import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { api, eegfakturaAuth } from './http.mjs';
import { peopleOf, meterMap, normRaw, toMillis } from './lib.mjs';
import { parseEda, parseSummary, analyze, SHIFTS } from './compare-lib.mjs';
import { resolveTargetEeg } from './masterdata.mjs';

const [file, tenantArg] = process.argv.slice(2);
if (!file) throw Error('Aufruf: node compare.mjs <eda-export.xlsx> [TENANT]');
const cfg = JSON.parse(fs.readFileSync(process.env.SYNC_CONFIG || '/app/config.json', 'utf8'));
const community = tenantArg ? cfg.communities.find(c => c.tenant === tenantArg) : cfg.communities[0];
if (!community) throw Error(`Gemeinschaft ${tenantArg} nicht in config.json`);
const base = (cfg.sourceBase || 'https://eegfaktura.at').replace(/\/$/, '');
const out = cfg.outputDir || '/app/output';
const auth = eegfakturaAuth();

// Gemeinschafts-ID (ecId) wie im Sync aus eegabrechnung ermitteln, wenn sie nicht konfiguriert ist.
if (!community.ecId && process.env.EEGABRECHNUNG_EMAIL) {
  try {
    const dest = (cfg.targetBase || 'http://app-eegabrechnung-api-1:8080').replace(/\/$/, '');
    const login = await api(`${dest}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, retry: false,
      body: JSON.stringify({ email: process.env.EEGABRECHNUNG_EMAIL, password: process.env.EEGABRECHNUNG_PASSWORD }) });
    const list = await api(`${dest}/api/v1/eegs`, { headers: { Authorization: `Bearer ${login.token}` } });
    community.ecId = resolveTargetEeg(community, Array.isArray(list) ? list : list?.eegs || list?.data || []).ecId;
  } catch (e) { console.log(`Hinweis: Gemeinschafts-ID nicht ermittelt (${e.message}); verwende ${community.tenant}`); }
}

// EDA-Datei lesen: kombiniertes Blatt "Energiedaten" bevorzugt.
const wb = new ExcelJS.Workbook();
await wb.xlsx.readFile(file);
const sheet = wb.getWorksheet('Energiedaten') || wb.worksheets.find(w => w.name.startsWith('Energiedaten_'));
if (!sheet) throw Error('Kein Blatt "Energiedaten" in der Datei');
const sheetRows = ws => {
  const rows = [];
  ws.eachRow({ includeEmpty: true }, (row, n) => { rows[n - 1] = row.values.slice(1); });
  for (let i = 0; i < rows.length; i++) rows[i] ||= [];
  return rows;
};
const eda = parseEda(sheetRows(sheet));
// EEGFaktura-Reports haben ein Summary-Blatt mit Qualitaetszaehlungen je Zaehlpunkt.
const summarySheet = wb.getWorksheet('Summary');
const summary = summarySheet ? parseSummary(sheetRows(summarySheet)) : new Map();
const edaMeters = [...new Set(eda.columns.map(c => c.meter))];
console.log(`Vergleichsdatei: ${edaMeters.length} Zaehlpunkte, ${eda.columns.length} Spalten, ${eda.times.length} Zeilen${summary.size ? `, Summary fuer ${summary.size} Zaehlpunkte` : ''}`);
if (eda.skippedAmbiguous) console.log(`Hinweis: ${eda.skippedAmbiguous} Zeilen der doppelten Oktober-Stunde sind nur einmal vorhanden (zusammengefasst) und werden nicht verglichen.`);

// Stammdaten fuer die Richtung, Rohdaten fuer den Zeitraum (+/- 2 h Puffer fuer die Versatzsuche).
const master = await api(`${base}/api/master/masterdata`, { headers: auth(community.tenant) });
const meta = meterMap(peopleOf(master));
const known = edaMeters.filter(m => meta.has(m));
const unknown = edaMeters.filter(m => !meta.has(m));
const directions = new Map(known.map(m => [m, meta.get(m).direction]));
const stamps = eda.times.flatMap(t => [t.utc, t.vienna]);
const pad = Math.max(...SHIFTS.map(Math.abs)) * 60_000 + 3_600_000;
const from = Math.min(...stamps) - pad, to = Math.max(...stamps) + pad;

const raw = new Map();
const CHUNK = 7 * 86_400_000;
for (let start = from; start < to; start += CHUNK) {
  const end = Math.min(to, start + CHUNK);
  for (let i = 0; i < known.length; i += 50) {
    const cps = known.slice(i, i + 50).map(meteringPoint => ({ meteringPoint }));
    const res = await api(`${base}/energystore/query/rawdata`, {
      method: 'POST', headers: auth(community.tenant),
      body: JSON.stringify({ ecId: community.ecId || community.tenant, cps, start, end }),
    });
    for (const m of normRaw(res)) {
      const series = raw.get(m.meter) || new Map();
      for (const d of m.data) series.set(toMillis(d.ts), { value: d.value, qov: d.qov });
      raw.set(m.meter, series);
    }
  }
}
console.log(`EEGFaktura: Rohdaten fuer ${raw.size} von ${known.length} Zaehlpunkten`);

const result = analyze(eda, raw, directions, summary);
const report = {
  createdAt: new Date().toISOString(), tenant: community.tenant, edaFile: path.basename(file),
  meters: { inEda: edaMeters.length, inEegfaktura: known.length, withRawData: raw.size, unknownInEegfaktura: unknown },
  ...result,
};
const target = path.join(out, `${community.tenant.replace(/[^A-Za-z0-9_-]/g, '_')}-compare-report.json`);
fs.writeFileSync(target, JSON.stringify(report, null, 2), { mode: 0o600 });

const pct = x => `${(x * 100).toFixed(1)} %`;
console.log(`\nZeitlage: Datei-Zeiten als ${result.timing.mode === 'vienna' ? 'Wiener Zeit' : 'UTC'}, Versatz ${result.timing.shift} min`);
console.log('\nSpaltentyp                 -> Rohkanal  (Uebereinstimmung der Spalten)');
for (const g of result.groups) {
  const label = `${g.direction} ${g.kind}`.padEnd(26);
  const info = g.channel === null ? 'kein eindeutiger Kanal' : `value[${g.channel}]`;
  console.log(`${label} -> ${info.padEnd(9)} (${pct(g.agreement)} von ${g.columns - g.inconclusive}${g.inconclusive ? `, ${g.inconclusive} nur Nullen` : ''})`);
}
if (Object.keys(result.qualityTable).length) console.log('\nqov -> Qualitaet (MM-Spalten):', JSON.stringify(result.qualityTable));
if (result.summaryQuality) {
  const q = result.summaryQuality;
  console.log(`\nqov gegen Summary-Zaehlungen (${q.meters} Zaehlpunkte, Anteil mit exakt gleicher Anzahl):`);
  for (const [key, p] of Object.entries(q.pairs).sort()) if (p.equal) console.log(`  qov ${key.replace('|', ' = ')}: ${pct(p.equal / q.meters)}`);
  console.log('  qov-Haeufigkeit gesamt (Gesamtkanal):', JSON.stringify(q.qovTotals));
  const sumOf = o => JSON.stringify(Object.fromEntries(Object.entries(o).filter(([, v]) => v)));
  const patterns = {};
  for (const m of q.perMeter) { const k = `qov ${sumOf(m.qov)}  Summary ${sumOf(m.summary)}  Intervalle ${m.intervals}`; patterns[k] = (patterns[k] || 0) + 1; }
  console.log('  Muster je Zaehlpunkt (Anzahl Zaehlpunkte):');
  for (const [k, n] of Object.entries(patterns).sort((a, b) => b[1] - a[1]).slice(0, 12)) console.log(`   ${String(n).padStart(3)} x ${k}`);
}
if (!Object.keys(result.qualityTable).length && !result.summaryQuality) console.log('\nKeine Qualitaetsangaben in der Datei.');
console.log('\nVorschlag fuer config.json "mapping":');
console.log(JSON.stringify(result.suggestion.mapping, null, 2));
for (const n of result.suggestion.notes) console.log('Hinweis:', n);
if (unknown.length) console.log(`Hinweis: ${unknown.length} Zaehlpunkte der EDA-Datei sind in EEGFaktura unbekannt.`);
console.log(`\nDetails: ${target}`);
