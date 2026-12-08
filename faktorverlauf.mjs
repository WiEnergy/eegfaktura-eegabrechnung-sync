// Teilnahmefaktoren mit dem richtigen Gültigkeitsdatum in eegabrechnung eintragen.
//
// EEGFaktura liefert nur den aktuellen Faktor; der Sync trug ihn bisher „ab heute“ ein. Der Netzbetreiber wendet
// einen Faktor aber ab einem bestimmten Tag an, und ab dann sind die Messwerte damit gewichtet (Wert = ganze Wh ×
// Faktor). Dieses Modul bestimmt den Faktor je Zählpunkt und Wiener Tag aus den übertragenen Werten
// (gewichtung.mjs) und gleicht die Einträge in eegabrechnung ab dem ersten Tag mit Daten daran an:
//
//   masterdata.factorHistory = "daily"  bei jedem Lauf für den Abrufzeitraum (z. B. letzte 14 Tage): korrigiert
//                                       das Gültig-ab-Datum neuer Faktoren
//   masterdata.factorHistory = "full"   für einen Korrekturlauf über die ganze Historie (startDate "auto"):
//                                       baut den Verlauf ab dem ersten Tag mit Daten neu auf
//
// Vor diesem Tag bleibt alles unverändert. Einträge ab diesem Tag, die nicht zu den Daten passen, werden ersetzt
// (beendet bzw. gelöscht und neu angelegt). Schreiben nur im Importmodus mit SYNC_WRITE_CONFIRM=YES und
// write.verifiedMasterdataPlan; im Vorschaumodus steht der Plan in report.json (factorHistory).
import { viennaDate } from './lib.mjs';
import { faktorAusWerten } from './gewichtung.mjs';

const TOL = 0.01; // Prozentpunkte
const tag = (v) => (v ? String(v).slice(0, 10) : null);
const plus = (d, n) => { const [y, m, t] = d.split('-').map(Number); return new Date(Date.UTC(y, m - 1, t + n)).toISOString().slice(0, 10); };

// Werte eines Abrufpakets (Zeilen von mapReading, vor jeder Umrechnung) je Zählpunkt und Tag sammeln.
export function tagesfaktorenSammeln(rows, ziel, meta) {
  const jeTag = new Map();
  for (const r of rows) {
    if (!Number.isFinite(r.total)) continue;
    const k = r.meter + '|' + viennaDate(Date.parse(r.ts));
    (jeTag.get(k) || jeTag.set(k, []).get(k)).push(r.total);
  }
  for (const [k, werte] of jeTag) {
    const [meter, day] = k.split('|');
    const f = faktorAusWerten(werte, Number(meta?.get(meter)?.factor));
    if (f === null || f === -1) continue;                 // zu wenige oder nicht bestimmbar
    (ziel.get(meter) || ziel.set(meter, new Map()).get(meter)).set(day, Math.round(f * 10000) / 100);
  }
  return ziel;
}

// Tage → zusammenhängende Zeiträume; Tage ohne Bestimmung übernehmen den vorigen Faktor.
export function perioden(tage) {
  const days = [...tage.keys()].sort();
  const out = [];
  for (const d of days) {
    const f = tage.get(d), last = out[out.length - 1];
    if (last && Math.abs(last.faktor - f) < TOL) last.bis = d;
    else {
      if (last) last.bis = plus(d, -1);
      out.push({ von: d, bis: d, faktor: f });
    }
  }
  return out;
}

// Faktor laut eegabrechnung an einem Tag (ohne Eintrag: 100 %).
function bestehendAm(entries, d) {
  const e = entries.find((p) => tag(p.valid_from) <= d && (!p.valid_until || tag(p.valid_until) >= d));
  return e ? Number(e.participation_factor) : 100;
}

// Plan für einen Zählpunkt: Operationen gegen /participations, damit eegabrechnung ab dem ersten Tag mit Daten
// dem Verlauf aus den Daten entspricht. Der letzte Zeitraum bleibt offen.
export function planVerlauf(meterPointId, perList, entries, ueblicheArt = '') {
  if (!perList.length) return [];
  const ab = perList[0].von;
  const soll = (d) => (perList.find((p) => p.von <= d && p.bis >= d) || perList[perList.length - 1]).faktor;
  const letzter = perList[perList.length - 1];
  let gleich = true;
  for (const p of perList) for (let d = p.von; d <= p.bis && gleich; d = plus(d, 1)) gleich = Math.abs(bestehendAm(entries, d) - p.faktor) < TOL;
  // nach dem letzten Tag mit Daten muss der letzte Faktor offen weiter gelten
  const danach = entries.filter((e) => !e.valid_until || tag(e.valid_until) > letzter.bis);
  const offenOk = danach.length ? danach.every((e) => Math.abs(Number(e.participation_factor) - letzter.faktor) < TOL) && danach.some((e) => !e.valid_until)
    : Math.abs(letzter.faktor - 100) < TOL;
  if (gleich && offenOk) return [];
  const ops = [];
  const body = (p, x) => ({ meter_point_id: meterPointId, participation_factor: Number(p.participation_factor), share_type: p.share_type || '',
    valid_from: tag(p.valid_from), valid_until: tag(p.valid_until) || '', notes: p.notes || '', ...x });
  let ersterVerlaengert = false;
  for (const e of entries) {
    const von = tag(e.valid_from), bis = tag(e.valid_until);
    if (von >= ab) ops.push({ method: 'DELETE', path: `/participations/${e.id}` });
    else if (!bis || bis >= ab) {
      // Eintrag reicht in den Zeitraum mit Daten: bei gleichem Faktor bis zum Ende des ersten Zeitraums verlängern
      if (Math.abs(Number(e.participation_factor) - perList[0].faktor) < TOL) {
        ops.push({ method: 'PUT', path: `/participations/${e.id}`, body: body(e, { valid_until: perList.length === 1 ? '' : perList[0].bis }) });
        ersterVerlaengert = true;
      } else ops.push({ method: 'PUT', path: `/participations/${e.id}`, body: body(e, { valid_until: plus(ab, -1) }) });
    }
  }
  const shareType = entries.find((e) => e.share_type)?.share_type || ueblicheArt;
  const vorher = entries.some((e) => tag(e.valid_from) < ab);
  perList.forEach((p, i) => {
    if (i === 0 && (ersterVerlaengert || (Math.abs(p.faktor - 100) < TOL && !vorher && perList.length === 1))) return;
    ops.push({ method: 'POST', path: '/participations', body: { meter_point_id: meterPointId, participation_factor: p.faktor,
      share_type: shareType, valid_from: p.von, valid_until: i === perList.length - 1 ? '' : p.bis, notes: 'aus Messdaten (Sync)' } });
  });
  // DELETE zuerst, dann PUT, dann POST (keine Überschneidung während der Änderung)
  const rang = { DELETE: 0, PUT: 1, POST: 2 };
  return ops.sort((a, b) => rang[a.method] - rang[b.method]);
}

