#!/usr/bin/env node
// Im Repo-Verzeichnis ausführen:  node patch-registrierung.mjs   (mehrfach ausführbar, auch nach der 1. Fassung)
// Ändert masterdata.mjs und tests/masterdata.test.mjs – EEGFaktura ist für die Daten führend:
//  - registriert_seit = Aktivierungsdatum (activeSince), nicht mehr das frühere von activeSince/registeredSince
//  - abweichendes registriert_seit wird in beide Richtungen angeglichen (nicht bei abgemeldeten Einträgen,
//    nicht bei wieder angemeldeten Zählpunkten – dort nur Hinweis)
//  - Abmeldung auch, wenn EEGFaktura ein erreichtes Abmeldedatum hat, der Status aber noch ACTIVE ist
//  - abweichendes, schon gesetztes Abmeldedatum wird zur Korrektur vorgemerkt (fixDeregistration);
//    das genaue Datum (letzter Tag mit Werten) bestimmt sync.mjs aus den Messwerten
// Bricht ab, ohne zu schreiben, wenn eine Stelle nicht gefunden wird.
import fs from 'node:fs';

const fail = (m) => { console.error(m); process.exit(1); };

function einmal(s, alt, neu, schonDa) {
  if (schonDa && s.includes(schonDa)) return s;
  const n = s.split(alt).length - 1;
  if (n !== 1) fail(`Stelle ${n}x gefunden (erwartet 1):\n${alt.slice(0, 140)}`);
  return s.replace(alt, () => neu);
}
function bereich(s, start, ende, neu, schonDa) {
  if (schonDa && s.includes(schonDa)) return s;
  const i = s.indexOf(start);
  if (i < 0 || s.indexOf(start, i + 1) >= 0) fail(`Beginn nicht eindeutig: ${start.slice(0, 80)}`);
  const j = s.indexOf(ende, i);
  if (j < 0) fail(`Ende nicht gefunden: ${ende.slice(0, 80)}`);
  return s.slice(0, i) + neu + s.slice(j);
}

let md = fs.readFileSync('masterdata.mjs', 'utf8');
md = einmal(md, `// Mitgliedsstatus in EEGFaktura ist nicht immer gepflegt`,
`// Beginn der Teilnahme: activeSince (Aktivierung). registeredSince ist der Zeitpunkt der Anmeldung und kann davor
// (Anmeldung beantragt) oder danach (erneute Anmeldung) liegen -> nur Ersatz, wenn activeSince fehlt.
export function aktivAb(m) {
  return toDate(m.activeSince) || toDate(m.registeredSince);
}

// Mitgliedsstatus in EEGFaktura ist nicht immer gepflegt`, 'export function aktivAb(m)');
md = einmal(md, `  // Fruehestes der beiden Daten: eegabrechnung nimmt Werte erst ab registriert_seit an.
  const reg = [toDate(m.activeSince), toDate(m.registeredSince)].filter(Boolean).sort()[0];`,
`  // Aktivierungsdatum: eegabrechnung erwartet ab registriert_seit lueckenlose Werte.
  const reg = aktivAb(m);`, '  const reg = aktivAb(m);');
md = einmal(md, `deregister: [], fixRegistration: [],`, `deregister: [], fixDeregistration: [], fixRegistration: [],`, 'fixDeregistration: [],');
md = einmal(md, `deregister: plan.deregister.length, fixRegistration:`,
  `deregister: plan.deregister.length, fixDeregistration: plan.fixDeregistration.length, fixRegistration:`, 'fixDeregistration: plan.fixDeregistration.length');
