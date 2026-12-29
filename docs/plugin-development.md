# SSH Central Plugin Platform — Vollständige Entwickler-Referenz

> **Ziel**: Dieses Dokument ist **vollständig und eigenständig**. Ein KI-Assistent oder
> Entwickler, der NUR diese Datei als Referenz erhält, soll die gesamte Plugin-Plattform
> verstehen und korrekte Plugins bauen können — inklusive UI, IPC, Dialogen, Secrets,
> Persistenz, Host-Fähigkeiten, Lebenszyklus, Berechtigungen und Observability.
>
> **Status:** Die komplette Plattform (P0–P3) ist **vollständig umgesetzt** (alle API-Punkte, 🟢).

---

## 1. Architektur (die wichtigste Grundlage)

SSH Central ist eine Electron-Anwendung mit drei Zonen:

```
┌────────────────────────────────────────────────────────────────┐
│ MAIN-PROCESS (Node, vertraut)                                  │
│  ├─ App-Services: Vault, Hosts, SSH, SFTP, Plugins             │
│  ├─ PluginManager  → lädt Plugin-Logik (Hooks, Events)         │
│  └─ Plugin-Module  → Laufen HIER (trusted, B1)                 │
├────────────────────────────────────────────────────────────────┤
│ RENDERER (React, sandboxed, CSP)                               │
│  ├─ Hosts/Tresor/Plugin-Tabs                                   │
│  └─ Plugin-UI  → sandboxed <iframe> (isolierter Prozess)       │
├────────────────────────────────────────────────────────────────┤
│ IPC-Bridge  (postMessage <-> ipcRenderer <-> Main)             │
└────────────────────────────────────────────────────────────────┘
```

### Kern-Entscheidungen

- **Logic (B1 — trusted Main):** Plugin-Logik läuft **im Main-Process** mit vollen Node-Rechten.
  Das ist für vertrauenswürdige Plugins der pragmatische Standard — und **keine
  Sandbox**: ein bösartiges Plugin kann alles, was der Benutzer darf. SDK-Berechtigungen
  begrenzen nur die Plugin-API (siehe 3.2). Ergänzend wird jede Plugin-Interaktion in try/catch
  isoliert (Crash-Isolation), damit ein fehlerhaftes Plugin die App nicht zum Absturz bringt.
- **UI (iframe, VS-Code-Webview-Modell):** Plugin-UI-Seiten werden als **statisches
  HTML/JS/CSS** ausgeliefert (per `plugin://`-Protocol) und in einem **sandboxed `<iframe>`**
  im Tab gerendert. Der iframe läuft in einem eigenen, isolierten Prozess mit eigenem Origin
  und unterliegt der CSP. Kommunikation nur über `postMessage`.
- **Secrets bleiben im Main.** Der Renderer/iframe sieht nie Klartext-Secrets.
- **Sicherheitsmodell:** Trusted-Main (B1). Die Durchsetzung erfolgt über **Freigabe des
  Plugin-Codes vor der Ausführung**, explizite SDK-Berechtigungen und Pfad-Härtung —
  ausdrücklich **nicht** über Prozess-Isolation. Eine solche (z. B. `utilityProcess`) ist als
  mögliche Folgearbeit beschrieben, aber nicht Teil der aktuellen Umsetzung.

### Abhängigkeiten (Dependency Graph)

```
US-1 UI (iframe)  ──► US-2 IPC  ──► US-3 Dialoge
                        │
                        ▼
US-4 Secrets ◄── US-3.2 (sichere Eingabe)
US-5 Persistenz
US-8 Berechtigungen ──► US-6 Host-Fähigkeiten (Terminal/SFTP/Fenster)
US-7 Lebenszyklus, US-9 Observability (quer)
```

---

## 2. Plugin-Struktur & Manifest

```
my-plugin/
├── package.json          # Manifest (Pflicht)
├── index.js              # CommonJS-Einstiegsmodul mit register(api) (Pflicht)
└── ui/                   # Optional: UI-Ordner (bei UI-Plugins)
    └── index.html        # Einstieg der Plugin-Seite (US-1)
```

### Manifest (`package.json`)

```jsonc
{
  "name": "my-plugin", // Pflicht. Eindeutige ID (Format siehe Feldreferenz).
  "version": "0.1.0", // Pflicht. SemVer.
  "description": "Kurzbeschreibung", // Optional.
  "main": "index.js", // Optional. Einstiegsmodul, Default "index.js".
  "repository": "https://github.com/owner/my-plugin", // Empfohlen. Update-Quelle (Abschnitt 11).
  "sshCentral": {
    "enabled": true, // Optional. false = deaktiviert (aber installiert).
    "tabs": [
      // Optional. Tabs bei Hosts/Tresor.
      { "id": "status", "label": "Plugin-Status" },
    ],
    "ui": {
      // 🟢 Optional. UI-Einstieg (US-1).
      "entry": "ui/index.html", //   Relativer HTML-Einstieg der Plugin-Seite.
    },
    "permissions": {
      // 🟢 Optional. ANGEFORDERTE Fähigkeiten (US-8).
      "terminal": false, //   ERTEILT wird nur, was der Benutzer freigibt
      "sftp": false, //   (Manifest = Anfrage, niemals Zustimmung).
      "windows": false, //   Eigene Fenster/Panels öffnen (US-6.4)
      "hosts": true, //   Host-Metadaten lesen (US-6.1)
      "exec": false, //   Nicht-interaktive Kommandos ausführen (US-6.7)
      "settings": false, //   🟢 App-Settings read-only abfragen (US-6.6)
    },
  },
}
```

Feldreferenz:

| Feld                       | Typ                 | Status | Bedeutung                                                                                                                      |
| -------------------------- | ------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `name`                     | string              | 🟢     | Plugin-ID **und** Ordnername: 1–64 Zeichen, nur `a-z0-9-_`, erstes/letztes Zeichen alphanumerisch, kein Scope (`@scope/name`). |
| `version`                  | string              | 🟢     | SemVer, in der Liste angezeigt.                                                                                                |
| `description`              | string              | 🟢     | Kurzbeschreibung.                                                                                                              |
| `main`                     | string              | 🟢     | Einstiegsmodul (CommonJS), Default `index.js`. Muss INNERHALB des Plugin-Ordners liegen.                                       |
| `repository`               | string \| `{ url }` | 🟢     | GitHub-Repo, aus dem Updates kommen, solange keine Quelle durch eine Installation per Link feststeht (siehe Abschnitt 11).     |
| `sshCentral.enabled`       | boolean             | 🟢     | `false` = nicht laden.                                                                                                         |
| `sshCentral.tabs`          | `PluginTabDef[]`    | 🟢     | Text-Tabs; bei `ui.entry` werden sie zu echten UI-Seiten (🟢).                                                                 |
| `sshCentral.ui.entry`      | string              | 🟢     | Relativer HTML-Pfad der Plugin-Seite (innerhalb des Plugin-Ordners).                                                           |
| `sshCentral.permissions.*` | boolean             | 🟢     | **Angeforderte** Fähigkeiten. Die App zeigt sie als „angefragt“; erteilt wird nur nach Zustimmung.                             |

