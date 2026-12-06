// Kernlogik: EEGFaktura-Daten lesen, auf das EDA-Energiedaten-Layout von eegabrechnung abbilden,
// Stammdaten lesend abgleichen. Keine Netzwerkzugriffe in diesem Modul (testbar).
import crypto from 'node:crypto';

// Spaltenueberschriften, die eegabrechnung (importer/energiedaten.go, classifyColumn) erkennt.
export const headers = {
  totalC: 'Gesamtverbrauch lt. Messung (bei Teilnahme gem. Erzeugung) [KWH]',
  community: 'Anteil gemeinschaftliche Erzeugung [KWH]',
  self: 'Eigendeckung gemeinschaftliche Erzeugung [KWH]',
  totalG: 'Gesamte gemeinschaftliche Erzeugung [KWH]',
  residual: 'Restüberschuss bei EG und je ZP [KWH]',
};

const QUARTER_HOUR = 900_000;
const DAY = 86_400_000;
const QUALITY_LEVELS = ['L0', 'L1', 'L2', 'L3'];

export function peopleOf(raw) {
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(raw?.participants)) return raw.participants;
  if (Array.isArray(raw?.data)) return raw.data;
  return [];
}

export function meterMap(people) {
  const result = new Map();
  for (const p of people) {
    for (const m of p.meters || []) {
      if (!m.meteringPoint) continue;
      const id = String(m.meteringPoint).trim().toUpperCase();
      const direction = String(m.direction || '').toUpperCase();
      const existing = result.get(id);
      // Fehlende Richtung bei einem Eintrag uebernimmt die des anderen; echte Widersprueche brechen ab.
      if (existing && existing.direction && direction && existing.direction !== direction) throw Error(`Conflicting direction ${id}`);
      // Mehrfachteilnahme: Zaehlpunkt erscheint bei mehreren Teilnehmern -> alle Mitgliedsnummern behalten.
      const memberNos = existing ? existing.memberNos : [];
      if (p.participantNumber && !memberNos.includes(String(p.participantNumber))) memberNos.push(String(p.participantNumber));
      result.set(id, { direction: direction || existing?.direction || '', memberNos, factor: m.partFact, status: m.status || p.status });
    }
  }
  return result;
}

export function normRaw(raw) {
  if (!raw) return [];
  if (!Array.isArray(raw)) {
    if (Array.isArray(raw.meteringPoints)) raw = raw.meteringPoints;
    else if (Array.isArray(raw.data)) raw = raw.data;
    else if (raw.data && typeof raw.data === 'object' && !raw.direction) raw = raw.data;
  }
  const pairs = Array.isArray(raw) ? raw.map(x => [x?.meteringPoint || x?.meter || x?.id || x?.cp, x]) : Object.entries(raw);
  return pairs
    .filter(([id, o]) => id && o && typeof o === 'object')
    .map(([id, o]) => ({
      meter: String(id).trim().toUpperCase(),
      data: (o.data || o.values || []).map(d => Array.isArray(d)
        ? { ts: d[0], value: d.slice(1), qov: [] }
        : { ts: d.ts ?? d.timestamp ?? d.t, value: Array.isArray(d.value) ? d.value : [d.value], qov: d.qov || [] }),
    }));
}

// Zeitstempel -> ISO-UTC. Sekunden werden in Millisekunden umgerechnet.
export function toMillis(t) {
  let n = typeof t === 'string' && !/^\d+$/.test(t) ? Date.parse(t) : Number(t);
  if (!Number.isFinite(n)) throw Error(`Invalid timestamp ${t}`);
  if (n < 1e11) n *= 1000;
  if (n % QUARTER_HOUR !== 0) throw Error(`Not 15-min aligned ${t}`);
  return n;
}
export function iso(t) { return new Date(toMillis(t)).toISOString(); }

