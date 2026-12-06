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

test('meters still in registration (INIT) are not created yet', () => {
  const { people, targets } = base();
  people[1].meters.push(meter(12, 'INIT'));
  const plan = planMasterdata(people, targets);
  assert.equal(plan.createMeters.length, 0);
  assert.equal(plan.pendingMeters.length, 1);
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
  assert.deepEqual(byNr['M2/m'].participation_factor, { eegfaktura: 50, eegabrechnung: 100 });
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
});
