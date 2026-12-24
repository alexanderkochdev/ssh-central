# Plugins

Plugins erweitern SSH Central um eigene Tabs, Werkzeuge und Abläufe. Du installierst sie mit einem
GitHub-Link, danach meldet die App neue Versionen selbst.

Du willst ein Plugin schreiben oder veröffentlichen? Siehe
[plugin-development.md](plugin-development.md), Veröffentlichung in
[Abschnitt 11](plugin-development.md#11-plugin-veröffentlichen).

> **Wichtig:** Ein Plugin ist nativer Code und läuft mit allen Rechten deines Benutzerkontos. Es
> gibt keine Sandbox. Installiere nur Plugins, deren Autor du vertraust. Details unter
> [Sicherheit](#sicherheit).

## Per Link installieren

1. Die Seite des Plugin-Repos auf GitHub öffnen und den Link aus der Adresszeile kopieren.
2. In SSH Central im 3-Punkte-Menü **Plugins** öffnen, den Link in das Feld **GitHub-Link** einfügen
   und **Installieren** wählen (oder Enter drücken).
3. Die Vorschau prüfen: Name, Version, Repo, Größe und die angefragten Berechtigungen.
4. **Installieren und aktivieren** wählen. Das Plugin läuft sofort, ohne Neustart.

Bis zu Schritt 4 wird kein Plugin-Code ausgeführt. Die Zustimmung gilt für den Code des Plugins; die
einzelnen Berechtigungen fragt es beim ersten Zugriff ab. War das Plugin schon installiert und
deaktiviert, wird es dadurch wieder aktiviert.

| Eingabe                                        | Installiert wird            |
| ---------------------------------------------- | --------------------------- |
| `https://github.com/owner/repo`                | das neueste stabile Release |
| `owner/repo`                                   | das neueste stabile Release |
| `https://github.com/owner/repo/releases`       | das neueste stabile Release |
| `https://github.com/owner/repo/releases/tag/…` | genau dieses Release        |
| `https://github.com/owner/repo/tree/…`         | das neueste stabile Release |

Andere Hosts als `github.com` und Vorabversionen werden nicht unterstützt.

**Warnung „andere Quelle“:** Ist ein Plugin mit derselben ID schon aus einem anderen Repo
installiert, warnt die Vorschau. Wer fortfährt, ersetzt den Code und bekommt Updates künftig nur noch
aus dem neuen Repo. Erteilte Berechtigungen und Optionen werden dabei zurückgesetzt. Gespeicherte Daten
und Secrets bleiben erhalten, der neue Code kann sie also lesen. Willst du das nicht, deinstalliere das
Plugin vorher.

**Warnung „bisherige Quelle unbekannt“:** Sie erscheint, wenn das Plugin schon installiert ist, aber kein
Repo dazu bekannt ist (z. B. nach einer ZIP-Installation ohne Repo-Angabe). Es gelten dieselben Folgen
wie bei einer anderen Quelle. Fahre nur fort, wenn du weißt, dass es dasselbe Plugin ist.

## Updates

Beim Start prüft SSH Central einmal, ob es neue Versionen gibt. Unten rechts erscheint dann ein
Hinweis:

- **Ein Plugin:** **Aktualisieren** installiert die neue Version direkt.
- **Mehrere Plugins:** **Anzeigen** öffnet den Plugin-Dialog mit einem Update-Knopf je Plugin.
- **Später** blendet den Hinweis bis zum nächsten Start aus.

Das funktioniert auch bei gesperrtem Tresor. Von Hand prüfst du im Plugin-Dialog mit **Nach Updates
suchen**. Ohne deinen Klick wird nie etwas installiert.

- **Berechtigungen:** Fragt die neue Version zusätzliche Berechtigungen an, zeigt die App sie vor der
  Installation. Sonst genügt der Klick auf **Aktualisieren**.
- **Zustand:** Gespeicherte Daten, Secrets und Optionen bleiben erhalten. Ein deaktiviertes oder nicht
  freigegebenes Plugin bleibt es auch.
- **Fehler:** Lässt sich die neue Version nicht laden, stellt die App die vorherige wieder her. Fehler,
  die erst nach dem Start des Plugins auftreten, kann sie nicht erkennen.
- **Absturz:** Bricht ein Update mittendrin ab, stellt der nächste App-Start die vorherige Version samt
  Daten, Secrets, Berechtigungen und Optionen wieder her.
- **Quelle:** Updates kommen nur aus dem Repo, das im Plugin-Dialog als **Quelle** steht. Ein Update
  kann diese Quelle nicht selbst ändern.

## Aus einem ZIP installieren

Für Plugins ohne GitHub-Release: im Plugin-Dialog **ZIP installieren** und die Datei auswählen. Ein neu
installiertes Plugin ist danach noch nicht freigegeben; sein Code läuft erst nach **Freigeben**.

- Nennt das Manifest des Plugins ein GitHub-Repo, bekommt auch ein per ZIP installiertes Plugin
  Updates. Sonst zeigt der Dialog „Keine Update-Quelle bekannt“.
- Ein ZIP über ein vorhandenes Plugin zu installieren ersetzt den Code und behält Daten, Aktiv-Zustand
  und die gemerkte Quelle. Fragt es zusätzliche Berechtigungen an, ist eine neue Freigabe nötig.

## Plugins aus privaten Repos

Für private Repos braucht SSH Central einen GitHub-Token mit Lesezugriff. Öffentliche Plugins brauchen
keinen.

### Token auf GitHub erstellen

1. Auf GitHub oben rechts das Profilbild anklicken, dann **Settings**.
2. In der linken Leiste **Developer settings**, dann **Personal access tokens** und
   **Fine-grained tokens** wählen.
3. **Generate new token** wählen, bei **Token name** einen Namen vergeben und bei **Expiration** ein
   Ablaufdatum setzen.
4. Bei **Resource owner** das Konto oder die Organisation wählen, der das Plugin-Repo gehört.
5. Bei **Repository access** die Option **Only select repositories** wählen und nur die Plugin-Repos
   auswählen.
6. Bei **Permissions** unter den Repository-Berechtigungen **Contents** auf **Read-only** setzen. Mehr
   ist nicht nötig; **Metadata** (Read-only) ergänzt GitHub selbst.
7. **Generate token** wählen und den Token kopieren. GitHub zeigt ihn nur einmal.

### Token in SSH Central hinterlegen

1. **Benutzer-Einstellungen** öffnen (3-Punkte-Menü oder Zahnrad auf dem Login-Screen) und den Bereich
   **Updates** aufklappen.
2. Den Token bei **GitHub-Token für private Plugins** einfügen und **Token speichern** wählen.
3. Das Plugin wie oben per Link installieren.

Beim Speichern prüft die App sofort alle installierten Plugins und nennt diejenigen, auf die der Token
keinen Zugriff hat. Mit **Token löschen** entfernst du ihn vom Gerät; auf GitHub bleibt er gültig, bis
er abläuft oder du ihn dort löschst.

### Was du dazu wissen solltest

- Es gibt einen Token pro Gerät. Ein Fine-grained Token gilt nur für Repos **eines** Kontos oder
  **einer** Organisation.
- Organisationen können verlangen, dass ein Administrator den Token genehmigt. Bis dahin hat er keinen
  Zugriff auf private Repos.
- SSH Central sendet zuerst eine Anfrage ohne Token und nutzt ihn nur, wenn das Repo sonst nicht lesbar
  ist. Er geht ausschließlich an `api.github.com`.
- Gespeichert wird er verschlüsselt über den Schlüsselbund des Betriebssystems. Fehlt ein sicherer
  Schlüsselbund, lehnt die App das Speichern ab. Die Oberfläche kann den Wert nicht auslesen.
- **Plugins könnten den Token lesen**, weil sie mit allen Rechten der App laufen. Beschränke ihn
  deshalb auf die nötigen Repos und auf Lesezugriff.
- **Ein Contents-Token kann den Quellcode lesen.** Er eignet sich für dich und dein Team, aber nicht,
  um ein privates Plugin an Dritte weiterzugeben, die den Quellcode nicht sehen sollen.

## Fehlerbehebung

| Meldung (sinngemäß)                        | Ursache und Lösung                                                                                                                                          |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kein gültiger GitHub-Link                  | Nur Links auf ein Repo oder Release bei `github.com` funktionieren, keine direkten ZIP-Links.                                                               |
| Repo nicht gefunden oder privat            | Link prüfen. Bei einem privaten Repo einen Token hinterlegen bzw. dessen Repo-Auswahl prüfen.                                                               |
| Token abgelehnt                            | Der Token ist abgelaufen, widerrufen oder noch nicht genehmigt. Neuen Token hinterlegen.                                                                    |
| Kein gültiger Token (beim Speichern)       | Beim Kopieren sind Leerzeichen oder Zeilenumbrüche mitgekommen. Den Token vollständig neu kopieren.                                                         |
| Keine weiteren Anfragen möglich            | GitHub begrenzt Anfragen ohne Anmeldung auf 60 pro Stunde und IP-Adresse. Später erneut versuchen.                                                          |
| GitHub nicht erreichbar                    | Internetverbindung, Proxy oder Firewall prüfen. Benötigt werden `api.github.com`, `github.com` und `*.githubusercontent.com`.                               |
| Kein stabiles Release                      | Das Repo hat kein Release oder nur Vorabversionen. Der Autor muss ein stabiles Release veröffentlichen.                                                     |
| Kein Plugin-ZIP / mehrere ZIP-Dateien      | Am Release fehlt ein eindeutiges Paket. Der Autor muss `<id>-<version>.zip` anhängen.                                                                       |
| Paket zu groß                              | Erlaubt sind 50 MiB Download, entpackt 200 MiB und 5000 Dateien.                                                                                            |
| Keine Prüfsumme                            | GitHub liefert für diese (meist ältere) Datei keine Prüfsumme. Der Autor muss das ZIP neu hochladen.                                                        |
| Prüfsumme stimmt nicht                     | Die Datei wurde bei der Übertragung verändert und verworfen. Erneut versuchen, sonst den Autor informieren.                                                 |
| Kein gültiges Plugin                       | Das ZIP enthält kein gültiges Manifest oder ein ES-Modul statt CommonJS. Link prüfen, sonst den Autor informieren.                                          |
| Plugin-Ordner heißt nicht wie die ID       | Der Ordner wurde von Hand angelegt oder umbenannt. SSH Central beenden, den Ordner unter `<userData>/plugins` in die Plugin-ID umbenennen, App neu starten. |
| Tag und Version passen nicht zusammen      | Der Autor muss Release-Tag und `version` im Manifest angleichen.                                                                                            |
| Anderes Plugin im Release                  | Die Plugin-ID im Release weicht von der installierten ab. Es wurde nichts geändert; den Autor fragen.                                                       |
| Keine neuere Version                       | Das Plugin ist aktuell.                                                                                                                                     |
| Keine Update-Quelle bekannt                | Das Plugin kam per ZIP ohne Repo-Angabe. Einmal per Link installieren, danach gibt es Updates.                                                              |
| Vorschau abgelaufen                        | Eine Vorschau gilt 15 Minuten und nur, solange sich das installierte Plugin nicht ändert. Neu starten.                                                      |
| Vorgang läuft bereits                      | Kurz warten und erneut versuchen.                                                                                                                           |
| Neue Version ließ sich nicht starten       | Die vorherige Version läuft weiter. Bei einer Neuinstallation wird das Plugin wieder entfernt. Den Fehler dem Autor melden.                                 |
| Token kann nicht sicher gespeichert werden | Unter Linux fehlt meist ein Schlüsselbund. GNOME Keyring oder KWallet einrichten und die App neu starten.                                                   |

## Wo Plugins liegen

Plugins liegen pro Benutzer in `<userData>/plugins/<id>`. Jede Installation wird zuerst in einem
versteckten Ordner entpackt und geprüft und dann im Ganzen ausgetauscht. Scheitert sie, bleibt der
vorherige Stand erhalten; nach einem Absturz räumt der nächste App-Start auf.

### Plugin-ID (Ordnername)

`name` im Manifest ist gleichzeitig der Ordnername und muss deshalb ein sicheres Format haben:

- 1–64 Zeichen, nur `a-z`, `0-9`, `-`, `_`
- erstes und letztes Zeichen alphanumerisch
- keine Punkte, Slashes, Backslashes, Leerzeichen, Doppelpunkte, Umlaute
- keine Scope-Paketnamen (`@scope/name`) — bitte einen unscoped Namen im Manifest verwenden
- reserviert: `.secrets`, `permissions.json`, `consent.json`, `options.json`, `sources.json`,
  `constructor`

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
| `api.services.hosts.list()` / `get(id)`              | Host-Metadaten lesen (keine Secrets, Permission `'hosts'`; bei gesperrtem Tresor leer)                             |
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
- **Freigabe vor Ausführung**: Der Plugin-Code wird erst geladen, nachdem der Benutzer zugestimmt hat:
  mit **Installieren und aktivieren** in der Vorschau oder mit **Freigeben** im Plugin-Dialog.
  Eine Ablehnung bleibt dauerhaft wirksam.
- **Manifest ist keine Zustimmung**: deklarierte Berechtigungen erscheinen nur als „angefragt“.
  Wirksam sind ausschließlich vom Benutzer erteilte Rechte; beim ersten Zugriff fragt die App
  zusätzlich per Dialog. Unbekannte Berechtigungswerte werden abgewiesen.
- **Option „Berechtigungen automatisch erlauben“** (pro Plugin, `options.json`): Ist sie im
  Plugin-Dialog für ein Plugin aktiviert, wird der zusätzliche Berechtigungs-Dialog dieses
  Plugins übersprungen und die angefragte Berechtigung direkt (dauerhaft in `permissions.json`)
  erteilt. Die **Freigabe des Plugin-Codes** (`consent.json`) bleibt davon unberührt.
- **Updates**: Zusätzliche Berechtigungen zeigt die App vor dem Update an, erst mit deiner Zustimmung
  wird installiert. Kommt die neue Version per ZIP, erlischt die Freigabe bis zur erneuten Zustimmung.
  Entfällt eine Berechtigung, wird sie auch entzogen.
- **Was die Prüfsumme leistet**: Jedes Paket von GitHub wird gegen die von GitHub gemeldete
  SHA-256-Prüfsumme geprüft. Das schützt vor Übertragungsfehlern und vertauschten Dateien, **nicht**
  vor einem gekaperten GitHub-Konto: Wer im Namen des Autors veröffentlichen kann, liefert auch eine
  passende Prüfsumme.
- Die ZIP-Extraktion schützt vor Path-Traversal (Zip-Slip); Plugin-IDs und Manifest-Pfade werden
  zusätzlich beim Laden, Installieren und Deinstallieren geprüft.
- Der Renderer bleibt sandboxed; ein Plugin gibt dem Renderer nur das, was es explizit
  über Tabs/IPC preisgibt.
- Ein Timeout-Guard (`Promise.race`, 10 s) beendet hängende Plugin-Hooks/IPC-Handler. Er kann
  einen **synchron blockierenden** Plugin-Code nicht unterbrechen — dafür wäre echte
  Prozess-Isolation nötig (offener Punkt, siehe `docs/plugin-development.md`).

## Beispiel

Siehe `examples/sample-plugin/` (aktiviert Hooks, Events und einen Beispiel-Tab).
