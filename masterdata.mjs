// Stammdaten EEGFaktura -> eegabrechnung: Plan erstellen (ohne Netzwerk, testbar).
// Grundsatz: nur anlegen, was in eegabrechnung fehlt. Nichts loeschen, nichts ueberschreiben.
// Bewusst NICHT ueber die Service-API von eegabrechnung: deren Upsert setzt bei bestehenden Mitgliedern
// E-Mail, Adresse, IBAN, Austrittsdatum und Tarifzuordnung auf die gesendeten Werte (fehlend = leer),
// und genau diese Felder liefert EEGFaktura nicht.
// Abweichungen bei bestehenden Datensaetzen werden gemeldet, nicht geaendert.
//
// EEGFaktura /api/master/masterdata liefert je Teilnehmer: participantNumber, firstname, lastname,
// titleBefore, titleAfter, status, participantSince, meters[] (meteringPoint, direction, status,
// activeSince, inactiveSince, registeredSince, partFact, equipmentName, transformer, consentId, ...).
// E-Mail, Adresse, IBAN und Austrittsdatum sind dort nicht enthalten.

import { viennaDate } from './lib.mjs';

const up = v => (v == null ? '' : String(v).trim().toUpperCase());
const clean = v => (v == null ? '' : String(v).trim().replace(/\s+/g, ' '));
const same = (a, b) => clean(a).toLowerCase() === clean(b).toLowerCase();

// Datum aus EEGFaktura (Millisekunden, ISO-Text oder TT.MM.JJJJ) -> 'YYYY-MM-DD' (Wiener Kalendertag).
// Platzhalter wie 0001-01-01 (leer) oder 2999-12-31 (unbefristet) ergeben null.
export function toDate(v) {
  const d = parseAnyDate(v);
  if (!d) return null;
  const year = Number(d.slice(0, 4));
  return /^\d{4}-\d{2}-\d{2}$/.test(d) && year >= 2000 && year <= 2100 ? d : null;
}

function parseAnyDate(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number' || /^-?\d{9,}$/.test(String(v))) {
    let n = Number(v);
    if (Math.abs(n) < 1e11) n *= 1000;
    return viennaDate(n);
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return s;
  m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})T/);
  if (m && (Number(m[1]) < 2000 || Number(m[1]) > 2100)) return `${m[1]}-${m[2]}-${m[3]}`;
  const t = Date.parse(s);
  return Number.isFinite(t) ? viennaDate(t) : null;
}

// Datumsfeld von eegabrechnung (als UTC-Mitternacht gespeichert) -> Kalendertag ohne Zeitzonenrechnung.
export function targetDay(v) {
  if (!v) return null;
  const m = String(v).match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : toDate(v);
}

// Mitgliedsstatus in EEGFaktura ist nicht immer gepflegt: ohne aktiven Zaehlpunkt gilt das
// Mitglied als ausgetreten (z. B. zusammengelegte oder ehemalige Mitglieder).
export function effectiveStatus(p) {
  const st = up(p.status);
  if (st === 'INIT') return st;
  const meters = p.meters || [];
  if (!meters.length || meters.every(m => up(m.status) === 'INACTIVE')) return 'INACTIVE';
  return st || 'ACTIVE';
}

// Austrittsdatum = letzte Abmeldung eines Zaehlpunkts, wenn alle abgemeldet sind.
export function derivedExit(p) {
  if (effectiveStatus(p) !== 'INACTIVE') return null;
  const dates = (p.meters || []).map(m => toDate(m.inactiveSince)).filter(Boolean).sort();
  return dates.at(-1) || null;
}

export const NAME_STYLES = {
  last_first: p => [clean(p.lastname), clean(p.firstname)],
  first_last: p => [clean(p.firstname), clean(p.lastname)],
  full_first_last: p => [clean(`${p.firstname || ''} ${p.lastname || ''}`), ''],
  full_last_first: p => [clean(`${p.lastname || ''} ${p.firstname || ''}`), ''],
};

// Namensformat aus bereits vorhandenen, zugeordneten Mitgliedern ablesen.
export function detectNameStyle(pairs) {
  const comparable = pairs.filter(([p, t]) => (p.firstname || p.lastname) && (t.name1 || t.name2));
  const score = {};
  for (const [style, fn] of Object.entries(NAME_STYLES)) {
    score[style] = comparable.filter(([p, t]) => { const [n1, n2] = fn(p); return same(n1, t.name1) && same(n2, t.name2 || ''); }).length;
  }
  const [style, hits] = Object.entries(score).sort((a, b) => b[1] - a[1])[0];
  const confidence = comparable.length ? hits / comparable.length : 0;
  return { style: confidence >= 0.8 ? style : null, confidence, compared: comparable.length, score };
}

