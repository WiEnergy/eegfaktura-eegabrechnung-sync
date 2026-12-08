# Teilnahmefaktoren mit richtigem „gültig ab“ in eegabrechnung

Bisher trägt der Sync einen geänderten Teilnahmefaktor **ab dem Sync-Tag** ein. Die EDA-Werte aus EEGFaktura
sind aber schon mit dem Faktor gewichtet – aus ihnen lässt sich pro Tag ablesen, welcher Faktor wirklich galt.
`faktorverlauf.mjs` macht genau das und richtet die Teilnahmen in eegabrechnung danach aus.

## Dateien

- `faktorverlauf.mjs` → ins Repo-Hauptverzeichnis (neben `sync.mjs`, braucht `gewichtung.mjs` und `lib.mjs`)
- `tests/faktorverlauf.test.mjs`, `tests/faktorverlauf-anwenden.test.mjs` → nach `tests/`

## Änderungen in `sync.mjs` (4 Stellen)

1. Import oben ergänzen:
   ```js
   import { tagesfaktorenSammeln, faktorverlaufAnwenden } from './faktorverlauf.mjs';
   ```
2. In `syncCommunity`, direkt **vor** der Zeile `for (const win of dayWindows(...))`:
   ```js
   const tfTage = new Map();
   ```
3. In derselben Schleife direkt **nach** dem Block `if (!rows.length) { ... continue; }` und **vor** der
   fullTotal-Umrechnung bzw. `const groups = splitByTimestamps(rows);`:
   ```js
   tagesfaktorenSammeln(rows, tfTage, meta);
   ```
4. Am Ende von `syncCommunity`, nach dem `if (Object.keys(beforeReg).length) {...}`-Block, vor dem abschließenden `console.log`:
   ```js
   try {
     await faktorverlaufAnwenden({ tfTage, eegPath, bearer, cfg, mode, report, entry, tenant: c.tenant, api, earliestReg, meta });
   } catch (e) {
     report.warnings.push(`${c.tenant}: Teilnahmefaktor-Verlauf: ${e.message}`);
   }
   ```

## `config.json`

```json
"masterdata": { ..., "factorHistory": "daily" }
```

- `"daily"` (laufend): korrigiert den Faktor für die Tage, die im aktuellen Sync-Fenster liegen
  (z. B. ein Wechsel am 1. des Monats, den der Sync erst am 6. bemerkt hat).
- `"full"`: korrigiert den gesamten Verlauf ab der Registrierung – nur für den einmaligen Korrekturlauf.
- fehlt der Eintrag oder `"off"`: wie bisher.

Geschrieben wird nur im Import-Modus mit `SYNC_WRITE_CONFIRM=YES` und `write.verifiedMasterdataPlan: true`
(hast du schon). Schutz: Passt der zuletzt aus den Daten bestimmte Faktor nicht zum aktuellen Faktor in
EEGFaktura, wird der Zählpunkt übersprungen und im Report unter `factorHistory.uebersprungen` gelistet.

## Einmaliger Korrekturlauf (alle Daten)

```bash
cd /srv/wienergy/eegfaktura-eegabrechnung-sync
node --test tests/                      # alle Tests grün?

# 1) Vorschau – schreibt nichts, zeigt die geplanten Änderungen
docker compose run --rm -e SYNC_MODE=preview -e SYNC_START_DATE=auto \
  -e SYNC_FACTOR_HISTORY=full eegfaktura-sync
```

Damit `SYNC_FACTOR_HISTORY` wirkt, bei den anderen `env`-Zeilen oben in `sync.mjs` ergänzen:
```js
if (env.SYNC_FACTOR_HISTORY) cfg.masterdata = { ...(cfg.masterdata || {}), factorHistory: env.SYNC_FACTOR_HISTORY };
```

Im `report.json` steht je Gemeinschaft `factorHistory.geaendert` (je Zählpunkt die Zeiträume und die geplanten DELETE/PUT/POST). Passt das:

```bash
# 2) Import – schreibt die Korrekturen
docker compose run --rm -e SYNC_MODE=import -e SYNC_WRITE_CONFIRM=YES -e SYNC_START_DATE=auto \
  -e SYNC_FACTOR_HISTORY=full eegfaktura-sync
```

Danach in `config.json` `"factorHistory": "daily"` setzen und den Container neu starten.
In wienergy-strominfo verschwinden die Teilnahmefaktor-Warnungen nach „Vorschau neu erstellen“.
