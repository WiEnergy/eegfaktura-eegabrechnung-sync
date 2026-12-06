import test from 'node:test';
import assert from 'node:assert/strict';
import { planMasterdata, toDate, detectNameStyle, earliestDate } from '../masterdata.mjs';

const ZP = n => 'AT00100000000000000010000' + String(n).padStart(8, '0');
const src = (nr, first, last, status, meters = [], extra = {}) => ({ participantNumber: nr, firstname: first, lastname: last, status, participantSince: '2025-05-02', meters, ...extra });
const meter = (n, status = 'ACTIVE', extra = {}) => ({ meteringPoint: ZP(n), direction: 'CONSUMPTION', status, activeSince: 1746144000000, partFact: 100, ...extra });
// eegabrechnung GET /eegs/{id}/members (memberWithMeterPoints / meterPointShort)
const tgt = (id, nr, name1, name2, mps = []) => ({ id, mitglieds_nr: nr, name1, name2, status: 'ACTIVE', beitritts_datum: '2025-05-02T00:00:00Z', meter_points: mps });
const tmp = (n, extra = {}) => ({ id: 'mp' + n, meter_id: ZP(n), direction: 'CONSUMPTION', participation_factor: 100, ...extra });

const base = () => ({
  people: [
    src('M1', 'Anna', 'Huber', 'ACTIVE', [meter(1)]),
    src('M2', 'Ben', 'Gruber', 'ACTIVE', [meter(2)]),
    src('M3', 'Clara', 'Maier', 'ACTIVE', [meter(3)]),
    src('M4', 'Dora', 'Berger', 'ACTIVE', [meter(4)]),
    src('M9', 'Emil', 'Wagner', 'INACTIVE', []),      // ehemaliges Mitglied ohne Zaehlpunkt
  ],
  targets: [
    tgt('t1', 'M1', 'Huber', 'Anna', [tmp(1)]),
    tgt('t2', 'M2', 'Gruber', 'Ben', [tmp(2)]),
    tgt('t3', 'M3', 'Maier', 'Clara', [tmp(3)]),
    tgt('t4', 'M4', 'Berger', 'Dora', [tmp(4)]),
  ],
});

test('date formats', () => {
  assert.equal(toDate('2025-05-02'), '2025-05-02');
  assert.equal(toDate('02.05.2025'), '2025-05-02');
  assert.equal(toDate(1746144000000), '2025-05-02');   // 2025-05-02T00:00Z
  assert.equal(toDate('2025-05-01T22:00:00Z'), '2025-05-02'); // Mitternacht Wien
  assert.equal(toDate(null), null);
  // Platzhalter aus EEGFaktura
  assert.equal(toDate('0001-01-01T00:00:00Z'), null);
  assert.equal(toDate('0001-01-01'), null);
  assert.equal(toDate(-62135596800000), null);
  assert.equal(toDate('2999-12-31'), null);
  assert.equal(toDate('31.12.2999'), null);
});

test('former member without meters is created as INACTIVE, name format learned', () => {
  const { people, targets } = base();
  const plan = planMasterdata(people, targets);
  assert.equal(plan.nameStyle.style, 'last_first');
  assert.equal(plan.createMembers.length, 1);
  assert.deepEqual(plan.createMembers[0].payload, {
    mitglieds_nr: 'M9', name1: 'Wagner', name2: 'Emil', status: 'INACTIVE', business_role: 'privat', beitritts_datum: '2025-05-02',
  });
  assert.equal(plan.createMeters.length, 0);
  assert.equal(plan.diffs.length, 0);
});

test('missing meter on existing member is created', () => {
  const { people, targets } = base();
  people[0].meters.push(meter(11, 'ACTIVE', { direction: 'GENERATION', equipmentName: 'PV Dach', transformer: 'UW Graz' }));
  const plan = planMasterdata(people, targets);
  assert.equal(plan.createMeters.length, 1);
  assert.equal(plan.createMeters[0].targetMemberId, 't1');
  assert.deepEqual(plan.createMeters[0].payload, {
    zaehlpunkt: ZP(11), energierichtung: 'GENERATION', status: 'ACTIVATED', notes: 'Uebernommen aus EEGFaktura',
    registriert_seit: '2025-05-02', anlagenname: 'PV Dach', umspannwerk: 'UW Graz',
  });
});

test('INIT meters: without activation date pending, with activation date created', () => {
  const { people, targets } = base();
  people[1].meters.push(meter(12, 'INIT', { activeSince: '0001-01-01T00:00:00Z' }));
  people[1].meters.push(meter(13, 'INIT', { activeSince: '2026-04-13' }));
  const plan = planMasterdata(people, targets);
  assert.deepEqual(plan.pendingMeters.map(p => p.meter), [ZP(12)]);
  assert.deepEqual(plan.createMeters.map(c => [c.payload.zaehlpunkt, c.payload.status]), [[ZP(13), 'ACTIVATED']]);
});

