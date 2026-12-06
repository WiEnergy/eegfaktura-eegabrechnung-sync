// Vergleich eines EDA-Energiedaten-Exports mit den EEGFaktura-Rohdaten.
// Ziel: aus echten Daten ableiten, welcher Rohkanal welcher EDA-Spalte entspricht,
// welche Zeitlage die EEGFaktura-Zeitstempel haben und wie qov auf L0-L3 abbildet.
import { viennaLocalToUtc, viennaOffset } from './lib.mjs';

const MINUTE = 60_000;
export const SHIFTS = [-60, -45, -30, -15, 0, 15, 30, 45, 60];
const QUALITY = /^L[0-3]$/;

// Spaltentyp wie in eegabrechnung (importer/energiedaten.go, classifyColumn).
export function classify(header) {
  const h = String(header).toLowerCase();
  if (h.includes('gesamtverbrauch')) return 'total';
  if (h.includes('anteil gemeinschaftliche')) return 'community';
  if (h.includes('eigendeckung gemeinschaftliche') && !h.includes('aus erneuerbarer')) return 'self';
  if (h.includes('gesamte gemeinschaftliche erzeugung')) return 'total';
  if (h.includes('restüberschuss bei eg')) return 'residual';
  if (h.includes('gemeinschaftsüberschuss')) return 'surplus';
  return 'other';
}

export function cellValue(c) {
  if (c && typeof c === 'object' && !(c instanceof Date)) {
    if ('result' in c) return c.result;
    if (Array.isArray(c.richText)) return c.richText.map(t => t.text).join('');
    if ('text' in c) return c.text;
  }
  return c;
}

// Zeitstempel einer Datenzeile als Wandzeit (Komponenten als UTC kodiert), sonst null.
export function parseWall(c) {
  c = cellValue(c);
  if (c instanceof Date) return Math.round(c.getTime() / MINUTE) * MINUTE;
  if (typeof c === 'number' && c > 30000 && c < 80000) return Math.round((c - 25569) * 1440) * MINUTE;
  if (typeof c !== 'string') return null;
  const s = c.trim();
  let m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (m) return Date.UTC(+m[3], +m[2] - 1, +m[1], +m[4], +m[5]);
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  return null;
}

