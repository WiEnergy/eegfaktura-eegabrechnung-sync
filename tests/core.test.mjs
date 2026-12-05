import test from 'node:test';import assert from 'node:assert/strict';import {normRaw,mapReading,matrix,reconcile} from '../lib.mjs';
const id='AT0010000000000000001000007482627';const d={ts:1794610800000,value:[0.037,0.000027,0.000027],qov:[1,1,1]};
test('raw channels preserved',()=>assert.deepEqual(normRaw({[id]:{data:[d]}})[0].data[0].value,d.value));
test('consumption channels mapped',()=>{const r=mapReading(id,d,{direction:'CONSUMPTION'},{consumption:{total:0,community:1,self:2},quality:{qovToLevel:{}}});const m=matrix([r]);assert.equal(m[0][0],'MeteringpointID');assert.deepEqual(m[3].slice(1),d.value)});
test('generation residual not fabricated',()=>{const r=mapReading(id,d,{direction:'GENERATION'},{generation:{total:0,residual:null}});assert.equal(r.residual,null);assert.equal(matrix([r])[1].length,2)});
test('invalid channel fails',()=>assert.throws(()=>mapReading(id,d,{direction:'GENERATION'},{generation:{total:0,residual:4}})));
test('reconciliation is read only',()=>{const p=[{participantNumber:'A1',firstname:'Test',meters:[{meteringPoint:id,direction:'CONSUMPTION'}]}];const result=reconcile(p,[{memberNumber:'A1'}]);assert.equal(result.matched,1);assert.equal(result.unmatched.length,0)});