test('meter active at another member in eegabrechnung -> conflict, nothing created', () => {
  const { people, targets } = base();
  people.push(src('M10', 'Fritz', 'Neu', 'ACTIVE', [meter(4)]));
  people[3].meters = [];
  const plan = planMasterdata(people, targets);
  assert.equal(plan.conflicts.length, 1);
  assert.equal(plan.conflicts[0].memberNo, 'M10');
  assert.equal(plan.createMembers.length, 1); // nur M9
});

test('meter at two EEGFaktura participants: active one wins, other reported as historic', () => {
  const { people, targets } = base();
  people[4].meters = [meter(1, 'INACTIVE', { inactiveSince: '2025-10-31' })];
  const plan = planMasterdata(people, targets);
  assert.equal(plan.historicAssignments.length, 1);
  assert.deepEqual(plan.historicAssignments[0], { meter: ZP(1), memberNo: 'M9', keptFor: 'M1' });
  assert.equal(plan.createMembers.length, 1);
  assert.equal(plan.conflicts.length, 0);
});

test('differences are reported, not changed', () => {
  const { people, targets } = base();
  people[0].status = 'INACTIVE';
  people[1].meters[0].partFact = 50;
  people[2].meters[0].status = 'INACTIVE';
  const plan = planMasterdata(people, targets);
  const byNr = Object.fromEntries(plan.diffs.map(d => [d.memberNo + (d.meter ? '/m' : ''), d]));
  assert.deepEqual(byNr.M1.status, { eegfaktura: 'INACTIVE', eegabrechnung: 'ACTIVE' });
  // Faktor und Abmeldung sind jetzt Aktionen statt Meldungen
  assert.deepEqual(plan.setFactors.map(f => [f.memberNo, f.factor, f.meterPointId]), [['M2', 50, 'mp2']]);
  assert.equal(plan.deregister.length, 0); // ohne inactiveSince kein Datum -> nur Meldung
  assert.ok(byNr['M3/m'].abgemeldet);
});

test('unclear name format blocks member creation', () => {
  const { people, targets } = base();
  targets.forEach(t => { t.name1 = 'X'; t.name2 = 'Y'; });
  const plan = planMasterdata(people, targets);
  assert.equal(plan.createMembers.length, 0);
  assert.equal(plan.blockers.length, 1);
});

test('name style variants', () => {
  const p = { firstname: 'Anna', lastname: 'Huber' };
  assert.equal(detectNameStyle([[p, { name1: 'Anna Huber', name2: '' }]]).style, 'full_first_last');
  assert.equal(detectNameStyle([[p, { name1: 'anna', name2: 'HUBER' }]]).style, 'first_last');
});

test('earliest activation date for full initial transfer', () => {
  assert.equal(earliestDate([{ meters: [{ activeSince: '2026-01-05' }, { registeredSince: '2025-05-02' }] }, { meters: [] }]), '2025-05-02');
  assert.equal(earliestDate([{ meters: [{ activeSince: '0001-01-01T00:00:00Z', registeredSince: '2025-06-01' }] }]), '2025-06-01');
});

test('member without active meter counts as INACTIVE, exit date = last deregistration', async () => {
  const { effectiveStatus, derivedExit } = await import('../masterdata.mjs');
  const p = src('M5', 'X', 'Y', 'ACTIVE', [meter(5, 'INACTIVE', { inactiveSince: '2026-10-10' }), meter(6, 'INACTIVE', { inactiveSince: '2026-10-16' })]);
  assert.equal(effectiveStatus(p), 'INACTIVE');
  assert.equal(derivedExit(p), '2026-10-16');
  assert.equal(effectiveStatus(src('M6', 'X', 'Y', 'ACTIVE', [])), 'INACTIVE');
  assert.equal(effectiveStatus(src('M7', 'X', 'Y', 'ACTIVE', [meter(7)])), 'ACTIVE');
});

test('ex-member marked ACTIVE in EEGFaktura but without meters is created INACTIVE; numeric title dropped; digits in name flagged', () => {
  const { people, targets } = base();
  people[4] = src('M9', 'Reinhold', 'Sulzer-Zusammengelegt mit W21SAL0003', 'ACTIVE', [], { titleBefore: '70' });
  const plan = planMasterdata(people, targets);
  assert.equal(plan.createMembers[0].payload.status, 'INACTIVE');
  assert.equal(plan.createMembers[0].payload.titel, undefined);
  assert.equal(plan.nameWarnings.length, 1);
});

