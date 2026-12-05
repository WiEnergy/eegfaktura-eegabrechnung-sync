# EEGFaktura -> eegabrechnung, v1.1

GitHub-fertiges Docker-Projekt mit Stammdatenexport, Energieabruf, EDA-XLSX-Konvertierung und vorhandener eegabrechnung-Importvorschau.

## Status
**Preview-only. Keine produktiven Schreibimporte.** Der vorhandene API-Import wurde beim Nutzer mit 59.136 Zeilen erfolgreich in der Vorschau geprüft. Diese Version nutzt die aus dem EEGFaktura-Energie-Report ermittelten Verbrauchskanäle `value[0] = Gesamtverbrauch`, `value[1] = Anteil gemeinschaftliche Erzeugung`, `value[2] = Eigendeckung`. Für Erzeuger ist `value[0]` als Gesamterzeugung vorgesehen; die Zuordnung des Restüberschusses ist noch nicht mit einer Generation-API-Probe verifiziert. QOV->L0-L3, Zeitzone/DST und Stammdaten-Write-Schema sind ebenfalls nicht bestätigt. Es wäre fahrlässig, hier automatische Buchungen freizugeben.

## Auf GitHub
Alle Dateien dieses Ordners in das Root eines **privaten** Repositories legen. `.env`, `config.json`, `output/` nicht committen. Die beiden vom Nutzer gelieferten Excel-Dateien enthalten personenbezogene Daten und dürfen **nicht** in das Repository.

## Server
```bash
cd /srv/eegfaktura-eegabrechnung-sync
cp .env .env.backup
cp config.json config.json.backup
# Nach Upload ins Repository: git pull
# In config.json: mode=preview und mapping aus config.example.json uebernehmen.
mkdir -p output
chown 1000:1000 output
chmod 700 output
chmod 600 .env config.json
docker compose build --no-cache eegfaktura-sync
docker compose run --rm eegfaktura-sync
cat output/report.json
```

Das Docker-Netz `app_default` und Ziel `app-eegabrechnung-api-1:8080` entsprechen der bekannten Installation.

## Datenmodell
- EEGFaktura `/api/master/masterdata`: Mitglieder und Zaehlpunkte, inkl. Richtung, Status, Faktor. Unveraendert in `output/<tenant>-master.json` gesichert.
- EEGFaktura `/energystore/query/rawdata`: drei Verbrauchskanaele pro 15-Minutenwert; bei Erzeugern Residualzuordnung noch offen.
- XLSX `Energiedaten`: `MeteringpointID`, `Metercode`, `direction`, anschliessend Zeitstempel; Spalten je Zaehlpunkt.
- Keine Annahme einer Qualitaetsstufe: unbekannte QOV-Codes werden nicht als L0-L3 ausgegeben.
- Alle Gemeinschaften koennen konfiguriert werden; ein globaler EEGFaktura-Tenant-Listing-Endpunkt ist bisher nicht nachgewiesen.

## Produktivfreigabe: fehlende Nachweise
1. Erzeugungszaehlpunkt mit `value` und EDA-Report vergleichen, Residualwert verifizieren.
2. QOV-Codes mit EDA-Qualitaetsstufen und Go-Importer abgleichen.
3. Zeitstempel/DST gegen EDA-Report vergleichen (Go `time.Parse` ohne Zeitzone).
4. Ziel-API-Payloads fuer Mitglieder, Zaehlpunkte und Teilnahmehistorie verifizieren, dann idempotenten Stammdatenimport implementieren.
5. Import-Handler fuer Konfliktstrategie und Sperre finalisierter Abrechnungen pruefen, dann Write-Modus mit expliziter Freigabe implementieren.
