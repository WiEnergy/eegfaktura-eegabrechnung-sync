#!/bin/sh
# Alle Messwerte aus EEGFaktura nach eegabrechnung übertragen und abweichende Werte überschreiben.
# Je Gemeinschaft und Quartal ein eigener Lauf (begrenzt den Speicher), Protokoll in output/nachladen-*.log.
#
# Aufruf:  sh alles-nachladen.sh              -> nur Vorschau = Prüfung, ob alles übertragen ist (schreibt nichts)
#          sh alles-nachladen.sh import       -> überträgt und überschreibt
set -u
cd "$(dirname "$0")"
MODUS="${1:-preview}"
GEMEINSCHAFTEN="CC101028 RC104940 RC104942 RC104945 RC106901 RC107203 RC107210 RC107211 RC107212 RC107213 RC107402 RC107432 RC107565"
# Quartale ab dem ersten Datum (Mai 2025) bis morgen
ABSCHNITTE="2025-04-01:2025-07-01 2025-07-01:2025-10-01 2025-10-01:2026-01-01 2026-01-01:2026-04-01 2026-04-01:2026-07-01 2026-07-01:2026-10-01 2026-10-01:$(date -d tomorrow +%F)"
LOG="output/nachladen-$(date +%Y%m%d-%H%M).log"

# Nie parallel: ein zweiter Aufruf bricht ab, solange dieser läuft (die Sperre des Syncs selbst bleibt unangetastet).
exec 9>output/.nachladen.lock
if ! flock -n 9; then echo "alles-nachladen.sh läuft bereits – bitte warten, bis er fertig ist."; exit 2; fi
for g in $GEMEINSCHAFTEN; do
  for a in $ABSCHNITTE; do
    von="${a%%:*}"; bis="${a##*:}"
    echo "=== $g $von .. $bis ($MODUS) ===" | tee -a "$LOG"
    docker compose run --rm -e SYNC_MODE="$MODUS" -e SYNC_WRITE_CONFIRM=YES -e SYNC_CONFLICT_MODE=overwrite \
      -e SYNC_ONLY="$g" -e SYNC_START_DATE="$von" -e SYNC_END_DATE="$bis" eegfaktura-sync >>"$LOG" 2>&1
    rc=$?
    if [ $rc -eq 3 ]; then echo "   ! übersprungen: ein anderer Sync läuft gerade (Scheduler gestoppt?)" | tee -a "$LOG"; exit 3; fi
    python3 -c "
import json; r=json.load(open('output/report.json'))
b=[x for c in r['communities'] for x in c.get('batches',[])]
s=lambda k: sum((x.get('preview') or {}).get(k,0) for x in b)
imp=sum(1 for x in b if x.get('import') and not x['import'].get('skipped'))
print(f\"   Status {r['status']}: neu {s('new_rows')}, gleich {s('identical_rows')}, abweichend {s('conflict_rows')}, Dateien importiert {imp}\")
for c in r['communities']:
    fh=c.get('factorHistory') or {}; md=c.get('masterdata') or {}
    print(f\"   Faktoren zu korrigieren {len(fh.get('geaendert',[]))}, Registrierung {md.get('fixRegistration',0)}, Abmeldung neu {md.get('deregister',0)}, Abmeldedatum {md.get('fixDeregistration',0)}, sonstige Abweichungen {md.get('diffs',0)}\")
for w in r['warnings']:
    if 'blocked' in w or 'Fehler' in w or 'error' in w.lower(): print('   !', w[:300])
" | tee -a "$LOG"
    [ $rc -eq 1 ] && { echo "Abbruch (Exit 1), siehe $LOG" | tee -a "$LOG"; exit 1; }
  done
done
echo "Fertig. Protokoll: $LOG"