// Statuswerte aus Paaren (Quelle -> Ziel) lernen; Mehrheit je Quellwert, sonst Vorgabe.
export function learnMapping(pairs, defaults) {
  const votes = {};
  for (const [src, dst] of pairs) {
    if (!src || !dst) continue;
    (votes[src] ||= {})[dst] = (votes[src][dst] || 0) + 1;
  }
  const mapping = { ...defaults };
  for (const [src, v] of Object.entries(votes)) mapping[src] = Object.entries(v).sort((a, b) => b[1] - a[1])[0][0];
  return { mapping, votes };
}

const MEMBER_STATUS = { ACTIVE: 'ACTIVE', INACTIVE: 'INACTIVE', INIT: 'NEW' };
const METER_STATUS = { ACTIVE: 'ACTIVATED', INACTIVE: 'INACTIVE', INIT: 'ACTIVATED' };

function targetList(resp) {
  return Array.isArray(resp) ? resp : Array.isArray(resp?.members) ? resp.members : Array.isArray(resp?.data) ? resp.data : [];
}

// Ein Zaehlpunkt kann in EEGFaktura bei mehreren Teilnehmern stehen (z. B. Wechsel des Eigentuemers).
// In eegabrechnung gibt es ihn je Gemeinschaft nur einmal: aktiver Eintrag gewinnt, sonst der juengste.
function meterOwners(people) {
  const owners = new Map();
  for (const p of people) for (const m of p.meters || []) {
    const id = up(m.meteringPoint);
    if (!id) continue;
    const list = owners.get(id) || [];
    list.push({ p, m });
    owners.set(id, list);
  }
  const chosen = new Map(), historic = [];
  for (const [id, list] of owners) {
    const rank = x => [up(x.m.status) === 'ACTIVE' ? 1 : 0, toDate(x.m.activeSince) || ''];
    list.sort((a, b) => { const ra = rank(a), rb = rank(b); return rb[0] - ra[0] || String(rb[1]).localeCompare(String(ra[1])); });
    chosen.set(id, list[0]);
    for (const x of list.slice(1)) historic.push({ meter: id, memberNo: clean(x.p.participantNumber), keptFor: clean(list[0].p.participantNumber) });
  }
  return { chosen, historic };
}

export function memberPayload(p, nameStyle, statusMap) {
  const [name1, name2] = NAME_STYLES[nameStyle](p);
  // Rein numerische "Titel" (Datenfehler in EEGFaktura) nicht uebernehmen.
  const titel = clean([p.titleBefore, p.titleAfter].filter(t => t && !/^\d+$/.test(String(t).trim())).join(' '));
  const payload = {
    mitglieds_nr: clean(p.participantNumber), name1, name2,
    status: statusMap[effectiveStatus(p)] || 'ACTIVE', business_role: 'privat',
  };
  if (titel) payload.titel = titel;
  const since = toDate(p.participantSince);
  if (since) payload.beitritts_datum = since;
  const exit = derivedExit(p);
  if (exit) payload.austritts_datum = exit;
  return payload;
}

export function meterPayload(m, statusMap) {
  const payload = {
    zaehlpunkt: up(m.meteringPoint),
    energierichtung: up(m.direction),
    status: statusMap[up(m.status)] || 'ACTIVATED',
    notes: 'Uebernommen aus EEGFaktura',
  };
  // Fruehestes der beiden Daten: eegabrechnung nimmt Werte erst ab registriert_seit an.
  const reg = [toDate(m.activeSince), toDate(m.registeredSince)].filter(Boolean).sort()[0];
  if (reg) payload.registriert_seit = reg;
  const off = toDate(m.inactiveSince);
  if (off && up(m.status) === 'INACTIVE') payload.abgemeldet_am = off;
  if (clean(m.equipmentName)) payload.anlagenname = clean(m.equipmentName).slice(0, 60);
  if (clean(m.transformer)) payload.umspannwerk = clean(m.transformer).slice(0, 100);
  return payload;
}

