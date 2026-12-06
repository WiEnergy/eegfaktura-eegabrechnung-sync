# Release Notes

## 2.11.1 (Dezember 2026)
- Fehlt die Energierichtung eines Zaehlpunkts in EEGFaktura, wird die aus eegabrechnung verwendet.
  Ist sie nirgends bekannt, werden nur seine Werte uebersprungen und gemeldet; bisher brach die ganze
  Gemeinschaft mit "Unknown direction" ab.

## 2.11.0 (Dezember 2026)
- Neue Zaehlpunkte: `registriert_seit` = fruehestes von `activeSince`/`registeredSince` (bisher
  `registeredSince` bevorzugt -> fruehe Werte wurden abgewiesen und haben Dateien gesperrt).
- Neu: `masterdata.fixRegistration` zieht zu spaete Registrierungsdaten in eegabrechnung vor.
- Werte vor dem Registrierungsdatum werden herausgenommen und gemeldet statt die Datei zu sperren.
- Zaehlpunkte ohne Energierichtung in EEGFaktura werden als Konflikt gemeldet statt mit Fehler angelegt.
- Neu: `SYNC_ONLY` fuer manuelle Laeufe einzelner Gemeinschaften.

## 2.10.1 (Dezember 2026)
- Zeitzonen-Probe nutzt einen am Probetag (gestern) in eegabrechnung aktiven Zaehlpunkt. Bisher fiel die
  Probe mit festem Datum 1.1.2026 bei spaeter registrierten Zaehlpunkten weg ("period_start fehlt").
- Neue Gemeinschaften ohne Mitglieder in eegabrechnung: Namensformat aus `masterdata.nameStyle`
  (Standard `first_last` = Name1 Vorname, Name2 Nachname), statt nichts anzulegen.

## 2.10.0 (Dezember 2026)
- Neu: `xlsxTimestamps` (Standard `auto`). Je Lauf erkennt eine Probe-Vorschau (schreibt nichts), wie
  eegabrechnung Zeiten ohne Zone liest: alt als UTC -> Sync schreibt wie bisher; mit dem Zeitzonen-Fix als
  Wiener Ortszeit -> Sync schreibt `2026-10-25T01:00:00Z`. Damit kann eegabrechnung unabhaengig vom Sync
  aktualisiert werden. Unklares Ergebnis oder widersprechende feste Einstellung sperrt die Verarbeitung.

## 2.9.0 (Dezember 2026)
- Neu: `diagnose.mjs` vergleicht vorhandene Werte in eegabrechnung mit EEGFaktura (Quelle, Importdatum,
  Zeitversatz).
- Neu: einmaliger Korrekturlauf mit `SYNC_CONFLICT_MODE=overwrite` (Freigabeprueffung laesst Konflikte dann
  zu); der Scheduler entfernt diese Variable immer.

## 2.8.2 (Dezember 2026)
- Zaehlpunkte im EEGFaktura-Status INIT mit Aktivierungsdatum werden angelegt (liefern bereits Daten).
- Messwerte von Zaehlpunkten, die eegabrechnung nicht kennt, werden aus den Dateien herausgenommen und
  gemeldet (`skippedUnknownMeters`), statt die ganze Datei zu blockieren.

## 2.8.1 (Dezember 2026)
- Platzhalterdaten aus EEGFaktura (0001-01-01, 2999-12-31) werden ignoriert; behebt "Invalid date 1-01-01" bei `startDate: auto`.

## 2.8.0 (Dezember 2026)
- Neu: Teilnahmefaktoren aus EEGFaktura uebernehmen (`masterdata.factors`), mit Verlauf.
- Neu: Abmeldedaten inaktiver Zaehlpunkte setzen (`masterdata.deregister`), Zaehlpunkt wird gelesen und
  unveraendert zurueckgeschrieben.
- Neu: Ziel-EEG und Gemeinschafts-ID automatisch ueber die Gemeinschafts-ID in eegabrechnung;
  `communities` braucht nur noch `tenant`. Fehler einer Gemeinschaft halten die anderen nicht auf.

## 2.7.0 (Dezember 2026)
- Mitgliedsstatus aus den Zaehlpunkten abgeleitet (kein aktiver Zaehlpunkt = INACTIVE), Austrittsdatum
  = letzte Abmeldung.
