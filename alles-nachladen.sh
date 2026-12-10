#!/bin/sh
# Alle Messwerte aus EEGFaktura nach eegabrechnung übertragen (abweichende Werte überschreiben) bzw. prüfen.
# Je Gemeinschaft und Monat ein eigener Lauf (begrenzt den Speicher), Protokoll in output/nachladen-*.log.
#
# Aufruf:  sh alles-nachladen.sh                          -> nur Prüfung (schreibt nichts)
#          sh alles-nachladen.sh import                   -> überträgt und überschreibt
#          sh alles-nachladen.sh import RC107213 2026-07  -> ab dieser Gemeinschaft/diesem Monat weitermachen
set -u
cd "$(dirname "$0")"
MODUS="${1:-preview}"
AB_G="${2:-}"; AB_M="${3:-}"
GEMEINSCHAFTEN="CC101028 RC104940 RC104942 RC104945 RC106901 RC107203 RC107210 RC107211 RC107212 RC107213 RC107402 RC107432 RC107565"
ERSTER="2025-04"                                   # erster Monat mit Daten
LOG="output/nachladen-$(date +%Y%m%d-%H%M).log"
MARK="output/.nachladen.start"
FEHLER=""

# Nie parallel: ein zweiter Aufruf bricht ab, solange dieser läuft.
exec 9>output/.nachladen.lock
if ! flock -n 9; then echo "alles-nachladen.sh läuft bereits – bitte warten, bis er fertig ist."; exit 2; fi

monate() {   # alle Monate von ERSTER bis zum aktuellen
  m="$ERSTER"; bis="$(date +%Y-%m)"
  while [ "$m" \< "$bis" ] || [ "$m" = "$bis" ]; do echo "$m"; m="$(date -d "$m-01 +1 month" +%Y-%m)"; done
}
sync_laeuft() { docker ps --format '{{.Names}}' | grep -q 'eegfaktura-sync\|eegfaktura-scheduler'; }

lauf() {   # $1 Gemeinschaft, $2 von, $3 bis – bei "rate limit" (429) bis zu 10x warten und wiederholen
  versuch=1
  while :; do
    touch "$MARK"; sleep 1
    docker compose run --rm -e SYNC_MODE="$MODUS" -e SYNC_WRITE_CONFIRM=YES -e SYNC_CONFLICT_MODE=overwrite \
      -e SYNC_BATCH_DAYS="${BATCH_DAYS:-3}" -e SYNC_ONLY="$1" -e SYNC_START_DATE="$2" -e SYNC_END_DATE="$3" eegfaktura-sync >output/.lauf.out 2>&1
    rc=$?; cat output/.lauf.out >>"$LOG"
    if grep -q "rate limit" output/.lauf.out && [ $versuch -lt 10 ]; then
      echo "   (eegabrechnung: zu viele Anmeldungen – warte $((versuch * 60)) s)" | tee -a "$LOG"
      sleep $((versuch * 60)); versuch=$((versuch + 1)); continue
    fi
    return $rc
  done
}

gestartet=""; [ -z "$AB_G" ] && gestartet=1
for g in $GEMEINSCHAFTEN; do
  for m in $(monate); do
    if [ -z "$gestartet" ]; then
      if [ "$g" = "$AB_G" ] && { [ -z "$AB_M" ] || [ "$m" = "$AB_M" ]; }; then gestartet=1; else continue; fi
    fi
    von="$m-01"; bis="$(date -d "$von +1 month" +%F)"
    morgen="$(date -d tomorrow +%F)"; [ "$bis" \> "$morgen" ] && bis="$morgen"
    echo "=== $g $m ($MODUS) ===" | tee -a "$LOG"
    lauf "$g" "$von" "$bis"; rc=$?
    if [ $rc -eq 3 ]; then
      if sync_laeuft; then echo "   ! anderer Sync läuft (Scheduler?) – Abbruch. Weitermachen mit: sh alles-nachladen.sh $MODUS $g $m" | tee -a "$LOG"; exit 3; fi
      echo "   (verwaiste Sperre vom letzten Lauf entfernt)" | tee -a "$LOG"
      rm -f output/.sync.lock; lauf "$g" "$von" "$bis"; rc=$?
    fi
    if { [ $rc -ne 0 ] && [ $rc -ne 2 ]; } || [ ! output/report.json -nt "$MARK" ]; then
      echo "   ! FEHLER: Lauf abgebrochen (Exit $rc, z. B. Speicher – siehe 'dmesg -T | tail'); kein Ergebnis" | tee -a "$LOG"
      sync_laeuft || rm -f output/.sync.lock
      FEHLER="$FEHLER $g:$m"; continue
    fi
    python3 -c "
import json; r=json.load(open('output/report.json'))
b=[x for c in r['communities'] for x in c.get('batches',[])]
s=lambda k: sum((x.get('preview') or {}).get(k,0) for x in b)
imp=sum(1 for x in b if x.get('import') and not x['import'].get('skipped'))
print(f\"   neu {s('new_rows')}, gleich {s('identical_rows')}, abweichend {s('conflict_rows')}, importiert {imp} Dateien\")
for c in r['communities']:
    fh=c.get('factorHistory') or {}; md=c.get('masterdata') or {}
    print(f\"   Faktoren zu korrigieren {len(fh.get('geaendert',[]))}, Registrierung {md.get('fixRegistration',0)}, Abmeldung neu {md.get('deregister',0)}, Abmeldedatum {md.get('fixDeregistration',0)}, sonstige Abweichungen {md.get('diffs',0)}\")
for w in r['warnings']:
    if 'blocked' in w or 'konnten nicht' in w or 'rror' in w: print('   !', w[:300])
" | tee -a "$LOG"
  done
done
if [ -n "$FEHLER" ]; then
  echo "Fertig MIT FEHLERN bei:$FEHLER – je Eintrag wiederholen: sh alles-nachladen.sh $MODUS <Gemeinschaft> <Monat> (läuft ab dort weiter)" | tee -a "$LOG"
else
  echo "Fertig ohne Fehler. Protokoll: $LOG" | tee -a "$LOG"
fi
