# LeitDim – Leitungsdimensionierung nach NIN 2025

Windows-Programm zur Dimensionierung von Leitungen nach **NIN 2025 (SN 411000:2025)**:
Strombelastbarkeit (Tab. 4–15, Faktoren Tab. 18/19/21/37/38, 5-%-Regel), Spannungsfall,
Überlast-, Kurzschluss- und Fehlerschutz, Rechenweg wie Lösungsblatt «Bestimmung Querschnitt»,
Kabelliste und PDF-Bericht.

**Download:** [neueste Version](https://github.com/2014patrick/leitdim-releases/releases/latest) im Repo
[`leitdim-releases`](https://github.com/2014patrick/leitdim-releases)

| Datei | Für |
|---|---|
| `LeitDim-x.y.z-arm64-Ordner.zip` | Windows auf ARM – schnellster Start |
| `LeitDim-x.y.z-x64-Ordner.zip` | Intel/AMD-PCs – schnellster Start |
| `LeitDim-x.y.z-portable-*.exe` | Einzeldatei (entpackt sich bei jedem Start) |

## Lizenz
Ohne Lizenzschlüssel läuft LeitDim als Testversion (max. 3 Stromkreise, PDF mit Wasserzeichen).
Lizenzschlüssel sind mit Ed25519 signiert und werden offline geprüft. Gesperrte Lizenzen stehen ab
Version 1.2.2 in `lizenzen/gesperrt.json` im Repo `leitdim-releases` (nur IDs); LeitDim bis 1.2.1 liest
noch [`lizenzen/gesperrt.json`](lizenzen/gesperrt.json) hier.

## Updates
LeitDim prüft beim Start und alle 6 Stunden die neueste Version in `leitdim-releases`, lädt sie im
Hintergrund (Grösse und SHA-256 geprüft) und spielt sie beim Schliessen ein – für Ordner- und
Portable-Version, ohne PowerShell: portabel tauscht ein Helfer-Prozess der App die EXE, bei der
Ordner-Version ersetzt die neue Version ihre eigenen Programmdateien (alte Version bleibt als versteckte
Sicherung, bei einem Fehler kommt sie zurück). Beim nächsten Start meldet LeitDim einmal das Ergebnis.

Bis Version 1.2.1 wurde ein Update zwar geladen, aber nie eingespielt (PowerShell-Start ohne Konsole).
Diese Versionen müssen 1.2.2 einmal von Hand installieren.

## Entwicklung
```
app/      LeitDim (Electron)
admin/    LeitDim Lizenzen – Lizenzverwaltung (Electron)
*/vendor/sphere-core/  gemeinsamer Update-Kern (Kopie, nicht von Hand ändern; Prüfung in der CI)
lizenzen/ öffentlicher Schlüssel und Sperrliste (bis 1.2.1)
release-notes/  Notizen je Version (stehen im Release oben)
release-repo/   Startseite (README) des Download-Repos leitdim-releases
.github/workflows/build.yml  Linux-Tests bei jedem Push; Build + Tests in Windows-VMs (x64, ARM64)
                             inkl. Update aus der App heraus; Release in leitdim-releases bei Tag v*
```
Neue Version: Tag `vX.Y.Z` setzen (oder in der Lizenzverwaltung unter «Versionen» veröffentlichen).
Windows-Build ohne Veröffentlichung: «Run workflow».

© 2026 Patrick Thommen. Hilfsmittel – massgebend sind NIN, Werkvorschriften und Herstellerangaben.
