# Code-Review v2.1.0 -> v2.2.0 (Dezember 2026)

Geprueft gegen den Quellcode von eegabrechnung (`api/internal/handler/import.go`,
`api/internal/importer/energiedaten.go`, `api/internal/handler/eeg.go`).

## Behobene Fehler
1. **Mitgliederabgleich fand nie eine Mitgliedsnummer.** eegabrechnung liefert `mitglieds_nr`;
   gesucht wurde nach `member_number`/`mitgliedsnummer`. Jetzt `mitglieds_nr` plus Fallback ueber
   `meter_points[].meter_id`, Mehrdeutigkeiten werden gemeldet. Die verbesserte Version aus
   `reconcile-fix.mjs` war nie in `lib.mjs` eingebaut.
2. **Konfliktstrategie wirkungslos.** Gesendet wurde ein Multipart-Feld; eegabrechnung erwartet
   `?mode=skip|overwrite` und ueberschreibt ohne Angabe. Jetzt `write.conflictMode` als Query-Parameter.
3. **Schreibender Upload wurde bei 5xx/429 automatisch wiederholt** -> moegliche Doppelverarbeitung.
   Upload jetzt ohne Wiederholung (laengeres Timeout); Lesezugriffe wiederholen auch bei Netzfehlern.
4. **Importjournal griff nie.** Der SHA-256 wurde ueber die XLSX gebildet, die bei jedem Lauf einen
   neuen Erstellungszeitstempel enthaelt. Jetzt Fingerabdruck ueber EEG-ID und Dateninhalt.
5. **Laufender Tag brach den Lauf ab.** Ende war `Date.now()`; unvollstaendige Werte loesten
   "Missing interval" ausserhalb des try-Blocks aus -> Absturz ohne `report.json`. Jetzt ganze Tage
   (Europe/Vienna), Ende heute 00:00, Fehler pro Paket im Report.
6. **Grenzintervall doppelt.** Bei inklusivem API-Ende landete das Intervall an der Paketgrenze in zwei
   Dateien. Jetzt Filter auf `[von, bis)`.
7. **Leere Zellen = 0.** Fehlendes `mapping.*.total` oder teilweise fehlende Kanalwerte erzeugten leere
   Zellen, die der Go-Parser als 0 liest. Jetzt Abbruch mit klarer Meldung.
8. **Irrefuehrende Ausgabe:** "no data imported" auch im Importmodus; Upload-Fehler als "preview failed".
9. **Mehrfachteilnahme:** Mitgliedsnummer eines Zaehlpunkts wurde vom letzten Teilnehmer ueberschrieben.

## Aufgeraeumt
- Doppelte Logik `mapping.mjs` (aeltere Version ohne Luecken-Pruefung) entfernt.
- Veraltete Patch-Skripte `apply_reconcile.py`, `patch_xlsx_preview.py` (wuerden am aktuellen
  `sync.mjs` scheitern) und alte Testausgaben entfernt; `reconcile-test.mjs` lag ausserhalb von `tests/`
  und lief nie mit.
- Redundante Statusdateien (STATUS.md, ABSCHLUSS.md) in README und PRODUCTION-READINESS zusammengefuehrt.
- 30 Tests (vorher 13), u. a. Sommerzeit-Wechseltage und echte Antwortform von `/members`.
