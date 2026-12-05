import test from 'node:test';import assert from 'node:assert/strict';import {matrix} from '../lib.mjs';import {requireWriteGate,validatePreview} from '../safety.mjs';
const row={meter:'AT001',direction:'CONSUMPTION',ts:'2026-12-01T00:00:00.000Z',total:1,community:0.2,self:0.2,quality:''};
test('missing interval rejected',()=>assert.throws(()=>matrix([row,{...row,meter:'AT002',ts:'2026-12-01T00:15:00.000Z'}]),/Missing interval/));
test('preview count mismatch rejected',()=>assert.throws(()=>validatePreview({total_rows:2,new_rows:2,identical_rows:0,conflict_rows:0,skipped_meters:0,skipped_transition:0},3)));
test('write blocked without explicit verification',()=>assert.throws(()=>requireWriteGate({mode:'import',write:{}},[row],{})));
