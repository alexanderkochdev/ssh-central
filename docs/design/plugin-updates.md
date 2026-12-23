# Design: Plugin-Installation per URL und Plugin-Updates

Stand: 2026-12-23 · Branch `feature/plugin-updates`

## Ziel

Nutzer kopieren den Link eines Plugin-Repos von GitHub, fügen ihn in SSH Central ein und bestätigen
einmal. Danach meldet die App neue Versionen und installiert sie auf Klick, ohne Neustart. Das gilt
für jedes Plugin und jeden Nutzer; private Repos funktionieren mit einem hinterlegten Lese-Token.

**Nicht-Ziele:** Plugin-Katalog, andere Hosts als github.com, stille Hintergrund-Updates,
Pre-Releases, `ssh-central://`-Links, Sandbox für Plugins, Weitergabe privater Plugins an Dritte
ohne Quellcode-Zugriff (ein Contents-Token kann den Quellcode lesen).

## Wege, die geprüft wurden

1. **GitHub Releases je Plugin (gewählt).** Gleiches Prinzip wie beim Programm, keine eigene
   Infrastruktur, private Repos per Token.
2. Zentrale Plugin-Liste: müsste bei jedem Release gepflegt werden.
3. Plugins aktualisieren sich selbst: doppelter Code, umgeht die Freigabe.

## Teil A: Fehler beim Ersetzen einer Installation (Voraussetzung)

Reproduziert gegen `PluginManager`:

| Fehler                                               | Soll                                                                                   |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `data/` (Plugin-Storage) wird beim Ersetzen gelöscht | `data/` der alten Installation wird übernommen; ein `data/` aus dem ZIP wird verworfen |
| Alter Code läuft weiter (`require`-Cache)            | Vor dem Laden werden alle Cache-Einträge unterhalb des Plugin-Ordners entfernt         |
| Deaktiviertes Plugin wird durch das Update aktiv     | Der vom Nutzer gesetzte `enabled`-Zustand bleibt erhalten                              |

Zusätzlich: Das laufende Plugin wird vor dem Austausch beendet (`dispose`). Wirft die neue Version
beim Laden synchron einen Fehler, wird die alte wiederhergestellt und geladen und der Fehler
gemeldet. Das gilt für alle Installationswege, auch das ZIP. Asynchrone Startfehler eines Plugins
kann die App nicht erkennen.

## Teil B: Quelle

- Akzeptierte Eingaben: `https://github.com/<owner>/<repo>` (auch mit `.git`, `/`, `/releases`,
  `/releases/latest`, `/releases/tag/<tag>`, `/tree/...`), sowie `<owner>/<repo>`. Immer wird das
  **neueste stabile Release** installiert, außer der Link nennt einen Tag. Andere Hosts,
  Zugangsdaten in der URL, Ports und `http:` werden abgelehnt.
- `plugins/sources.json` speichert je Plugin-ID das Repo (**gepinnt**). Updates kommen nur von
  dort. Ändert ein Update `repository` im Manifest, hat das keine Wirkung.
- ZIP-Installationen ohne gepinnte Quelle nutzen `repository` aus ihrem Manifest (String oder
  `{url}`, auch `git+https://…`, `github:owner/repo`). Beim ersten Update wird sie gepinnt.
  Eine ZIP-Installation über ein bestehendes Plugin lässt die gepinnte Quelle unverändert.
- Deinstallieren entfernt die Quelle. `sources.json` ist als Plugin-ID reserviert.

## Teil C: Laden und Prüfen

1. `GET /repos/{owner}/{repo}/releases/latest` bzw. `/releases/tags/{tag}`, zuerst **ohne** Token.
   Nur bei 401/404 und hinterlegtem Token ein zweiter Versuch **mit** Token.
