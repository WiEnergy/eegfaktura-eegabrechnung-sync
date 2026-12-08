// Teilnahmefaktor-Verlauf aus den Messdaten (masterdata.factorHistory).
import test from 'node:test';
import assert from 'node:assert/strict';
import { tagesfaktorenSammeln, perioden, planVerlauf } from '../faktorverlauf.mjs';

const QH = 900_000;
const wh = (t) => 80 + ((t * 37) % 211) + (t % 7);
function zeilen(meter, startUtc, tage, faktorJeTag) {
  const rows = [];
  for (let t = 0; t < tage * 96; t++)
    rows.push({ meter, direction: 'CONSUMPTION', ts: new Date(startUtc + t * QH).toISOString(), total: wh(t) * faktorJeTag(Math.floor(t / 96)) / 1000 });
  return rows;
}
const start = Date.UTC(2026, 9, 1, 22, 0); // 2.10.2026 00:00 Wien

test('Verlauf aus den Werten', () => {
  const m = tagesfaktorenSammeln(zeilen('AT1', start, 6, (d) => (d < 4 ? 0.5 : 0.35)), new Map(), new Map());
  assert.deepEqual(perioden(m.get('AT1')), [{ von: '2026-10-02', bis: '2026-10-05', faktor: 50 }, { von: '2026-10-06', bis: '2026-10-07', faktor: 35 }]);
});

test('Sync hatte „ab heute“ eingetragen, Daten zeigen 50 % seit Registrierung', () => {
  const entries = [{ id: 'e1', meter_point_id: 'mp', participation_factor: 50, share_type: 'RC_R', valid_from: '2026-12-06T00:00:00Z', valid_until: null }];
  const ops = planVerlauf('mp', [{ von: '2026-10-02', bis: '2026-12-07', faktor: 50 }], entries);
  assert.deepEqual(ops.map((o) => [o.method, o.path, o.body?.valid_from, o.body?.valid_until, o.body?.participation_factor]),
    [['DELETE', '/participations/e1', undefined, undefined, undefined], ['POST', '/participations', '2026-10-02', '', 50]]);
  assert.equal(ops[1].body.share_type, 'RC_R');
});

test('laufend: Wechsel am 1.12., Sync hatte ihn am 6.12. eingetragen', () => {
  const entries = [
    { id: 'a', meter_point_id: 'mp', participation_factor: 40, valid_from: '2026-01-01', valid_until: '2026-12-05' },
    { id: 'b', meter_point_id: 'mp', participation_factor: 50, valid_from: '2026-12-06', valid_until: null }];
  const per = [{ von: '2026-11-24', bis: '2026-11-30', faktor: 40 }, { von: '2026-12-01', bis: '2026-12-07', faktor: 50 }];
  const ops = planVerlauf('mp', per, entries);
  assert.deepEqual(ops.map((o) => [o.method, o.path, o.body?.valid_from, o.body?.valid_until]),
    [['DELETE', '/participations/b', undefined, undefined], ['PUT', '/participations/a', '2026-01-01', '2026-11-30'], ['POST', '/participations', '2026-12-01', '']]);
});

test('stimmt schon: nichts tun', () => {
  const entries = [{ id: 'a', meter_point_id: 'mp', participation_factor: 50, valid_from: '2026-10-02', valid_until: null }];
  assert.deepEqual(planVerlauf('mp', [{ von: '2026-11-24', bis: '2026-12-07', faktor: 50 }], entries), []);
  assert.deepEqual(planVerlauf('mp', [{ von: '2026-11-24', bis: '2026-12-07', faktor: 100 }], []), []);
});
