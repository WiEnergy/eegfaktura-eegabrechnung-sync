# Release Notes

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
