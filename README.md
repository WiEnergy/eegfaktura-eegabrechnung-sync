# EEGFaktura -> eegabrechnung Sync (Testversion 0.1)

**GitHub-ready, aber noch nicht produktionsreif.** Kein Schreibimport standardmaessig.

## Installation aus GitHub

```bash
git clone <DEINE-REPO-URL> eegfaktura-sync
cd eegfaktura-sync
cp .env.example .env
cp config.example.json config.json
mkdir -p output
chmod 600 .env config.json
chmod 700 output
```

`.env` und `config.json` bearbeiten. Fuer die Verbindung mit der bestehenden eegabrechnung-API die `targetBase` konfigurieren. Bei getrennter Docker-Compose-Installation kann `http://host.docker.internal:8101` verwendet werden, **sofern** der Port 8101 am Docker-Host erreichbar ist. Wenn beide Container im gleichen Docker-Netz sind, ist `http://eegabrechnung-api:8080` moeglich; dazu das externe Netzwerk in `compose.yaml` eintragen.

```bash
docker compose build
docker compose run --rm eegfaktura-sync
cat output/report.json
```

**Noch keine produktiven Schreibimporte aktivieren.** Die vorhandene API muss anhand eines echten Previews verifiziert werden.

---

# EEGFaktura -> eegabrechnung, Integrationspaket 0.1 (Testversion)

## Stand
Lauffähiges Node.js/Docker-Gerüst für API-Lesen, Excel-Dateierzeugung und Aufruf der vorhandenen Import-Vorschau. **Kein freigegebener Produktivimport.** `allowWrites` ist standardmäßig `false`.

## Installation
1. Paket entpacken und Ordner `eeg-sync-package` neben die bestehende `docker-compose.yaml` legen.
2. `config.example.json` nach `config.json` und `.env.example` nach `.env` kopieren.
3. Zugangsdaten nur in `.env` eintragen. `chmod 600 .env config.json`; `mkdir -p output`; `chmod 700 output`.
4. In `config.json` die Tenant-ID und die korrespondierende eegabrechnung-EEG-ID setzen. Diese Zuordnung ist absichtlich explizit, damit keine Gemeinschaft falsch zugeordnet wird.
5. Das Beispiel `docker-compose.override.example.yaml` als separate Compose-Datei im Hauptverzeichnis speichern, und dort bei Bedarf die Pfade/Netzwerke anpassen. Dann `docker compose -f docker-compose.yaml -f docker-compose.sync.yaml build eegfaktura-sync` und `docker compose -f docker-compose.yaml -f docker-compose.sync.yaml run --rm eegfaktura-sync`.
6. `output/*-master.json`, `output/*.xlsx` und `output/report.json` prüfen.

## Sicherheitsgrenzen und offene Punkte
- Automatische Auflistung aller EEGFaktura-Tenants ist durch die bekannte API **nicht nachgewiesen**. Bis zur Klärung sind Tenant-IDs explizit zu konfigurieren. Diese IDs können aus der vorhandenen Optimierer-Konfiguration übernommen werden.
- `energyChannelIndex` ist standardmäßig `null`: Ohne verifiziertes Kanal-Mapping werden keine Messwerte übernommen. Erst anhand einer echten API-Antwort auf `0` oder einen anderen nachgewiesenen Kanal setzen.
- Der Import erwartet die genaue XLSX-Spaltenstruktur und Multipart-Feldnamen des laufenden Go-Backends. Die Dokumentation benennt die logischen Felder, nicht zwingend die exakt akzeptierten Headers. Das Paket setzt Beispiel-Header, die am Preview-Endpunkt zu prüfen sind.
- Die Qualitätsstufe darf nicht erfunden werden. `quality: null` erzeugt eine leere Qualitätszelle. Wenn das Ziel diese ablehnt, muss die echte Qualitätsstufe aus der Quelle gemappt werden.
- Die vorhandene Lösung synchronisiert **noch keine Mitglieder, Zählpunkte oder Teilnahmefaktoren** in das Ziel. Sie exportiert die vollständigen Stammdaten zur späteren sicheren Mapping-Implementierung.
- Keine Übernahme in finalisierte Abrechnungszeiträume, bevor der Konfliktmechanismus gegen den Go-Code verifiziert ist.
- Keine tägliche Scheduler-Aktivierung vor erfolgreichem Test.
- Produktive Writes erfordern `allowWrites: true`, `SYNC_WRITE_CONFIRM=YES` und verifizierte `importStrategyField` / `importStrategyValue`. Nicht ohne Prüfung aktivieren.
- Das Paket wurde statisch per `node --check` geprüft, aber mangels echter API-Zugangsdaten nicht Ende-zu-Ende getestet. Die npm-Abhängigkeit wird beim Docker-Build installiert.

## Nächster Schritt
Aus der echten EEGFaktura-Antwort und dem Import-Preview die korrekten Kanal-, Zeit-, Qualitäts-, Header- und Konfliktfelder bestimmen. Anschließend Stammdaten- und Mehrfachteilnahme-Mapping implementieren, dann erst Schreibbetrieb und täglichen Scheduler freigeben.
