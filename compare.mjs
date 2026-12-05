#!/usr/bin/env node
// Nur lesend: vergleicht einen EDA-Energiedaten-Export (XLSX) mit den EEGFaktura-Rohdaten
// desselben Zeitraums und schlaegt das Kanal-/Qualitaets-Mapping vor. Schreibt nichts nach eegabrechnung.
//
//   docker compose run --rm eegfaktura-sync node compare.mjs /app/output/eda-export.xlsx [TENANT]
import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { api, eegfakturaAuth } from './http.mjs';
import { peopleOf, meterMap, normRaw, toMillis } from './lib.mjs';
import { parseEda, analyze, SHIFTS } from './compare-lib.mjs';

const [file, tenantArg] = process.argv.slice(2);
if (!file) throw Error('Aufruf: node compare.mjs <eda-export.xlsx> [TENANT]');
const cfg = JSON.parse(fs.readFileSync(process.env.SYNC_CONFIG || '/app/config.json', 'utf8'));
const community = tenantArg ? cfg.communities.find(c => c.tenant === tenantArg) : cfg.communities[0];
if (!community) throw Error(`Gemeinschaft ${tenantArg} nicht in config.json`);
const base = (cfg.sourceBase || 'https://eegfaktura.at').replace(/\/$/, '');
const out = cfg.outputDir || '/app/output';
const auth = eegfakturaAuth();

// EDA-Datei lesen: kombiniertes Blatt "Energiedaten" bevorzugt.
const wb = new ExcelJS.Workbook();
await wb.xlsx.readFile(file);
const sheet = wb.getWorksheet('Energiedaten') || wb.worksheets.find(w => w.name.startsWith('Energiedaten_'));
if (!sheet) throw Error('Kein Blatt "Energiedaten" in der Datei');
const rows = [];
sheet.eachRow({ includeEmpty: true }, (row, n) => { rows[n - 1] = row.values.slice(1); });
for (let i = 0; i < rows.length; i++) rows[i] ||= [];
const eda = parseEda(rows);
const edaMeters = [...new Set(eda.columns.map(c => c.meter))];
console.log(`EDA-Datei: ${edaMeters.length} Zaehlpunkte, ${eda.columns.length} Spalten, ${eda.times.length} Zeilen`);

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

const result = analyze(eda, raw, directions);
const report = {
  createdAt: new Date().toISOString(), tenant: community.tenant, edaFile: path.basename(file),
  meters: { inEda: edaMeters.length, inEegfaktura: known.length, withRawData: raw.size, unknownInEegfaktura: unknown },
  ...result,
};
const target = path.join(out, `${community.tenant.replace(/[^A-Za-z0-9_-]/g, '_')}-compare-report.json`);
fs.writeFileSync(target, JSON.stringify(report, null, 2), { mode: 0o600 });

const pct = x => `${(x * 100).toFixed(1)} %`;
console.log(`\nZeitlage: EDA als ${result.timing.mode === 'vienna' ? 'Wiener Zeit' : 'UTC'}, Versatz ${result.timing.shift} min`);
console.log('\nSpaltentyp                 -> Rohkanal  (Uebereinstimmung der Spalten)');
for (const g of result.groups) {
  const label = `${g.direction} ${g.kind}`.padEnd(26);
  const info = g.channel === null ? 'kein eindeutiger Kanal' : `value[${g.channel}]`;
  console.log(`${label} -> ${info.padEnd(9)} (${pct(g.agreement)} von ${g.columns - g.inconclusive}${g.inconclusive ? `, ${g.inconclusive} nur Nullen` : ''})`);
}
console.log('\nqov -> EDA-Qualitaet:', JSON.stringify(result.qualityTable));
console.log('\nVorschlag fuer config.json "mapping":');
console.log(JSON.stringify(result.suggestion.mapping, null, 2));
for (const n of result.suggestion.notes) console.log('Hinweis:', n);
if (unknown.length) console.log(`Hinweis: ${unknown.length} Zaehlpunkte der EDA-Datei sind in EEGFaktura unbekannt.`);
console.log(`\nDetails: ${target}`);