export function planMasterdata(people, targetResponse, { defaultNameStyle = 'first_last' } = {}) {
  const targets = targetList(targetResponse);
  const byNumber = new Map(), meterHome = new Map(), meterEntries = new Map();
  for (const t of targets) {
    if (t.mitglieds_nr) byNumber.set(up(t.mitglieds_nr), t);
    for (const mp of t.meter_points || []) {
      const id = up(mp.meter_id || mp.zaehlpunkt);
      meterEntries.set(id, (meterEntries.get(id) || 0) + 1);
      // Ein Zaehlpunkt kann historisch mehrfach vorkommen (Mieterwechsel): der nicht abgemeldete gilt.
      const prev = meterHome.get(id);
      if (!prev || (prev.mp.abgemeldet_am && !mp.abgemeldet_am)) meterHome.set(id, { t, mp });
    }
  }
  const { chosen, historic } = meterOwners(people);

  // Formate aus vorhandenen Datensaetzen lernen.
  const memberPairs = people.map(p => [p, byNumber.get(up(p.participantNumber))]).filter(([, t]) => t);
  const names = detectNameStyle(memberPairs);
  // Neue Gemeinschaft ohne Mitglieder in eegabrechnung: nichts zum Vergleichen -> Vorgabe verwenden.
  if (!names.style && names.compared === 0 && defaultNameStyle) {
    if (!NAME_STYLES[defaultNameStyle]) throw Error(`masterdata.nameStyle "${defaultNameStyle}" unbekannt`);
    names.style = defaultNameStyle;
    names.source = 'default';
  }
  // Beide Systeme nutzen ACTIVE/INACTIVE: feste Zuordnung (Lernen aus Paaren wuerde Abweichungen verdecken).
  const memberStatus = { mapping: { ...MEMBER_STATUS } };
  // Die Mitgliederliste von eegabrechnung enthaelt keinen Zaehlpunkt-Status -> feste Zuordnung.
  const meterStatus = { mapping: { ...METER_STATUS } };

  const plan = {
    nameStyle: names, memberStatusMap: memberStatus.mapping, meterStatusMap: meterStatus.mapping,
    createMembers: [], createMeters: [], pendingMeters: [], fillEmpty: [], setFactors: [], deregister: [], fixRegistration: [], nameWarnings: [], diffs: [], conflicts: [], historicAssignments: historic, blockers: [],
  };
  if (!names.style && people.some(p => !byNumber.has(up(p.participantNumber))))
    plan.blockers.push(`Namensformat nicht eindeutig erkennbar (${Math.round(names.confidence * 100)} % von ${names.compared}); keine Mitglieder angelegt`);

  for (const p of people) {
    const number = clean(p.participantNumber);
    if (!number) { plan.conflicts.push({ reason: 'Teilnehmer ohne Mitgliedsnummer' }); continue; }
    const target = byNumber.get(up(number));
    const ownMeters = (p.meters || []).filter(m => chosen.get(up(m.meteringPoint))?.p === p);
    // Zaehlpunkt schon bei einem anderen Mitglied -> nicht automatisch entscheiden.
    const foreign = ownMeters.map(m => meterHome.get(up(m.meteringPoint))).filter(h => h && (!target || h.t.id !== target.id));
    if (foreign.length) {
      plan.conflicts.push({ memberNo: number, reason: 'Zaehlpunkt in eegabrechnung bei anderem Mitglied', meters: foreign.map(h => up(h.mp.meter_id || h.mp.zaehlpunkt)), otherMemberNo: foreign[0].t.mitglieds_nr });
      continue;
    }
    if (!target) {
      if (!names.style) continue;
      const payload = memberPayload(p, names.style, memberStatus.mapping);
      if (!payload.name1) { plan.conflicts.push({ memberNo: number, reason: 'Kein Name vorhanden' }); continue; }
      if (/\d/.test(payload.name1 + payload.name2)) plan.nameWarnings.push({ memberNo: number, name: [payload.name1, payload.name2], hint: 'Name enthaelt Ziffern (Notiz im Namensfeld?)' });
      plan.createMembers.push({ memberNo: number, payload });
    } else {
      const d = {};
      if (names.style) {
        const [n1, n2] = NAME_STYLES[names.style](p);
        if (!same(n1, target.name1) || !same(n2, target.name2 || '')) d.name = { eegfaktura: [n1, n2], eegabrechnung: [target.name1, target.name2] };
      }
      const st = memberStatus.mapping[effectiveStatus(p)];
      if (st && st !== up(target.status)) d.status = { eegfaktura: st, eegabrechnung: target.status };
      // Leere Felder in eegabrechnung werden (optional) befuellt, abweichende nur gemeldet.
      const fill = {};
      const since = toDate(p.participantSince), tSince = targetDay(target.beitritts_datum);
      if (since && !tSince) fill.beitritts_datum = since;
      else if (since && since !== tSince) d.beitritts_datum = { eegfaktura: since, eegabrechnung: tSince };
      const exit = derivedExit(p), tExit = targetDay(target.austritts_datum);
      if (exit && !tExit) fill.austritts_datum = exit;
      else if (exit && exit !== tExit) d.austritts_datum = { eegfaktura: exit, eegabrechnung: tExit };
      if (Object.keys(fill).length) plan.fillEmpty.push({ memberNo: number, targetId: target.id, fields: fill });
      if (Object.keys(d).length) plan.diffs.push({ memberNo: number, targetId: target.id, ...d });
    }
    for (const m of ownMeters) {
      const id = up(m.meteringPoint);
      const home = meterHome.get(id);
      // INIT ohne Aktivierungsdatum: Anmeldung laeuft noch -> spaeter. Mit Aktivierungsdatum liefert
      // der Zaehlpunkt bereits Daten und wird angelegt.
      if (!home && up(m.status) === 'INIT' && !toDate(m.activeSince)) { plan.pendingMeters.push({ memberNo: number, meter: id, reason: 'Anmeldung in EEGFaktura noch nicht abgeschlossen (INIT, ohne Aktivierungsdatum)' }); continue; }
      if (!home && !['CONSUMPTION', 'GENERATION'].includes(up(m.direction))) { plan.conflicts.push({ memberNo: number, meter: id, reason: `Energierichtung fehlt in EEGFaktura (${m.direction ?? 'leer'}); bitte dort ergaenzen` }); continue; }
      if (!home) { plan.createMeters.push({ memberNo: number, targetMemberId: target?.id ?? null, payload: meterPayload(m, meterStatus.mapping), partFact: m.partFact ?? null }); continue; }
      // eegabrechnung liefert in der Mitgliederliste: meter_id, direction, participation_factor, registriert_seit, abgemeldet_am.
      const d = {};
      const tDir = up(home.mp.direction || home.mp.energierichtung);
      if (tDir && up(m.direction) !== tDir) d.direction = { eegfaktura: up(m.direction), eegabrechnung: tDir };
      // Teilnahmefaktor: EEGFaktura fuehrend -> uebertragen (eegabrechnung erlaubt 1-100 %).
      const pf = Number(m.partFact), tpf = Number(home.mp.participation_factor);
      if (Number.isFinite(pf) && Number.isFinite(tpf) && Math.abs(pf - tpf) > 1e-6 && !home.mp.abgemeldet_am && up(m.status) !== 'INACTIVE') {
        if (pf >= 1 && pf <= 100) plan.setFactors.push({ memberNo: number, meter: id, meterPointId: home.mp.id, factor: pf, previous: tpf });
        else d.participation_factor = { eegfaktura: pf, eegabrechnung: tpf, hint: 'ausserhalb 1-100 %' };
      }
      // Abmeldung: in EEGFaktura inaktiv mit Datum, in eegabrechnung noch offen -> abmelden.
      const off = toDate(m.inactiveSince);
      if (up(m.status) === 'INACTIVE' && !home.mp.abgemeldet_am) {
        if (off) plan.deregister.push({ memberNo: number, meter: id, meterPointId: home.mp.id, date: off });
        else d.abgemeldet = { eegfaktura: 'INACTIVE ohne Datum', eegabrechnung: null };
      }
      // Registrierung in eegabrechnung spaeter als in EEGFaktura -> fruehere Werte wuerden abgewiesen.
      const srcReg = [toDate(m.activeSince), toDate(m.registeredSince)].filter(Boolean).sort()[0];
      const tReg = targetDay(home.mp.registriert_seit);
      if (srcReg && tReg && srcReg < tReg && !home.mp.abgemeldet_am) {
        if (meterEntries.get(id) === 1) plan.fixRegistration.push({ memberNo: number, meter: id, meterPointId: home.mp.id, from: tReg, to: srcReg });
        else d.registriert_seit = { eegfaktura: srcReg, eegabrechnung: tReg, hint: 'mehrere Eintraege (Mieterwechsel) - manuell pruefen' };
      }
      if (up(m.status) === 'ACTIVE' && home.mp.abgemeldet_am) d.abgemeldet = { eegfaktura: null, eegabrechnung: targetDay(home.mp.abgemeldet_am) };
      if (Object.keys(d).length) plan.diffs.push({ memberNo: number, meter: id, ...d });
    }
  }
  plan.summary = {
    sourceMembers: people.length, targetMembers: targets.length,
    createMembers: plan.createMembers.length, createMeters: plan.createMeters.length, pendingMeters: plan.pendingMeters.length,
    fillEmpty: plan.fillEmpty.length, setFactors: plan.setFactors.length, deregister: plan.deregister.length, fixRegistration: plan.fixRegistration.length, nameWarnings: plan.nameWarnings.length,
    diffs: plan.diffs.length, conflicts: plan.conflicts.length, historicAssignments: historic.length, blockers: plan.blockers.length,
  };
  return plan;
}