md = bereich(md, `      const off = toDate(m.inactiveSince);\n      if (up(m.status) === 'INACTIVE'`, `      // Registrierung`,
`      const off = toDate(m.inactiveSince);
      const srcReg = aktivAb(m);
      // Abmeldedatum gesetzt und erreicht (auch wenn der Status noch ACTIVE ist), aber nicht wieder angemeldet
      const reaktiviert = !!(off && srcReg && srcReg > off);
      const beendet = !!(off && off <= viennaDate(Date.now()) && !reaktiviert);
      if ((up(m.status) === 'INACTIVE' || beendet) && !home.mp.abgemeldet_am) {
        if (off) plan.deregister.push({ memberNo: number, meter: id, meterPointId: home.mp.id, date: off });
        else d.abgemeldet = { eegfaktura: 'INACTIVE ohne Datum', eegabrechnung: null };
      } else if (beendet && home.mp.abgemeldet_am) {
        // Abmeldedatum schon gesetzt: genaues Datum (letzter Tag mit Werten) bestimmt sync.mjs, angeglichen wird bei Abweichung
        if (meterEntries.get(id) === 1) plan.fixDeregistration.push({ memberNo: number, meter: id, meterPointId: home.mp.id, from: targetDay(home.mp.abgemeldet_am), inactiveSince: off });
        else d.abgemeldet = { eegfaktura_inactiveSince: off, eegabrechnung: targetDay(home.mp.abgemeldet_am), hint: 'mehrere Eintraege (Mieterwechsel) - manuell pruefen' };
      }
`, 'const beendet = !!(off');
md = bereich(md, `      // Registrierung`, `      if (up(m.status) === 'ACTIVE' && home.mp.abgemeldet_am)`,
`      // Registrierung = Aktivierung in EEGFaktura (fuehrend): zu frueh -> Luecken in der Vollstaendigkeit,
      // zu spaet -> Werte werden abgewiesen. Abgemeldete Eintraege (z. B. haendisch gepflegt) bleiben unberuehrt.
      const tReg = targetDay(home.mp.registriert_seit);
      if (srcReg && tReg && srcReg !== tReg && !home.mp.abgemeldet_am) {
        if (meterEntries.get(id) === 1 && !reaktiviert) plan.fixRegistration.push({ memberNo: number, meter: id, meterPointId: home.mp.id, from: tReg, to: srcReg });
        else d.registriert_seit = { eegfaktura: srcReg, eegabrechnung: tReg, hint: reaktiviert ? 'wieder angemeldet: fuer den frueheren Zeitraum einen zweiten Eintrag anlegen' : 'mehrere Eintraege (Mieterwechsel) - manuell pruefen' };
      }
`, '=== 1 && !reaktiviert)');
md = einmal(md, `  if (cur && date >= cur) throw Error(\`registriert_seit \${cur} ist nicht spaeter als \${date}; keine Aenderung\`);`,
  `  if (cur && date === cur) throw Error(\`registriert_seit ist bereits \${cur}; keine Aenderung\`);`, 'registriert_seit ist bereits');

let tst = fs.readFileSync('tests/masterdata.test.mjs', 'utf8');
tst = einmal(tst, `  assert.throws(() => buildMeterRegistrationFix(cur, '2026-10-01'), /nicht spaeter/);`,
`  assert.equal(buildMeterRegistrationFix(cur, '2026-10-01').registriert_seit, '2026-10-01'); // auch spaeter angleichen
  assert.throws(() => buildMeterRegistrationFix(cur, '2026-09-30'), /bereits/);
});

test('registration too early (registeredSince before activeSince) -> moved to activeSince', () => {
  const { people, targets } = base();
  people[0].meters[0] = meter(1, 'ACTIVE', { activeSince: '2026-11-02', registeredSince: '2026-10-31' });
  targets[0].meter_points[0].registriert_seit = '2026-10-31T00:00:00Z';
  const plan = planMasterdata(people, targets);
  assert.deepEqual(plan.fixRegistration, [{ memberNo: 'M1', meter: ZP(1), meterPointId: 'mp1', from: '2026-10-31', to: '2026-11-02' }]);`,
  'registration too early (registeredSince before activeSince)');
if (!tst.includes('inactiveSince reached')) tst += `
test('inactiveSince reached -> deregister even if status ACTIVE; set date -> fixDeregistration', () => {
  const { people, targets } = base();
  people[0].meters[0] = meter(1, 'ACTIVE', { activeSince: '2026-01-01', inactiveSince: '2026-11-16' });
  let plan = planMasterdata(people, targets);
  assert.equal(plan.deregister.find(x => x.meter === ZP(1))?.date, '2026-11-16');
  targets[0].meter_points[0].abgemeldet_am = '2026-11-30T00:00:00Z';
  plan = planMasterdata(people, targets);
  assert.equal(plan.fixDeregistration.find(x => x.meter === ZP(1))?.inactiveSince, '2026-11-16');
  // wieder angemeldet (activeSince nach inactiveSince): nicht abmelden
  people[0].meters[0] = meter(1, 'ACTIVE', { activeSince: '2026-12-06', inactiveSince: '2026-10-05' });
  delete targets[0].meter_points[0].abgemeldet_am;
  plan = planMasterdata(people, targets);
  assert.ok(!plan.deregister.some(x => x.meter === ZP(1)));
});
`;

fs.writeFileSync('masterdata.mjs', md);
fs.writeFileSync('tests/masterdata.test.mjs', tst);
console.log('masterdata.mjs und tests/masterdata.test.mjs angepasst. Jetzt: node --test tests/');