// Zahl wie der Go-Parser lesen (erstes Token, Kommas als Tausendertrenner entfernt). Leer -> null.
function number(c) {
  c = cellValue(c);
  if (c === null || c === undefined || c === '') return null;
  if (typeof c === 'number') return c;
  const t = String(c).trim().split(/\s+/)[0].replace(/,/g, '');
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

const text = c => { c = cellValue(c); return c === null || c === undefined ? '' : String(c).trim(); };

// rows: Array von Zeilen, jede Zeile ein Array von Zellen (Index 0 = Spalte A).
export function parseEda(rows) {
  const find = needle => rows.findIndex(r => text(r?.[0]).toLowerCase().includes(needle));
  const meterRow = find('meteringp'), codeRow = find('meterc'), dirRow = find('direction');
  if (meterRow < 0 || codeRow < 0) throw Error('EDA-Datei: Zeilen MeteringpointID/Metercode nicht gefunden');

  const meters = rows[meterRow], codes = rows[codeRow];
  const width = Math.max(meters.length, codes.length);
  const colMeter = [];
  let current = '';
  for (let i = 1; i < width; i++) {
    const v = text(meters[i]);
    const up = v.toUpperCase();
    if (v === '' || up === 'TOTAL') continue;
    if (up === 'MM') { if (current) colMeter[i] = current; continue; }
    current = up;
    colMeter[i] = current;
  }
  const columns = [];
  for (let i = 1; i < width; i++) {
    const header = text(codes[i]);
    if (!colMeter[i] || header === '' || text(meters[i]).toUpperCase() === 'MM') continue;
    const qualCol = text(meters[i + 1]).toUpperCase() === 'MM' ? i + 1 : -1;
    columns.push({
      col: i, qualCol, meter: colMeter[i], header, kind: classify(header),
      direction: dirRow >= 0 ? text(rows[dirRow][i]).toUpperCase() : '',
      values: [], quality: [],
    });
  }

  const times = [];
  const seen = new Map();
  for (let r = codeRow + 1; r < rows.length; r++) {
    const row = rows[r];
    const wall = parseWall(row?.[0]);
    if (wall === null) continue;
    // Doppelte Stunde im Oktober: erstes Auftreten = Sommerzeit.
    let vienna = viennaLocalToUtc(wall);
    const alt = vienna - 3_600_000;
    const ambiguous = alt + viennaOffset(alt) === wall;
    if (!seen.has(wall) && ambiguous) vienna = alt;
    seen.set(wall, (seen.get(wall) || 0) + 1);
    times.push({ utc: wall, vienna, ambiguous });
    for (const c of columns) {
      c.values.push(number(row[c.col]));
      const q = c.qualCol >= 0 ? text(row[c.qualCol]).toUpperCase() : (String(text(row[c.col])).split(/\s+/)[1] || '');
      c.quality.push(QUALITY.test(q) ? q : '');
    }
  }
  if (!times.length) throw Error('EDA-Datei: keine Datenzeilen gefunden');
  // Doppelte Oktober-Stunde nur einmal vorhanden (EEGFaktura-Report summiert sie): nicht vergleichbar.
  let skipped = 0;
  for (const t of times) if (t.ambiguous && seen.get(t.utc) === 1) { t.skip = true; skipped++; }
  return { times, columns, skippedAmbiguous: skipped };
}

const close = (a, b) => Math.abs(a - b) <= Math.max(0.0005, Math.abs(b) * 0.001);

// raw: Map Zaehlpunkt -> Map ts(ms UTC) -> { value: [], qov: [] }
// directions: Map Zaehlpunkt -> 'CONSUMPTION' | 'GENERATION'
export function analyze(eda, raw, directions, summary = new Map()) {
  const usable = eda.columns.filter(c => raw.has(c.meter));
  const stats = usable.map(c => {
    const nonNull = c.values.filter(v => v !== null);
    return { c, nonzeroShare: nonNull.length ? nonNull.filter(v => v > 0).length / nonNull.length : 0, byOffset: {} };
  });

  // 1) Jede Kombination aus Zeitdeutung, Versatz und Rohkanal zaehlen.
  const global = {};
  for (const mode of ['utc', 'vienna']) for (const shift of SHIFTS) {
    const key = `${mode}|${shift}`;
    global[key] = 0;
    for (const s of stats) {
      const series = raw.get(s.c.meter);
      const compared = [], matched = [];
      s.c.values.forEach((v, i) => {
        if (v === null || eda.times[i].skip) return;
        const rec = series.get(eda.times[i][mode] + shift * MINUTE);
        if (!rec) return;
        rec.value.forEach((rv, ch) => {
          const n = Number(rv);
          compared[ch] = (compared[ch] || 0) + 1;
          if (Number.isFinite(n) && close(n, v)) matched[ch] = (matched[ch] || 0) + 1;
        });
      });
      s.byOffset[key] = { compared, matched };
      // Spalten ohne nennenswerte Werte (fast nur 0) sagen ueber die Zeitlage nichts aus.
      if (s.nonzeroShare >= 0.05) global[key] += Math.max(0, ...Array.from(matched, x => x || 0));
    }
  }
  // Bei Gleichstand (Zeitraum ohne Zeitumstellung) Wiener Zeit und kleinsten Versatz bevorzugen.
  const ranked = Object.entries(global).sort((a, b) => b[1] - a[1]
    || (a[0].startsWith('vienna') ? -1 : 0) - (b[0].startsWith('vienna') ? -1 : 0)
    || Math.abs(Number(a[0].split('|')[1])) - Math.abs(Number(b[0].split('|')[1])));
  const [bestKey] = ranked[0] || ['vienna|0'];
  const tiedWithUtc = ranked.some(([k, v]) => k.startsWith('utc') && v === global[bestKey] && bestKey.startsWith('vienna'));
  const [mode, shiftStr] = bestKey.split('|');
  const shift = Number(shiftStr);

  // 2) Pro Spalte die Trefferquote je Rohkanal bei der besten Zeitlage.
  const columns = stats.map(s => {
    const { compared, matched } = s.byOffset[bestKey];
    const rates = compared.map((n, ch) => n ? (matched[ch] || 0) / n : 0);
    const best = rates.reduce((b, r, ch) => r > rates[b] ? ch : b, 0);
    // Gleichstand (z. B. Anteil == Eigendeckung in allen Intervallen): alle gleich guten Kanaele merken.
    const tied = rates.map((r, ch) => [r, ch]).filter(([r]) => rates.length && Math.abs(r - rates[best]) < 1e-12).map(([, ch]) => ch);
    return {
      tiedChannels: tied,
      meter: s.c.meter, direction: directions.get(s.c.meter) || s.c.direction, header: s.c.header, kind: s.c.kind,
      compared: compared[best] || 0, bestChannel: rates.length ? best : null, rate: rates[best] ?? 0,
      rates: rates.map(r => Math.round(r * 10000) / 10000),
      conclusive: s.nonzeroShare >= 0.05,
    };
  });

  // 3) Zusammenfassen je Richtung und Spaltentyp.
  const groups = {};
  for (const c of columns) {
    const key = `${c.direction}|${c.kind}`;
    const g = groups[key] ||= { direction: c.direction, kind: c.kind, columns: 0, inconclusive: 0, votes: {} };
    g.columns++;
    if (!c.conclusive) { g.inconclusive++; continue; }
    if (c.bestChannel === null || c.rate < 0.95) { g.votes.none = (g.votes.none || 0) + 1; continue; }
    for (const ch of c.tiedChannels) g.votes[ch] = (g.votes[ch] || 0) + 1;
  }
  for (const g of Object.values(groups)) {
    const [top, n] = Object.entries(g.votes).sort((a, b) => b[1] - a[1] || (a[0] === 'none') - (b[0] === 'none'))[0] || [];
    const voted = g.columns - g.inconclusive;
    g.channel = top !== undefined && top !== 'none' ? Number(top) : null;
    g.agreement = voted ? n / voted : 0;
  }

  // 4) qov des Gesamtkanals gegen die EDA-Qualitaet.
  const qualityTable = {};
  for (const s of stats.filter(x => x.c.kind === 'total')) {
    const dir = directions.get(s.c.meter) || s.c.direction;
    const ch = groups[`${dir}|total`]?.channel;
    if (ch === null || ch === undefined) continue;
    const series = raw.get(s.c.meter);
    s.c.quality.forEach((q, i) => {
      if (!q || eda.times[i].skip) return;
      const rec = series.get(eda.times[i][mode] + shift * MINUTE);
      if (!rec) return;
      const key = String(rec.qov?.[ch] ?? '(leer)');
      const row = qualityTable[key] ||= {};
      row[q] = (row[q] || 0) + 1;
    });
  }

  const summaryQuality = summary.size ? qualityFromSummary(eda, raw, directions, summary, groups, mode, shift) : null;
  return {
    timing: { mode, shift, scores: global, skippedAmbiguousRows: eda.skippedAmbiguous || 0 },
    columns, groups: Object.values(groups), qualityTable, summaryQuality,
    suggestion: suggest(groups, qualityTable, mode, shift, tiedWithUtc, summaryQuality),
  };
}

function suggest(groups, qualityTable, mode, shift, tiedWithUtc, summaryQuality) {
  const ch = (dir, kind) => {
    const g = groups[`${dir}|${kind}`];
    return g && g.channel !== null && g.agreement >= 0.9 ? g.channel : null;
  };
  const residual = ch('GENERATION', 'residual') ?? ch('GENERATION', 'surplus');
  const qovToLevel = {}, unclear = [];
  for (const [qov, counts] of Object.entries(qualityTable)) {
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    const [level, n] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
    if (qov !== '(leer)' && n / total >= 0.99) qovToLevel[qov] = level; else unclear.push(qov);
  }
  if (!Object.keys(qualityTable).length && summaryQuality) {
    Object.assign(qovToLevel, summaryQuality.mapping);
    unclear.push(...summaryQuality.unclear);
  }
  const notes = [];
  if (mode === 'vienna' && shift === 0) notes.push('EEGFaktura-Zeitstempel bezeichnen dasselbe Intervall wie die Vergleichsdatei (Wiener Zeit, Intervallbeginn). Der Sync schreibt UTC und ist damit konsistent zu EDA-XML-Daten in eegabrechnung.');
  else if (mode === 'utc' && shift === 0) notes.push('Datei und EEGFaktura stimmen nur ueberein, wenn die Datei-Zeiten als UTC gelesen werden. Bitte pruefen, ob der Export in UTC erstellt wurde.');
  else notes.push(`Zeitversatz ${shift} min (Datei-Zeiten als ${mode === 'vienna' ? 'Wiener Zeit' : 'UTC'} gelesen): EEGFaktura bezeichnet vermutlich ${shift > 0 ? 'das Intervallende' : 'einen anderen Bezugspunkt'}. Vor einem Import klaeren.`);
  if (tiedWithUtc) notes.push('Der Zeitraum enthaelt keine Zeitumstellung, Wiener Zeit und UTC sind daher nicht unterscheidbar. Fuer einen eindeutigen Befund einen Export ueber Ende Maerz oder Ende Oktober verwenden.');
  if (residual === null) notes.push('Kein eindeutiger Rohkanal fuer den Restueberschuss gefunden (oder keine Erzeuger in der Datei).');
  if (unclear.length) notes.push(`qov-Werte ohne eindeutige Zuordnung: ${unclear.join(', ')}`);
  return {
    mapping: {
      consumption: { total: ch('CONSUMPTION', 'total'), community: ch('CONSUMPTION', 'community'), self: ch('CONSUMPTION', 'self') },
      generation: { total: ch('GENERATION', 'total'), residual },
      quality: { qovToLevel },
    },
    timestampsMatchAsIs: mode === 'vienna' && shift === 0,
    notes,
  };
}

// Summary-Blatt eines EEGFaktura-Energy-Reports: je Zaehlpunkt Anzahl Intervalle je Qualitaet.
export function parseSummary(rows) {
  const result = new Map();
  let levels = null;
  for (const row of rows) {
    const first = text(row?.[0]);
    if (/z(ä|ae)hlpunkt$/i.test(first)) {
      levels = [];
      (row || []).forEach((c, i) => { const h = text(c).toUpperCase(); if (QUALITY.test(h)) levels.push([i, h]); });
      continue;
    }
    if (!levels || !/^AT\d/i.test(first)) continue;
    const counts = {};
    for (const [i, h] of levels) counts[h] = Number(cellValue(row[i])) || 0;
    result.set(first.toUpperCase(), counts);
  }
  return result;
}

// qov-Haeufigkeiten des Gesamtkanals im Berichtszeitraum gegen die Summary-Zaehlungen halten.
// Fehlt im Report eine Stufe (meist L1), gilt ihr Wert als Rest = Intervalle - gelistete Stufen.
function qualityFromSummary(eda, raw, directions, summary, groups, mode, shift) {
  const first = eda.times[0][mode] + shift * MINUTE;
  const last = eda.times[eda.times.length - 1][mode] + shift * MINUTE;
  const pairs = {}; // "qov|Lx" -> { equal, meters }
  const qovTotals = {}, perMeter = [];
  let meters = 0;
  for (const [meter, counts] of summary) {
    const series = raw.get(meter);
    const ch = groups[`${directions.get(meter)}|total`]?.channel;
    if (!series || ch === null || ch === undefined) continue;
    const qov = {};
    let intervals = 0;
    for (const [ts, rec] of series) {
      if (ts < first || ts > last) continue;
      intervals++;
      const k = String(rec.qov?.[ch] ?? '(leer)');
      qov[k] = (qov[k] || 0) + 1;
    }
    if (!intervals) continue;
    meters++;
    for (const [k, n] of Object.entries(qov)) qovTotals[k] = (qovTotals[k] || 0) + n;
    perMeter.push({ meter, intervals, qov, summary: counts });
    const levels = { ...counts };
    // Annahme: nicht gelistete Normalstufe L1 = Rest der Intervalle.
    if (!('L1' in levels)) levels.L1 = intervals - Object.values(counts).reduce((a, b) => a + b, 0);
    for (const [q, n] of Object.entries(qov)) for (const [l, c] of Object.entries(levels)) {
      if (c === null || c === undefined) continue;
      const key = `${q}|${l}`;
      const p = pairs[key] ||= { equal: 0, meters: 0 };
      p.meters++;
      if (n === c) p.equal++;
    }
  }
  const mapping = {}, unclear = [];
  const byQov = {};
  for (const [key, p] of Object.entries(pairs)) {
    const [q, l] = key.split('|');
    if (p.equal / meters >= 0.9) (byQov[q] ||= []).push(l);
  }
  const qovs = new Set(Object.keys(pairs).map(k => k.split('|')[0]));
  for (const q of qovs) {
    const ls = byQov[q] || [];
    if (ls.length === 1 && q !== '(leer)') mapping[q] = ls[0]; else unclear.push(q);
  }
  return { meters, mapping, unclear, pairs, qovTotals, perMeter };
}

// Bestehende Werte in eegabrechnung gegen EEGFaktura-Rohdaten: bei welchem Zeitversatz passen sie?
// existing: Map ts(ms) -> Gesamtwert, raw: Map ts(ms) -> Gesamtwert. Liefert Trefferquote je Versatz.
export function shiftScores(existing, raw, shifts = [-180, -165, -150, -135, -120, -105, -90, -75, -60, -45, -30, -15, 0, 15, 30, 45, 60, 75, 90, 105, 120, 135, 150, 165, 180]) {
  const result = [];
  for (const shift of shifts) {
    let compared = 0, matched = 0, nonzero = 0;
    for (const [ts, v] of existing) {
      const r = raw.get(ts + shift * MINUTE);
      if (r === undefined) continue;
      compared++;
      if (Math.abs(v) > 0.0005) nonzero++;
      if (Math.abs(r - v) < 0.001 && Math.abs(v) > 0.0005) matched++;
    }
    result.push({ shift, compared, matchedNonzero: matched, rate: nonzero ? matched / nonzero : 0 });
  }
  return result.sort((a, b) => b.rate - a.rate || Math.abs(a.shift) - Math.abs(b.shift));
}