2. Asset: `<plugin-id>-<version>.zip`, sonst das einzige `.zip`; mehrdeutig oder keines ist ein Fehler.
3. Download über die Asset-API (`Accept: application/octet-stream`). Weiterleitungen werden selbst
   verfolgt (höchstens 5, nur HTTPS, nur `github.com`/`*.githubusercontent.com`/`api.github.com`).
   Der `Authorization`-Header geht **ausschließlich** an `api.github.com`.
4. Grenzen: 50 MiB Download (auch gestreamt geprüft), 200 MiB entpackt, 5000 Dateien, 60 s ohne
   Daten führen zum Abbruch.
5. Prüfungen vor jeder Änderung: SHA-256 gegen `digest` des Assets (fehlt er: Abbruch), gültiges
   Manifest; Manifest-Version gleich Release-Tag; bei Updates dieselbe Plugin-ID und eine höhere
   Version.

Die Prüfsumme schützt vor Übertragungsfehlern und vertauschten Dateien, **nicht** vor einem
gekaperten GitHub-Konto. Das steht so in der Doku.

## Teil D: Ablauf vorbereiten → bestätigen

`prepare` lädt, prüft und legt das Paket in ein verstecktes Staging; es wird **kein** Plugin-Code
ausgeführt. Rückgabe ist eine Vorschau mit Ticket. `commit(ticket)` installiert genau dieses Paket.
`cancel(ticket)` räumt auf. Tickets sind einmalig und verfallen nach 15 Minuten; Reste werden beim
App-Start gelöscht. Pro Plugin läuft höchstens ein Vorgang; Installationen laufen nacheinander.

- **Installation per URL:** Vorschau mit Name, Version, Beschreibung, Repo, angefragten Rechten und
  Vertrauenshinweis. Ein Klick auf „Installieren und aktivieren“ installiert, gibt den Code frei
  und lädt. Die einzelnen Rechte fragt das Plugin wie bisher beim ersten Zugriff ab.
  Ist das Plugin schon mit einer anderen Quelle installiert, warnt die Vorschau deutlich.
- **Update:** Ändern sich die angefragten Rechte nicht, genügt der Klick auf „Aktualisieren“.
  Kommen Rechte hinzu, zeigt die App sie und fragt vor der Installation. Reine Reduzierung
  braucht keine Rückfrage. War das Plugin vorher nicht freigegeben, bleibt es das.

## Teil E: Token für private Repos

- Ein Token pro Gerät, verschlüsselt per Electron `safeStorage`, funktioniert vor dem Entsperren.
  Kein sicherer Keystore (auch `basic_text`) bedeutet: Speichern wird mit Meldung abgelehnt.
- Der Renderer kann ihn setzen und löschen und den Status lesen (`configured`), nie den Wert.
- Empfohlen und dokumentiert: Fine-grained Token, nur ausgewählte Repos, nur `Contents: Read-only`.
- Ungültig oder ohne Zugriff: sichtbarer Hinweis statt stiller Ausfall, aber nur für Plugins mit
  bekannter Quelle.
- Restrisiko: Plugins laufen mit Node-Rechten und könnten den Token auslesen.

## Teil F: Oberfläche (DE/EN)

- Plugin-Dialog: Feld „GitHub-Link“ mit „Installieren“ als Hauptweg, „ZIP installieren“ als
  Nebenweg, „Nach Updates suchen“, je Plugin Quelle und Update-Knopf.
- Hinweis unten rechts beim Start: ein Plugin → Name, Version, **Aktualisieren**, **Später**;
  mehrere → ein gemeinsamer Hinweis mit **Anzeigen** (öffnet den Plugin-Dialog), **Später**.
  Er bleibt stehen, bis der Nutzer reagiert. „Später“ gilt bis zum nächsten Start.
- Start-Check: einmal, nur im Hauptfenster, nicht blockierend; offline und Rate-Limit bleiben still.
  Die manuelle Suche zeigt Fehler an.
- Token: Bereich in den Einstellungen unter „Updates“.

## Teil G: IPC-Vertrag (`packages/ipc-contracts`)