// Fruehestes Datum aus den Stammdaten fuer die vollstaendige Erstuebertragung der Messdaten.
export function earliestDate(people) {
  const dates = [];
  for (const p of people) for (const m of p.meters || []) for (const v of [m.activeSince, m.registeredSince]) { const d = toDate(v); if (d) dates.push(d); }
  return dates.sort()[0] || null;
}

// PUT /members/{id} von eegabrechnung ersetzt E-Mail, IBAN, Adresse, UID, USt-Felder und Daten durch die
// gesendeten Werte (eine geaenderte IBAN archiviert sogar das SEPA-Mandat). Deshalb: aktuellen Datensatz
// (GET) unveraendert zurueckschicken und nur die leeren Felder ergaenzen. Titel, Telefon, Kontoinhaber,
// Bankname, Tarif und Mandatsdatum werden weggelassen (= unveraendert).
const REQUIRED_KEYS = ['id', 'mitglieds_nr', 'name1', 'name2', 'email', 'iban', 'strasse', 'plz', 'ort', 'status', 'business_role'];

export function buildMemberUpdate(current, fields) {
  const missing = REQUIRED_KEYS.filter(k => !(k in (current || {})));
  if (missing.length) throw Error(`Mitglied unvollstaendig gelesen (${missing.join(', ')}); kein Update`);
  for (const k of Object.keys(fields)) {
    if (!['beitritts_datum', 'austritts_datum'].includes(k)) throw Error(`Feld ${k} darf nicht nachgetragen werden`);
    if (targetDay(current[k])) throw Error(`${k} ist bereits gesetzt; kein Update`);
  }
  const body = {
    mitglieds_nr: current.mitglieds_nr, kundenkonto: current.kundenkonto || '',
    name1: current.name1, name2: current.name2 ?? '', email: current.email ?? '', iban: current.iban ?? '',
    strasse: current.strasse ?? '', plz: current.plz ?? '', ort: current.ort ?? '',
    business_role: current.business_role, uid_nummer: current.uid_nummer ?? '',
    use_vat: current.use_vat ?? null, vat_pct: current.vat_pct ?? null,
    status: current.status,
    beitritts_datum: targetDay(current.beitritts_datum) || '',
    austritts_datum: targetDay(current.austritts_datum) || '',
  };
  return { ...body, ...fields };
}

