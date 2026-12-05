import test from 'node:test';import assert from 'node:assert/strict';import {matrix} from '../lib.mjs';
test('missing 15-minute meter interval is not silently treated as zero',()=>{
 const a={meter:'AT001',direction:'CONSUMPTION',ts:'2026-12-01T00:00:00.000Z',total:1,community:0.1,self:0.1,quality:''};
 const b={...a,meter:'AT002',ts:'2026-12-01T00:15:00.000Z'};
 assert.throws(()=>matrix([a,b]),/Missing interval/);
});
