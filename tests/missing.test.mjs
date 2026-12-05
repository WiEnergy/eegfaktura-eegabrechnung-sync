import test from 'node:test';import assert from 'node:assert/strict';import {matrix} from '../lib.mjs';
test('missing interval fails closed',()=>{const row={meter:'AT001',direction:'CONSUMPTION',ts:'2026-11-01T00:00:00.000Z',total:0.1,community:0.01,self:0.01,quality:''};assert.throws(()=>matrix([row,{...row,meter:'AT002',ts:'2026-11-01T00:15:00.000Z'}]),/Missing interval/)});
