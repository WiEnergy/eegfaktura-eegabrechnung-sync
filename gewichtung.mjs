// Gesamtverbrauch auf den vollen Messwert (G.01) zurückrechnen.
//
// eegabrechnung speichert beim eigenen EDA-Import als Gesamtwert immer den vollen Messwert G.01
// (api/internal/eda/worker.go). EEGFaktura liefert beim Bezug dagegen den mit dem Teilnahmefaktor
// gewichteten Wert (G.01 × Faktor). Ohne Umrechnung wären Gesamtverbrauch, Netzbezug und Lastspitzen in
// eegabrechnung bei Zählpunkten mit Faktor < 100 % zu niedrig. Abgerechnet wird die Eigendeckung – die bleibt
// unverändert, ebenso der Gemeinschaftsanteil.
//
// Einspeisung wird NICHT umgerechnet: der XLSX-Import bildet „Einspeisung in die EEG = Gesamt − Restüberschuss“
// und braucht dort den gewichteten Wert.
//
// Der Faktor wird je Zählpunkt und Wiener Kalendertag aus den Werten selbst bestimmt (auch frühere
// Faktorwechsel): Zähler messen ganze Wh, gewichtete Werte sind Wh × Faktor. Gesucht ist der größte Faktor, bei
// dem alle Werte ÷ Faktor wieder ganze Wh ergeben. Sind die Werte schon ganze Wh, bleibt alles, wie es ist.
// Tage mit zu wenigen Werten übernehmen den Faktor des letzten bestimmten Tages; nicht bestimmbare bleiben
// unverändert und werden gemeldet.
import { viennaDate } from './lib.mjs';

const EPS = 1e-4;          // Wh
const ANTEIL = 0.98;       // so viele Werte müssen passen
const MIN_WERTE = 4;

function passt(werte, f) {
  let n = 0;
  for (const x of werte) { const wh = x / f * 1000; if (Math.abs(wh - Math.round(wh)) < EPS) n++; }
  return n / werte.length >= ANTEIL;
}

export function faktorAusWerten(werte, bekannt) {
  const x = werte.filter((v) => Number.isFinite(v) && v > 0);
  if (x.length < MIN_WERTE) return null;
  if (passt(x, 1)) return 1;
  const kand = new Set([...(bekannt > 0 && bekannt < 100 ? [bekannt / 100] : [])]);
  for (let p = 99; p >= 1; p--) kand.add(p / 100);
  for (const f of [...kand].sort((a, b) => b - a)) if (passt(x, f)) return f;
  return -1;
}

// rows: Ergebnis von mapReading (meter, direction, ts ISO, total, community, self, quality); meta: meterMap.
// Ändert row.total bei Bezugszählpunkten in Zeiten mit Faktor < 1. Rückgabe: Zusammenfassung für den Bericht.
export function vollerMesswert(rows, meta) {
  const tage = new Map();       // meter -> day -> rows
  for (const r of rows) {
    if (r.direction !== 'CONSUMPTION' || !Number.isFinite(r.total)) continue;
    const day = viennaDate(Date.parse(r.ts));
    const m = tage.get(r.meter) || tage.set(r.meter, new Map()).get(r.meter);
    (m.get(day) || m.set(day, []).get(day)).push(r);
  }
  const res = { umgerechnet: {}, unklar: {} };
  for (const [meter, perDay] of tage) {
    const bekannt = Number(meta?.get(meter)?.factor);
    let letzter = null;
    for (const day of [...perDay.keys()].sort()) {
      const own = perDay.get(day);
      let f = faktorAusWerten(own.map((r) => r.total), bekannt);
      if (f === null) f = letzter;            // zu wenige Werte: Faktor des Vortags
      if (f === null || f === -1) {
        if (f === -1) (res.unklar[meter] ||= []).push(day);
        continue;
      }
      letzter = f;
      if (f >= 0.9999) continue;
      for (const r of own) r.total = Math.round(r.total / f * 1000) / 1000;
      const u = res.umgerechnet[meter] ||= { tage: 0, faktor: f };
      u.tage++;
      u.faktor = f;
    }
  }
  return res;
}