// Teilnahmefaktor setzen, Verlauf erhalten: offenen Eintrag mit dem Vortag beenden und ab heute neu
// anlegen; beginnt der offene Eintrag heute, wird er direkt geaendert. Liefert die API-Aufrufe.
export function planFactorChange(participations, meterPointId, factor, today) {
  const open = (participations || [])
    .filter(p => p.meter_point_id === meterPointId && !p.valid_until)
    .sort((a, b) => String(targetDay(b.valid_from)).localeCompare(String(targetDay(a.valid_from))));
  const ops = [];
  const cur = open[0];
  const body = p => ({ meter_point_id: p.meter_point_id, participation_factor: p.participation_factor, share_type: p.share_type, valid_from: targetDay(p.valid_from), valid_until: targetDay(p.valid_until) || '', notes: p.notes || '' });
  if (cur) {
    const from = targetDay(cur.valid_from);
    if (from > today) throw Error(`Teilnahmefaktor beginnt in der Zukunft (${from}); nicht automatisch geaendert`);
    if (from === today) {
      ops.push({ method: 'PUT', path: `/participations/${cur.id}`, body: { ...body(cur), participation_factor: factor, notes: 'EEGFaktura' } });
      return ops;
    }
    const [y, m, d] = today.split('-').map(Number);
    const yesterday = new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
    ops.push({ method: 'PUT', path: `/participations/${cur.id}`, body: { ...body(cur), valid_until: yesterday } });
  }
  ops.push({ method: 'POST', path: '/participations', body: { meter_point_id: meterPointId, participation_factor: factor, valid_from: today, notes: 'EEGFaktura' } });
  return ops;
}