export function mapReading(id, d, meta, mapping) {
  const dir = meta?.direction;
  if (!['GENERATION', 'CONSUMPTION'].includes(dir)) throw Error(`Unknown direction ${id}`);
  const m = dir === 'GENERATION' ? mapping?.generation : mapping?.consumption;
  // Ohne Gesamtkanal wuerde eine leere Zelle entstehen, die der Go-Importer als 0 liest.
  if (!Number.isInteger(m?.total)) throw Error(`mapping.${dir === 'GENERATION' ? 'generation' : 'consumption'}.total must be a channel index`);
  const keys = dir === 'GENERATION' ? ['total', 'residual'] : ['total', 'community', 'self'];
  const row = { meter: id, direction: dir, ts: iso(d.ts), quality: '' };
  // Qualitaet zuerst: "skip" (z. B. qov 0 = keine Daten vor Datenbeginn) -> Intervall wird nicht uebernommen.
  const q = d.qov?.[m.total];
  const quality = mapping?.quality?.qovToLevel?.[String(q)];
  if (quality === 'skip') return null;
  if (quality) {
    if (!QUALITY_LEVELS.includes(quality)) throw Error(`Invalid quality ${quality}`);
    row.quality = quality;
  }
  for (const key of keys) {
    const idx = m[key];
    if (idx === null || idx === undefined) { row[key] = null; continue; }
    if (!Number.isInteger(idx) || idx < 0 || idx >= d.value.length) throw Error(`Bad ${key} index ${id}`);
    const raw = d.value[idx];
    if (raw === null || raw === undefined || raw === '') throw Error(`Missing ${key} value ${id} ${row.ts}`);
    const v = Number(raw);
    if (!Number.isFinite(v) || v < 0) throw Error(`Bad ${key} value ${id} ${row.ts}`);
    row[key] = v;
  }
  return row;
}

// Breites EDA-Layout: Zeile 1 Zaehlpunkte, Zeile 2 Metercodes, Zeile 3 Richtung, danach Zeitreihen.
// Zeitstempel werden als UTC-Wandzeit geschrieben; eegabrechnung parst ohne Zone (= UTC) und
// speichert EDA-XML-Messwerte ebenfalls als UTC-Zeitpunkte -> konsistent, keine DST-Mehrdeutigkeit.
// tsFormat 'plain': '2026-10-25 01:00:00' (UTC ohne Zone; fuer eegabrechnung bis Dez 2026, das Zeiten
// ohne Zone als UTC liest). 'z': '2026-10-25T01:00:00Z' (explizit UTC; noetig ab dem Fix, mit dem
// eegabrechnung Zeiten ohne Zone als Wiener Ortszeit liest).
export function matrix(rows, { tsFormat = 'plain' } = {}) {
  if (!['plain', 'z'].includes(tsFormat)) throw Error(`xlsxTimestamps must be "plain" or "z", got ${tsFormat}`);
  const ids = [...new Set(rows.map(r => r.meter))].sort();
  const specs = [];
  for (const id of ids) {
    const own = rows.filter(r => r.meter === id);
    const dir = own[0].direction;
    specs.push({ id, dir, key: 'total', header: dir === 'GENERATION' ? headers.totalG : headers.totalC });
    const extra = dir === 'GENERATION' ? ['residual'] : ['community', 'self'];
    for (const key of extra) {
      const present = own.filter(r => r[key] !== null && r[key] !== undefined).length;
      if (present === 0) continue;
      // Teilweise fehlende Werte wuerden als leere Zelle = 0 importiert.
      if (present !== own.length) throw Error(`Channel ${key} incomplete for ${id}; cannot represent missing value as zero`);
      specs.push({ id, dir, key, header: headers[key] });
    }
  }
  const quality = rows.some(r => r.quality);
  const h1 = ['MeteringpointID'], h2 = ['Metercode'], h3 = ['direction'];
  for (const s of specs) {
    h1.push(s.id); h2.push(s.header); h3.push(s.dir);
    if (quality) { h1.push('MM'); h2.push(''); h3.push(''); }
  }
  const lookup = new Map();
  for (const r of rows) {
    const k = r.ts + '|' + r.meter;
    if (lookup.has(k)) throw Error('Duplicate ' + k);
    lookup.set(k, r);
  }
  const result = [h1, h2, h3];
  for (const ts of [...new Set(rows.map(r => r.ts))].sort()) {
    const line = [tsFormat === 'z' ? ts.replace(/\.\d{3}Z$/, 'Z') : ts.replace('T', ' ').replace(/\.\d{3}Z$/, '')];
    for (const s of specs) {
      const r = lookup.get(ts + '|' + s.id);
      if (!r) throw Error(`Missing interval ${ts} for ${s.id}; cannot represent missing reading as zero`);
      line.push(r[s.key]);
      if (quality) line.push(r.quality || '');
    }
    result.push(line);
  }
  return result;
}

