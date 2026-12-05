import test from 'node:test';import assert from 'node:assert/strict';import {validatePreview,requireWriteGate} from '../safety.mjs';
const p={total_rows:2,new_rows:2,identical_rows:0,conflict_rows:0,skipped_meters:0,skipped_transition:0};
test('clean preview passes',()=>assert.equal(validatePreview(p,2),true));
test('skipped meters block',()=>assert.throws(()=>validatePreview({...p,skipped_meters:1},2)));
test('conflicts block',()=>assert.throws(()=>validatePreview({...p,conflict_rows:1},2)));
test('write requires explicit approvals',()=>assert.throws(()=>requireWriteGate({mode:'import',write:{}},[],p)));
