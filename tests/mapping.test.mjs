import test from 'node:test';import assert from 'node:assert/strict';import {normRaw,mapReading,matrix} from '../mapping.mjs';
const id='AT0010000000000000001000007482627';const sample={ts:1794610800000,value:[0.037,0.000027,0.000027],qov:[1,1,1]};
test('source channels and quality preserved',()=>{const n=normRaw({[id]:{data:[sample]}});assert.deepEqual(n[0].data[0].value,sample.value);assert.deepEqual(n[0].data[0].qov,sample.qov)});
test('consumption three columns match report',()=>{const row=mapReading(id,sample,{direction:'CONSUMPTION'},{consumption:{total:0,community:1,self:2},quality:{qovToLevel:{}}});const m=matrix([row]);assert.equal(m[0][0],'MeteringpointID');assert.equal(m[1][0],'Metercode');assert.equal(m[3][1],0.037);assert.equal(m[3][2],0.000027);assert.equal(m[3][3],0.000027)});
test('generation without residual is not silently fabricated',()=>{const row=mapReading(id,sample,{direction:'GENERATION'},{generation:{total:0,residual:null}});assert.equal(row.residual,null);assert.equal(matrix([row])[1].length,2)});
test('bad channel rejected',()=>assert.throws(()=>mapReading(id,sample,{direction:'GENERATION'},{generation:{total:0,residual:4}})));
