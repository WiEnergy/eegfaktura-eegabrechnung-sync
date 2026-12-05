# EEGFaktura -> eegabrechnung, v1.0.0-rc1

**Status: vollstaendiger Test-/Preview-Code, NICHT produktiver Schreibimport.**

Die bereits bestaetigte Preview-API von eegabrechnung wird mit einem EDA-kompatiblen XLSX-Format angesprochen. Der Quellcode bewahrt alle drei EEGFaktura-Kanaele und qov fuer ein konfigurierbares Mapping. Ohne fachlich bestaetigte Kanal- und Qualitaetszuordnung werden unbekannte Felder bewusst NICHT erfunden.

## Installation / GitHub

Dieses Verzeichnis in ein privates GitHub-Repository hochladen (Dateien im Repository-Root). `.env`, `config.json` und `output/` niemals committen.

```bash
cd /srv/eegfaktura-eegabrechnung-sync
# Vorhandene .env und config.json sichern und erhalten.
cp .env .env.backup
cp config.json config.json.backup
# Aktualisierten Projektcode aus GitHub beziehen:
git pull
# Neue Felder aus config.example.json in die vorhandene config.json uebernehmen:
# mode: "preview" und mapping: {...} wie in der Vorlage
mkdir -p output
chown 1000:1000 output
chmod 700 output
chmod 600 .env config.json
docker compose build eegfaktura-sync
docker compose run --rm eegfaktura-sync
cat output/report.json
```

Das Docker-Netz `app_default` und der API-Hostname `app-eegabrechnung-api-1:8080` entsprechen der vom Nutzer gezeigten Installation. Wenn der Service umbenannt wird, `targetBase` anpassen.

## Was funktioniert
- Basic Auth + X-Tenant EEGFaktura, Ziel-Login und EEG-ID-Abgleich.
- Stammdaten werden vollständig als JSON gesichert (59 Teilnehmer / 90 Zählpunkte im letzten Test), aber noch nicht automatisch in das Ziel geschrieben.
- Abfrage der Viertelstundenwerte je Tenant, bis zu 50 Zählpunkte je Anfrage, Zeitfenster maximal 31 Tage.
- Originalkanäle `value` und `qov` werden normalisiert, anschließend nach konfigurierbarem Mapping in EDA-XLSX-Spalten transformiert.
- Vorhandene Ziel-Preview-API wird aufgerufen, Ergebnisse in `output/report.json` dokumentiert.
- Expliziter Schreibschutz: `mode` muss `preview` sein. Kein produktiver Import-Endpunkt wird aufgerufen.

## Vor produktivem Import offen
1. Fachliche Bestätigung: `value[1]`, `value[2]` bei Verbrauchern und Residualwert bei Erzeugern. Nicht allein aus einer Datenprobe ableiten.
2. `qov`-Codes fachlich gegen L0-L3 abgleichen. Leere Qualitaet kann beim Ziel zu L0 werden; das ist fuer Abrechnung NICHT akzeptiert.
3. Go `parseDateTime` verwendet `time.Parse` ohne Zeitzone: UTC-/Lokalzeit und DST mit Netzbetreiberwerten abgleichen.
4. Mitglieder/Zaehlpunkte/Teilnahmefaktoren: konkrete Ziel-API-Requestschemas, Identitaetsabgleich und Status-/Historienlogik pruefen und implementieren.
5. Produktiven Upload inkl. Overwrite/Skip-Strategie und Schutz abgeschlossener Abrechnungslaeufe gegen den aktuellen Go-Handler verifizieren.
6. Globale EEGFaktura-Tenant-Discovery ist nicht bestaetigt. `communities` enthaelt daher explizite Zuordnungen.

Der bisherige Nutzer-Test mit 59.136 Preview-Zeilen bestaetigt nur die grundsaetzliche XLSX-Layoutkompatibilitaet, nicht die fachliche Vollstaendigkeit.
