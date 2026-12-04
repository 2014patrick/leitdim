# LeitDim – Leitungsdimensionierung nach NIN 2025

Windows-Programm zur Dimensionierung von Leitungen nach **NIN 2025 (SN 411000:2025)**: Strombelastbarkeit,
Spannungsfall, Überlast-, Kurzschluss- und Fehlerschutz, Rechenweg wie Lösungsblatt «Bestimmung Querschnitt»,
Kabelliste und PDF-Bericht.

Dieses Repository enthält nur die veröffentlichten Versionen. LeitDim holt sich hier seine Updates und die Sperrliste.

## Herunterladen

Unter **[Releases](https://github.com/2014patrick/leitdim-releases/releases/latest)** (Windows 10/11):

| Datei | Für |
|---|---|
| `LeitDim-x.y.z-x64-Ordner.zip` | Normale Windows-PCs (Intel/AMD) – **schnellster Start**, einmal entpacken |
| `LeitDim-x.y.z-arm64-Ordner.zip` | Windows auf ARM (z. B. Snapdragon) – **schnellster Start**, einmal entpacken |
| `LeitDim-x.y.z-portable-x64.exe` / `-arm64.exe` | Einzelne Datei, startet ohne Entpacken (etwas langsamer) |
| `LeitDim-Lizenzen-x.y.z-portable-*.exe` | Lizenzverwaltung (nur für den Herausgeber) |

**Ordner-Version:** ZIP entpacken, den Ordner `LeitDim` an einen festen Ort legen (z. B. `Dokumente\LeitDim`) und
`LeitDim.exe` starten. Der Ordner muss beschreibbar sein, damit sich LeitDim selbst aktualisieren kann (also nicht
unter `C:\Programme`).

**Portable Version:** Die EXE irgendwo hinlegen und starten.

**SmartScreen:** Beim ersten Start kann Windows «Der Computer wurde durch Windows geschützt» anzeigen → «Weitere
Informationen» → «Trotzdem ausführen».

## Updates

LeitDim prüft beim Start und alle 6 Stunden, ob es hier eine neuere Version gibt, lädt sie im Hintergrund, prüft Grösse
und SHA-256 und spielt sie beim Schliessen ein. Lizenz, Einstellungen und Projekte bleiben erhalten. Beim nächsten Start
meldet LeitDim einmal, ob das Update geklappt hat.

> **Version 1.2.1 oder älter:** Dort klappt das automatische Einspielen unter Windows nicht – das Update wird geladen,
> aber nach dem Neustart ist wieder die alte Version da. Bitte die neueste Version einmal von Hand installieren
> (Ordner-Version: ZIP entpacken und den Inhalt über den bisherigen LeitDim-Ordner kopieren; portabel: die EXE
> ersetzen). Die Daten bleiben erhalten, danach kommen Updates wieder automatisch.

## Lizenz

Ohne Lizenzschlüssel läuft LeitDim als Testversion (max. 3 Stromkreise, PDF mit Wasserzeichen). Lizenzschlüssel sind
mit Ed25519 signiert und werden offline geprüft. Gesperrte Lizenzen stehen in
[`lizenzen/gesperrt.json`](lizenzen/gesperrt.json) (nur IDs).

© 2026 Patrick Thommen. Hilfsmittel – massgebend sind NIN, Werkvorschriften und Herstellerangaben.
