# Produktionsfreigabe: BLOCKIERT

Dieses Repository ist ein getestetes Integrationsgeruest, kein produktionsreifer Abrechnungsimport.
Die Ziel-API hat in der realen Umgebung 59.136 Zeilen in der Vorschau erkannt. Das beweist nur die
syntaktische Importfaehigkeit.

## Inzwischen aus dem eegabrechnung-Quellcode geklaert
- **Import-Request:** Multipart-Feld `file`, Konfliktbehandlung `?mode=skip|overwrite`
  (Standard serverseitig: overwrite). Umgesetzt ueber `write.conflictMode`.
- **Zeitzone:** XLSX-Zeiten ohne Zone werden als UTC geparst; EDA-XML-Werte werden als UTC gespeichert.
  Der Sync schreibt UTC-Wandzeit und ist damit konsistent. Offen bleibt nur, ob EEGFaktura-Zeitstempel
  wie EDA den **Intervallbeginn** bezeichnen (Gegenprobe an einem Tag mit EDA-Daten).
- **Erzeuger:** eegabrechnung berechnet `Gemeinschaftsanteil = Gesamt - Restueberschuss`. Ohne
  Residual-Spalte wird der Gemeinschaftsanteil eines Erzeugers 0.
- **Qualitaet:** leere Qualitaet wird beim Import zu `L0`.
- **Mitglieder-API:** Mitgliedsnummer `mitglieds_nr`, Zaehlpunkte `meter_points[].meter_id`.

## Weiterhin nicht verifiziert
1. Welcher EEGFaktura-Kanal bei Erzeugern den Restueberschuss liefert.
2. Zuordnung der `qov`-Codes zu L0-L3.
3. Intervallbeginn vs. -ende der EEGFaktura-Zeitstempel (siehe oben).
4. Stammdaten-Schreiben (Mitglieder, Zaehlpunkte, Teilnahmefaktoren) ist nicht implementiert.
5. Schutz abgeschlossener Abrechnungslaeufe: eegabrechnung prueft das beim Energiedaten-Import nicht
   selbst; `skip` schuetzt vorhandene Werte, `overwrite` nicht.
6. Ein globaler EEGFaktura-Endpunkt zur Auflistung aller Gemeinschaften ist nicht bestaetigt.

Die Punkte 1-3 lassen sich mit `compare.mjs` (siehe README) aus einem EDA-Export klaeren.

## Freigabekriterien
- Golden-File-Vergleich je eines Verbrauchers und Erzeugers ueber einen vollen Abrechnungszeitraum
  mit dem EDA-Export (alle Kanaele, Qualitaet, Zeitstempel).
- Vorschau ohne `skipped_meters`, ohne ungeklaerte Qualitaet, ohne fehlende Residualwerte.
- Backup und Vorher/Nachher-Abgleich vor dem ersten Schreibimport.

## Gesperrter Importmodus
`mode: import` laeuft nur mit allen `write.verified*`-Flags, gueltigem `write.conflictMode` und
`SYNC_WRITE_CONFIRM=YES`. Jeder Upload wird mit einem inhaltlichen SHA-256 im Journal erfasst und nicht
automatisch wiederholt. Ein `pending`-Eintrag nach Abbruch erfordert manuelle Pruefung in eegabrechnung.
Flags nicht ohne Nachweis setzen.
