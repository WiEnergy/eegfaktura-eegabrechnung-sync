import test from 'node:test';import assert from 'node:assert/strict';import {reconcile} from './reconcile-fix.mjs';
test('member number with different JSON casing',()=>{const r=reconcile([{participantNumber:'W21SLA0001',meters:[]}],[{id:'1',mitgliedsnummer:'W21SLA0001'}]);assert.equal(r.matched,1)});
test('meter fallback',()=>{const r=reconcile([{participantNumber:'A',meters:[{meteringPoint:'AT123'}]}],[{id:'1',meter_points:[{metering_point:'AT123'}]}]);assert.equal(r.matched,1)});
test('conflicting identities blocked',()=>{const r=reconcile([{participantNumber:'A',meters:[{meteringPoint:'AT123'}]}],[{id:'1',member_number:'A'},{id:'2',meter_points:[{metering_point:'AT123'}]}]);assert.equal(r.ambiguousCount,1)});
test('name-only never matches',()=>{const r=reconcile([{participantNumber:'A',firstname:'Test',meters:[]}],[{id:'1',name1:'Test'}]);assert.equal(r.matched,0)});