// Das breite Layout verlangt fuer alle Zaehlpunkte einer Datei dieselben Zeitstempel (Luecke = 0).
// Zaehlpunkte mit Luecken (Datenbeginn im Zeitraum, uebersprungene Qualitaet) kommen in eigene Dateien.
export function splitByTimestamps(rows) {
  const byMeter = new Map();
  for (const r of rows) (byMeter.get(r.meter) || byMeter.set(r.meter, []).get(r.meter)).push(r);
  const groups = new Map();
  for (const own of byMeter.values()) {
    const key = own.map(r => r.ts).sort().join(',');
    (groups.get(key) || groups.set(key, []).get(key)).push(...own);
  }
  return [...groups.values()].sort((a, b) => b.length - a.length);
}

// Inhaltlicher Fingerabdruck fuer das Importjournal. Die XLSX-Datei selbst enthaelt
// Erstellungszeitstempel und ist daher bei jedem Lauf anders.
export function dataFingerprint(eegId, rows, opts) {
  const canonical = JSON.stringify([eegId, matrix(rows, opts)]);
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

// ---- Zeitfenster: ganze Tage in Europe/Vienna ----

export function viennaOffset(ms) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: 'Europe/Vienna', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(ms)).map(p => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return asUtc - ms;
}

// UTC-Zeitpunkt von 00:00 Wiener Zeit am Kalendertag 'YYYY-MM-DD'.
export function viennaMidnight(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw Error(`Invalid date ${date}`);
  const [y, m, d] = date.split('-').map(Number);
  return viennaLocalToUtc(Date.UTC(y, m - 1, d));
}

// Wiener Wandzeit (als UTC-Millisekunden kodiert) -> echter UTC-Zeitpunkt.
// In der doppelten Stunde beim Wechsel auf Winterzeit liefert das die zweite (Winterzeit-)Variante;
// Aufrufer, die Reihenfolgen kennen, ziehen fuer das erste Auftreten 1 h ab (siehe compare-lib.mjs).
export function viennaLocalToUtc(wallMs) {
  let ms = wallMs - viennaOffset(wallMs);
  ms = wallMs - viennaOffset(ms);
  return ms;
}

export function viennaDate(ms) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vienna' }).format(new Date(ms));
}

function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

// Liefert Abrufpakete [from,to) an Wiener Mitternacht ausgerichtet. Standard-Ende ist heute 00:00,
// damit der noch unvollstaendige laufende Tag nicht als "fehlendes Intervall" abbricht.
export function dayWindows({ days = 7, batchDays = 7, startDate, endDate, now = Date.now() } = {}) {
  const step = Math.max(1, Math.min(31, Number(batchDays) || 7));
  const end = endDate || viennaDate(now);
  let start = startDate;
  if (!start) start = addDays(end, -Math.max(1, Math.min(365, Number(days) || 7)));
  if (viennaMidnight(start) >= viennaMidnight(end)) throw Error('startDate must be before endDate');
  const windows = [];
  for (let d = start; viennaMidnight(d) < viennaMidnight(end);) {
    let next = addDays(d, step);
    if (viennaMidnight(next) > viennaMidnight(end)) next = end;
    windows.push({ label: d, from: viennaMidnight(d), to: viennaMidnight(next) });
    d = next;
  }
  return windows;
}

