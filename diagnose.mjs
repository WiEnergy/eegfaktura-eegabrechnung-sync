#!/usr/bin/env node
// Nur lesend: Warum meldet die Vorschau Konflikte? Vergleicht fuer einige Zaehlpunkte die in
// eegabrechnung vorhandenen Werte mit EEGFaktura und sucht den passenden Zeitversatz.
//   docker compose run --rm eegfaktura-sync node diagnose.mjs RC104940 2026-10-04 2026-10-11 [anzahl]
import fs from 'node:fs';
import { api, eegfakturaAuth } from './http.mjs';
import { peopleOf, meterMap, normRaw, toMillis, viennaMidnight } from './lib.mjs';
import { resolveTargetEeg } from './masterdata.mjs';
import { shiftScores } from './compare-lib.mjs';

const [tenant, from, to, nArg] = process.argv.slice(2);
if (!tenant || !from || !to) throw Error('Aufruf: node diagnose.mjs <TENANT> <von YYYY-MM-DD> <bis YYYY-MM-DD> [anzahl Zaehlpunkte]');
const cfg = JSON.parse(fs.readFileSync(process.env.SYNC_CONFIG || '/app/config.json', 'utf8'));
const community = cfg.communities.find(c => c.tenant === tenant) || { tenant };
const base = (cfg.sourceBase || 'https://eegfaktura.at').replace(/\/$/, '');
const dest = (cfg.targetBase || 'http://app-eegabrechnung-api-1:8080').replace(/\/$/, '');
const auth = eegfakturaAuth();
const login = await api(`${dest}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, retry: false,
  body: JSON.stringify({ email: process.env.EEGABRECHNUNG_EMAIL, password: process.env.EEGABRECHNUNG_PASSWORD }) });
const bearer = { Authorization: `Bearer ${login.token}` };
const eegList = await api(`${dest}/api/v1/eegs`, { headers: bearer });
const target = resolveTargetEeg(community, Array.isArray(eegList) ? eegList : eegList?.eegs || eegList?.data || []);
const eegPath = `${dest}/api/v1/eegs/${target.eeg.id}`;

const meta = meterMap(peopleOf(await api(`${base}/api/master/masterdata`, { headers: auth(tenant) })));
const members = await api(`${eegPath}/members`, { headers: bearer });
const mpIds = new Map();
for (const m of Array.isArray(members) ? members : members?.data || []) for (const mp of m.meter_points || []) mpIds.set(String(mp.meter_id).toUpperCase(), mp.id);
const sample = [...meta.keys()].filter(id => mpIds.has(id)).sort((a, b) => (meta.get(a).direction === 'CONSUMPTION' ? 0 : 1) - (meta.get(b).direction === 'CONSUMPTION' ? 0 : 1)).slice(0, Number(nArg) || 6);

const start = viennaMidnight(from), end = viennaMidnight(to);
const raw = await api(`${base}/energystore/query/rawdata`, { method: 'POST', headers: auth(tenant),
  body: JSON.stringify({ ecId: target.ecId, cps: sample.map(meteringPoint => ({ meteringPoint })), start: start - 4 * 3600e3, end: end + 4 * 3600e3 }) });
const rawBy = new Map(normRaw(raw).map(m => [m.meter, new Map(m.data.map(d => [toMillis(d.ts), Number(d.value[0])]))]));

console.log(`EEG: ${target.eeg.name}  Zeitraum ${from} bis ${to}  Stichprobe ${sample.length} Zaehlpunkte\n`);
const overall = {};
for (const id of sample) {
  const rows = [];
  for (let offset = 0; ; offset += 500) {
    const page = await api(`${eegPath}/meter-points/${mpIds.get(id)}/readings?from=${from}&to=${to}&limit=500&offset=${offset}`, { headers: bearer });
    rows.push(...(page.readings || []));
    if (!page.readings?.length || rows.length >= page.total_count) break;
  }
  const existing = new Map(rows.map(r => [Date.parse(r.ts), Number(r.wh_total)]));
  const sources = [...new Set(rows.map(r => r.source))].join(',');
  const imported = rows.map(r => r.created_at).filter(Boolean).sort();
  const scores = shiftScores(existing, rawBy.get(id) || new Map());
  const best = scores[0], zero = scores.find(s => s.shift === 0);
  for (const s of scores) overall[s.shift] = (overall[s.shift] || 0) + s.matchedNonzero;
  console.log(`${id.slice(-8)} ${meta.get(id).direction.padEnd(11)} vorhanden ${String(rows.length).padStart(4)}  Quelle ${sources || '-'}  importiert ${imported[0]?.slice(0, 10) || '-'}..${imported.at(-1)?.slice(0, 10) || '-'}`);
  console.log(`         Versatz 0: ${(zero.rate * 100).toFixed(1)} % gleich   bester Versatz ${best.shift} min: ${(best.rate * 100).toFixed(1)} %`);
}
const top = Object.entries(overall).sort((a, b) => b[1] - a[1])[0];
console.log(`\nGesamt: beste Uebereinstimmung bei Versatz ${top?.[0]} min.`);
console.log('Versatz 0 = Werte stimmen zeitlich, weichen aber ab. Versatz -60/-120 = alte Werte um 1/2 h verschoben (Wiener Zeit als UTC importiert).');