### Einstiegsmodul (CommonJS)

```js
module.exports = {
  register(api) {
    /* Initialisierung */
  },
  dispose(api) {
    /* 🟢 Aufräumen beim Deaktivieren/Entfernen */
  },
};
```

> **CommonJS-Pflicht:** Plugins werden mit Node `require` geladen. ESM-Quellen nach CJS
> kompilieren (`dist/index.cjs`) und als `main` angeben; Pakete mit einem ES-Modul als `main` werden
> abgelehnt (siehe Abschnitt 11). `register` MUSS exportiert werden.

---

## 3. Gruppe 0 + 8 — Sicherheit & Berechtigungen (quer)

### 3.1 Sicherheitsprinzipien (AS-0)

- **AS-0.1** Zugriffe nur mit expliziter Freigabe.
- **AS-0.2** Least Privilege: Plugins haben standardmäßig keine Rechte.
  - 🟠 _Abweichung in der aktuellen Umsetzung:_ Logic läuft trusted im Main (B1). Das wird
    durch ein Berechtigungs-/Audit-Modell (US-8) abgemildert, ist aber keine harte Sandbox.
- **AS-0.3** Berechtigungen jederzeit einsehen, widerrufen, Plugin-Daten löschen.

### 3.2 Berechtigungs-Modell (US-8) 🟢

Drei strikt getrennte Begriffe:

1. **Angeforderte** Berechtigungen — `sshCentral.permissions` im Manifest. Nur Information.
2. **Genehmigte** Berechtigungen — was der Benutzer erteilt hat (`permissions.json`).
3. **Wirksame** Berechtigungen — die genehmigten Rechte (`api.permissions.list()`).

- **AS-0.2 Least Privilege**: Ein Plugin hat standardmäßig **keine** Rechte.
  - Manifest-Deklarationen sind **keine Zustimmung**; sie erscheinen in der UI lediglich als
    „angefragt“.
- **Freigabe des Codes**: Vor der ersten Ausführung muss der Benutzer zustimmen: in der Vorschau einer
  Installation per Link oder nach einer ZIP-Installation im Plugin-Dialog (`plugins:approval:approve`). Ohne Freigabe wird das Modul gar nicht geladen
  (`loadAll` überspringt es), unabhängig von den Berechtigungen. Grund: Plugin-Logik läuft mit
  Node-Rechten im Main-Process (siehe 15).
- **US-8.1** Beim ersten Verwenden einer Fähigkeit erscheint zusätzlich ein Berechtigungs-Prompt
  (Was? Wofür?); bei Zustimmung wird dauerhaft erteilt, sonst wird der Aufruf abgelehnt.
  Parallele Anfragen für dieselbe Berechtigung teilen sich einen Dialog. Pro Plugin lässt sich
  im Plugin-Dialog „Berechtigungen automatisch erlauben“ aktivieren (`options.json`,
  `plugins:options:set`), um diesen Prompt zu überspringen; die Freigabe des Plugin-Codes bleibt
  davon unberührt.
- **US-8.2** Zentrale Übersicht pro Plugin: erteilen/widerrufen (Plugin-Dialog).
- **US-8.3** Audit-Log sensitiver Aktionen ist konzeptionell vorgesehen, aber **noch nicht
  umgesetzt** (offener Punkt; aktuell existiert nur das allgemeine Plugin-Log über `api.log`).
- **Unbekannte Berechtigungswerte** (z. B. manipulierte `permissions.json` oder ein Fremdwert im
  Manifest) werden abgewiesen bzw. beim Lesen verworfen.