// Zaehlpunkt abmelden: PUT /meter-points/{id} ueberschreibt Anteil, Notizen und Erzeugungsart mit den
// gesendeten Werten -> aktuellen Datensatz zurueckschicken, nur abgemeldet_am ergaenzen.
const MP_KEYS = ['id', 'zaehlpunkt', 'energierichtung', 'verteilungsmodell', 'zugeteilte_menge_pct', 'status', 'notes'];
export function buildMeterUpdate(current, { registriert_seit, abgemeldet_am } = {}) {
  const missing = MP_KEYS.filter(k => !(k in (current || {})));
  if (missing.length) throw Error(`Zaehlpunkt unvollstaendig gelesen (${missing.join(', ')}); kein Update`);
  for (const d of [registriert_seit, abgemeldet_am]) if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw Error(`Ungueltiges Datum ${d}`);
  return {
    zaehlpunkt: current.zaehlpunkt, energierichtung: current.energierichtung, verteilungsmodell: current.verteilungsmodell,
    zugeteilte_menge_pct: current.zugeteilte_menge_pct, status: current.status,
    generation_type: current.generation_type || '', notes: current.notes ?? '',
    registriert_seit: registriert_seit || '', // '' = unveraendert
    abgemeldet_am: abgemeldet_am || '',       // '' = unveraendert
  };
}

export function buildMeterDeregistration(current, date) {
  if (current?.abgemeldet_am) throw Error('Zaehlpunkt ist bereits abgemeldet');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw Error(`Ungueltiges Abmeldedatum ${date}`);
  const body = buildMeterUpdate(current, { abgemeldet_am: date });
  delete body.registriert_seit;
  return body;
}

export function buildMeterRegistrationFix(current, date) {
  if (current?.abgemeldet_am) throw Error('Zaehlpunkt ist abgemeldet; Registrierung nicht automatisch geaendert');
  const cur = targetDay(current?.registriert_seit);
  if (cur && date >= cur) throw Error(`registriert_seit ${cur} ist nicht spaeter als ${date}; keine Aenderung`);
  const body = buildMeterUpdate(current, { registriert_seit: date });
  delete body.abgemeldet_am;
  return body;
}

// Ziel-EEG in eegabrechnung finden: ueber die Gemeinschafts-ID (= ecId in EEGFaktura) oder die
// RC-Nummer (tenant), die in der Gemeinschafts-ID enthalten ist.
export function resolveTargetEeg(community, eegs) {
  if (community.targetEegId) {
    const e = eegs.find(x => String(x.id) === String(community.targetEegId));
    if (!e) throw Error(`targetEegId ${community.targetEegId} nicht in eegabrechnung gefunden`);
    return { eeg: e, ecId: community.ecId || e.gemeinschaft_id || community.tenant, how: 'config' };
  }
  const ec = up(community.ecId), tenant = up(community.tenant);
  let hits = ec ? eegs.filter(e => up(e.gemeinschaft_id) === ec) : [];
  let how = 'gemeinschaft_id';
  if (!hits.length && tenant) { hits = eegs.filter(e => up(e.gemeinschaft_id).includes(tenant)); how = 'tenant'; }
  const list = eegs.map(e => `${e.name || '?'} (${e.gemeinschaft_id || 'ohne Gemeinschafts-ID'}) = ${e.id}`).join('; ');
  if (hits.length !== 1) throw Error(`${hits.length ? 'Mehrere' : 'Keine'} EEG in eegabrechnung passend zu ${community.ecId || community.tenant}. Vorhanden: ${list || 'keine'}`);
  return { eeg: hits[0], ecId: community.ecId || hits[0].gemeinschaft_id, how };
}
