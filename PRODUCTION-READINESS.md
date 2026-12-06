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

## Befunde aus den EEGFaktura-Reports RC104940 Oktober/November 2026
- Zeiten im Report sind Wiener Ortszeit: Der Schwerpunkt der PV-Erzeugung springt am 25.10. um rund
  1 h (13:10 -> 12:18), der Oktober hat nur 2976 Zeilen, und 25.10. 02:00-02:45 ist doppelt so hoch
  (beide Stunden summiert).
- Bei Erzeugern ist "Gesamt/Ueberschusserzeugung, Gemeinschaftsueberschuss" der Netzueberschuss
  (Restueberschuss): Erzeugung - Ueberschuss - Eigendeckung = 0,000 kWh in beiden Monaten.
  eegabrechnung wertet diese Spalte genauso aus.
- Im Report gibt es keine Qualitaet je Intervall, nur Zaehlungen je Zaehlpunkt im Summary (L0/L2/L3).
- `compare.mjs` auf dem Server (06.12.2026, Oktober-Report, 86 Zaehlpunkte): alle Kanaele 100 %
  uebereinstimmend. Verbrauch value[0]/[1]/[2] = Gesamt/Anteil/Eigendeckung, Erzeugung value[0] = Gesamt,
  **value[1] = Restueberschuss**. Zeitstempel = Intervallbeginn, Wiener Zeit im Report -> Sync (UTC) korrekt.
  qov-Zuordnung aus Oktober-, November- und Dezember-Report (06.12.2026) abgeleitet:
  - **qov 0 = keine Daten** (vor Datenbeginn): Zaehlpunkte mit Datenbeginn 12./15./22.10. haben genau
    1056/1344/2016 Intervalle mit qov 0, alle Werte dort 0. -> `"skip"`, nicht als L0 importieren
    (eegabrechnung rechnet L0 ab).
  - **qov 2 = L2, qov 3 = L3**: Das Summary zaehlt je Zaehlpunkt die Intervalle, in denen *irgendein*
    Zaehlpunkt der Gemeinschaft diese Qualitaet hat. Oktober: qov 2 bei drei Zaehlpunkten 16+384+96 = 496
    = Summary L2 496; November: qov 2 = 2+2 = L2 4, qov 3 = 576 = L3 576; Dezember: L3 480 = alle Intervalle.
  - **qov 1 = L1** (Normalfall, im Summary nicht aufgefuehrt).
  - L3 (fehlerhaft/vorlaeufig, z. B. die letzten Tage) wird standardmaessig uebersprungen und mit spaeteren
    Laeufen nachgeholt, sobald endgueltige Werte vorliegen. Ein Import als L3 wuerde spaetere Korrekturen
    als Konflikt blockieren.

## Weiterhin nicht verifiziert
1. ~~Restueberschuss-Kanal~~ geklaert: value[1].
2. ~~qov-Zuordnung~~ geklaert, siehe oben.
3. ~~Intervallbeginn~~ geklaert: Intervallbeginn.
4. Stammdaten: Anlegen fehlender Mitglieder/Zaehlpunkte umgesetzt (2.6.0). Aenderungen an bestehenden
   Datensaetzen und Teilnahmefaktoren werden nur gemeldet.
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
