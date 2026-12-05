**WICHTIG: NICHT PRODUKTIONSFREIGEGEBEN. Siehe PRODUCTION-READINESS.md.**

# EEGFaktura -> eegabrechnung Sync v2.3.0

Liest Stammdaten und Viertelstundenwerte aus EEGFaktura, erzeugt daraus EDA-kompatible
Energiedaten-XLSX fuer eegabrechnung, ruft die Import-Vorschau auf und gleicht Mitglieder
lesend ab. Ein Schreibimport ist vorhanden, aber hinter mehreren Freigaben gesperrt.

## Funktionen
- Basic Auth / `X-Tenant` fuer EEGFaktura, Bearer-Login fuer eegabrechnung.
- Mehrere explizit konfigurierte Gemeinschaften.
- Lesender Mitgliederabgleich mit `GET /api/v1/eegs/{eegId}/members`
  (ueber `mitglieds_nr`, ersatzweise `meter_points[].meter_id`; nie ueber Namen).
- Messdatenabruf in 50-Zaehlpunkt-Paketen; Zeitfenster als ganze Tage in Europe/Vienna,
  halboffen `[von, bis)`. Standard-Ende ist heute 00:00, damit der unvollstaendige laufende Tag nicht mitkommt.
- Mapping Verbrauch: `value[0]` Gesamt, `value[1]` Gemeinschaftsanteil, `value[2]` Eigendeckung.
- Fehlende Intervalle oder Kanalwerte brechen das Paket ab, statt als 0 importiert zu werden.
- Zeitstempel als UTC-Wandzeit. eegabrechnung parst XLSX-Zeiten ohne Zone als UTC und speichert
  EDA-XML-Messwerte ebenfalls als UTC-Zeitpunkte -> konsistent, keine Sommerzeit-Mehrdeutigkeit.
- `report.json` wird auch bei Abbruch geschrieben (`status`: `ok`, `completed_with_errors`, `failed`).

## Konfiguration (`config.json`, Vorlage `config.example.json`)
| Feld | Bedeutung |
|---|---|
| `days` / `batchDays` | Zeitraum rueckwirkend ab heute 00:00 bzw. Tage pro XLSX (max. 31) |
| `startDate` / `endDate` | optional `YYYY-MM-DD` fuer Nachladen; `endDate` exklusiv |
| `mode` | `preview` (Standard) oder `import` |
| `mapping.*` | Kanalindizes; `total` ist Pflicht, `qovToLevel` z. B. `{"1":"L1"}` erst nach Verifikation |
| `write.conflictMode` | `skip` oder `overwrite` -> wird als `?mode=` an eegabrechnung uebergeben |
| `write.verified*` | Freigabeflags, nur nach eigenem Nachweis setzen |

Bei Umstieg von v2.1: `write.strategyField`, `write.strategyValue`, `write.verifiedGoHandler`
und `import.fileField` entfallen; stattdessen `write.conflictMode` setzen.

## Server
Niemals `.env`, `config.json`, `output/` oder personenbezogene XLSX committen.

```bash
cd /srv/eegfaktura-eegabrechnung-sync
cp config.json config.json.backup
git pull
# Konfiguration gegen config.example.json abgleichen (siehe oben)
mkdir -p output && chown 1000:1000 output && chmod 700 output
chmod 600 .env config.json
docker compose build --no-cache eegfaktura-sync
docker compose run --rm eegfaktura-sync
cat output/report.json
```

Docker-Netz `app_default` und API-Host `app-eegabrechnung-api-1:8080` entsprechen der zuletzt bestaetigten Installation.

## Mapping pruefen: Vergleich mit einem EDA-Export
`compare.mjs` legt einen EDA-Energiedaten-Export (XLSX aus dem EDA-Portal oder dem Netzbetreiber)
ueber die EEGFaktura-Rohdaten desselben Zeitraums. Es ermittelt, welcher Rohkanal welcher EDA-Spalte
entspricht (inkl. Restueberschuss bei Erzeugern), die Zeitlage der Zeitstempel und die Zuordnung
qov -> L0-L3. Nur lesend, braucht nur die EEGFaktura-Zugangsdaten.

```bash
cp ~/eda-export.xlsx output/          # Export mit Verbrauchern UND Erzeugern, ideal ueber Ende Maerz/Oktober
docker compose build eegfaktura-sync
docker compose run --rm eegfaktura-sync node compare.mjs /app/output/eda-export.xlsx
```

Ausgabe: Vorschlag fuer `mapping` in `config.json` plus Details in `output/<TENANT>-compare-report.json`.
Ein Vorschlag mit 100 % Uebereinstimmung ist der Nachweis fuer `verifiedGenerationMapping` bzw.
`verifiedQualityMapping`; Werte unter 100 % oder "kein eindeutiger Kanal" erst klaeren.

## Bisher bestaetigt
- EEGFaktura RC104940: 59 Teilnehmer, 90 Zaehlpunkte, 59.136 Viertelstundenwerte;
  die eegabrechnung-Vorschau akzeptierte alle Zeilen (0 Konflikte, 0 uebersprungen).
  Das belegt die Formatkompatibilitaet, nicht die fachliche Abrechnungsfreigabe.

## Tests
```bash
npm install
node --check sync.mjs
npm test
```
