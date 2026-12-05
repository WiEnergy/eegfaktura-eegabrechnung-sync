# Produktionsfreigabe: BLOCKIERT

Dieses Repository ist ein getestetes Integrationsgeruest, kein produktionsreifer Abrechnungsimport. Die Ziel-API hat in der realen Nutzerumgebung 59.136 Zeilen in der Preview erkannt. Das beweist nur syntaktische Importfaehigkeit.

## Nicht verifizierte, abrechnungsrelevante Schnittstellen

1. Erzeuger: In der gelieferten JSON-Probe gibt es keinen bestaetigten Erzeuger-Zaehlpunkt. `residual` ist nicht belegt. Der Go-Importer berechnet Community-Erzeugung aus Total minus Residual. Ohne diesen Kanal wuerden falsche Werte entstehen.
2. Qualitaet: `qov=[1,1,1]` darf nicht ohne Dokumentation auf L0-L3 gemappt werden. Leere Qualitaet wird im Go-Import moeglicherweise zu L0.
3. Zeit: EEGFaktura liefert Unix-Millisekunden (UTC); Go `time.Parse` behandelt String ohne Zeitzone. DST-Grenzen und Intervall-Ende/-Beginn muessen fachlich abgeglichen werden.
4. Stammdaten: Die konkreten Request-Bodies der `members`, `meterpoints` und `eeg_meter_participations`-Handler, Status-/Datumssemantik und Mehrfachteilnahmen muessen gegen die laufende Go-Version getestet werden.
5. Import-Schreiben: Der genaue Multipart-Request inkl. Konfliktstrategie und Schutz bereits finalisierter Abrechnungslaeufe ist noch nicht aus dem Go-Handler bestaetigt.
6. Tenant Discovery: Ein globaler Endpunkt zur Auflistung aller EEGFaktura-Gemeinschaften ist nicht bestaetigt.

## Freigabekriterien

- Golden-File-Vergleich von mindestens einem Verbraucher und einem Erzeuger ueber einen vollstaendigen Abrechnungszeitraum mit EDA-Export, alle drei Kanaele und Qualitaetswerte.
- Eindeutige Zeitzonen-/DST-Konvention mit Tests am Sommer-/Winterzeitwechsel.
- Idempotenter Stammdatenimport mit Mehrfachteilnahmen, Historisierung und Status-Mapping.
- Vollstaendige Preview ohne `skipped_meters`, ohne ungeklaerte Qualitaeten, ohne fehlende Residualwerte.
- Vorher/Nachher-Abgleich und Backup; keine Mutation finalisierter Abrechnungen.
- Getestete Overwrite-/Skip-/Retry-Semantik, 429/5xx und Abbruch/Resume.

Bis dahin bleibt der Code absichtlich read-only auf der Zielseite. Bitte nicht `mode=import` freischalten oder die Sperre aus dem Code entfernen.

## Optionaler, strikt gesperrter Importmodus in v1.4
Ein echter Upload-Aufruf ist implementiert, wird aber **nur** nach allen expliziten Verifikationsfreigaben in `config.json` und `SYNC_WRITE_CONFIRM=YES` ausgefuehrt. Das ist keine Empfehlung, die Flags blind auf true zu setzen. Die Multipart-Strategie ist noch nicht anhand des laufenden Go-Handlers nachgewiesen. Jeder Import wird mit SHA-256 im Journal erfasst; ein `pending`-Eintrag nach Netzwerkabbruch erfordert manuelle Pruefung, um Doppelbuchungen zu verhindern. Konflikte und uebersprungene Zaehlpunkte blockieren den Import.