```ts
type PluginRemoteErrorCode =
  | 'invalidUrl'
  | 'notFoundOrPrivate'
  | 'tokenRejected'
  | 'rateLimited'
  | 'network'
  | 'noRelease'
  | 'noAsset'
  | 'ambiguousAsset'
  | 'tooLarge'
  | 'digestMissing'
  | 'digestMismatch'
  | 'invalidPackage'
  | 'versionMismatch'
  | 'idMismatch'
  | 'notNewer'
  | 'noSource'
  | 'ticketExpired'
  | 'busy'
  | 'loadFailed'
  | 'keystoreUnavailable'
  | 'unknown';
type PluginRemoteResult<T> = { ok: true; value: T } | { ok: false; code: PluginRemoteErrorCode };

type PluginPrepareRequest = { kind: 'install'; url: string } | { kind: 'update'; name: string };
interface PluginInstallPreview {
  ticket: string;
  name: string;
  version: string;
  description?: string;
  currentVersion: string | null;
  repo: string;
  releaseUrl: string;
  sizeBytes: number;
  requestedPermissions: PluginPermission[];
  addedPermissions: PluginPermission[];
  /** Bisherige Quelle, falls sie von `repo` abweicht. */
  replacesRepo: string | null;
  /** Das Plugin ist bereits installiert, seine Herkunft aber unbekannt. */
  replacesUnknownSource: boolean;
}
interface PluginUpdateStatus {
  name: string;
  current: string;
  repo: string | null;
  latest: string | null;
  available: boolean;
  releaseUrl?: string;
  error?: PluginRemoteErrorCode;
}
```

Kanäle: `plugins:remote:prepare`, `plugins:remote:commit` (→ `PluginInfo[]`),
`plugins:remote:cancel`, `plugins:updates:check` (→ `PluginUpdateStatus[]`),
`plugins:token:status` / `:set` / `:clear`. `PluginInfo` erhält `repo: string | null`.

## Präzisierungen aus der Umsetzung

- Eine Installation per Link aktiviert auch ein bereits installiertes, deaktiviertes Plugin.
- Tags mit Pre-Release-Anteil (`v1.2.0-beta.1`) und als Pre-Release markierte Releases ergeben
  `noRelease`, auch wenn der Link das Release direkt nennt.
- Scheitert eine Neuinstallation beim Laden, wird das Plugin wieder entfernt.
- `busy` beim `commit` entwertet das Ticket nicht; jeder andere Fehler schon.
- Plugin-Dialog, Vorschau und Rückfragen der Plugins hängen am Hauptfenster statt am Workspace, damit der
  Start-Hinweis auch bei gesperrtem Tresor funktioniert. Beim Sperren schließt der Plugin-Dialog.
- Der Start-Check bleibt auch bei `noRelease` und Fehlern des Autors (z. B. `versionMismatch`) still. Der
  Plugin-Dialog zeigt sie beim jeweiligen Plugin.
- Nach dem Speichern eines Tokens prüft die App sofort alle Plugins, damit ein falscher Token auffällt.

## Doku

`docs/plugins.md` (Nutzer), `docs/plugin-development.md` (Veröffentlichen, fertiger CI-Workflow,
Regeln für Repo, Tag und Asset), `docs/security.md`, `README.md`, `ARCHITECTURE.md`, `AGENTS.md`,
`CHANGELOG.md` (Unreleased), `packages/plugin-sdk/README.md`, `docs/roadmap.md`.

## Abnahme

- Jede Zeile aus Teil A und jede Prüfung aus Teil C hat einen Test; jeder neue Test in Teil A
  schlägt auf dem alten Code fehl.
- Ein Test belegt, dass der Token nie an einen anderen Host als `api.github.com` geht und in keiner
  IPC-Antwort oder Log-Zeile erscheint.
- Bestehende Tests bleiben unverändert grün; `pnpm verify` ist grün.
- Ein Durchlauf gegen ein echtes GitHub-Release folgt nach dem ersten Plugin-Release.