export async function faktorverlaufAnwenden({ tfTage, eegPath, bearer, cfg, mode, report, entry, tenant, api, earliestReg, meta }) {
  const art = cfg.masterdata?.factorHistory;
  if (!['daily', 'full'].includes(art) || !tfTage.size) return null;
  const write = mode === 'import' && process.env.SYNC_WRITE_CONFIRM === 'YES' && cfg.write?.verifiedMasterdataPlan === true;
  const tm = await api(`${eegPath}/members`, { headers: bearer });
  const list = Array.isArray(tm) ? tm : Array.isArray(tm?.members) ? tm.members : Array.isArray(tm?.data) ? tm.data : [];
  const mps = new Map();
  for (const m of list) for (const mp of m.meter_points || []) {
    const id = String(mp.meter_id || mp.zaehlpunkt || '').trim().toUpperCase();
    (mps.get(id) || mps.set(id, []).get(id)).push(mp);
  }
  const parts = await api(`${eegPath}/participations`, { headers: bearer });
  const alle = Array.isArray(parts) ? parts : Array.isArray(parts?.items) ? parts.items : Array.isArray(parts?.data) ? parts.data : [];
  const json = { ...bearer, 'Content-Type': 'application/json' };
  const res = { art, geaendert: [], uebersprungen: [], fehler: [] };
  // Anteilsart für Zählpunkte ohne Eintrag: die in dieser EEG übliche (z. B. RC_R, CC)
  const arten = {};
  for (const p of alle) if (p.share_type) arten[p.share_type] = (arten[p.share_type] || 0) + 1;
  const ueblich = Object.entries(arten).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
  for (const [meter, tage] of tfTage) {
    const eintraege = mps.get(meter) || [];
    if (eintraege.length !== 1) { if (eintraege.length > 1) res.uebersprungen.push({ meter, grund: 'mehrere Einträge (Mieterwechsel)' }); continue; }
    const mp = eintraege[0];
    let perList = perioden(tage);
    // „full“: Verlauf ab der Registrierung. Die ersten Werte kommen oft erst einige Tage danach; für die Tage
    // dazwischen gibt es nichts abzurechnen, der erste Faktor gilt daher ab der Registrierung.
    if (art === 'full') {
      const reg = earliestReg?.get(meter);
      if (reg && reg < perList[0].von) perList[0] = { ...perList[0], von: reg };
    }
    if (mp.abgemeldet_am) perList = perList.filter((p) => p.von < tag(mp.abgemeldet_am));
    if (!perList.length) continue;
    // Schutz: der zuletzt aus den Daten bestimmte Faktor muss zum aktuellen Faktor in EEGFaktura passen
    // (sonst z. B. gerundete Werte, aus denen sich kein Faktor ableiten lässt) – dann nichts ändern.
    const akt = Number(meta?.get(meter)?.factor);
    if (Number.isFinite(akt) && akt > 0 && Math.abs(perList[perList.length - 1].faktor - akt) >= TOL) {
      res.uebersprungen.push({ meter, grund: `Daten zuletzt ${perList[perList.length - 1].faktor} %, EEGFaktura ${akt} %` });
      continue;
    }
    const entries = alle.filter((p) => p.meter_point_id === mp.id);
    const ops = planVerlauf(mp.id, perList, entries, ueblich);
    if (!ops.length) continue;
    const info = { meter, verlauf: perList.map((p) => `${p.von}: ${p.faktor} %`).join(', '), ops: ops.length };
    if (!write) { res.geaendert.push({ ...info, plan: ops }); continue; }
    try {
      for (const op of ops) await api(`${eegPath}${op.path}`, { method: op.method, headers: json, body: op.body ? JSON.stringify(op.body) : undefined, retry: false });
      res.geaendert.push(info);
    } catch (e) { res.fehler.push({ meter, error: e.message }); }
  }
  entry.factorHistory = { ...res, geschrieben: write };
  if (res.geaendert.length) report.warnings.push(`${tenant}: Teilnahmefaktoren ${write ? 'aus den Messdaten korrigiert' : 'würden korrigiert (Vorschau)'}: ${res.geaendert.length} Zählpunkte – Details in report.json (factorHistory)`);
  if (res.fehler.length) report.warnings.push(`${tenant}: ${res.fehler.length} Teilnahmefaktor-Verläufe konnten nicht geschrieben werden`);
  return res;
}