- **Updates**: Gespeichert wird die bei der Freigabe angeforderte Menge. Kommt bei einem Update in der
  App eine Berechtigung hinzu, zeigt die App sie und installiert erst nach Zustimmung. Bei einem ZIP
  erlischt die Freigabe stattdessen; das Plugin bleibt inaktiv, bis der Benutzer erneut zustimmt.
  Weniger Berechtigungen brauchen keine Zustimmung. Übersicht in
  [Abschnitt 11](#geänderte-berechtigungen).
- **Ablehnung** (`deny`) entzieht zusätzlich alle erteilten Rechte und bleibt über Neustarts
  wirksam (kein Manifest-Default hebt sie auf).
- **Migration** bestehender Installationen: Existieren bereits erteilte Rechte in
  `permissions.json`, aber noch keine Freigabe (ältere App-Version), übernimmt die App den
  aktuellen Manifest-Stand einmalig als Zustimmung und schreibt ihn nach `consent.json`. Ohne
  diesen Schritt wären bestehende Plugins nach dem Update plötzlich inaktiv.

**API:**

```ts
api.permissions: {
  // 🟢 Aktuell erteilte Rechte des Plugins abfragen.
  list(): Promise<PluginPermission[]>;
  // 🟢 Auf Fähigkeits-Änderung reagieren (z.B. Rechte entzogen).
  onChanged(listener: (perms: PluginPermission[]) => void): void;
}
type PluginPermission = 'hosts' | 'exec' | 'terminal' | 'sftp' | 'windows' | 'settings';
```

---

## 4. Gruppe 1 — UI-Plattform (US-1) 🟢

Echte, interaktive Plugin-Seiten per sandboxed iframe (VS-Code-Webview-Modell).

- **US-1.1** Eigene UI-Seite (HTML/CSS/JS) statt Klartext. ✅ **Ansatz:** `plugin://`-Protocol
  - `<iframe sandbox>`.
- **US-1.2** Freie Styles/Layouts. ✅ Der iframe lädt beliebige HTML/CSS/JS aus dem Plugin.
- **US-1.3** Nahtlose Einfügung in die Tab-Leiste.
- **US-1.4** Reaktive Aktualisierung (Push an die UI).
- **US-1.5** Fokus-Events (geöffnet/geschlossen/in den Vordergrund).

### Manifest + Registrierung

```jsonc
// Manifest
{ "sshCentral": { "tabs": [{ "id": "dashboard", "label": "Dashboard" }], "ui": { "entry": "ui/index.html" } } }
```

```js
// register
api.tabs.register({ id: 'dashboard', label: 'Dashboard' }, async (tabId, ctx) => {
  // 🟢 ctx liefert die anfängliche Daten + Url der Seite
  return { url: 'ui/index.html', data: {/* initiale Daten */} };
});
```

> **Relative URLs** im Provider (z. B. `ui/index.html` oder `ui/extra.html`) werden
> automatisch gegen `plugin://<name>/…` aufgelöst — so lädt jeder Tab eine eigene
> Seite aus dem `ui/`-Ordner. Ein relativer Wert darf NICHT gegen die `app://`-Origin
> aufgelöst werden (sonst `Bad request`). Absolute URLs (z. B. `plugin://…`,
> `https://…`) bleiben unverändert.

### In der UI-Seite (im iframe)

Die Plugin-Seite ist ein normales HTML-Dokument. Sie kommuniziert mit dem Plugin-Modul
über eine kleine Bridge (`window.sshCentral`):

```html
<!-- ui/index.html -->
<script>
  window.sshCentral.onMessage((msg) => {
    /* Nachricht vom Main-Plugin */
  });
  window.sshCentral.send('userAction', { value: 'x' }); // Fire-and-Forget an das Main-Plugin
  const result = await window.sshCentral.invoke('my:action', { a: 1 }); // Request/Response
</script>
```

### Fokus-Events (US-1.5) 🟢

```js
api.tabs.onFocus((event) => {
  // event.type: 'opened' | 'closed' | 'focused' | 'blurred'
  api.log.info(`Tab ${event.type}`);
});
```

---

## 5. Gruppe 2 — Bidirektionale IPC (US-2) 🟢

Die Kern-Brücke zwischen Plugin-UI (iframe) und Plugin-Logik (Main).

- **US-2.1** Eigene Kanäle registrieren.
- **US-2.2** Push vom Main an die UI.
- **US-2.3** Request/Response, Fire-and-Forget, Streaming.
- **US-2.4** Validierung + Namespace-Beschränkung (`plugin:<name>:*`), kein Cross-Plugin.

### API (Main-Modul)

```ts
api.ipc: {
  // 🟢 Request/Response: UI ruft, Plugin antwortet.
  handle<TReq = unknown, TRes = unknown>(
    channel: string,
    handler: (req: TReq, sender: IpcSenderInfo) => Promise<TRes>,
  ): void;
  // 🟢 Fire-and-Forget: UI sendet, Plugin verarbeitet (kein Rückweg).
  on(channel: string, handler: (req: unknown, sender: IpcSenderInfo) => void): void;
  // 🟢 Push: Plugin sendet an seine UI.
  send<T = unknown>(channel: string, payload: T): void;
  // 🟢 Streaming: wiederholte Datenpakete an die UI.
  stream<T = unknown>(channel: string, payload: T): void;
}
interface IpcSenderInfo { tabId?: string; windowId?: string; }
```

### In der UI (iframe)

```js
// Request/Response
const res = await window.sshCentral.invoke('my:action', { a: 1 });
// Fire-and-Forget
window.sshCentral.send('my:log', 'hello');
// Empfangen
window.sshCentral.on('my:status', (payload) => {
  /* ... */
});
// Streaming empfangen
window.sshCentral.onStream('my:data', (chunk) => {
  /* ... */
});
```

**Kanal-Validierung:** Alle von `api.ipc.*` registrierten Kanäle werden intern mit
`plugin:<name>:` präfixt und nur dafür geroutet. Cross-Plugin-Zugriff ist ausgeschlossen.

---

## 6. Gruppe 3 — Dialoge & Eingaben (US-3) 🟢

- **US-3.1** Eingabe (einzeilig/mehrzeilig). **US-3.2** Sichere (maskierte) Eingabe.
  **US-3.3** Bestätigung/Auswahl. **US-3.4** Nativer Dialog + Abbrechen. **US-3.5** Rate-Limit.

```ts
api.dialog: {
  // 🟢 Einzeilige Eingabe. Rückgabe: string | null (null = abgebrochen).
  prompt(options: { title: string; label?: string; defaultValue?: string }): Promise<string | null>;
  // 🟢 Mehrzeilige Eingabe.
  multiline(options: { title: string; label?: string; defaultValue?: string }): Promise<string | null>;
  // 🟢 Sichere, maskierte Eingabe (Passwort/Key). Wert geht direkt an das Plugin, nie ins Log/UI.
  secret(options: { title: string; label?: string }): Promise<string | null>;
  // 🟢 Bestätigung (Ja/Nein) oder Auswahl.
  confirm(options: { title: string; message: string; okLabel?: string; cancelLabel?: string }): Promise<boolean>;
  select<T extends string>(options: { title: string; message: string; options: { value: T; label: string }[] }): Promise<T | null>;
}
```

**Sicherheit US-3.2:** Der `secret`-Wert wird direkt aus dem nativen Dialog übergeben,
**nie** in IPC-Metadaten oder Logs geschrieben. **US-3.5:** Dialoge sind pro Plugin rate-limited
(z.B. max. N in kurzer Zeit), Dialog-Spam wird blockiert.

---

## 7. Gruppe 4 — Sichere Secrets (US-4) 🟢

- **US-4.1** Verschlüsselt + isoliert pro Plugin.
- **US-4.2** Gesichert über System-Keystore oder entsperrten Vault; bei Vault-Lock geschützt.
- **US-4.3** `set/get/delete`, nie Klartext in Logs/IPC.
- **US-4.4** Pro-Plugin einsehen/entfernen.

```ts
api.secrets: {
  // 🟢 Verschlüsselt speichern (Klartext verläuft nie in Logs).
  set(key: string, value: string): Promise<void>;
  // 🟢 Abrufen (nur Main, nur für dieses Plugin).
  get(key: string): Promise<string | undefined>;
  delete(key: string): Promise<void>;
  list(): Promise<string[]>; // nur Keys, keine Werte
}
```

**Speicherung:** Eigene KDBX-Gruppe pro Plugin im Vault (oder System-Keystore). Beim
Vault-Lock werden die Werte unzugreifbar. `api.secrets.list()` liefert nur Key-Namen.

---

## 8. Gruppe 5 — Persistenz & Zustand (US-5) 🟢

- **US-5.1** Isolierter, dauerhafter Speicher pro Plugin. **US-5.2** In-Memory-Session.
  **US-5.3** "Plugin-Daten löschen" entfernt alles inkl. Secrets. **US-5.4** Stabile Plugin-ID.

```ts
api.storage: {
  // 🟢 Dauerhaft (überlebt Neustarts/Updates), isoliert pro Plugin.
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  // 🟢 Pfad zum persistenten Plugin-Datenverzeichnis (z.B. für eigene Dateien).
  dir(): Promise<string>;
  // 🟢 Komplett löschen (alle Daten + Secrets).
  clear(): Promise<void>;
}

api.session: {
  // 🟢 Nur während der App-Sitzung (wird beim Beenden verworfen).
  get<T>(key: string): T | undefined;
  set<T>(key: string, value: T): void;
  delete(key: string): void;
}

api.meta: {
  // 🟢 Stabile Plugin-ID (gleich bei Deaktivieren/Entfernen, nicht verschiebbar).
  id(): string;
}
```

---

## 9. Gruppe 6 — Host-Fähigkeiten (US-6) 🟢 (mit Einwilligung)

- **US-6.1** 🟢 Host-Metadaten lesen (`api.services.hosts.list()` / `get(hostId)`; Permission `'hosts'`).
- **US-6.2** 🟢 Terminal-Sessions starten/senden/beenden (mit `terminal`-Permission).
- **US-6.3** 🟢 SFTP: Transfers + Verzeichnis-/Datei-Operationen (mit `sftp`-Permission).
- **US-6.4** 🟢 Eigene Fenster/Panels öffnen/schließen (mit `windows`-Permission).
- **US-6.5** Jede Fähigkeit einzeln erfragen + pro Plugin deaktivierbar.
- **US-6.7** 🟢 Nicht-interaktive Kommandos ausführen (`api.ssh.exec`, Permission `'exec'`).

```ts
api.services.hosts: {   // (Permission 'hosts') – Metadaten, nie Klartext-Secrets
  // Hosts liegen im Tresor: gesperrt liefert list() [] und get() undefined.
  // Nach dem Entsperren (`vault:event` mit type 'unlocked') erneut lesen.
  list(): Promise<Host[]>;
  get(hostId: string): Promise<Host | undefined>;
}

api.ssh: {              // (Permission 'exec' / 'terminal')
  // Permission 'exec'. Teilt die Verbindung (Multiplexing) mit bestehenden Sessions.
  // Timeout: Default 30 s, Maximum 10 min (hoehere Werte werden gekappt).
  // Output wird auf ~256 KiB gekappt (`truncated: true`); `stdin` wird optional in den
  // Kommando-Stream geschrieben und dieser danach geschlossen.
  exec(
    hostId: string,
    command: string,
    opts?: { timeoutMs?: number; stdin?: string },
  ): Promise<{
    hostId: string;
    success: boolean;
    exitCode?: number;
    output: string;
    error?: string;
    truncated?: boolean;
  }>;
  // Permission 'terminal'
  listSessions(): Promise<SessionInfo[]>;

  // Permission 'terminal' – persistente Shell-Session: `cd`/exportierte Variablen/Aliasse
  // bleiben ueber mehrere `run()`-Aufrufe erhalten. Aufrufe auf derselben Session laufen
  // nacheinander; Timeout sendet Ctrl+C. Output max. ~256 KiB (`truncated`).
  // `label` ist die Zeile, die ein Fenster an der Session vor der Ausgabe zeigt.
  openSession(hostId: string): Promise<{ sessionId: string }>;
  run(
    sessionId: string,
    command: string,
    opts?: { timeoutMs?: number; label?: string },
  ): Promise<{ success: boolean; exitCode?: number; output: string; error?: string; truncated?: boolean }>;
  closeSession(sessionId: string): Promise<void>;
}

api.terminal: {   // 🟢 (Permission 'terminal')
  // Mit `command`: nicht-interaktiv via exec; sonst interaktive Shell.
  open(hostId: string, opts?: { command?: string }): Promise<{ sessionId: string }>;
  write(sessionId: string, data: string): Promise<void>;
  resize(sessionId: string, cols: number, rows: number): Promise<void>;
  close(sessionId: string): Promise<void>;
}

api.sftp: {       // 🟢 (Permission 'sftp')
  upload(hostId: string, localPath: string, remotePath: string): Promise<{ id: string }>;
  download(hostId: string, localPath: string, remotePath: string): Promise<{ id: string }>;
  cancel(id: string): Promise<void>;
  list(hostId: string, path: string): Promise<SftpEntry[]>;
  stat(hostId: string, path: string): Promise<SftpEntry>;
  mkdir(hostId: string, path: string): Promise<void>;
  rename(hostId: string, oldPath: string, newPath: string): Promise<void>;
  remove(hostId: string, path: string, opts?: { recursive?: boolean }): Promise<void>;
  readFile(hostId: string, path: string, opts?: { encoding?: 'utf8' | 'base64' }): Promise<string>;
  writeFile(
    hostId: string,
    path: string,
    data: string,
    opts?: { encoding?: 'utf8' | 'base64' },
  ): Promise<void>;
}

api.windows: {    // 🟢 (Permission 'windows' + spezifische Permission für Session-Fenster)
  openPanel(url: string, opts?: { title?: string; width?: number; height?: number }): Promise<{ id: string }>;
  closePanel(id: string): Promise<void>;
  // 🟢 Öffnet ein echtes Terminal-Fenster für eine geteilte Session (keine Duplikat-Verbindung).
  //    `sessionId` ist via `api.terminal.*` steuerbar. Beim Schließen des Fensters endet die Session.
  //    (Permissions: 'terminal' + 'windows')
  openTerminal(hostId: string, opts?: { command?: string }): Promise<{ id: string; sessionId: string }>;
  // 🟢 Zeigt eine Session aus `api.ssh.openSession` in einem Terminal-Fenster (ein offenes wird
  //    wiederverwendet). `focus: false` öffnet es im Hintergrund. (Permissions: 'terminal' + 'windows')
  attachSession(sessionId: string, opts?: { focus?: boolean }): Promise<{ id: string }>;
  // 🟢 Öffnet ein SFTP-Fenster (Dateimanager); Transfer-Fortschritt via `sftp:event` sichtbar.
  //    (Permissions: 'sftp' + 'windows')
  openSftp(hostId: string): Promise<{ id: string }>;
  // 🟢 Schließt ein zuvor geöffnetes Fenster (Panel, Terminal oder SFTP).
  closeWindow(id: string): Promise<void>;
}
```

**Limits & Verhalten der Host-Fähigkeiten:**

- `api.ssh.exec` und `api.ssh.run`: Ausgabe max. ~256 KiB (`truncated: true`), Default-Timeout
  30 s, Maximum 10 min. `exec` ist zustandslos pro Aufruf (teilt nur die SSH-Verbindung);
  für Zustand über mehrere Kommandos `openSession`/`run` nutzen.
- `openSession` startet auf dem Host eine saubere Shell (bash, sonst sh) ohne Aliasse, Prompt-Hooks und
  Verlaufsdatei. Umgebungsvariablen aus dem Login bleiben erhalten. Solange die Session offen ist, nutzen auch
  `exec` und `api.sftp.*` ihre Verbindung, ohne sich neu anzumelden.
- Die Ausgabe von `run` stammt aus einem Terminal: Zeilen enden auf `\r\n`, Farbcodes sind möglich.
- Fenster an einer Session (`attachSession`): Eingaben des Nutzers erreichen nur ein laufendes Kommando, z. B. eine
  Passwortabfrage von sudo; dazwischen werden sie verworfen. Schließt der Nutzer das Fenster, endet die Session
  (`ssh:event/sessionClosed`).
- `api.sftp.readFile`/`writeFile`: max. 10 MiB (`MAX_SFTP_FILE_BYTES`), sonst klarer Fehler –
  große Dateien über `upload`/`download` streamen.
- `api.sftp.remove`: `{ recursive: true }` löscht Verzeichnisse rekursiv (Dateien zuerst,
  Verzeichnisse von innen nach außen).
- Offene Shell-Sessions eines Plugins werden beim Deaktivieren/Entladen automatisch geschlossen.

### 6.6 App-Settings lesen (Permission `'settings'`) 🟢

Plugins können die App-Settings **read-only** abfragen (Permission `'settings'`, Least
Privilege). Das liefert einen **Snapshot**, keinen Schreibzugriff; Secrets bleiben exklusiv
bei `api.secrets`. Getrennt nach Geltungsbereich:

- `user` = geräteweite `UserSettings` (Sprache, Theme, Terminal-Schriftgröße, Debug-Anzeige)
- `vault` = pro-Vault `VaultSettings` der aktiven `.kdbx` (Auto-Lock, SFTP-Parallelität, Datei-Openers)

```ts
api.settings: {   // 🟢 (Permission 'settings')
  getAll(): Promise<{ user: UserSettingsValues; vault: VaultSettingsValues }>;
}

// Beispiel: Terminal-Schriftgröße + Auto-Lock lesen
const { user, vault } = await api.settings.getAll();
api.log.info(`fontSize=${user.terminalFontSize}, autoLock=${vault.autoLockMinutes}min`);
```

> Diese Fähigkeit setzt die Berechtigungs-Freigabe (US-8) voraus. Ohne erteilte
> Permission wird der Aufruf mit einem Fehler abgelehnt.

---

## 10. Gruppe 7 — Lebenszyklus & Administration (US-7) 🟢

- **US-7.1** 🟢 Aktivieren/Deaktivieren per UI (ohne Entfernen).
- **US-7.2** 🟢 Version, Zustand und Quelle in der Liste; 🟢 Updates aus GitHub-Releases per Klick
  (siehe [Abschnitt 11](#11-plugin-veröffentlichen)) oder per ZIP. Daten, Aktiv-Zustand und Optionen
  bleiben erhalten.
- **US-7.3** 🟢 `dispose()`-Hook zum Aufräumen.
- **US-7.4** 🟢 Fehlerhaftes Plugin isoliert melden (Crash-Isolation).

### Lebenszyklus

```
install per Link (Download + Prüfung, KEIN Code-Run)
        → Vorschau → „Installieren und aktivieren“ → load → register(api) → [aktiv]
install per ZIP (Staging + Validierung)
        → gelistet (nicht freigegeben, KEIN Code-Run)
        → approve()  → load → register(api) → [aktiv] → dispose() → uninstall
                                    └── enabled=false → wird nicht geladen
        → deny()     → bleibt inaktiv, Rechte werden entzogen
update  → dispose() der alten Version → Austausch → load → register(api)
                                    └── wirft synchron → alte Version kommt zurück
```

### `dispose()` (US-7.3) 🟢

```js
module.exports = {
  register(api) {
    /* ... */
  },
  dispose(api) {
    // Aufräumen: Listener entfernen, Timer stoppen, Ports und Ressourcen freigeben.
  },
};
```

`dispose` läuft beim Deaktivieren, Entfernen und vor jedem Update. Auch wenn sich ein **anderes** Plugin
ändert (z. B. Freigabe oder Umschalten), kann die App alle Plugins beenden und neu registrieren.
`register` und `dispose` müssen deshalb mehrfach im selben Prozess laufen können.

**Speichern in `dispose`** (`api.storage`, `api.secrets`): Die App wartet nicht auf ein Promise aus
`dispose`. Was noch gespeichert wird, hängt davon ab, warum das Plugin endet:

| Anlass                                   | Aufruf direkt in `dispose`, vor dem ersten `await` | Aufruf nach einem `await`                                                   |
| ---------------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------- |
| Neuladen, Deaktivieren (gleiche Version) | wird gespeichert                                   | wird gespeichert, solange kein Update und keine Deinstallation begonnen hat |
| Update                                   | wird vor dem Austausch gespeichert                 | wird abgelehnt (Promise wirft)                                              |
| Deinstallieren                           | entfällt, die Daten werden gelöscht                | wird abgelehnt                                                              |
| Neue Version scheitert beim Start        | verfällt, der alte Datenstand kommt zurück         | wird abgelehnt                                                              |

Beim Beenden der App läuft `dispose` nicht. Speichere Wichtiges deshalb sofort bei der Änderung und nutze
`dispose` höchstens für einen letzten, direkt gestarteten Schreibvorgang. Fange Fehler dieser Aufrufe ab.
Funktionen mit Berechtigung (`api.ssh`, `api.sftp`, …) sind nach `dispose` immer gesperrt.

### Crash-Isolation (US-7.4) 🟢

Alle Plugin-Calls (register, Hooks, Events, IPC-Handler) sind intern in try/catch gekapselt.
Fehler werden dem Plugin-Log zugeordnet und lassen die App weiterlaufen.

---

## 11. Plugin veröffentlichen

Nutzer installieren ein Plugin mit dem Link zu seinem GitHub-Repo und bekommen neue Versionen als
Hinweis in der App. Dafür genügt ein GitHub-Release mit dem Plugin-ZIP.

### Regeln

| Was          | Regel                                                                                                                                        |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `repository` | GitHub-Repo im Manifest: `https://github.com/owner/repo`, `git+https://…`, `github:owner/repo` oder `{ "url": … }`.                          |
| Release-Tag  | `vX.Y.Z` und **exakt** gleich `version` im Manifest (`v1.2.0` zu `1.2.0`).                                                                   |
| Asset        | `<id>-<version>.zip`, so wie `ssh-central-plugin pack` es erzeugt. Ein einzelnes anders benanntes ZIP geht auch, mehrere uneindeutige nicht. |
| Release-Art  | Als „Latest“ markiertes, stabiles Release. Entwürfe, Pre-Releases und Tags wie `v1.2.0-beta.1` werden nicht installiert.                     |
| Größe        | Höchstens 50 MiB, entpackt 200 MiB und 5000 Dateien.                                                                                         |
| Plugin-ID    | `name` bleibt über alle Versionen gleich, sonst lehnt die App das Update ab.                                                                 |
| Modulformat  | `main` ist CommonJS: `.cjs`, oder `.js` ohne `"type": "module"`. ES-Module werden abgelehnt.                                                 |
| Prüfsumme    | Liefert GitHub beim Hochladen selbst. Fehlt sie (ältere Assets), das ZIP neu hochladen.                                                      |

`repository` bestimmt die Update-Quelle für Nutzer, die per ZIP installiert haben. Wer per Link
installiert, bekommt Updates aus genau diesem Repo; eine spätere Änderung des Feldes ändert daran
nichts. Nach einem Umzug auf ein anderes Repo müssen Nutzer das Plugin einmal über den neuen Link
installieren.

```jsonc
// package.json (Ausschnitt)
{
  "name": "my-plugin",
  "version": "1.2.0",
  "main": "dist/index.cjs",
  "repository": { "type": "git", "url": "https://github.com/owner/my-plugin" },
  "scripts": { "build": "ssh-central-plugin build-pack" },
  "devDependencies": { "@ssh-central/plugin-sdk": "^2.0.0" },
}
```

### Automatisch veröffentlichen (GitHub Actions)

Diese Datei als `.github/workflows/release.yml` in das Plugin-Repo legen. Voraussetzung sind das
`build`-Skript von oben und eine eingecheckte `package-lock.json`.

```yaml
name: Release

on:
  push:
    tags:
      - 'v[0-9]+.[0-9]+.[0-9]+'

permissions: {}

jobs:
  build:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false

      - uses: actions/setup-node@v4
        with:
          node-version: 24

      - name: Tag und Plugin-Version vergleichen
        run: |
          version="$(node -p "require('./package.json').version")"
          if [ "$GITHUB_REF_NAME" != "v$version" ]; then
            echo "::error::Tag $GITHUB_REF_NAME passt nicht zu version $version in package.json."
            exit 1
          fi

      - run: npm ci
      - run: npm run build

      - uses: actions/upload-artifact@v4
        with:
          name: plugin
          path: '*.zip'
          if-no-files-found: error

  release:
    needs: build
    runs-on: ubuntu-latest
    permissions:
      contents: write
    steps:
      - uses: actions/download-artifact@v4
        with:
          name: plugin

      - name: Release mit ZIP anlegen
        env:
          GH_TOKEN: ${{ github.token }}
          GH_REPO: ${{ github.repository }}
        run: gh release create "$GITHUB_REF_NAME" ./*.zip --verify-tag --title "$GITHUB_REF_NAME" --generate-notes
```

Schreibrechte hat nur der zweite Job. Er führt keinen Code aus dem Repo oder aus npm-Paketen aus.

Eine neue Version erscheint damit so:

```bash
npm version 1.2.0            # setzt version, legt Commit und Tag v1.2.0 an
git push --follow-tags       # startet den Workflow
```

### Baustein für die README deines Plugins

```md
## Installation

1. In [SSH Central](https://github.com/alexanderkochdev/ssh-central) im Menü **Plugins** öffnen.
2. Diesen Link in das Feld **GitHub-Link** einfügen: `https://github.com/owner/my-plugin`
3. Vorschau prüfen und **Installieren und aktivieren** wählen.

Neue Versionen meldet SSH Central beim Start.
```

### Updates laufen ohne Neustart

SSH Central beendet die alte Version, tauscht den Ordner aus und lädt die neue im selben Prozess.
Daraus folgt für dein Plugin:

- **`dispose` muss alles freigeben:** Server und Ports, Timer, Datei-Watcher, Kindprozesse, offene
  Verbindungen. Was übrig bleibt, läuft neben der neuen Version weiter. Die App wartet **nicht** auf ein
  Promise aus `dispose`. Beende Server deshalb sofort (bei `http.Server` `close()` und
  `closeAllConnections()`) und versuche es in der neuen Version kurz erneut, falls der Port noch belegt
  ist (`EADDRINUSE`).
- **CommonJS als Bundle:** ES-Module lehnt die App bei Installation und Update ab (`invalidPackage`), weil
  Node sie nicht im laufenden Betrieb ersetzen kann. `main` muss auf `.cjs` enden oder auf `.js` ohne
  `"type": "module"` im Manifest. Bündle Abhängigkeiten in diese Datei, statt `node_modules` mitzuliefern;
  `ssh-central-plugin build` macht beides. Vermeide auch `import()` von Dateien aus dem Plugin-Ordner und
  native Addons (`.node`): Dort liefe nach einem Update bis zum Neustart der alte Code.
- **Startfehler synchron werfen:** Wirft das Modul oder `register` synchron, stellt die App die
  vorherige Version wieder her. Bei einer Neuinstallation entfernt sie das Plugin. Fehler in Promises
  bemerkt sie nicht.
- **Daten überleben das Update:** `api.storage` (samt `api.storage.dir()`) und `api.secrets` bleiben
  erhalten. Ändert sich dein Datenformat, brauchst du eine Migration. Speichere dazu eine
  Schema-Version mit. Alle anderen Dateien im Plugin-Ordner werden ersetzt.

```js
async function migrate(api) {
  const schema = Number((await api.storage.get('schema')) ?? '1');
  if (schema < 2) {
    // Daten aus Version 1 umwandeln ...
    await api.storage.set('schema', '2');
  }
}
```

### Geänderte Berechtigungen

| Änderung in `sshCentral.permissions` | Update in der App                                   | Neue Version per ZIP                                   |
| ------------------------------------ | --------------------------------------------------- | ------------------------------------------------------ |
| unverändert                          | ein Klick                                           | läuft weiter                                           |
| Berechtigung kommt hinzu             | App zeigt sie und fragt vor der Installation        | Freigabe erlischt, Nutzer muss erneut freigeben        |
| Berechtigung entfällt                | ein Klick, eine erteilte Berechtigung wird entzogen | läuft weiter, eine erteilte Berechtigung wird entzogen |

Die Zustimmung zum Update erteilt die neue Berechtigung noch nicht: Beim ersten Zugriff fragt die App
wie gewohnt, außer der Nutzer hat „Berechtigungen automatisch erlauben“ aktiviert. Frage nur an, was du
brauchst, und erkläre neue Berechtigungen in den Release-Notes.

### Private Plugins

Private Repos funktionieren genauso. Jeder Nutzer braucht dann einen eigenen GitHub-Token mit
`Contents: Read-only`, siehe [plugins.md](plugins.md#plugins-aus-privaten-repos). Ein solcher Token kann
auch den Quellcode lesen. Für die Weitergabe an Dritte ohne Einblick in den Quellcode ist das kein Weg;
dafür bleibt nur, das ZIP direkt weiterzugeben. Auch darin ist der gebündelte Code lesbar.

---

## 12. Gruppe 9 — Observability & Fehlerbehandlung (US-9) 🟢

- **US-9.1** 🟢 `api.log.*` (präfixt mit `[plugin:<name>]`).
- **US-9.2** 🟢 Plugin-Logs getrennt von App-Logs, filterbar nach Plugin-ID (Plugin-Log-Ansicht im Verwaltungsdialog).
- **US-9.3** 🟢 Fehler in register/Hooks/Callbacks werden abgefangen + isoliert behandelt.

```ts
api.log: {
  // 🟢
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}
```

---

## 13. Vollständige PluginApi (Zusammenfassung, 🟢)

Die komplette API ist implementiert (Details in Abschnitt 4–12). Überblick:

```ts
interface PluginApi {
  meta: { id(): string };
  log: { info(m: string): void; warn(m: string): void; error(m: string): void };
  hooks: { resolveConnectionConfig(handler: ConnectionConfigMiddleware): void };
  events: {
    on(listener: (channel: string, payload: unknown) => void): void;
    on<C extends 'ssh:event' | 'sftp:event' | 'vault:event'>(channel: C, listener: (payload: unknown) => void): void;
  };
  tabs: {
    register(tab: PluginTabDef, provider: TabDataProvider): void;
    onFocus(listener: TabFocusListener): void;
  };
  ipc: {
    handle(channel: string, handler: IpcHandler): void; // Request/Response
    on(channel: string, handler: IpcListener): void; // Fire-and-Forget
    send(channel: string, payload: unknown): void; // Push an UI
    stream(channel: string, payload: unknown): void; // Streaming an UI
  };
  dialog: {
    prompt(o): Promise<string | null>;
    multiline(o): Promise<string | null>;
    secret(o): Promise<string | null>;
    confirm(o): Promise<boolean>;
    select(o): Promise<string | null>;
  };
  secrets: {
    set(k, v): Promise<void>;
    get(k): Promise<string | undefined>;
    delete(k): Promise<void>;
    list(): Promise<string[]>;
  };
  storage: {
    get(k): Promise<string | undefined>;
    set(k, v): Promise<void>;
    delete(k): Promise<void>;
    dir(): Promise<string>;
    clear(): Promise<void>;
  };
  session: { get(k): unknown; set(k, v): void; delete(k): void };
  permissions: { list(): Promise<PluginPermission[]>; onChanged(l): void };
  services: { hosts: { list(): Promise<Host[]>; get(hostId): Promise<Host | undefined> } };
  settings: { getAll(): Promise<{ user: UserSettingsValues; vault: VaultSettingsValues }> };
  ssh: {
    exec(hostId, command, opts?): Promise<{ hostId; success; exitCode?; output; error?; truncated? }>;
    listSessions(): Promise<SessionInfo[]>;
    openSession(hostId): Promise<{ sessionId }>;
    run(sessionId, command, opts?): Promise<{ success; exitCode?; output; error?; truncated? }>;
    closeSession(sessionId): Promise<void>;
  };
  terminal: { open(hostId, o?): Promise<{ sessionId }>; write; resize; close };
  sftp: {
    upload;
    download;
    cancel;
    list;
    stat;
    mkdir;
    rename;
    remove;
    readFile;
    writeFile;
  };
  windows: {
    openPanel(url, o?): Promise<{ id }>;
    closePanel(id);
    openTerminal(hostId, o?): Promise<{ id; sessionId }>;
    attachSession(sessionId, o?): Promise<{ id }>;
    openSftp(hostId): Promise<{ id }>;
    closeWindow(id);
  };
}
```

**Events:** `api.events.on(listener)` (channel + payload) oder typisiert pro Channel:
`api.events.on('ssh:event', (event) => …)`.

- `ssh:event`: `sessionCreated | sessionStatus | sessionData | sessionClosed`
- `sftp:event`: `transferQueued | transferProgress | transferDone | transferError | transferBatchTotal | directoryChanged | remoteEditFailed | connectionClosed`
- `vault:event`: `unlocked | locked | autoLocked`

---

## 14. Umsetzung (P0–P3, alle umgesetzt)

| Phase  | Gruppen    | Inhalt                                   | Status                                                                 |
| ------ | ---------- | ---------------------------------------- | ---------------------------------------------------------------------- |
| **P0** | 1, 2, 3, 4 | UI (iframe), IPC, Dialoge, Secrets       | ✅ umgesetzt                                                           |
| **P1** | 5, 9, 7    | Persistenz, Observability, Lebenszyklus  | ✅ umgesetzt                                                           |
| **P2** | 8          | Berechtigungs-/Audit-Modell              | ✅ umgesetzt (Berechtigungen durchgesetzt; Audit-Log-UI bewusst offen) |
| **P3** | 6          | Host-Fähigkeiten (Terminal/SFTP/Fenster) | ✅ umgesetzt (mit Berechtigungs-Enforcement)                           |

**Alle Punkte umgesetzt:** inkl. interaktivem Berechtigungs-Prompt (US-8.1) und
Plugin-Log-Ansicht (US-9.2).

---

## 15. Sicherheit (Komplettbetrachtung)

**Wichtig — was hier NICHT versprochen wird:** Plugin-Logik ist **nicht** isoliert. Sie läuft
als nativer Erweiterungscode im Electron-Main-Process mit den Rechten der Anwendung. Wer ein
Plugin installiert, führt fremden Code mit den eigenen Benutzerrechten aus (Dateien, Netzwerk,
ggf. entschlüsselter Vault). Nur Plugins aus vertrauenswürdigen Quellen installieren.

- **Logic:** Trusted Main (B1). Jeder Plugin-Aufruf ist try/catch-isoliert; Hooks und
  IPC-Handler laufen mit einem Timeout-Guard (`Promise.race`, 10 s).
  - Der Timeout beendet **kein** synchron blockierendes Plugin (z. B. `while(true)`); Node kann
    laufenden synchronen Code nicht abbrechen. Dafür wäre echte Prozess-Isolation nötig
    (offene Folgearbeit, z. B. `utilityProcess` mit RPC-Bridge).
  - try/catch ist Fehlerbehandlung, keine Sicherheitsgrenze.
- **Freigabe vor Ausführung:** Plugin-Code wird erst nach der Zustimmung geladen (`consent.json`).
  Zusätzlich berechtigte Versionen laufen erst nach erneuter Zustimmung.
- **Pakete von GitHub:** Prüfung gegen die SHA-256-Prüfsumme von GitHub, feste Update-Quelle je Plugin.
  Das schützt nicht vor einem gekaperten GitHub-Konto des Autors.
- **UI:** Sandboxed iframe (eigener Prozess + Origin + CSP). Kein direkter Zugriff auf
  App-Zustand oder Secrets.
- **Secrets:** Nur Main, per Electron `safeStorage` verschlüsselt pro Plugin, nie in Logs/IPC.
  Ist kein sicherer Keystore verfügbar (oder meldet Linux das Backend `basic_text`), schlägt
  das Speichern bewusst laut fehl, statt still im Klartext zu landen.
- **IPC:** Namespace-Beschränkung (`plugin:<name>:*`), Validierung, kein Cross-Plugin.
- **Berechtigungen:** Standardmäßig keine Rechte; siehe 3.2. Manifest-Deklarationen sind keine
  Zustimmung, unbekannte Werte werden abgewiesen.
- **Pfade:** Plugin-IDs und Manifest-Pfade (`main`, `ui.entry`) werden zur Laufzeit validiert und
  auf das Plugin-Verzeichnis begrenzt (kein Traversal, keine absoluten/UNC-Pfade, keine
  reservierten Verwaltungsziele). Installation über Staging + atomaren Austausch mit Rollback.
- **Dialoge:** Rate-limited gegen Spam.
- **Installation:** ZIP-Extraktion mit Zip-Slip-Schutz und Grenzen (200 MiB, 5000 Dateien).

---

## 16. Best Practices & Fehlerbehebung

- Registrierung ist pro `register`-Aufruf idempotent (wird bei jedem Load neu gesammelt).
- `resolveConnectionConfig`-Handler MUSS ein Promise zurückgeben; Tab-Provider MUSS async sein.
- Nie Secrets in `api.log` oder Tab-`body` schreiben.
- Beim Überschreiben der Config (`next()` nicht aufrufen) bist du für alle Felder verantwortlich.
- UI-Plugins: Alles Interaktive über `window.sshCentral`/IPC, nie DOM der Host-App anfassen.

| Symptom                                 | Lösung                                                                                                                                                 |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Plugin erscheint nicht                  | `register` fehlt / `main`-Pfad falsch / `enabled:false`                                                                                                |
| Plugin listet, läuft aber nicht         | Noch **nicht freigegeben** (Plugin-Dialog → „Freigeben“) oder Manifest ungültig (ID-Format, `main` außerhalb des Ordners)                              |
| Nach einem ZIP-Update plötzlich inaktiv | Das Update fordert zusätzliche Berechtigungen an → erneut freigeben                                                                                    |
| Nach einem Update läuft alter Code      | `dispose` gibt nicht alles frei oder Code wird per `import()`/als natives Addon geladen (Abschnitt 11)                                                 |
| Update wird nicht angeboten             | Release ist Entwurf oder Pre-Release, der Tag ist nicht höher als die installierte Version oder die Quelle fehlt                                       |
| UI-Tab zeigt "Bad request"              | Provider lieferte eine relative URL; diese wird seit dem Fix automatisch gegen `plugin://` aufgelöst. Stelle sicher, dass die Seite unter `ui/` liegt. |
| UI-Tab zeigt keinen Inhalt              | `ui.entry`-Pfad fehlt oder `tabs.register` nicht aufgerufen                                                                                            |
| IPC wird nicht empfangen                | Kanal nicht mit `api.ipc.handle/on` registriert                                                                                                        |
| Secret erscheint im Log                 | Nicht via `api.log` ausgeben                                                                                                                           |
| Host-Fähigkeit abgelehnt                | Permission nicht erteilt (US-8)                                                                                                                        |

---

## 17. Quellcode-Referenz (Monorepo)

| Datei                                                     | Inhalt                                                                                         |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `apps/desktop/src/main/plugin/types.ts`                   | PluginApi, PluginManifest, Typen                                                               |
| `apps/desktop/src/main/plugin/plugin-manager.ts`          | Laden, Hooks, Events, Tabs, IPC, Secrets, Storage, Berechtigungen, Freigaben, Host-Fähigkeiten |
| `apps/desktop/src/main/plugin/plugin-id.ts`               | Plugin-ID-Format + Pfad-Containment (Traversal-Schutz)                                         |
| `apps/desktop/src/main/plugin/shell-session.ts`           | Persistente Shell-Sessions (Marker-basiertes `run`, Output-Limit, Ctrl+C bei Timeout)          |
| `apps/desktop/src/main/plugin/plugin-protocol.ts`         | `plugin://`-Protocol (serviert Plugin-UI, injiziert Bridge)                                    |
| `apps/desktop/src/main/plugin/unzip.ts`                   | Sichere ZIP-Extraktion                                                                         |
| `apps/desktop/src/main/plugin/remote-installer.ts`        | Installation und Update aus GitHub-Releases (prepare/commit/cancel mit Tickets)                |
| `apps/desktop/src/main/plugin/github-releases.ts`         | Release lesen, Asset wählen, Prüfsumme prüfen                                                  |
| `apps/desktop/src/main/plugin/plugin-repo.ts`             | Links und `repository` auswerten                                                               |
| `apps/desktop/src/main/plugin/plugin-swap.ts`             | Austausch des Plugin-Ordners mit Sicherung                                                     |
| `apps/desktop/src/main/ipc/plugins.ipc.ts`                | IPC-Handler + Dialog-Broker                                                                    |
| `apps/renderer/src/features/plugins/PluginPanel.tsx`      | UI-Tab (iframe + Bridge)                                                                       |
| `apps/renderer/src/features/plugins/PluginDialogHost.tsx` | Plugin-Dialoge anzeigen                                                                        |
| `apps/desktop/tests/plugin-manager.test.ts`               | Manager-Tests                                                                                  |
| `apps/desktop/tests/plugin-security.test.ts`              | Pfad-Härtung, Freigabe-/Berechtigungs-Modell, Secret-Storage                                   |
| `apps/desktop/tests/plugin-shell.test.ts`                 | Shell-Session-Helfer (Marker-Parsing, Truncation, Timeout, Session-Ende)                       |
| `examples/sample-plugin/`                                 | Lauffähiges Beispiel-Plugin (UI + IPC + Dialoge + Secrets)                                     |
| `docs/plugins.md`                                         | Nutzer-Anleitung                                                                               |
