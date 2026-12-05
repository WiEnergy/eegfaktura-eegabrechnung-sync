EEGFaktura -> eegabrechnung XLSX-PREVIEW-PATCH

Dieser Patch korrigiert NUR das Layout der XLSX-Datei fuer den Go-Parser.
Er ist KEIN produktiver Import. Schreibzugriffe werden im gepatchten Skript deaktiviert.

Auf dem Docker-Server:
1. patch_xlsx_preview.py in das Repositoryverzeichnis kopieren.
2. cd /srv/eegfaktura-eegabrechnung-sync
3. python3 patch_xlsx_preview.py sync.mjs
4. node --check sync.mjs  (falls Node auf Host vorhanden; sonst direkt Docker-Build)
5. docker compose build eegfaktura-sync
6. docker compose run --rm eegfaktura-sync
7. cat output/report.json

Voraussetzungen:
- config.json: energyChannelIndex = 0, allowWrites = false.
- masterdata.meters[].direction muss GENERATION oder CONSUMPTION enthalten.
- Der Importer erkennt meterCode, meteringPoint, direction und YYYY-MM-DD HH:mm:ss.

ACHTUNG:
- Nur value[0] (Gesamtenergie) wird uebertragen. Gemeinschaftsanteil,
  Eigendeckung, Restueberschuss und qov werden NOCH NICHT abgebildet.
- Go parseDateTime verwendet time.Parse ohne Zeitzone: UTC-/Lokalzeit-Semantik
  muss vor Produktivbetrieb geklaert werden.
- Ein erfolgreicher Preview ist KEINE Freigabe fuer Abrechnung.
- Der Patch erstellt eine Sicherung sync.mjs.before-preview-patch.
