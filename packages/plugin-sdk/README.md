# @ssh-central/plugin-sdk

> Typisiertes **SDK** zum Entwickeln von [SSH Central](https://github.com/alexanderkochdev/ssh-central)-Plugins —
> vollstaendige `PluginApi`, `definePlugin`-Helper und die `ssh-central-plugin`-CLI
> (`build` + `pack`) zum Erzeugen installierbarer Plugin-ZIPs.

SSH Central ist ein Open-Source-SSH-Client & SFTP-Dateimanager. Plugins erweitern ihn
und werden per GitHub-Link oder ZIP installiert: eigene UI-Tabs, IPC-Bridge, Dialoge, verschluesselte Secrets,
Persistenz, Berechtigungen sowie Host-Faehigkeiten (Terminal, nicht-interaktives `exec`,
komplettes SFTP inkl. Verzeichnis-/Datei-Operationen, Fenster). Plugins laufen mit vollen
Node-Rechten im Main-Process — damit sind auch eigene Netzwerk-Server (z. B. ein
[MCP-Server](https://modelcontextprotocol.io/)) moeglich.

---

## Features

- **Vollstaendig typisierte `PluginApi`** — volle IntelliSense auf `api` in `register(api)`.
- **`definePlugin`** — typsicherer Wrapper mit klarer Struktur (`register` / `dispose`).
- **CLI `ssh-central-plugin`**:
  - `build` — buendelt `src/index.ts` (TS/ESM) zu einer CommonJS-Datei `dist/index.cjs`.
  - `pack` — packt das Plugin in ein installierbares ZIP.
  - `build-pack` — beides in einem Schritt.
- **Deterministisches Packen (Windows & Linux)** — das Plugin-ZIP enthaelt ausschliesslich
  `package.json`, `dist/`, `ui/`, `assets/`, `LICENSE` und `.ssh-central`. Kein
  `node_modules`, keine Doku, keine versteckten Dateien und nie das zuvor erzeugte ZIP.
- **Standalone** — das SDK hat keine Abhaengigkeit auf andere `@ssh-central/*`-Pakete und
  ist damit ausserhalb des Monorepos per `file:`/`git:`-Referenz installierbar.

---

## Installation

```bash
npm install --save-dev @ssh-central/plugin-sdk
```

Oder als Workspace-Paket im Monorepo:

```bash
pnpm --filter <plugin> add @ssh-central/plugin-sdk@workspace:*
```

> **Hinweis:** Das SDK selbst laeuft ausserhalb von SSH Central (Build-/Pack-Zeit).
> Die entstehenden Plugins laufen zur Laufzeit **im Main-Process** von SSH Central.

---

## Schnellstart

### 1. Plugin-Struktur

```
my-plugin/
├── package.json          # Manifest (name, version, main)
├── src/
│   └── index.ts          # TS-Einstieg (via definePlugin)
└── ui/                   # optional: UI-Seite
    └── index.html
```

### 2. Plugin-Code (`src/index.ts`)

```ts
import { definePlugin } from '@ssh-central/plugin-sdk';

export default definePlugin({
  register(api) {
    api.log.info('Plugin aktiviert.');

    // UI-Tab registrieren (bei UI-Plugins: relative Url auf die ui/-Seite).
    api.tabs.register({ id: 'dashboard', label: 'Dashboard' }, async () => ({
      title: 'Dashboard',
      url: 'ui/index.html',
    }));

    // Eigener IPC-Kanal (Request/Response).
    api.ipc.handle('hello', async () => 'Hallo vom Plugin!');

    // Hosts lesen (Permission 'hosts'; liefert Metadaten, nie Klartext-Secrets).
    api.ipc.handle('hosts', async () => api.services.hosts.list());

    // Kommando auf einem Host ausfuehren (Permission 'exec'; Output + Exit-Code).
    api.ipc.handle('run', async (req: { hostId: string; command: string }) => api.ssh.exec(req.hostId, req.command));

    // Typisiert auf einen Main-Event-Channel hoeren.
    api.events.on('sftp:event', (event) => {
      if (event.type === 'transferProgress') {
        api.log.info(`${event.transfer.id}: ${event.transfer.status}`);
      }
    });
  },
  dispose(api) {
    // Aufraeumen beim Deaktivieren, Entfernen und vor jedem Update: Ports, Timer, Verbindungen.
  },
});
```

### 3. Manifest (`package.json`)

```jsonc
{
  "name": "my-plugin",
  "version": "0.1.0",
  "main": "dist/index.cjs",
  "repository": { "type": "git", "url": "https://github.com/owner/my-plugin" },
  "scripts": {
    "build": "ssh-central-plugin build-pack",
  },
  "devDependencies": {
    "@ssh-central/plugin-sdk": "^2.0.0",
  },
}
```

### 4. Build + Pack

```bash
ssh-central-plugin build-pack   # oder einzeln: build | pack
```

Ergebnis:

- `dist/index.cjs` — gebuendeltes Plugin (CommonJS).
- `<name>-<version>.zip` — installierbares Plugin-ZIP (in SSH Central installieren).

### 5. Plugin veroeffentlichen

Ein GitHub-Release mit Tag `v<version>` anlegen und das ZIP anhaengen. Nutzer installieren das Plugin
dann mit dem Link zum Repo und bekommen neue Versionen als Hinweis in der App. Tag und `version` muessen
exakt uebereinstimmen, Pre-Releases werden nicht angeboten. Fertiger GitHub-Actions-Workflow und alle
Regeln:
[Plugin veroeffentlichen](https://github.com/alexanderkochdev/ssh-central/blob/main/docs/plugin-development.md#11-plugin-veröffentlichen).

Updates laufen ohne Neustart: `dispose` muss alles freigeben, und Daten in `api.storage` bleiben erhalten
(bei geaendertem Format migrieren).

---

## CLI-Referenz

```
Nutzung: ssh-central-plugin <build|pack|build-pack>
```

| Befehl       | Beschreibung                                                                                             |
| ------------ | -------------------------------------------------------------------------------------------------------- |
| `build`      | Buendelt `src/index.ts` → `dist/index.cjs` (Node 18, CJS) und schreibt `main` ins Manifest.              |
| `pack`       | Erzeugt `<name>-<version>.zip` mit `package.json`, `dist/`, `ui/`, `assets/`, `LICENSE`, `.ssh-central`. |
| `build-pack` | `build` + `pack` in einem Schritt.                                                                       |

**Was `pack` NICHT aufnimmt:** `node_modules`, Doku (`README.md`, `AGENTS.md`,
`CHANGELOG.md`, `docs/` …), versteckte Dateien/Ordner (ausser `.ssh-central`) und das
zuvor erzeugte ZIP.

---

## PluginApi-Uebersicht

| Namespace                       | Zweck                                                                                                        | Berechtigung                   |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------ |
| `meta`                          | Stabile Plugin-ID (`id()`).                                                                                  | –                              |
| `log`                           | Logging (`info` / `warn` / `error`).                                                                         | –                              |
| `hooks.resolveConnectionConfig` | SSH-Verbindungsparameter erweitern/ueberschreiben.                                                           | –                              |
| `events.on`                     | Auf Events reagieren: `on(listener)` oder typisiert `on('ssh:event', …)`.                                    | –                              |
| `tabs`                          | UI-/Text-Tabs registrieren + Fokus-Events.                                                                   | –                              |
| `ipc`                           | Request/Response, Fire-and-Forget, Push, Streaming.                                                          | –                              |
| `dialog`                        | Native Eingaben (`prompt`, `secret`, `confirm`, `select`, …).                                                | –                              |
| `secrets`                       | Verschluesselt speichern (System-Keystore / Vault).                                                          | –                              |
| `storage`                       | Dauerhafte, isolierte Persistenz pro Plugin.                                                                 | –                              |
| `session`                       | In-Memory-Zustand (ueberlebt Neustarts nicht).                                                               | –                              |
| `permissions`                   | Erteilte Faehigkeiten abfragen / auf Aenderung reagieren.                                                    | –                              |
| `services.hosts`                | Host-Metadaten lesen (`list()` / `get(id)`), nie Klartext-Secrets.                                           | `hosts`                        |
| `ssh`                           | `exec` (optional `stdin`), persistente Shell-Sessions (`openSession`/`run`/`closeSession`), Sessions listen. | `exec` / `terminal`            |
| `terminal`                      | Terminal-Sessions starten/schreiben/schliessen.                                                              | `terminal`                     |
| `sftp`                          | Transfers, Verzeichnis- und Datei-Operationen.                                                               | `sftp`                         |
| `windows`                       | Fenster/Panels oeffnen, Session-Fenster (Terminal/SFTP) oeffnen.                                             | `windows` (+`terminal`/`sftp`) |

### SSH (`exec`), persistente Shell-Sessions und Terminal

```ts
// Permission 'exec' – teilt die Verbindung (Multiplexing) mit bestehenden Sessions.
// Ausgabe wird auf ~256 KiB gekappt (`truncated: true`); optional `stdin`.
api.ssh.exec(hostId, command, { timeoutMs?, stdin? }): Promise<{
  hostId: string;
  success: boolean;
  exitCode?: number;
  output: string;
  error?: string;
  truncated?: boolean;
}>

// Permission 'terminal' – offene Sessions auflisten.
api.ssh.listSessions(): Promise<SessionInfo[]>

// Permission 'terminal' – persistente Shell-Session: `cd`, exportierte Variablen und
// Aliasse bleiben ueber mehrere `run()`-Aufrufe erhalten. Aufrufe laufen nacheinander;
// Timeout sendet Ctrl+C.
api.ssh.openSession(hostId): Promise<{ sessionId }>
api.ssh.run(sessionId, command, { timeoutMs?, label? }): Promise<{
  success: boolean;
  exitCode?: number;
  output: string;
  error?: string;
  truncated?: boolean;
}>
api.ssh.closeSession(sessionId): Promise<void>

// Permission 'terminal' – mit `command` nicht-interaktiv (exec), sonst interaktive Shell.
api.terminal.open(hostId, { command? }): Promise<{ sessionId }>
api.terminal.write(sessionId, data): Promise<void>
api.terminal.resize(sessionId, cols, rows): Promise<void>
api.terminal.close(sessionId): Promise<void>
```

- `api.ssh.exec`: Standard-Timeout 30 s, Maximum 10 min (hoehere Werte werden gekappt).
  Zustandslos pro Aufruf (nur die SSH-Verbindung wird geteilt); liefert Output + Exit-Code,
  nie Credentials. Fuer Zustand ueber Kommandos hinweg `openSession`/`run` nutzen.
- `api.ssh.openSession`/`run`: Shell-Session mit erhaltenem Zustand; offene Sessions werden
  beim Deaktivieren/Entladen des Plugins automatisch geschlossen.
- `api.terminal.open` mit `command` eignet sich fuer laenger laufende Kommandos mit
  Live-Ausgabe: den Output liefert `api.events.on('ssh:event', …)` (`sessionData`).

### SFTP

```ts
// Permission 'sftp'
api.sftp.upload(hostId, localPath, remotePath): Promise<{ id }>
api.sftp.download(hostId, localPath, remotePath): Promise<{ id }>
api.sftp.cancel(id): Promise<void>
api.sftp.list(hostId, path): Promise<SftpEntry[]>
api.sftp.stat(hostId, path): Promise<SftpEntry>
api.sftp.mkdir(hostId, path): Promise<void>
api.sftp.rename(hostId, oldPath, newPath): Promise<void>
api.sftp.remove(hostId, path, { recursive? }): Promise<void>     // Datei oder Verzeichnis
api.sftp.readFile(hostId, path, { encoding? }): Promise<string>   // 'utf8' | 'base64', max. 10 MiB
api.sftp.writeFile(hostId, path, data, { encoding? }): Promise<void> // max. 10 MiB
```

- Einzelne Operationen (`list`, `stat`, `readFile`, …) oeffnen eine kurze SFTP-Session,
  schliessen sie danach wieder und teilen sich die zugrunde liegende Verbindung.
- `upload`/`download` bleiben asynchron: Fortschritt ueber `sftp:event`
  (`transferProgress`, `transferDone`, `transferError`).
- `readFile`/`writeFile` sind auf 10 MiB begrenzt und fuer Konfigurations- und Textdateien
  gedacht; grosse Binaerdateien ueber `upload`/`download` streamen.
- `remove` mit `{ recursive: true }` loescht Verzeichnisse rekursiv (Dateien zuerst,
  Verzeichnisse von innen nach aussen).

### Fenster (`windows`)

```ts
api.windows.openPanel(url, opts?): Promise<{ id }>          // generisches Panel (plugin://-UI)
api.windows.closePanel(id): Promise<void>                    // Panel schliessen
api.windows.openTerminal(hostId, { command? }): Promise<{ id, sessionId }>
api.windows.attachSession(sessionId, { focus? }): Promise<{ id }>  // Session aus ssh.openSession zeigen
api.windows.openSftp(hostId): Promise<{ id }>
api.windows.closeWindow(id): Promise<void>                   // beliebiges Fenster schliessen
```

- `openTerminal` erzeugt ein echtes Terminal-Fenster mit **geteilter Session**
  (keine Duplikat-Verbindung); `sessionId` ist via `api.terminal.*` steuerbar. Beim
  Schliessen des Fensters endet die Session (`ssh:event/sessionClosed`).
- `attachSession` zeigt eine Session aus `api.ssh.openSession` in einem Fenster. Eingaben erreichen nur laufende
  Kommandos (z. B. ein sudo-Passwort); `focus: false` oeffnet es im Hintergrund.
- `openSftp` oeffnet den SFTP-Dateimanager des Hosts in einem eigenen Fenster.
- Benoetigte Berechtigungen: `openTerminal`/`attachSession` → `terminal` + `windows`;
  `openSftp` → `sftp` + `windows`; `closeWindow`/`openPanel` → `windows`.

---

## Berechtigungen (Least Privilege)

Ein Plugin hat **standardmaessig keine Rechte** — weder wirksam noch freigegeben:

1. **Angefragt** sind nur die im Manifest genannten Faehigkeiten
   (`sshCentral.permissions`) — das ist **keine** Zustimmung.
2. **Genehmigt** wird ausschliesslich vom Benutzer: er stimmt in der Vorschau einer Installation
   per Link zu oder gibt ein per ZIP installiertes Plugin im Plugin-Dialog **frei**. Vorher wird der
   Plugin-Code nicht geladen.
3. **Wirksam** sind die genehmigten Rechte; beim ersten Verwenden einer Faehigkeit erscheint
   zusaetzlich ein Berechtigungs-Dialog.

Bei einem Update mit **zusaetzlichen** Berechtigungen muss der Benutzer erneut zustimmen: in der App vor
der Installation, bei einem ZIP durch eine neue Freigabe. Unbekannte Berechtigungswerte werden abgewiesen.

```jsonc
// Manifest: angeforderte Faehigkeiten
{
  "sshCentral": {
    "permissions": {
      "hosts": true,
      "exec": false,
      "terminal": false,
      "sftp": false,
      "windows": false,
      "settings": false,
    },
  },
}
```

Typ: `PluginPermission = 'hosts' | 'exec' | 'terminal' | 'sftp' | 'windows' | 'settings'`.

| Berechtigung | Ermoeglicht                                                     |
| ------------ | --------------------------------------------------------------- |
| `hosts`      | `api.services.hosts.list()` / `get()`                           |
| `exec`       | `api.ssh.exec()` (nicht-interaktive Kommandos)                  |
| `terminal`   | `api.terminal.*`, `api.ssh.listSessions()`                      |
| `sftp`       | `api.sftp.*` (Transfers + Verzeichnis-/Datei-Operationen)       |
| `windows`    | `api.windows.*` (Session-Fenster zusaetzlich `terminal`/`sftp`) |
| `settings`   | `api.settings.getAll()` (read-only)                             |

> **Keine Sandbox:** Plugin-Logik laeuft als nativer Erweiterungscode im Main-Process mit den
> Rechten der Anwendung. Die Berechtigungen begrenzen nur die Plugin-API, nicht die
> Node-Rechte. Installiere nur Plugins aus vertrauenswuerdigen Quellen.

---

## SDK veröffentlichen (für Plugin-SDK-Maintainer)

Voraussetzung: Login bei npm (`npm login` / `npm whoami`).

```bash
cd packages/plugin-sdk
npm run build                       # dist/ aktualisieren (tsc)
npm publish --dry-run               # Inhalt des Tarballs pruefen
npm publish                         # veroeffentlichen
```

Hinweise:

- Das Paket publiziert mit `public` (siehe `publishConfig.access`).
- `files` beschraenkt den Tarball auf `dist`, `bin`, `README.md`, `CHANGELOG.md`.
- Version folgt SemVer; Bugfixes → `patch`, neue Features → `minor`.

---

## Lizenz

**GPL-3.0-only** — [GNU General Public License v3.0](https://www.gnu.org/licenses/gpl-3.0.html).
Copyright © 2026 Alexander Koch.

Vollstaendige Plugin-Plattform-Dokumentation: [docs/plugin-development.md](../../docs/plugin-development.md).
