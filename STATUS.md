# Stand und Produktionsfreigabe

Der Quellcode ist als GitHub-/Docker-Projekt zusammengestellt und umfasst EEGFaktura-Lesezugriff, Stammdaten-Reconciliation, Energiedaten-Mapping, XLSX-Generierung, Preview, optionalen schreibenden Upload, Importjournal und Validierungs-Gates.

**Keine Produktionsfreigabe:** Der Schreibpfad ist nicht gegen den tatsaechlichen Go-Importhandler Ende-zu-Ende getestet. Die genauen Multipart-Strategiefelder sind nicht belegt. Erzeugungs-Restueberschuss, QOV-Qualitaetsmapping und Zeitzonen-/DST-Semantik sind nicht abschliessend verifiziert. Der Stammdatenabgleich ist lesend, kein automatisches Upsert.

Standard: `mode: preview`. `mode: import` wird nur nach expliziten Verifikationsflags, bestaetigter Strategie, vollstaendigen Qualitaets-/Erzeugungsdaten und `SYNC_WRITE_CONFIRM=YES` akzeptiert. Diese Flags niemals blind aktivieren. Bei unsicherem Upload-Ergebnis wird ein pending Journal-Eintrag angelegt, der manuell zu pruefen ist.

Nicht produktiv freigegebene Funktionen werden nicht als erledigt behauptet.
