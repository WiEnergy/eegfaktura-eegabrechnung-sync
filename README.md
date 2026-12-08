**WICHTIG: NICHT PRODUKTIONSFREIGEGEBEN. Siehe PRODUCTION-READINESS.md.**

# EEGFaktura -> eegabrechnung Sync v2.11.1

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

## Mehrere Gemeinschaften
Je Gemeinschaft genuegt die RC-Nummer: `"communities": [{ "tenant": "RC104940" }, { "tenant": "RC100001" }]`.
Die Ziel-EEG in eegabrechnung wird ueber deren Gemeinschafts-ID gefunden (sie enthaelt die RC-Nummer),
die Gemeinschafts-ID fuer EEGFaktura (`ecId`) ebenso. `targetEegId`/`ecId` koennen weiterhin fest
eingetragen werden. Die EEG muss in eegabrechnung mit ihrer Gemeinschafts-ID angelegt sein; sonst
nennt der Bericht alle vorhandenen EEGs. Ein Fehler bei einer Gemeinschaft haelt die anderen nicht auf.

## Konfiguration (`config.json`, Vorlage `config.example.json`)
| Feld | Bedeutung |
|---|---|
| `days` / `batchDays` | Zeitraum rueckwirkend ab heute 00:00 bzw. Tage pro XLSX (max. 31) |
| `startDate` / `endDate` | optional `YYYY-MM-DD` fuer Nachladen; `endDate` exklusiv |
| `mode` | `preview` (Standard) oder `import` |
| `mapping.*` | Kanalindizes; `total` ist Pflicht. EEGFaktura (nachgewiesen): Erzeuger-Restueberschuss `value[1]`, `qovToLevel` `{"0":"skip","1":"L1","2":"L2","3":"skip"}`. `skip` = Intervall nicht uebernehmen |
| `mapping.consumption.fullTotal` | Standard an: Gesamtverbrauch bei Teilnahmefaktor < 100 % auf den vollen Messwert (G.01) zurückrechnen (EEGFaktura liefert G.01 × Faktor; eegabrechnung speichert beim EDA-Import G.01). Faktor je Tag aus den Werten, Eigendeckung/Anteil/Einspeisung unverändert. `false` = aus |
| `xlsxTimestamps` | `auto` (Standard): eine Probe-Vorschau ohne Schreibzugriff erkennt, ob eegabrechnung Zeiten ohne Zone als UTC (alt, -> `plain`) oder als Wiener Ortszeit (mit Zeitzonen-Fix, -> `z` mit expliziter Zone) liest. Unklares Ergebnis sperrt die Verarbeitung |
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

## Stammdaten
Bei jedem Lauf wird ein Plan erstellt (`output/<TENANT>-masterdata-plan.json`):
- **Anlegen**, was in eegabrechnung fehlt: Mitglieder (auch ehemalige, Status `INACTIVE`, ohne
  Zaehlpunkt) und Zaehlpunkte. Zaehlpunkte im EEGFaktura-Status `INIT` erst, wenn sie aktiv sind.
- **Leere Felder befuellen** (`fillEmpty`, optional mit `masterdata.fillEmpty: true`): fehlendes
  Beitrittsdatum und, wenn alle Zaehlpunkte abgemeldet sind, das Austrittsdatum (= letzte Abmeldung).
  Das Mitglied wird dafuer gelesen und mit allen bestehenden Werten zurueckgeschrieben; nur das leere
  Datum kommt dazu (sonst wuerde die Verwaltungs-API E-Mail, IBAN und Adresse ueberschreiben).
- **Teilnahmefaktoren** (`masterdata.factors: true`): aktueller Faktor aus EEGFaktura. Der offene Eintrag
  in eegabrechnung wird mit dem Vortag beendet, der neue gilt ab heute (Verlauf bleibt erhalten).
- **Abmeldungen** (`masterdata.deregister: true`): in EEGFaktura inaktive Zaehlpunkte bekommen das
  Abmeldedatum (`inactiveSince`). Nur ohne eigene EDA-Anbindung in eegabrechnung verwenden.
- **Registrierungsdatum vorziehen** (`masterdata.fixRegistration: true`): ist ein Zaehlpunkt in eegabrechnung
  spaeter registriert als in EEGFaktura (fruehestes von `activeSince`/`registeredSince`), wird
  `registriert_seit` vorgezogen; eegabrechnung nimmt Werte erst ab diesem Datum an. Nur bei Zaehlpunkten
  mit einem einzigen Eintrag (kein Mieterwechsel). Werte vor der Registrierung werden sonst herausgenommen
  und gemeldet (`readingsBeforeRegistration`).
- Mitglieder ohne aktiven Zaehlpunkt gelten als `INACTIVE`, auch wenn EEGFaktura `ACTIVE` meldet.
- **Nur melden** (`diffs`): Abweichungen bei bestehenden Mitgliedern/Zaehlpunkten (Name, Status,
  Beitrittsdatum, Teilnahmefaktor, Abmeldung). Nichts wird geaendert oder geloescht.
- **Konflikte**: Zaehlpunkt in eegabrechnung bei einem anderen Mitglied (z. B. Mieterwechsel) -> manuell.
- Namensformat (Name1/Name2) wird aus den bereits zugeordneten Mitgliedern abgelesen; fuer neue
  Gemeinschaften ohne Mitglieder gilt `masterdata.nameStyle` (Standard `first_last`).
- EEGFaktura liefert ueber die API **keine E-Mail, Adresse, IBAN und kein Austrittsdatum**; diese
  Felder bleiben in eegabrechnung, wie sie sind, und muessen dort gepflegt werden.
- Angelegt wird nur mit `mode: import`, `masterdata.create: true`, `write.verifiedMasterdataPlan: true`
  und `SYNC_WRITE_CONFIRM=YES`. Stammdaten werden vor den Messdaten angelegt.

## Vollstaendige Erstuebertragung
`"startDate": "auto"` uebertraegt die Messdaten ab dem fruehesten Aktivierungsdatum der Zaehlpunkte.
Einmalig manuell ausfuehren, danach wieder `null` (der Scheduler laedt laufend nach):

```bash
docker compose run --rm -e SYNC_WRITE_CONFIRM=YES eegfaktura-sync
```

## Konflikte mit vorhandenen Werten
Vorhandene, abweichende Werte in eegabrechnung werden nie automatisch ueberschrieben. Ursache klaeren:

```bash
docker compose run --rm eegfaktura-sync node diagnose.mjs RC104940 2026-10-04 2026-10-11
```

zeigt je Zaehlpunkt Quelle und Importdatum der vorhandenen Werte und den Zeitversatz, bei dem sie zu
EEGFaktura passen (-60/-120 min = frueher Wiener Zeit als UTC importiert). Korrekturlauf, auf den
betroffenen Zeitraum begrenzt (vorher sichern):

```bash
docker compose run --rm -e SYNC_WRITE_CONFIRM=YES -e SYNC_CONFLICT_MODE=overwrite -e SYNC_MODE=import \
  -e SYNC_START_DATE=2026-09-27 -e SYNC_END_DATE=2026-11-02 eegfaktura-sync
```

Der Scheduler ueberschreibt nie. Mit `-e SYNC_ONLY=RC106901,RC107213` laeuft ein manueller Lauf nur fuer diese Gemeinschaften.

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
