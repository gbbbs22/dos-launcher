# DOS-Launcher

Ein modernes Frontend für **DOSBox Staging, DOSBox-X und DOSBox** – inspiriert von DBGL.
Verwalte deine DOS-Spiele in einer Cover-Galerie, stelle jedes Spiel einzeln ein und starte es mit einem Klick.

![Version](https://img.shields.io/badge/version-1.1.1-f5b83d) ![Windows](https://img.shields.io/badge/Windows-10%2F11-blue)

## Funktionen

- **Cover-Galerie** mit Suche, Filtern (Favoriten, zuletzt gespielt, nie gespielt, Genre) und Sortierung
- **Mehrere DOSBox-Versionen** nebeneinander – Standard-Version plus Auswahl pro Spiel; die `.conf` wird passend zur Variante geschrieben
- **Tabellenansicht** mit sortierbaren Spalten als Alternative zur Cover-Galerie
- **Einstellungen pro Spiel** in Reitern wie bei DBGL: Hardware, Anzeige (Ausgabe, Scaler/Shader, Auflösung),
  Sound (Sound Blaster IRQ/DMA, OPL, Gravis, MIDI), Eingabe (Maus, Tastaturlayout, Joystick),
  Laufwerke (beliebig viele Ordner, CD- und Disketten-Images), Netzwerk (IPX, serielle Ports), Autoexec,
  Startparameter, loadfix und freie `.conf`-Zeilen – jeweils passend zur gewählten DOSBox-Variante
- **Starten** als Spiel, Setup oder DOS-Eingabe; laufende Spiele beenden
- **Spielzeit**, Anzahl der Starts, zuletzt gespielt
- **Cover von MobyGames** per Klick und Hineinziehen, eigene Bilder per Drag & Drop
- **Automatische Suche** (optional) über IGDB oder die MobyGames-API
- **Vorlagen** wie in DBGL – zehn eingebaute Epochen vom IBM PC/XT bis zum Pentium plus eigene Vorlagen
- **Ein-Klick-Konfiguration**: passende, zeitgemäße Hardware anhand des Erscheinungsjahres – für ein Spiel oder die ganze Sammlung
- **Mehrfachbearbeitung**: mehrere Spiele auswählen (auch Strg+Klick) und gemeinsam ändern, als Favorit markieren oder entfernen
- **Spielstand-Zeitmaschine**: sichert nach jedem Spielen automatisch alle geänderten Dateien (Spielstände);
  jeder frühere Stand lässt sich mit einem Klick wiederherstellen – auf Wunsch in einem Cloud-Ordner
- **Spiele-Doktor**: wertet die letzte DOSBox-Sitzung aus und bietet für typische Probleme (zu schnell, kein Ton,
  „Packed file is corrupt“, Speicherfehler, Grafikfehler …) Lösungen mit einem Klick an
- **Screenshots & Scans** pro Spiel mit Galerie (DOSBox: Strg+F5), Bild als Cover übernehmen
- **Eigene Felder** und gespeicherte **Filter-Reiter**
- **Couch-Modus**: Vollbild-Oberfläche für den Fernseher, bedienbar mit Gamepad oder Tastatur (🎮 oder F10)
- **Mehrspieler**: Netzwerkspiele (IPX) im Heimnetz oder über das Internet – hosten oder beitreten mit einem Klick
- **Community-Konfigurationen**: erprobte Einstellungen anderer Spieler finden und übernehmen oder eigene teilen
  (über die GitHub-Issues dieses Projekts – nur Technik, keine Pfade oder Befehle)
- **Gamepacks**: Spiel mit Einstellungen, Images, Cover und Bildern als ZIP exportieren und auf jedem PC importieren
- **Spiel-Overlay**: Während des Spielens mit Select+Start (Gamepad) oder Strg+Alt+Leertaste öffnen – Bildschirmtastatur (DE/US), Schnelltasten (Esc, F1–F12, J/N …), Handbuch-Seiten, Jetzt sichern, Spiel beenden, Notizen
- **Ordner scannen**: legt alle Spiele eines Ordners automatisch an
- **Import aus DBGL**: übernimmt die komplette Sammlung aus dem DOSBox Game Launcher – Profile mit allen
  Einstellungen und Laufwerken, Infos, Links, eigene Felder, Statistik, DOSBox-Versionen und Cover

## Installation (Windows)

1. Unter **Releases** die Datei `DOS-Launcher_x.y.z_x64-setup.exe` herunterladen und ausführen.
2. Windows zeigt eventuell „Der Computer wurde durch Windows geschützt“ – das liegt daran, dass das
   Programm (noch) nicht digital signiert ist. Auf **Weitere Informationen → Trotzdem ausführen** klicken.
3. DOSBox installieren, falls noch nicht vorhanden – z. B. [DOSBox Staging](https://www.dosbox-staging.org/).

Der Launcher sucht beim ersten Start automatisch nach installierten DOSBox-Versionen.

### Portable Nutzung

Liegt neben `dos-launcher.exe` eine leere Datei **`portable.txt`**, speichert der Launcher alle Daten
im Unterordner `data` neben dem Programm – praktisch für USB-Sticks.
Sonst liegen die Daten unter `%APPDATA%\dev.doslauncher.app` (in den Einstellungen mit „Öffnen“ erreichbar).

## Cover von MobyGames

1. Spiel öffnen → **🔍 Cover & Infos** → **MobyGames öffnen ↗**
2. Im Browser das Spiel und unter *Covers* das gewünschte Bild öffnen (groß anzeigen lassen)
3. Bild ins Launcher-Fenster ziehen – oder direkt auf das Cover in der Spielansicht.

## Entwicklung

Aufbau:

```
src/              Oberfläche (HTML, CSS, JavaScript – kein Build-Schritt nötig)
src-tauri/        Programm-Kern in Rust (Tauri 2)
  src/lib.rs      Befehle, die die Oberfläche aufruft
  src/dosbox.rs   DOSBox finden, starten, beenden, Spielzeit
  src/conf.rs     .conf-Erzeugung je DOSBox-Variante
  src/scan.rs     Ordner scannen
  src/scrape.rs   IGDB / MobyGames-API, Bild-Download
  src/model.rs    Datenmodell und Prüfungen
  src/store.rs    Speichern als JSON
.github/workflows Automatischer Windows-Build
```

Lokal bauen – benötigt [Rust](https://rustup.rs/), [Node.js](https://nodejs.org/) und unter Windows die
„Desktop development with C++“-Build-Tools von Visual Studio:

```
npm install
npm run dev      # startet das Programm im Entwicklungsmodus
npm run build    # erzeugt den Installer in src-tauri/target/release/bundle/
```

### Automatischer Build und Updates über GitHub

Bei jedem Push auf `main` baut GitHub eine Testversion (Reiter **Actions** → Lauf → **Artifacts**).

**Neue Version veröffentlichen:** Versionsnummer in `package.json`, `src-tauri/Cargo.toml` und
`src-tauri/tauri.conf.json` erhöhen und auf `main` hochladen. GitHub erkennt die neue Nummer, baut und
veröffentlicht das Release automatisch; installierte Programme bieten beim Start das Update an.
(Abschaltbar über `AUTO_RELEASE` in `.github/workflows/build.yml` – dann Releases von Hand anlegen.)

Updates sind signiert. Dafür braucht das Projekt die Secrets `TAURI_SIGNING_PRIVATE_KEY` und
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (Settings → Secrets and variables → Actions).
**Den privaten Schlüssel sicher aufbewahren** – ohne ihn können keine Updates mehr an bestehende Installationen ausgeliefert werden.

## Lizenz

MIT – siehe [LICENSE](LICENSE).