test('empty dates in eegabrechnung go to fillEmpty, differing ones to diffs', () => {
  const { people, targets } = base();
  targets[0].beitritts_datum = null;
  targets[1].beitritts_datum = '2024-01-01T00:00:00Z';
  people[2].meters = [meter(3, 'INACTIVE', { inactiveSince: '2026-10-10' })];
  const plan = planMasterdata(people, targets);
  const fill = Object.fromEntries(plan.fillEmpty.map(f => [f.memberNo, f.fields]));
  assert.deepEqual(fill.M1, { beitritts_datum: '2025-05-02' });
  assert.deepEqual(fill.M3, { austritts_datum: '2026-10-10' });
  assert.ok(plan.diffs.some(d => d.memberNo === 'M2' && d.beitritts_datum));
});

test('member update sends current values back unchanged, only fills empty dates', async () => {
  const { buildMemberUpdate } = await import('../masterdata.mjs');
  const current = {
    id: 'u1', mitglieds_nr: 'M1', kundenkonto: 'K1', name1: 'Anna', name2: 'Huber', email: 'a@b.at', iban: 'AT611904300234573201',
    strasse: 'Weg 1', plz: '8020', ort: 'Graz', business_role: 'privat', uid_nummer: '', use_vat: null, vat_pct: null,
    status: 'ACTIVE', beitritts_datum: null, austritts_datum: null, titel: 'Dr.', tariff_schedule_id: 'x',
  };
  const body = buildMemberUpdate(current, { beitritts_datum: '2025-05-02' });
  assert.equal(body.iban, current.iban);
  assert.equal(body.email, current.email);
  assert.equal(body.beitritts_datum, '2025-05-02');
  assert.equal(body.austritts_datum, '');
  assert.ok(!('titel' in body) && !('tariff_schedule_id' in body) && !('sepa_mandat_datum' in body));
  assert.throws(() => buildMemberUpdate({ ...current, beitritts_datum: '2024-01-01T00:00:00Z' }, { beitritts_datum: '2025-05-02' }), /bereits gesetzt/);
  assert.throws(() => buildMemberUpdate({ id: 'u1' }, { beitritts_datum: '2025-05-02' }), /unvollstaendig/);
  assert.throws(() => buildMemberUpdate(current, { email: 'x' }), /darf nicht/);
});

test('deregistration with date planned; factor outside 1-100 only reported', () => {
  const { people, targets } = base();
  people[2].meters[0] = meter(3, 'INACTIVE', { inactiveSince: '2026-10-10', partFact: 1 }); // abgemeldet: kein Faktor
  people[3].meters[0].partFact = 0.5;
  const plan = planMasterdata(people, targets);
  assert.deepEqual(plan.deregister, [{ memberNo: 'M3', meter: ZP(3), meterPointId: 'mp3', date: '2026-10-10' }]);
  assert.equal(plan.setFactors.length, 0);
  assert.ok(plan.diffs.some(d => d.memberNo === 'M4' && d.participation_factor));
});

test('factor change keeps history', async () => {
  const { planFactorChange } = await import('../masterdata.mjs');
  const parts = [
    { id: 'p0', meter_point_id: 'mp1', participation_factor: 100, share_type: 'RC_R', valid_from: '2025-01-01T00:00:00Z', valid_until: '2025-12-31T00:00:00Z', notes: '' },
    { id: 'p1', meter_point_id: 'mp1', participation_factor: 100, share_type: 'RC_R', valid_from: '2026-01-01T00:00:00Z', valid_until: null, notes: 'alt' },
  ];
  assert.deepEqual(planFactorChange(parts, 'mp1', 80, '2026-12-06'), [
    { method: 'PUT', path: '/participations/p1', body: { meter_point_id: 'mp1', participation_factor: 100, share_type: 'RC_R', valid_from: '2026-01-01', valid_until: '2026-12-05', notes: 'alt' } },
    { method: 'POST', path: '/participations', body: { meter_point_id: 'mp1', participation_factor: 80, valid_from: '2026-12-06', notes: 'EEGFaktura' } },
  ]);
  // gleicher Tag: direkt aendern
  const same = planFactorChange([{ ...parts[1], valid_from: '2026-12-06' }], 'mp1', 60, '2026-12-06');
  assert.equal(same.length, 1);
  assert.equal(same[0].body.participation_factor, 60);
  // kein Eintrag: neu anlegen
  assert.equal(planFactorChange([], 'mp9', 50, '2026-12-06')[0].method, 'POST');
});

test('meter deregistration sends current values back unchanged', async () => {
  const { buildMeterDeregistration } = await import('../masterdata.mjs');
  const cur = { id: 'mp3', zaehlpunkt: ZP(3), energierichtung: 'GENERATION', verteilungsmodell: 'DYNAMIC', zugeteilte_menge_pct: 0, status: 'ACTIVATED', generation_type: 'PV', notes: 'Dach', abgemeldet_am: null };
  assert.deepEqual(buildMeterDeregistration(cur, '2026-10-10'), {
    zaehlpunkt: ZP(3), energierichtung: 'GENERATION', verteilungsmodell: 'DYNAMIC', zugeteilte_menge_pct: 0, status: 'ACTIVATED', generation_type: 'PV', notes: 'Dach', abgemeldet_am: '2026-10-10',
  });
  assert.throws(() => buildMeterDeregistration({ ...cur, abgemeldet_am: '2026-01-01' }, '2026-10-10'), /bereits/);
  assert.throws(() => buildMeterDeregistration({ id: 'x' }, '2026-10-10'), /unvollstaendig/);
});

