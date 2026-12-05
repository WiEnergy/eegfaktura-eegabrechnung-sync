**WICHTIG: NICHT PRODUKTIONSFREIGEGEBEN. Siehe PRODUCTION-READINESS.md.**

# EEGFaktura -> eegabrechnung Sync v1.3.0-rc1

**GitHub-ready Preview und Stammdaten-Abgleich. Noch kein freigegebener produktiver Schreibimport.**

## Enthalten
- Basic Auth / X-Tenant EEGFaktura und Bearer Login eegabrechnung.
- Mehrere explizit konfigurierte Gemeinschaften.
- Stammdaten-Export und lesender Abgleich mit `/api/v1/eegs/{eegId}/members`.
- Messdatenabruf in 50-Zaehlpunkt-Paketen, Zeitfenster bis 31 Tage.
- EDA-kompatibles XLSX und `/import/energiedaten/preview`.
- Mapping Verbrauch: `value[0]` Gesamt, `value[1]` Gemeinschaftsanteil, `value[2]` Eigendeckung aus der bereitgestellten EEGFaktura-Reportstruktur.
- Keine erfundenen Erzeugungs-Restwerte oder Qualitaetsstufen.
- `mode: preview` als verpflichtender Schreibschutz.

## GitHub / Server
Dateien im Repository-Root hochladen. Niemals `.env`, `config.json`, `output/` oder die personenbezogenen Quell-XLSX committen.

```bash
cd /srv/eegfaktura-eegabrechnung-sync
cp .env .env.backup
cp config.json config.json.backup
# GitHub aktualisieren, dann:
git pull
# Falls neue Konfigurationsfelder fehlen, aus config.example.json uebernehmen.
mkdir -p output
chown 1000:1000 output
chmod 700 output
chmod 600 .env config.json
docker compose build --no-cache eegfaktura-sync
docker compose run --rm eegfaktura-sync
cat output/report.json
```

Das Docker-Netz `app_default` und API-Host `app-eegabrechnung-api-1:8080` entsprechen der zuletzt bestaetigten Installation.

## Offene fachliche Punkte vor produktivem Import
1. Erzeugungszaehlpunkt-API-Kanaele mit Erzeugungs-Spalten des Reports vergleichen; insbesondere Restueberschuss.
2. QOV-Codes gegen L0-L3 verifizieren. Leere Qualitaet kann in eegabrechnung als L0 interpretiert werden.
3. Zeitzonen/DST: der Go-Parser verwendet `time.Parse` ohne Zeitzone.
4. Ziel-API-Payloads fuer Mitglieder, Zaehlpunkte und Teilnahmehistorie exakt mit Go-Handlern abgleichen. Aktueller Stammdatenabgleich ist **nur lesend**.
5. Produktiven Upload inkl. Konfliktstrategie und Schutz abgeschlossener Abrechnungslaeufe pruefen.
6. Globaler EEGFaktura-Tenant-Listing-Endpunkt nicht bestaetigt; alle gewuenschten Gemeinschaften muessen konfiguriert werden.

**Keine Behauptung eines Ende-zu-Ende-Produktivtests:** Die bereitgestellten Excel-Dateien wurden zur Formatanalyse genutzt; echte API-Zugangsdaten stehen hier nicht zur Verfuegung.
