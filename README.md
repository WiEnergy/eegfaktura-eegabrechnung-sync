**WICHTIG: NICHT PRODUKTIONSFREIGEGEBEN. Siehe PRODUCTION-READINESS.md.**

# EEGFaktura -> eegabrechnung Sync v2.5.0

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
- Fehlende Intervalle oder Kanalwerte werden nie als 0 importiert. Zaehlpunkte mit Luecken (Datenbeginn im
  Zeitraum, uebersprungene Qualitaet) kommen in eigene Dateien (`...-2.xlsx`).
- Uebersprungene L3-Werte werden nachgeholt, solange sie im Zeitfenster liegen; bei laenger offenen
  L3-Werten gelegentlich mit `startDate` nachladen.
- Zeitstempel als UTC-Wandzeit. eegabrechnung parst XLSX-Zeiten ohne Zone als UTC und speichert
  EDA-XML-Messwerte ebenfalls als UTC-Zeitpunkte -> konsistent, keine Sommerzeit-Mehrdeutigkeit.
- `report.json` wird auch bei Abbruch geschrieben (`status`: `ok`, `completed_with_errors`, `failed`).

## Konfiguration (`config.json`, Vorlage `config.example.json`)
| Feld | Bedeutung |
|---|---|
| `days` / `batchDays` | Zeitraum rueckwirkend ab heute 00:00 bzw. Tage pro XLSX (max. 31) |
| `startDate` / `endDate` | optional `YYYY-MM-DD` fuer Nachladen; `endDate` exklusiv |
| `mode` | `preview` (Standard) oder `import` |
| `mapping.*` | Kanalindizes; `total` ist Pflicht. EEGFaktura (nachgewiesen): Erzeuger-Restueberschuss `value[1]`, `qovToLevel` `{"0":"skip","1":"L1","2":"L2","3":"skip"}`. `skip` = Intervall nicht uebernehmen |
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

## Dauerbetrieb (solange EEGFaktura fuehrend ist)
Der Dienst `eegfaktura-scheduler` laeuft dauerhaft und startet den Sync taeglich zur eingestellten
Wiener Uhrzeit. Am `backfillDay` des Monats wird zusaetzlich ab dem Ersten des Vormonats nachgeladen,
damit spaet endgueltig gewordene L3-Werte nicht verloren gehen.

```json
"schedule": { "dailyAt": "05:30", "days": 14, "backfillDay": 5, "mode": "preview",
              "runOnStart": false, "webhookUrl": null, "notifyAlways": false }
```

```bash
docker compose up -d --build eegfaktura-scheduler
docker compose logs -f eegfaktura-scheduler
cat output/scheduler-state.json        # naechster Lauf, letztes Ergebnis
ls output/reports/                     # Berichtsarchiv (letzte 120)
```

- `schedule.mode` gilt nur fuer den Scheduler; `mode` oben fuer manuelle Laeufe. Fuer automatische
  Importe `schedule.mode: "import"` und in `.env` `SYNC_WRITE_CONFIRM=YES`.
- Eine Datei, die die Pruefung nicht besteht (z. B. Konflikt), wird uebersprungen und gemeldet; die
  anderen werden importiert. Ein unsicherer Zustand (Upload abgebrochen, Journal `pending`) stoppt den Lauf.
- `webhookUrl`: optional, erhaelt bei jedem Lauf mit Fehlern oder Sperren eine JSON-Zusammenfassung.
- Eine Sperrdatei verhindert, dass ein manueller Lauf parallel zum Scheduler laeuft.
- Aenderungen an `config.json` greifen ab dem naechsten Lauf, ohne Neustart.

## Mapping pruefen: Vergleich mit einem EDA-Export
`compare.mjs` legt einen EDA-Energiedaten-Export oder einen EEGFaktura-Energy-Report
(`<TENANT>-Energy-Report-<von>_<bis>.xlsx`) ueber die EEGFaktura-Rohdaten desselben Zeitraums.
Beim EEGFaktura-Report werden zusaetzlich die Qualitaetszaehlungen aus dem Summary-Blatt ausgewertet. Es ermittelt, welcher Rohkanal welcher EDA-Spalte
entspricht (inkl. Restueberschuss bei Erzeugern), die Zeitlage der Zeitstempel und die Zuordnung
qov -> L0-L3. Nur lesend, braucht nur die EEGFaktura-Zugangsdaten.

```bash
cp ~/RC104940-Energy-Report-20261001_20261031.xlsx output/   # ideal ein Monat mit Zeitumstellung
docker compose build eegfaktura-sync
docker compose run --rm eegfaktura-sync node compare.mjs /app/output/RC104940-Energy-Report-20261001_20261031.xlsx
```

Ausgabe: Vorschlag fuer `mapping` in `config.json` plus Details in `output/<TENANT>-compare-report.json`.
Ein Vorschlag mit 100 % Uebereinstimmung ist der Nachweis fuer `verifiedGenerationMapping` bzw.
`verifiedQualityMapping`; Werte unter 100 % oder "kein eindeutiger Kanal" erst klaeren.

**EEGFaktura-Reports nicht direkt in eegabrechnung importieren.** Sie enthalten Wiener Ortszeit,
eegabrechnung liest XLSX-Zeiten als UTC (Versatz 1-2 h), und die doppelte Oktober-Stunde ist
zusammengezaehlt. Der Sync nutzt deshalb die Rohdaten-API mit echten Zeitstempeln.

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