test('target EEG resolved via Gemeinschafts-ID or RC number', async () => {
  const { resolveTargetEeg } = await import('../masterdata.mjs');
  const eegs = [
    { id: 'e1', name: 'WiEnergy', gemeinschaft_id: 'AT00100000000RC104940000000000709' },
    { id: 'e2', name: 'Andere', gemeinschaft_id: 'AT00300000000RC100001000000000001' },
  ];
  assert.equal(resolveTargetEeg({ tenant: 'RC104940' }, eegs).eeg.id, 'e1');
  assert.equal(resolveTargetEeg({ tenant: 'RC104940' }, eegs).ecId, 'AT00100000000RC104940000000000709');
  assert.equal(resolveTargetEeg({ tenant: 'X', ecId: 'at00300000000rc100001000000000001' }, eegs).eeg.id, 'e2');
  assert.throws(() => resolveTargetEeg({ tenant: 'RC999999' }, eegs), /Keine EEG.*WiEnergy/);
  assert.equal(resolveTargetEeg({ tenant: 'RC104940', targetEegId: 'e1' }, eegs).how, 'config');
});

test('new community without members in eegabrechnung uses default name style', () => {
  const people = [src('N1', 'Eva', 'Moser', 'ACTIVE', [meter(21)])];
  const plan = planMasterdata(people, []);
  assert.equal(plan.nameStyle.style, 'first_last');
  assert.equal(plan.nameStyle.source, 'default');
  assert.deepEqual([plan.createMembers[0].payload.name1, plan.createMembers[0].payload.name2], ['Eva', 'Moser']);
  assert.equal(plan.createMeters.length, 1);
  assert.equal(planMasterdata(people, [], { defaultNameStyle: 'last_first' }).createMembers[0].payload.name1, 'Moser');
  assert.equal(plan.blockers.length, 0);
});

test('registration later in eegabrechnung than in EEGFaktura -> fix planned (single entry only)', async () => {
  const { buildMeterRegistrationFix } = await import('../masterdata.mjs');
  const { people, targets } = base();
  people[0].meters[0] = meter(1, 'ACTIVE', { activeSince: '2026-04-08', registeredSince: '2026-09-30' });
  targets[0].meter_points[0].registriert_seit = '2026-09-30T00:00:00Z';
  let plan = planMasterdata(people, targets);
  assert.deepEqual(plan.fixRegistration, [{ memberNo: 'M1', meter: ZP(1), meterPointId: 'mp1', from: '2026-09-30', to: '2026-04-08' }]);
  // Mieterwechsel: zwei Eintraege -> nur melden
  targets[1].meter_points.push(tmp(1, { id: 'mp1old', abgemeldet_am: '2026-01-01' }));
  plan = planMasterdata(people, targets);
  assert.equal(plan.fixRegistration.length, 0);
  assert.ok(plan.diffs.some(d => d.registriert_seit));
  const cur = { id: 'mp1', zaehlpunkt: ZP(1), energierichtung: 'CONSUMPTION', verteilungsmodell: 'DYNAMIC', zugeteilte_menge_pct: 0, status: 'ACTIVATED', notes: '', registriert_seit: '2026-09-30T00:00:00Z', abgemeldet_am: null };
  const body = buildMeterRegistrationFix(cur, '2026-04-08');
  assert.equal(body.registriert_seit, '2026-04-08');
  assert.ok(!('abgemeldet_am' in body));
  assert.throws(() => buildMeterRegistrationFix(cur, '2026-10-01'), /nicht spaeter/);
});

test('new meter: earliest of activeSince/registeredSince; missing direction is a conflict', () => {
  const { people, targets } = base();
  people[0].meters.push(meter(30, 'ACTIVE', { activeSince: '2026-04-08', registeredSince: '2026-09-30' }));
  people[1].meters.push(meter(31, 'ACTIVE', { direction: '' }));
  const plan = planMasterdata(people, targets);
  assert.equal(plan.createMeters.find(c => c.payload.zaehlpunkt === ZP(30)).payload.registriert_seit, '2026-04-08');
  assert.ok(!plan.createMeters.some(c => c.payload.zaehlpunkt === ZP(31)));
  assert.ok(plan.conflicts.some(c => c.meter === ZP(31) && /Energierichtung/.test(c.reason)));
});