// ---- Lesender Stammdatenabgleich ----
// Kein Abgleich ueber Namen; widerspruechliche Identitaeten werden nie automatisch zugeordnet.

const normalizedKey = key => String(key).replace(/[^a-z0-9]/gi, '').toLowerCase();
// eegabrechnung liefert die Mitgliedsnummer als "mitglieds_nr" (handler/eeg.go, memberWithMeterPoints).
const idKeys = new Set(['mitgliedsnr', 'mitgliedsnummer', 'mitgliednummer', 'membernumber', 'memberno', 'membernr', 'participantnumber']);
// Zaehlpunkte stecken in "meter_points[].meter_id".
const meterKeys = new Set(['meterid', 'meteringpoint', 'meteringpointid', 'meterpoint', 'zaehlpunkt', 'zaehlpunktnummer', 'zaehlpunktnr']);
const arrayKeys = new Set(['meterpoints', 'meters', 'meteringpoints', 'zaehlpunkte']);
const str = value => value == null ? '' : String(value).trim().toUpperCase();

function fields(obj, keys) {
  if (!obj || typeof obj !== 'object') return [];
  return Object.entries(obj)
    .filter(([k, v]) => keys.has(normalizedKey(k)) && v != null && typeof v !== 'object')
    .map(([, v]) => str(v)).filter(Boolean);
}

function targetMeters(obj) {
  const ids = new Set(fields(obj, meterKeys));
  for (const [k, v] of Object.entries(obj || {})) {
    if (!arrayKeys.has(normalizedKey(k)) || !Array.isArray(v)) continue;
    for (const x of v) {
      if (typeof x === 'string') ids.add(str(x));
      else for (const id of fields(x, meterKeys)) ids.add(id);
    }
  }
  return ids;
}

export function reconcile(people, targetResponse) {
  const targets = Array.isArray(targetResponse) ? targetResponse
    : Array.isArray(targetResponse?.members) ? targetResponse.members
    : Array.isArray(targetResponse?.data) ? targetResponse.data : [];
  const targetIndex = new Map(), meterIndex = new Map();
  const push = (map, key, i) => { const a = map.get(key) || []; if (!a.includes(i)) a.push(i); map.set(key, a); };
  targets.forEach((t, i) => {
    for (const key of fields(t, idKeys)) push(targetIndex, key, i);
    for (const meter of targetMeters(t)) push(meterIndex, meter, i);
  });

  const matches = [], unmatched = [], ambiguous = [];
  for (const p of people) {
    const number = str(p.participantNumber);
    const sourceMeters = [...new Set((p.meters || []).map(m => str(m.meteringPoint)).filter(Boolean))];
    const byNumber = number ? (targetIndex.get(number) || []) : [];
    const byMeter = [...new Set(sourceMeters.flatMap(m => meterIndex.get(m) || []))];
    let candidates = byNumber.length ? byNumber : byMeter;
    if (byNumber.length === 1 && byMeter.some(i => i !== byNumber[0])) candidates = [...new Set([...byNumber, ...byMeter])];
    const row = { memberNo: number, meterCount: sourceMeters.length };
    if (candidates.length === 1) {
      const target = targets[candidates[0]];
      const tm = targetMeters(target);
      matches.push({
        ...row,
        targetId: target?.id ?? null,
        method: byNumber.length ? 'memberNumber' : 'meteringPoint',
        metersMissingInTarget: sourceMeters.filter(m => !tm.has(m)),
      });
    } else if (candidates.length > 1) ambiguous.push({ ...row, candidateCount: candidates.length });
    else unmatched.push(row);
  }
  return {
    sourceCount: people.length, targetCount: targets.length,
    matched: matches.length, ambiguousCount: ambiguous.length, unmatchedCount: unmatched.length,
    matches, ambiguous, unmatched,
    note: 'Read-only reconciliation. Unmatched does not mean missing. No create/update/delete.',
  };
}

