import test from 'node:test';
import assert from 'node:assert/strict';
import { faktorverlaufAnwenden, perioden } from '../faktorverlauf.mjs';
test('anwenden mit Schutz und Schreiben', async () => {
  const tfTage = new Map([['AT1', new Map([['2026-10-02', 50], ['2026-10-03', 50]])], ['AT2', new Map([['2026-10-02', 100]])]]);
  const meta = new Map([['AT1', { factor: 50 }], ['AT2', { factor: 50 }]]);
  const calls = [];
  const api = async (url, o = {}) => { calls.push([o.method || 'GET', url]);
    if (url.endsWith('/members')) return [{ meter_points: [{ id: 'm1', meter_id: 'AT1' }, { id: 'm2', meter_id: 'AT2' }] }];
    if (url.endsWith('/participations') && !o.method) return [{ id: 'e1', meter_point_id: 'm1', participation_factor: 50, valid_from: '2026-12-06', valid_until: null }];
    return {}; };
  process.env.SYNC_WRITE_CONFIRM = 'YES';
  const entry = {}, report = { warnings: [] };
  const r = await faktorverlaufAnwenden({ tfTage, eegPath: '/e', bearer: {}, cfg: { masterdata: { factorHistory: 'full' }, write: { verifiedMasterdataPlan: true } },
    mode: 'import', report, entry, tenant: 'RC1', api, earliestReg: new Map([['AT1', '2026-10-02']]), meta });
  assert.equal(r.geaendert.length, 1);
  assert.equal(r.uebersprungen[0].meter, 'AT2');
  assert.deepEqual(calls.filter((c) => c[0] !== 'GET').map((c) => c[0]), ['DELETE', 'POST']);
});
test('full: erster Faktor gilt ab Registrierung, Anteilsart aus der EEG', async () => {
  const tfTage = new Map([['AT3', new Map([['2026-10-09', 80], ['2026-10-10', 80]])]]);
  const posts = [];
  const api = async (url, o = {}) => {
    if (url.endsWith('/members')) return [{ meter_points: [{ id: 'm3', meter_id: 'AT3' }] }];
    if (url.endsWith('/participations') && !o.method) return { items: [{ id: 'x', meter_point_id: 'andere', participation_factor: 50, share_type: 'RC_R', valid_from: '2026-01-01' }] };
    if (o.method === 'POST') posts.push(JSON.parse(o.body));
    return {}; };
  const r = await faktorverlaufAnwenden({ tfTage, eegPath: '/e', bearer: {}, cfg: { masterdata: { factorHistory: 'full' }, write: { verifiedMasterdataPlan: true } },
    mode: 'import', report: { warnings: [] }, entry: {}, tenant: 'RC1', api, earliestReg: new Map([['AT3', '2026-10-01']]), meta: new Map([['AT3', { factor: 80 }]]) });
  assert.equal(r.geaendert.length, 1);
  assert.equal(posts[0].valid_from, '2026-10-01');
  assert.equal(posts[0].share_type, 'RC_R');
});
