# Plugin-System (privat)

> **Vollständige Anleitung zum Entwickeln eines Plugins (LLM-tauglich): `plugin-development.md`**

SSH Central unterstützt private Plugins, die Main-Process-Logik **erweitern**, **überschreiben**
oder **neu aufbauen** können (Credential-Auflösung, Events, zusätzliche Tabs). Plugins werden
aus ZIP-Archiven installiert.

## Installation

1. Plugin-ZIP herunterladen (z.B. ein Git-Repo als ZIP).
2. Im 3-Punkte-Menü -> **Plugins** -> **ZIP installieren**.
3. Nativer Datei-Dialog öffnet sich; die ZIP wird entpackt, validiert und das Plugin installiert.
4. Das Plugin ist danach **noch nicht aktiv**: Im Plugin-Dialog erscheint es als _nicht freigegeben_.
   Erst mit **Freigeben** wird der Plugin-Code geladen (siehe „Sicherheit“).

Installationsziel: `<userData>/plugins/<name>` (pro Benutzer, nicht im Repo).

Die Installation läuft über ein Staging-Verfahren: ZIP in ein temporäres Verzeichnis entpacken,
Manifest validieren, dann den alten Stand beiseitelegen und den neuen atomar an die Zielstelle
verschieben. Schlägt irgendetwas fehl (ungültiges Manifest, Pfad außerhalb des Zielverzeichnisses,
Abbruch beim Kopieren), wird der alte Stand zurückgerollt — eine fehlgeschlagene Installation
beschädigt also nie eine vorhandene.

### Plugin-ID (Ordnername)

`name` im Manifest ist gleichzeitig der Ordnername und muss deshalb ein sicheres Format haben:

- 1–64 Zeichen, nur `a-z`, `0-9`, `-`, `_`
- erstes und letztes Zeichen alphanumerisch
- keine Punkte, Slashes, Backslashes, Leerzeichen, Doppelpunkte, Umlaute
- keine Scope-Paketnamen (`@scope/name`) — bitte einen unscoped Namen im Manifest verwenden
- reserviert (von der Verwaltung belegt): `.secrets`, `permissions.json`, `consent.json`, `options.json`

Gleiches gilt für relative Dateipfade im Manifest (`main`, `sshCentral.ui.entry`): sie dürfen das
Plugin-Verzeichnis nicht verlassen (kein `..`, keine absoluten/UNC-Pfade).

## Plugin-Struktur

```
my-plugin/
├── package.json      # Manifest (name, version, main, sshCentral)
└── index.js          # CommonJS-Modul mit register(api)
```

```jsonc
// package.json
{
  "name": "my-plugin", // Plugin-ID = Ordnername (Format siehe oben)
  "version": "0.1.0",
  "main": "index.js",
  "sshCentral": {
    "tabs": [{ "id": "status", "label": "Plugin-Status" }],
    "permissions": { "hosts": true }, // ANFRAGE, keine Zustimmung
  },
}
```

> Hinweis: Plugins werden als **CommonJS**-Module geladen (`module.exports = { register }`).
> Ein Git-Repo-Plugin sollte daher ein vorgebautes `dist/index.cjs` als `main` ausliefern.

## Die API (`register(api)`)

```js
module.exports = {
  register(api) {
    api.log.info('Plugin aktiviert.');

    // 1) Credential-Auflösung erweitern/überschreiben
    api.hooks.resolveConnectionConfig(async (host, next) => {
      const config = await next(); // Standard-Logik (Vault)
      return { ...config, keepaliveInterval: 30_000 }; // erweitern
      // ODER eigene Config zurückgeben OHNE next() -> überschreiben
    });

    // 2) Auf Main-Events reagieren (sshEvent, sftpEvent, vaultEvent, ...)
    api.events.on((channel, payload) => {
      api.log.info(`Event: ${channel}`);
    });

    // 3) Eigenen Tab neben Hosts/Tresor registrieren
    api.tabs.register({ id: 'status', label: 'Plugin-Status' }, async () => ({
      title: 'Status',
      body: 'Einfacher Text-Inhalt des Tabs',
    }));

    // 4) Host-Metadaten lesen (schreibgeschützt, Permission 'hosts')
    const hosts = await api.services.hosts.list();

    // 5) Kommando auf einem Host ausführen (Permission 'exec')
    const result = await api.ssh.exec(hosts[0].id, 'uptime'); // { success, exitCode, output, error }

    // 6) App-Settings lesen (read-only, Permission 'settings')
    const settings = await api.settings.getAll(); // { user, vault }
  },
};
```

## Verträge

