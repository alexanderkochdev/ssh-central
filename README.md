# SSH Central

> A fast, secure, open-source SSH client & SFTP file manager for **Windows** and **Linux**.

SSH Central ist ein moderner Ersatz für Termius und ähnliche (kostenpflichtige) SSH-Clients —
komplett lokal, offen und unter deiner Kontrolle. Unbegrenzt viele SSH-Hosts, parallele
Terminal-Sessions und SFTP-Dateiübertragungen in einer Side-by-Side-Ansicht — verschlüsselt
über ein KeePass-kompatibles (KDBX) Vault.

[![Version](https://img.shields.io/github/package-json/v/alexanderkochdev/ssh-central)](CHANGELOG.md)
[![License](https://img.shields.io/badge/License-GPL--3.0-blue.svg)](LICENSE)
[![CI Build](https://github.com/alexanderkochdev/ssh-central/actions/workflows/build.yml/badge.svg)](https://github.com/alexanderkochdev/ssh-central/actions/workflows/build.yml)
![Plattform](https://img.shields.io/badge/Plattform-Windows%20%7C%20Linux-blue)

[![Stars](https://img.shields.io/github/stars/alexanderkochdev/ssh-central)](https://github.com/alexanderkochdev/ssh-central/stargazers)
[![Forks](https://img.shields.io/github/forks/alexanderkochdev/ssh-central)](https://github.com/alexanderkochdev/ssh-central/forks)
[![Issues](https://img.shields.io/github/issues/alexanderkochdev/ssh-central)](https://github.com/alexanderkochdev/ssh-central/issues)
[![Pull Requests](https://img.shields.io/github/issues-pr/alexanderkochdev/ssh-central)](https://github.com/alexanderkochdev/ssh-central/pulls)
[![Contributors](https://img.shields.io/github/contributors/alexanderkochdev/ssh-central)](https://github.com/alexanderkochdev/ssh-central/graphs/contributors)
[![Last Commit](https://img.shields.io/github/last-commit/alexanderkochdev/ssh-central)](https://github.com/alexanderkochdev/ssh-central/commits/develop)

|                 |                                                                       |
| --------------- | --------------------------------------------------------------------- |
| **Autor**       | Alexander Koch — https://www.alexanderkoch.dev/                       |
| **Lizenz**      | [GPL-3.0](LICENSE) (OSI Open Source, Copyleft)                        |
| **Stack**       | Electron · React · Material UI · TypeScript · pnpm + Turborepo        |
| **Plattformen** | Windows 10/11 · Linux (AppImage/deb)                                  |
| **Status**      | **v1.7.2** — Hosts im Tresor & Plugin-Updates (GPL-3.0 Open Source) |

---

## Download

Lade die aktuelle Version von den [GitHub Releases](https://github.com/alexanderkochdev/ssh-central/releases) herunter
(Windows-Installer `.exe`, Linux AppImage/deb). Alle Secrets bleiben lokal in deinem
KeePass-kompatiblen Vault. Die Windows-Installation und das AppImage aktualisieren sich danach
**aus der App heraus** — ein manueller Download pro Version ist nicht nötig.

---

## Features

- **Sicherer Tresor (KeePass/KDBX)** — SSH-Keys und Benutzername/Passwort verschlüsselt in
  einer `.kdbx`-Datei, entsperrbar mit einem selbst gewählten Master-Passwort (Argon2id, 256 MiB).
  Kompatibel mit KeePassXC. Auto-Lock nach Inaktivität, Master-Passwort-Wechsel. Hosts reisen in
  derselben Datei mit: [Ein Tresor auf zwei Geräten](#ein-tresor-auf-zwei-geräten).
- **Host-Manager** — Unbegrenzt viele Hosts, Gruppen, Tags; schnelle Suche, Filter &
  Sortierung; Passwort- oder Key-Auth (Secrets referenzieren den Vault, nie Klartext).
- **Eigene Reihenfolge** — Hosts, Passwörter und SSH-Keys am Griff links per Drag & Drop (oder mit den
  Pfeiltasten) anordnen. Die Reihenfolge liegt im Tresor und gilt damit auf allen Geräten.
- **Terminal** — Parallele SSH-Sessions mit xterm.js (WebGL-beschleunigt), Tabs, Reconnect.
  Sessions frei **benennbar + farbcodiert** (Farb-Leiste + Akzent im Fenster).
- **SFTP File Manager** — Side-by-Side-Ansicht (lokal ↔ remote), Drag & Drop, Transfer-Queue
  mit konfigurierbarer Parallelität, Progress, Abbrechen; Dateien mit beliebigen Programmen öffnen.
- **Multi-Host Command Runner** — ein Kommando **parallel auf mehreren Hosts** ausführen,
  Exit-Code + Output nebeneinander vergleichen, alle Ausgaben kopieren.
- **Command Palette (Strg+P)** — durchsuche Hosts, Tresor-Einträge und Aktionen per fuzzy-Suche.
- **Clipboard-Guard** — kopierte Vault-Passwörter und private Keys werden nach konfigurierbarer
  Zeit (Standard 10 s) automatisch aus der Zwischenablage entfernt — mit expliziter Bestätigung
  vor dem Kopieren.
- **Einträge bearbeiten** — Hosts, Passwörter und SSH-Keys folgen einem gemeinsamen Muster
  (Liste, Bearbeiten-Dialog, Speichern/Abbrechen, Kopier-Aktionen, Validierung im Main-Prozess,
  DE/EN i18n). Öffentliche Keys lassen sich ohne Bestätigung kopieren, private Keys nur mit
  Bestätigung. Muster und Aktionsmatrix je Eintragstyp:
  [docs/editing-entries.md](docs/editing-entries.md).
- **Automatische Updates** — die App prüft beim Start nicht-blockierend auf neue GitHub-Releases,
  lädt das Update auf Wunsch direkt in der App herunter (Windows-Installation & Linux-AppImage)
  und installiert es mit einem Neustart. Bei `.deb`-Installationen führt der Weg bewusst zum
  Paketmanager bzw. zur Release-Seite. In den Benutzer-Einstellungen (Bereich "Updates", auch
  vor dem Entsperren des Vaults erreichbar) zeigt die App die installierte Version, erlaubt den
  Update-Kanal **Stable** (Standard) oder **Develop** (Vorabversionen mit Warnhinweis; beim Wechsel
  wird sofort einmalig auf ein Update im neuen Kanal geprüft) und bietet einen manuellen Button
  **Nach Updates suchen**. Details: [docs/releases.md](docs/releases.md).
- **Schema-getriebenes Settings-System** — `UserSettings` (geräteweit) + `VaultSettings`
  (pro `.kdbx`, portabel), rendern über generische UI-Bausteine. Das wiederverwendbare
  Muster (Definition, UI-Contract, Sanitizer): [docs/settings-schema-concept.md](docs/settings-schema-concept.md).
- **Plugins per Link** — GitHub-Link eines Plugins einfügen, Vorschau bestätigen, fertig. Neue
  Versionen meldet die App beim Start und installiert sie auf Klick ohne Neustart. Private Repos
  funktionieren mit einem Lese-Token, ZIP-Dateien weiterhin auch. Plugin-Code läuft erst nach
  ausdrücklicher Zustimmung. Anleitung: [docs/plugins.md](docs/plugins.md).
- **Plugin-SDK** — eigene Plugins mit UI, IPC, Dialogen, Secrets, Persistenz und Host-Fähigkeiten
  (`ssh.exec`, persistente Shell-Sessions, SFTP) entwickeln und mit einem fertigen
  GitHub-Actions-Workflow veröffentlichen: [docs/plugin-development.md](docs/plugin-development.md)
  (`@ssh-central/plugin-sdk`).
- **i18n** — Vollständige DE/EN-Unterstützung.
- **Performance** — Streaming über `MessageChannel`, virtualisierte Listen, native Module,
  ressourcenschonender Main-Process.

Siehe [docs/roadmap.md](docs/roadmap.md) für die Roadmap und [docs/security.md](docs/security.md)
für das Security-Design. Build, Release und Auto-Update: [docs/releases.md](docs/releases.md).

---

## Plugin installieren

1. Link des Plugin-Repos auf GitHub kopieren.
2. In SSH Central im 3-Punkte-Menü **Plugins** öffnen, den Link einfügen und **Installieren** wählen.
3. Vorschau prüfen und **Installieren und aktivieren** wählen.

Plugins laufen mit allen Rechten deines Benutzerkontos. Installiere nur, was du für vertrauenswürdig
hältst. Private Repos, Updates und Fehlerbehebung: [docs/plugins.md](docs/plugins.md).

---

## Screenshots

Vier Fenster im Einsatz: Hauptfenster, SFTP-Dateimanager und zwei parallele Terminal-Sessions.

![SSH Central – Hauptfenster, SFTP und Terminals](ssh-central-screenshot.png)

## Ein Tresor auf zwei Geräten

Hosts, Passwörter, SSH-Keys und Tresor-Einstellungen liegen gemeinsam in der `.kdbx`-Datei. Auf dem zweiten
Gerät genügt deshalb diese eine Datei plus das Master-Passwort.

**Einrichten** (SSH Central muss auf **beiden** Geräten aktuell sein):

1. Auf dem Gerät mit den Hosts die neue Version starten und den Tresor einmal entsperren. Dabei wandern die
   bisher nur lokal gespeicherten Hosts in den Tresor.
2. SSH Central auf beiden Geräten beenden und die Tresor-Datei kopieren, z. B. `default.kdbx`. Ordner:
   `%APPDATA%\@ssh-central\desktop\vaults` (Windows) bzw. `~/.config/@ssh-central/desktop/vaults` (Linux).
   Eine gleichnamige Datei auf dem zweiten Gerät wird dabei ersetzt: vorher sichern, falls dort eigene Einträge liegen.
3. Auf dem zweiten Gerät starten und entsperren: Die Hosts sind da.

**Was mitreist:** Hosts samt Tags, Notizen, Lesezeichen und bestätigtem Host-Key, Passwörter, SSH-Keys,
Tresor-Einstellungen. **Was auf dem Gerät bleibt:** das zuletzt geöffnete SFTP-Verzeichnis,
Benutzer-Einstellungen (Design, Sprache …) und Plugins.

**Gut zu wissen:**

- SSH Central gleicht die Datei nicht selbst zwischen Geräten ab. Eine Kopie ist ein Stand; spätere Änderungen
  brauchen eine neue Kopie oder einen Sync-Ordner.
- Ändert sich die Datei, während der Tresor offen ist, führt SSH Central beim nächsten Speichern beide Stände
  zusammen. Wurde derselbe Eintrag auf beiden Geräten geändert, gilt der neuere; der ältere bleibt in der
  Eintrags-Historie (KeePassXC). Angezeigt werden fremde Änderungen nach dem nächsten Speichern oder Entsperren.
- Legt ein Sync-Dienst eine Konfliktkopie an (beide Geräte offline geändert), lässt sie sich in KeePassXC über
  _Datenbank → Aus Datenbank zusammenführen_ einmischen.
- Tresore älterer Versionen werden beim ersten Entsperren einmalig besser gegen Durchprobieren des
  Master-Passworts geschützt. Das dauert etwa eine Sekunde länger. Danach dauern Entsperren und Speichern rund eine
  halbe Sekunde. Bei einem Sync-Ordner: auf einem Gerät entsperren, den Abgleich abwarten, dann auf dem anderen.
- **Alte Kopien** der Tresor-Datei (Backups, Versionsverlauf des Sync-Dienstes) behalten den schwachen Schutz. Bei
  einem kurzen oder erratbaren Master-Passwort: alte Kopien löschen und das Passwort ändern. Der Wechsel
  allein schützt alte Kopien nicht, sie bleiben mit dem alten Passwort lesbar.
- Ältere Versionen zeigen Hosts aus dem Tresor nicht an, lassen sie aber unverändert. War der Tresor dort schon
  vorher offen, überschreibt ihr Speichern neuere Änderungen. Deshalb erst beide Geräte aktualisieren.
- Von der früheren `hosts.json` bleibt eine Sicherung als `hosts.json.backup` neben der Datei liegen
  (Adressen und Benutzernamen, keine Passwörter). Sie kann gelöscht werden, sobald alles passt.

---

## Monorepo-Struktur

```
local-ssh-central/
├── apps/
│   ├── desktop/          # Electron Main + Preload (Node-Kontext, verbindet alles)
│   └── renderer/         # React + Material UI Frontend (Vite, sandboxed)
├── packages/
│   ├── ssh-core/         # ssh2: Verbindungs- & Session-Manager (nur Main-Process)
│   ├── sftp/             # SFTP-Transfer-Engine (Queue, Parallelität, Resume)
│   ├── vault/            # KeePass/KDBX-Tresor (kdbxweb), AES+Argon2
│   ├── ipc-contracts/    # Typisierte IPC-Verträge & geteilte Types
│   ├── plugin-sdk/       # SDK für Plugins (typisierte API, definePlugin, CLI) — auf npm
│   └── ui/               # Geteilte React-Komponenten & Theme
├── examples/             # Beispiel-Plugins
├── docs/                 # Roadmap, Plugin-Entwicklung, Security-Design, Release/CI-CD, Konzepte
└── package.json          # pnpm + Turborepo Root
```

Detailierte Architektur: [ARCHITECTURE.md](ARCHITECTURE.md)

---

## Voraussetzungen

- [Node.js](https://nodejs.org) ≥ 24
- [pnpm](https://pnpm.io) ≥ 11 (`npm i -g pnpm`)
- [Git](https://git-scm.com) ≥ 2.40

## Schnellstart (Entwicklung)

```bash
pnpm install        # installiert alle Workspace-Abhängigkeiten
pnpm dev            # startet Electron + Renderer (Hot Reload)
pnpm build          # baut alle Pakete + Apps
pnpm package        # erstellt Installer (Windows NSIS / Linux AppImage+deb)
```

## Git-Workflow

Standard-Branch ist **`develop`** (Integrationsbranch). Features kommen über
`feature/*`-Branches herein; Releases werden einzeln über `release/x.y.z`-Branches
geschnitten, per PR nach `develop` gemerged und als `vx.y.z`-Tag veröffentlicht. Der Tag-Push
baut die Installer in der CI und legt die GitHub-Release automatisch an.

Details: [docs/releases.md](docs/releases.md) (Release, CI/CD, Auto-Update) ·
[docs/roadmap.md](docs/roadmap.md#git-workflow) (Branch-Modell)

---

## Mitmachen

Beiträge sind willkommen. Bitte:

1. [CONTRIBUTING.md](CONTRIBUTING.md) lesen (Branching, Commits, Tests, PR-Prozess).
2. Conventional Commits (`feat:`, `fix:`, `refactor:`, …) verwenden.
3. `pnpm verify` grün halten (Typecheck, Lint, Coverage, Build — ohne Turbo-Cache)
   (inkl. Coverage-Thresholds, siehe [CONTRIBUTING.md](CONTRIBUTING.md)).
4. Änderungen in `AGENTS.md` & `ARCHITECTURE.md` spiegeln. `CHANGELOG.md` entsteht erst beim Release
   aus dem Feld „Changelog“ der PRs.
5. Keine Secrets/`.kdbx`-Dateien committen — siehe `.gitignore`.

Verhaltenskodex: [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## Sicherheit

Melde Sicherheitslücken nicht öffentlich — siehe [SECURITY.md](SECURITY.md)
(verantwortungsvolle Offenlegung). Security-Design: [docs/security.md](docs/security.md).

---

## Lizenz

SSH Central ist unter der **GNU General Public License v3.0** lizenziert — siehe
[LICENSE](LICENSE). Copyright © 2026 **Alexander Koch**.
