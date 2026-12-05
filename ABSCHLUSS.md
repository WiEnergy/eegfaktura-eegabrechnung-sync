# EEGFaktura -> eegabrechnung: konsolidierter Abschlussstand

Dieses GitHub-fertige Repository enthaelt den einen konsolidierten Node.js/Docker-Integrationsdienst mit API-Lesezugriff, Stammdaten-Reconciliation, EDA-XLSX-Generator, Preview, abgesichertem optionalem Schreibpfad und SHA-256-Importjournal. Keine weiteren Patch-Dateien notwendig.

## Verifizierte Ergebnisse aus der Nutzerinstallation
- EEGFaktura RC104940: 59 Teilnehmer, 90 Zaehlpunkte, 59.136 Viertelstundenwerte.
- eegabrechnung akzeptierte die EDA-XLSX-Import-Vorschau: 59.136 neue Zeilen, 0 Konflikte, 0 uebersprungene Zaehlpunkte.
- Das beweist die technische Formatkompatibilitaet, nicht die fachliche Abrechnungsfreigabe.

## Nicht belegte Produktionsannahmen
- Erzeugungs-Restueberschuss-Kanal ist nicht anhand einer Erzeuger-API-Antwort bestaetigt.
- QOV-Codes sind nicht verbindlich L0-L3 zugeordnet.
- Zeitstempel und DST sind nicht gegen den Go-Importer und EDA-Report an Grenztagen geprueft.
- Mitglieder/Zaehlpunkte werden lesend abgeglichen, nicht produktiv angelegt/aktualisiert.
- Exakte Multipart-Strategie und Sperre finalisierter Abrechnungen sind nicht Ende-zu-Ende getestet.

## Sichere Bedienung
1. Dateien ins private GitHub-Repository legen, aber `.env`, `config.json` und `output/` niemals committen.
2. Bestehende Konfiguration behalten, `mode: preview` einstellen.
3. `docker compose build --no-cache eegfaktura-sync`.
4. `docker compose run --rm eegfaktura-sync`.
5. `output/report.json` pruefen.

`mode: import` ist nur fuer einen spaeter verifizierten Produktionsbetrieb vorbereitet und verlangt explizite Freigabeflags und `SYNC_WRITE_CONFIRM=YES`. Diese Flags NICHT ohne Nachweis setzen.

## Tests
`node --check sync.mjs` und `node --test tests/*.test.mjs`.

Ein echter Schreibtest wurde nicht durchgefuehrt; eine produktive Abrechnungssynchronisation ist deshalb NICHT bestaetigt.