| API                                                  | Zweck                                                                                                              |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `api.log.*`                                          | Logging (mit Plugin-Namen gepräfixt)                                                                               |
| `api.hooks.resolveConnectionConfig(handler)`         | Credential-Auflösung transformieren/überschreiben                                                                  |
| `api.events.on(listener)` / `on(channel, fn)`        | Auf `ssh:event`/`sftp:event`/`vault:event` reagieren (global oder typisiert)                                       |
| `api.tabs.register(tab, provider)`                   | Extra-Tab bei Hosts/Vault hinzufügen                                                                               |
| `api.ipc.*`                                          | Bidirektionale IPC zwischen Plugin-UI und Plugin-Logik (`plugin:<name>:`-Namespace)                                |
| `api.dialog.*`                                       | Eingabe-, Sicherheits-, Bestätigungs- und Auswahl-Dialoge (rate-limited)                                           |
| `api.secrets.*`                                      | Verschlüsselte Secrets pro Plugin (nur Main, nie in Logs)                                                          |
| `api.storage.*` / `api.session.*`                    | Persistenter bzw. Session-Speicher pro Plugin                                                                      |
| `api.permissions.*`                                  | Erteilte Rechte abfragen + auf Änderung reagieren                                                                  |
| `api.services.hosts.list()` / `get(id)`              | Host-Metadaten lesen (keine Secrets, Permission `'hosts'`)                                                         |
| `api.settings.getAll()`                              | App-Settings read-only (User geräteweit + Vault pro .kdbx, Permission `'settings'`)                                |
| `api.ssh.exec()`                                     | Nicht-interaktives Kommando inkl. Output + Exit-Code, optional `stdin`, Output-Limit 256 KiB (Permission `'exec'`) |
| `api.ssh.openSession()` / `run()` / `closeSession()` | Persistente Shell-Session mit erhaltenem Shell-Zustand (Permission `'terminal'`)                                   |
| `api.ssh.listSessions()` / `api.terminal.*`          | SSH-Sessions steuern (Permission `'terminal'`)                                                                     |
| `api.sftp.*`                                         | Transfers + list/stat/mkdir/rename/remove(recursive)/readFile/writeFile (max. 10 MiB, Permission `'sftp'`)         |
| `api.windows.*`                                      | Fenster/Panels öffnen (Permission `'windows'`, Session-Fenster zusätzlich `terminal`/`sftp`)                       |

## Sicherheit

- Ein Plugin ist **nativer Erweiterungscode**: Es läuft im **Main-Process** mit den Rechten der
  Anwendung und hat damit vollen Zugriff auf den Rechner (Dateien, Netzwerk, ggf. den
  entschlüsselten Vault). **Nur vertrauenswürdige Plugins installieren.**
- Die SDK-Berechtigungen (`hosts`, `exec`, `terminal`, `sftp`, `windows`, `settings`) begrenzen
  ausschließlich die **Plugin-API**, nicht die Node-Rechte. Sie sind **keine Sandbox** gegen
  bösartigen Plugin-Code.
- **Freigabe vor Ausführung**: Der Plugin-Code wird erst geladen, nachdem der Benutzer im
  Plugin-Dialog zugestimmt hat (`plugins:approval:approve`). Ablehnung bleibt dauerhaft wirksam.
- **Manifest ist keine Zustimmung**: deklarierte Berechtigungen erscheinen nur als „angefragt“.
  Wirksam sind ausschließlich vom Benutzer erteilte Rechte; beim ersten Zugriff fragt die App
  zusätzlich per Dialog. Unbekannte Berechtigungswerte werden abgewiesen.
- **Option „Berechtigungen automatisch erlauben“** (pro Plugin, `options.json`): Ist sie im
  Plugin-Dialog für ein Plugin aktiviert, wird der zusätzliche Berechtigungs-Dialog dieses
  Plugins übersprungen und die angefragte Berechtigung direkt (dauerhaft in `permissions.json`)
  erteilt. Die **Freigabe des Plugin-Codes** (`consent.json`) bleibt davon unberührt.
- **Updates**: Ändert ein Update die angeforderte Berechtigungs-Menge (z. B. neu `sftp`), erlischt
  die Freigabe — das Plugin bleibt inaktiv, bis erneut zugestimmt wird. Zusätzliche Rechte werden
  nie automatisch gewährt.
- Die ZIP-Extraktion schützt vor Path-Traversal (Zip-Slip); Plugin-IDs und Manifest-Pfade werden
  zusätzlich beim Laden, Installieren und Deinstallieren geprüft.
- Der Renderer bleibt sandboxed; ein Plugin gibt dem Renderer nur das, was es explizit
  über Tabs/IPC preisgibt.
- Ein Timeout-Guard (`Promise.race`, 10 s) beendet hängende Plugin-Hooks/IPC-Handler. Er kann
  einen **synchron blockierenden** Plugin-Code nicht unterbrechen — dafür wäre echte
  Prozess-Isolation nötig (offener Punkt, siehe `docs/plugin-development.md`).

## Beispiel

Siehe `examples/sample-plugin/` (aktiviert Hooks, Events und einen Beispiel-Tab).