- Neu: `masterdata.fillEmpty` traegt fehlende Beitritts-/Austrittsdaten nach (liest das Mitglied und
  schreibt alle bestehenden Werte unveraendert zurueck).
- Rein numerische Titel werden nicht uebernommen; Namen mit Ziffern werden im Plan markiert.

## 2.6.0 (Dezember 2026)
- Neu: Stammdaten-Uebernahme. Fehlende Mitglieder (auch ehemalige ohne Zaehlpunkt) und Zaehlpunkte
  werden angelegt; Abweichungen und Konflikte nur gemeldet. Plan in `<TENANT>-masterdata-plan.json`.
- Neu: `"startDate": "auto"` fuer die vollstaendige Erstuebertragung der Messdaten.
- Konfiguration: Block `masterdata` (`enabled`, `create`), Freigabe `write.verifiedMasterdataPlan`.
- Hinweis: Die Service-API von eegabrechnung wird bewusst nicht genutzt (ihr Upsert wuerde bei
  bestehenden Mitgliedern IBAN, Adresse, E-Mail und Tarifzuordnung leeren).

## 2.5.0 (Dezember 2026)
- Neu: Dauerbetrieb `scheduler.mjs` / Dienst `eegfaktura-scheduler` (taeglich, monatliches Nachladen,
  optionaler Webhook, Zustandsdatei, Berichtsarchiv `output/reports/`).
- Blockierte Dateien werden uebersprungen statt den Importlauf abzubrechen.
- Sperrdatei gegen parallele Laeufe. Standard-Zeitfenster 14 Tage.
- Konfiguration: neuer Block `schedule` (siehe README).

## 2.4.0 (Dezember 2026)
- Qualitaets-Mapping fuer EEGFaktura nachgewiesen: qov 0 = keine Daten, 1 = L1, 2 = L2, 3 = L3.
- Neu: `qovToLevel`-Wert `"skip"` uebernimmt ein Intervall nicht (Standard fuer qov 0 und L3).
- Zaehlpunkte mit Luecken werden in eigene Dateien je Zeitfenster aufgeteilt statt den Lauf abzubrechen.
- Konfiguration: `mapping.quality.qovToLevel` auf `{"0":"skip","1":"L1","2":"L2","3":"skip"}` setzen.

## 2.3.2 (Dezember 2026)
- `compare.mjs` zeigt qov-Haeufigkeiten und Muster je Zaehlpunkt gegen das Summary.
- `config.example.json`: Restueberschuss der Erzeuger in value[1] (per compare.mjs nachgewiesen).

## 2.3.1 (Dezember 2026)
- `compare.mjs` wertet auch EEGFaktura-Energy-Reports aus: Report-Layout, Gemeinschaftsueberschuss als
  Restueberschuss, zusammengezaehlte Oktober-Stunde wird ausgeklammert, qov gegen Summary-Zaehlungen.
- Mehrdeutige Kanaele (identische Werte in zwei Kanaelen) werden korrekt gewertet.

## 2.3.0 (Dezember 2026)
- Neu: `compare.mjs` vergleicht einen EDA-Export mit den EEGFaktura-Rohdaten und schlaegt Kanal-,
  Restueberschuss- und Qualitaets-Mapping vor; erkennt Zeitversatz (Wiener Zeit/UTC, Intervallbeginn/-ende).
- HTTP-Client nach `http.mjs` ausgelagert. Keine Konfigurationsaenderung noetig.

## 2.2.0 (Dezember 2026)
Fehlerbehebungen nach Code-Review gegen den eegabrechnung-Quellcode, Details in REVIEW.md:
Mitgliederabgleich ueber `mitglieds_nr`, Konfliktstrategie als `?mode=`, kein automatischer
Wiederholversuch beim Upload, inhaltsbasiertes Importjournal, Tagesfenster in Europe/Vienna,
keine leeren Zellen mehr als 0, report.json auch bei Abbruch.

Konfigurationsaenderung: `write.strategyField`, `write.strategyValue`, `write.verifiedGoHandler`
und `import.fileField` entfallen; neu `write.conflictMode` (`skip`/`overwrite`), optional `startDate`/`endDate`.

Weiterhin NICHT fuer Abrechnung oder produktive Schreibimporte freigegeben (PRODUCTION-READINESS.md).