// ---- Zeitplan fuer den Dauerbetrieb (Wiener Zeit) ----

// Naechster Zeitpunkt "HH:MM" Wiener Zeit nach now (UTC-Millisekunden).
export function nextDailyRun(now, dailyAt = '05:30') {
  const m = String(dailyAt).match(/^(\d{1,2}):(\d{2})$/);
  if (!m || +m[1] > 23 || +m[2] > 59) throw Error(`schedule.dailyAt must be HH:MM, got ${dailyAt}`);
  let date = viennaDate(now);
  for (let i = 0; i < 3; i++) {
    const [y, mo, d] = date.split('-').map(Number);
    const t = viennaLocalToUtc(Date.UTC(y, mo - 1, d, +m[1], +m[2]));
    if (t > now) return t;
    date = addDays(date, 1);
  }
  throw Error('Could not compute next run');
}

// Was ein Lauf an einem Kalendertag tut: taeglich die letzten `days` Tage; am `backfillDay`
// zusaetzlich ab dem Ersten des Vormonats (holt spaet endgueltig gewordene L3-Werte nach).
export function planRun(date, schedule = {}) {
  const backfillDay = schedule.backfillDay ?? 5;
  const day = Number(date.slice(8, 10));
  if (backfillDay && day === Number(backfillDay)) {
    const [y, mo] = date.split('-').map(Number);
    const prev = new Date(Date.UTC(y, mo - 2, 1)).toISOString().slice(0, 10);
    return { kind: 'backfill', startDate: prev, endDate: date };
  }
  return { kind: 'daily', days: schedule.days ?? 14 };
}

// ---- Leseverhalten von eegabrechnung fuer Zeitstempel ohne Zone erkennen ----
// Probezeile "<Tag> 00:30" ohne Zone fuer einen an diesem Tag aktiven Zaehlpunkt (die Vorschau ordnet
// Werte dem zum Zeitpunkt registrierten Zaehlpunkt zu). Liest eegabrechnung sie als UTC, meldet die
// Vorschau period_start = Tag (-> 'plain'); liest es Wiener Ortszeit (23:30 UTC am Vortag), meldet sie
// den Vortag (-> 'z' mit expliziter Zone).
export function probeRows(meter, direction, day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw Error(`Ungueltiger Probetag ${day}`);
  const row = { meter, direction, ts: `${day}T00:30:00.000Z`, total: 0.001, quality: 'L1' };
  if (direction === 'GENERATION') row.residual = 0; else { row.community = 0; row.self = 0; }
  return [row];
}

export function shiftDay(day, n) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export function timestampFormatFromPreview(preview, day) {
  if (preview?.period_start === day) return 'plain';
  if (preview?.period_start === shiftDay(day, -1)) return 'z';
  throw Error(`Zeitzonen-Probe nicht eindeutig (period_start ${preview?.period_start ?? 'fehlt'}, Probetag ${day}); Import gesperrt`);
}

// Zaehlpunkt fuer die Probe: in EEGFaktura bekannt, in eegabrechnung registriert und am Probetag aktiv.
export function chooseProbeMeter(metaIds, targetMeters, day) {
  const limit = shiftDay(day, -2);
  const candidates = metaIds.filter(id => {
    const t = targetMeters.get(id);
    if (!t || t.abgemeldet_am) return false;
    const reg = t.registriert_seit ? String(t.registriert_seit).slice(0, 10) : null;
    return reg && reg <= limit;
  });
  return candidates[0] || null;
}
