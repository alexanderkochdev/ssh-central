> **📌 Living Document** — Single Source of Truth für Architektur, Konventionen und Tooling.
> **⚠️ Keep updated!** Immer wenn du Architektur, Dateien, Konventionen oder das Tool-System
> änderst, dieses Dokument aktualisieren.
>
> **Purpose**: Verhaltensregeln & Architektur für KI-Assistenten und Entwickler an SSH Central.

# AGENTS.md

## Projekt

- **Produkt**: SSH Central — Open-Source SSH-Client & SFTP-Manager (Ersatz für Termius).
- **Autor/Inhaber**: Alexander Koch — https://www.alexanderkoch.dev/
- **Lizenz**: GPL-3.0-only (keine Closed-Source-Abspaltungen, Copyright-Header behalten).
- **Zielplattformen**: Windows 10/11, Linux (AppImage + deb). Kein macOS (Scope).

## Monorepo (pnpm + Turborepo)

Workspace-Pakete (`pnpm-workspace.yaml`):

| Pfad                     | Zweck                               | Kontext                    |
| ------------------------ | ----------------------------------- | -------------------------- |
| `apps/desktop`           | Electron Main + Preload             | Node (Main-Process)        |
| `apps/renderer`          | React + MUI Frontend                | Renderer (sandboxed, Vite) |
| `packages/ssh-core`      | ssh2 Verbindungs- & Session-Manager | Node only                  |
| `packages/sftp`          | SFTP-Transfer-Engine                | Node only                  |
| `packages/vault`         | KeePass/KDBX-Tresor (kdbxweb)       | Node only                  |
| `packages/ipc-contracts` | Geteilte Typen & IPC-Verträge       | Node + Renderer            |
| `packages/ui`            | Geteilte React-Komponenten & Theme  | Renderer only              |

**Scope-Name**: `@ssh-central/*` (z.B. `@ssh-central/vault`).

## Kern-Architektur & Security-Regeln (wichtig!)

1. **Renderer ist unsicher (sandboxed)**. Er enthält NIE Secrets, nie ssh2, nie das Vault,
   nie Dateizugriff. Der Renderer kommuniziert ausschließlich über typisierte IPC
   (`packages/ipc-contracts`) mit dem Main-Process.
2. **Vault & Keys & SSH/SFTP liegen NUR im Main-Process** (`apps/desktop`, `packages/*`).
   Das Vault wird nach Unlock im Speicher des Main-Process entschlüsselt gehalten und bei
   Auto-Lock oder Quit verworfen. Passwörter/Private-Keys niemals an den Renderer senden,
   außer es ist für eine Verbindung unvermeidbar (dann nur für die Dauer des Verbindungsaufbaus).
3. **Sensitive Streams** (Terminal-Daten, SFTP) über `MessageChannel`/`MessagePort`
   übertragen (structured-clone, hoher Durchsatz) statt über Einzel-Events.
4. **KDBX-Vault**: Dateien `userData/vaults/<name>.kdbx` (aktive Datenbank in `vault-config.json`). Master-Passwort
   wird vom User eingegeben; KDF = Argon2id, mindestens 256 MiB/3/4 (siehe unten). Datei ist mit KeePassXC interoperabel.
   Niemals `.kdbx`-Dateien committen (siehe `.gitignore`).
5. **Performance ist ein Muss**: virtualisierte Listen (`react-virtuoso`), xterm WebGL-Renderer,
   konfigurierbare SFTP-Parallelität, kein unnötiges Re-Rendering.

## Hosts im Tresor & mehrere Geraete

- **Hosts liegen in der `.kdbx`** (`packages/vault/src/host-entries.ts`): ein Eintrag je Host unter
  `SSH Central App/Hosts`, JSON im geschuetzten Feld `SSHCentralHost`, KDBX-UUID aus der Host-ID abgeleitet.
  Erkannt wird ein Host am Feld, nicht an der Gruppe. `listEntries()` und alle `vault:entry*`-Wege blenden
  Hosts aus.
- **`HostStore`** (`services/host-store.ts`) liest immer den AKTIVEN Tresor (`activeVault()`), haelt keine Kopie
  und liefert gesperrt eine leere Liste. Nie `vault.underlying` festhalten: die Instanz wechselt mit der Datenbank.
- **Geraetelokal** bleibt nur `lastSftpDir` (`host-local-state.json`); es aendert sich beim Blaettern und darf
  keinen Tresor-Schreibvorgang ausloesen.
- **Uebernahme der alten `hosts.json`**: `importLegacyHosts()` laeuft in `vault:unlock`/`vault:create`, BEVOR der
  IPC-Aufruf antwortet, und wirft nie. Reihenfolge: Tresor speichern -> `hosts.json.backup` -> `hosts.json` kuerzen.
  Nicht zuordenbare Hosts (Passwort liegt in einem anderen Tresor) bleiben dort und sichtbar. Eine unlesbare
  `hosts.json` wird nie ueberschrieben.
- **Jede Tresor-Aenderung laeuft ueber `KdbxVault.mutate()`**: Datei pruefen, fremde Aenderungen einmischen
  (`kdbx-merge.ts`), dann schreiben; Fehler stellen den gespeicherten Stand wieder her. Keinen zweiten
  Schreibweg daneben bauen. Bestehende Eintraege nur ueber `changeEntry`/`removeEntry` aendern: KDBX speichert ganze
  Sekunden, ohne streng steigende Zeiten verliert `Kdbx.merge()` Aenderungen.
- **KDF-Staerke** (`packages/vault/src/kdf.ts`, einzige Stelle: `KDF_TARGET`): neue Tresore, Passwortwechsel und
  `strengthenKdf()` heben Argon2 mindestens auf das Ziel, senken nie und fassen AES-KDF nicht an. `strengthenKdf()`
  laeuft in `vault:unlock`/`vault:create` NACH `importLegacyHosts()` (deren Schreibvorgang ist dann noch billig) und
  darf den Unlock nie scheitern lassen. Beim Merge gilt je Wert der staerkere (`adoptHeader`). Die Standardwerte
  von kdbxweb (1 MiB) nie direkt verwenden. Begruendung: `docs/security.md`.
- **Dateien ersetzen** (tmp + rename) nur mit `renameWithRetry` aus `@ssh-central/vault`: Virenscanner und
  Sync-Programme halten Dateien unter Windows kurz fest (EPERM/EBUSY). Schreibende IPC-Handler laufen durch
  `withCauseLogging`, sonst fehlt die technische Ursache im Protokoll.
- **Jeder Tresor-Schreibvorgang kostet rund 0,5 s** (keine abgeleiteten Schluessel cachen): nichts Haeufiges im Tresor
  speichern, Speichern-Buttons waehrenddessen sperren. `before-quit` wartet auf laufende Schreibvorgaenge
  (`pendingVaultAccess`).
- **Tests** nutzen billige Werte ueber `testOnlyKdfTarget` (`cheapVault()` bzw. `CHEAP_VAULT`). Produktivcode setzt die
  Option nie; je ein Test in `vault` und `desktop` prueft die echten Werte am Dateikopf.
- **Renderer**: `vault-store` laedt die Hosts beim Entsperren und verwirft sie bei Sperren/Wechsel (`reset()`).
- Nutzer-Erklaerung: README, Abschnitt "Ein Tresor auf zwei Geraeten".

## Plugin-System

- Plugins (Installation per GitHub-Link oder ZIP) erweitern/ueberschreiben Main-Logik. Siehe
  `docs/plugins.md` (Nutzer-Anleitung) und `docs/plugin-development.md` (vollstaendige,
  LLM-taugliche Entwickler-Doku mit kompletter API-Referenz).
- Kern: `apps/desktop/src/main/plugin/` (`plugin-manager.ts` laedt Plugins aus `userData/plugins`,
  verdrahtet Hooks; `plugin-id.ts` validiert IDs + Pfad-Containment; `unzip.ts` entpackt ZIPs mit
  Zip-Slip-Schutz).
- **Vertrauensmodell**: Plugins sind nativer Erweiterungscode im Main-Process (Node-Rechte).
  SDK-Berechtigungen begrenzen nur die Plugin-API, **nicht** die Node-Rechte — keine Sandbox.
- **Freigabe vor Ausfuehrung**: Plugin-Code wird erst nach Zustimmung geladen (`consent.json`);
  `approve(name)`/`deny(name)` + IPC `plugins:approval:approve`/`:deny`. Manifest-`permissions`
  sind nur eine Anfrage; wirksam sind ausschliesslich erteilte Rechte. Updates mit zusaetzlichen
  Berechtigungen verlangen erneute Zustimmung (App-Update: in der Vorschau; ZIP: Freigabe erlischt).
  Eine Installation per Link erteilt die Code-Freigabe und aktiviert das Plugin.
- **Option „Berechtigungen automatisch erlauben“** (pro Plugin, `options.json`, Default aus,
  IPC `plugins:options:set`, Schalter je Plugin im `PluginsDialog`): ueberspringt `askPermission`
  und erteilt die angefragte Permission direkt — die Code-Freigabe (`consent.json`) bleibt
  davon unberuehrt.
- **Pfad-Haertung**: Plugin-IDs muessen `[a-z0-9][a-z0-9_-]{0,63}` entsprechen (kein Scope,
  keine reservierten Namen); `main`/`ui.entry` und alle Verwaltungsziele sind auf das
  Plugin-Verzeichnis begrenzt. Installation laeuft ueber Staging + atomaren Austausch mit
  Rollback. Regressionstests: `apps/desktop/tests/plugin-security.test.ts`.
- **Installation/Updates ueber GitHub-Releases** (Design: `docs/design/plugin-updates.md`):
  - Module in `main/plugin/`: `plugin-repo.ts` (Links/`repository` auswerten), `plugin-sources.ts`
    (gepinnte Quelle, `sources.json`), `github-http.ts` + `electron-http.ts` (Weiterleitungen selbst
    pruefen), `github-releases.ts` (Release, Asset, SHA-256), `github-token-store.ts`,
    `remote-installer.ts` (Tickets), `plugin-update-checker.ts`, `plugin-swap.ts` (Austausch +
    Aufraeumen), `require-cache.ts`, `serial-queue.ts`. IPC: `ipc/plugin-remote.ipc.ts`.
  - Kanaele: `plugins:remote:prepare|commit|cancel`, `plugins:updates:check`,
    `plugins:token:status|set|clear`. Der Renderer bekommt nur `PluginRemoteErrorCode`.
  - Regeln: `prepare` fuehrt nie Plugin-Code aus. Jedes Ticket wird eingeloest oder mit `cancelRemote`
    verworfen; nur bei `busy` bleibt es gueltig. Der Token geht nur an `api.github.com`, nie in Logs
    oder IPC-Antworten. Updates kommen nur aus der gepinnten Quelle.
  - Jeder Installationsweg geht durch `PluginManager.installPackage` (behaelt `data/`, Aktiv-Zustand und
    Optionen; synchroner Ladefehler -> alter Stand). Keinen zweiten Weg daneben bauen.
- API (`register(api)`): `hooks.resolveConnectionConfig`, `events.on` (global oder typisiert
  pro Channel), `tabs.register`, `services.hosts.list/get` (`'hosts'`), `ssh.exec` (`'exec'`,
  optional `stdin`, Output-Limit 256 KiB), `ssh.listSessions` + `ssh.openSession`/`ssh.run`/
  `ssh.closeSession` (persistente Shell-Session) + `terminal.*` (`'terminal'`), `sftp.*` inkl.
  `list`/`stat`/`mkdir`/`rename`/`remove` (rekursiv)/`readFile`/`writeFile` (max. 10 MiB,
  `'sftp'`), `windows.*`, `settings.getAll` (`'settings'`), `log`.
  Plugins sind **CommonJS**-Module und laufen mit Node-Rechten im Main (eigene Netzwerk-Server
  moeglich). Referenz: `docs/plugin-development.md`.
- **Plugin-Shell-Sessions** (`plugin/shell-session.ts`): Kommando und Marker gehen als EINE Gruppe an die Shell
  (`{ ...; }; printf`), der Marker ist eine unsichtbare OSC-Sequenz. Nie in eine eigene Zeile trennen: sudo und
  lesende Kommandos verschlucken ihn sonst. `windows.attachSession` haengt ein Fenster an; Fenster-Eingaben laufen ueber
  `SshService.writeInput` und sind ausserhalb laufender Kommandos gesperrt.
- Renderer: gesamter Zustand in `store/plugins-store.ts` (Liste, Vorgang, Vorschau, Updates, Hinweise).
  `features/plugins/PluginHost.tsx` haengt in `App.tsx` und damit auch bei gesperrtem Tresor: Start-Check,
  `PluginsDialog`, `PluginPreviewDialog`, `PluginDialogHost`. `PluginUpdateNotice` liegt als Kind im
  `NotificationsContainer`, NICHT im Notification-Slice (dessen 5er-Grenze wuerde ihn verdraengen).
  `PluginTokenSection` steht im Bereich "Updates" der User-Settings. Plugin-Tabs: `PluginPanel.tsx` +
  `Workspace.tsx`. IPC-Kanaele: `plugins:*` in `ipc-contracts`.
  Fehler- und Berechtigungstexte sind in `i18n/{de,en}/plugins.ts` per `Record<...>` erschoepfend: ein
  neuer Code ohne Text bricht den Typecheck.

## Git-Workflow

- **Standard-Branch**: `develop` (Integrationsbranch). Aenderungen nur per PR.
- Feature-Branches: `feature/<kürzel>` (von `develop` abgezweigt, per PR gemerged).
- Releases: `release/<version>` (von `develop`), per PR nach `develop` + Tag `v<version>` auf dem Merge-Commit. Einen Branch `main` gibt es nicht.
- **Commits**: Conventional Commits (`feat:`, `fix:`, `refactor:`, `docs:`, `build:`, `chore:`).
- **Keine automatischen Versions-Bumps ohne expliziten User-Wunsch.**
- **CI/CD**: ein Workflow (`.github/workflows/build.yml`). PR -> Checks (typecheck, lint,
  test:coverage, build, Pruefung der gepackten App auf Windows + Linux); Push auf `develop`/`main` -> zusaetzlich Installer
  als Artifact; Tag-Push `vX.Y.Z` -> GitHub-Release mit Installern **und** Update-Metadaten
  (`latest*.yml`, `*.blockmap` - ohne die findet electron-updater kein Update).
  Kompletter Ablauf inkl. Fehlerbilder: `docs/releases.md`.
- **Develop-Pre-Releases (Kanal `dev`)**: jeder Push auf `develop` veroeffentlicht nach den
  Checks ein GitHub-**Pre-Release** (`prerelease: true`, Tag `v<version>-dev.<GITHUB_RUN_NUMBER>`,
  Titel `Develop <version>`, Notes mit Commit-Link + allen PRs seit dem letzten Stable) mit den Kanal-Dateien `dev.yml` /
  `dev-linux.yml` (+ `*.blockmap`). Version ist die **naechste Patch-Version** der Basis aus
  `package.json` + `-dev.<run>` (z. B. `1.6.0` -> `1.6.1-dev.80`, per `scripts/develop-version.mjs`
  berechnet) und damit immer neuer als das aktuelle Stable; sie wird nur im CI-Runner gesetzt,
  nie in `package.json` committet. Stable-Dateien (`latest*.yml`) bleiben unberuehrt. Ein Schritt im
  Linux-Job loescht alte Develop-Pre-Releases bis auf die neuesten 5 inklusive Tag - nur Tags
  nach Muster `v<x.y.z>-dev.<run>` **und** `prerelease == true`, Stable wird nie angefasst.
  Die Kanal-Umschaltung in der App ist ein separates Issue. Details: `docs/releases.md`
  (Abschnitt "Develop-Kanal").

## Verbindungen & SFTP-Dateimanager (wichtige Lehren)

- **TOFU laeuft im `hostVerifier`** (`packages/ssh-core/src/connection-manager.ts`), also
  WAEHREND des Handshakes. Niemals auf das ssh2-Event `hostkeys` warten, bevor `client.connect()`
  aufgerufen wurde: Das Event kommt erst nach der Authentifizierung (und nur von OpenSSH) - der
  Aufbau lief dadurch zwangsweise 15 s in einen Timeout und der Fingerprint war immer `undefined`.
- **Verbindungen sind refcount-verwaltet.** `acquire` erhoeht, `release` gibt frei und beendet den
  Client erst beim letzten Nutzer. Services duerfen `client.end()` NICHT selbst aufrufen (sonst
  kappt das Schliessen eines Fensters die geteilte Verbindung eines anderen). Schlaegt der
  Kanal-Aufbau (`shell`/`exec`/`sftp`) fehl, muss der Aufrufer `release` nachziehen.
- **Drag & Drop** (`apps/renderer/src/features/sftp/drag-payload.ts`): `dataTransfer.getData()` ist
  im `drop`-Handler unter Windows/Chromium nicht zuverlaessig - die Nutzlast wird zusaetzlich in
  einem Modul-Zustand gehalten (`setDragPayload`/`readDragPayload`/`clearDragPayload`). `dragenter`
  UND `dragover` muessen `preventDefault()` aufrufen. Drops aus dem Betriebssystem liefern Pfade
  ueber `window.api.fs.pathForFile` (`webUtils.getPathForFile` im Preload, da `File.path` ab
  Electron 32 fehlt). Transfer-Fehler immer sichtbar machen (`setError`) - ein stiller Rejection
  sieht fuer den Nutzer wie "Drag & Drop tut nichts" aus.
- **Listen umsortieren** (`components/reordering/`, Hosts/Passwoerter/Keys): Reihenfolge als IDs in
  `VaultSettings.listOrder`. Sie steht wie `fileOpeners` nicht im Settings-Schema, deshalb validiert
  `VaultSettings.sanitize` beide eigens; Schluessel ohne Definition verwirft der allgemeine Sanitizer still.
  Speichern nur ueber `settings-store.saveListOrder` (sofort sichtbar, ein Schreibvorgang zur Zeit, Ruecknahme bei
  Fehler). `VaultSettings.update` wendet jede Aenderung auf den Stand aus der Datei an, nie auf die Kopie vom Entsperren.
- **Pane-Aktionen sind reine Icon-Buttons mit Tooltip** (`features/sftp/SelectionActions.tsx`,
  fuer beide Seiten dieselbe Komponente). Die Panes sind zu schmal fuer Textbuttons.
  "Herunterladen zu ..." nutzt `dialog:saveFile` (eine Datei) bzw. `dialog:pickFolder` (mehrere
  Eintraege/Ordner).
- **Windows-Volume-Namen** (`fs.ipc.ts`) kosten einen PowerShell-Start: gecacht (60 s TTL),
  dedupliziert, beim App-Start vorgewaermt; Laufwerksbuchstaben werden parallel geprueft.

## UI nur mit MUI (Pflicht)

- **Kein rohes HTML in JSX** (`apps/renderer`, `packages/ui`): nur MUI- und eigene Komponenten. Wird ein bestimmtes
  Element gebraucht, ueber MUI rendern: `<Box component="form">`, `<Typography component="code">`. Das gilt auch fuer
  Container fremder Bibliotheken (`<Box ref>`).
- ESLint erzwingt das (`no-restricted-syntax` in `eslint.config.mjs`), ohne Ausnahmen.
- `Typography` in Fliesstext braucht `variant="inherit"`, sonst setzt es Schriftgroesse und Zeilenhoehe neu.
- Gestaltung ueber `sx` und das Theme, nicht ueber `style` oder eigene CSS-Dateien.

## i18n (Pflicht)

- **Voller DE/EN-Support**: Alle sichtbaren Texte ueber `useTranslation().t('key')` ausgeben, auch Tooltips,
  `aria-label`, Platzhalter und Benachrichtigungen. Ausserhalb von React: `useSettingsStore.getState().t('key')`.
  ESLint meldet feste Texte (`hardcodedText` in `eslint.config.mjs`).
- Woerterbuecher: `apps/renderer/src/i18n/{de,en}/*.ts` (flache dotted Keys, je Bereich eine Datei).
- **Bei jeder UI-Aenderung neue Strings in BEIDEN Sprachen pflegen.** `t()` nimmt nur vorhandene Schluessel
  (`TranslationKey`); ein fehlender Schluessel oder eine fehlende Uebersetzung bricht den Typecheck.
- **Platzhalter** als zweites Argument: `t('update.body', { version })`, nie `.replace()` oder zusammengesetzte
  Saetze. Einzahl und Mehrzahl sind eigene Schluessel (`...One`/`...Many`). Datum und Uhrzeit mit `locale` formatieren.
- **Fehler aus dem Main-Process** (`ipc-contracts/src/app-error.ts`): Was beim Nutzer ankommt, traegt einen Code:
  `new VaultError(withErrorCode('Eintrag nicht gefunden.', 'vault.entryMissing'))`. Der Code steht in der Meldung,
  weil Electron nur diese uebertraegt. Texte stehen in `i18n/{de,en}/errors.ts` (erschoepfend per `Record`), angezeigt
  wird nur ueber `errorText(error, t)`. Meldungen von Betriebssystem und SSH-Server bleiben im Original.
- Schluessel aus dem Settings-Schema sind dort `string`; dass sie existieren, prueft `tests/i18n.test.ts`.
- Neue UI-Features (Command Runner, Palette, Session-Farben) haben eigene Woerterbuecher
  `i18n/de/commands.ts` + `i18n/en/commands.ts` (in `de.ts`/`en.ts` gemerged).

## Quick-Win-Features (v1.3)

- **Multi-Host Command Runner** (`ssh:exec`, `packages/ssh-core/src/command-runner.ts`):
  fuehrt ein nicht-interaktives Kommando auf einer geteilten Verbindung aus (Multiplexing),
  liefert Output + Exit-Code. UI: `features/command-runner/MultiCommandDialog.tsx` (aus
  HostsView-Button + Command Palette oeffenbar). Reine Formatierung in `format.ts` (getestet).
- **Clipboard-Guard** (`apps/renderer/src/lib/clipboard-guard.ts`): kopiert ein Vault-Secret
  ueber `vault:entryGet` und entfernt es nach einer konfigurierbaren Zeit wieder aus der
  Zwischenablage (Vault-Setting `clipboardClearSeconds`, Default 10 s, 0 = nie). Das Leeren
  laeuft ueber `clipboard:*` im Electron-Main-Process (zuverlaessig auch ohne Renderer-Fokus).
  Nutzt injizierbare Clipboard-/Timer-Ports fuer Tests. Jeder Copy-Vorgang fragt vorher im
  `CopyPasswordConfirmDialog` nach.
- **Command Palette** (Strg+P): fuzzy-Suche ueber Hosts (connect/SFTP), Tresor-Passwoerter
  (kopieren) und Aktionen (View-Wechsel, Runner). Logik in `palette-utils.ts` (getestet),
  Zustand in `store/palette-store.ts` + `store/workspace-store.ts`.
- **Session-Name + Farbe**: `features/terminal/SessionBar.tsx` im Terminal-Fenster; Name wird
  via `window:setTitle` auch im OS-Fenstertitel angezeigt. Metadaten transient in
  `store/session-meta-store.ts` (pro sessionId, wird beim Schliessen aufgeraeumt).
- Neue IPC-Kanaele: `ssh:exec`, `vault:entryGet`, `window:setTitle`, `clipboard:*`, `update:*`
  (alle in `channels.ts`).
- **GitHub-Update-Check**: `services/release-checker.ts` fragt beim App-Start nicht-blockierend
  den letzten Release ab (Semver-Vergleich, `isNewerVersion` testbar, still bei Offline/API-Fehler).
  Renderer fragt `update:check` einmalig pro Start ab und zeigt bei einem neueren Release den
  `UpdateDialog`.
- **In-App-Update (electron-updater)**: `services/auto-updater.ts` (`AutoUpdateService`) laedt und
  installiert das Update. Klare Aufgabenteilung: `ReleaseChecker` **erinnert**, `AutoUpdateService`
  **liefert**. Der Updater ist als schlanker `UpdaterPort` injiziert (ohne electron-updater-Typen)
  und damit ohne Electron-Harness testbar; `isAutoUpdateSupported()` ist eine reine Funktion.
  - Unterstuetzt: Windows-NSIS-Installation, Linux-AppImage (`process.env.APPIMAGE`).
    Nicht unterstuetzt: `.deb` (Paketmanager) und Dev-Modus (`app.isPackaged === false`) ->
    `UpdateCheckResult.canAutoUpdate === false`, die UI faellt auf `update:open`
    (`shell.openExternal`, Release-Seite) zurueck.
  - Kein stiller Hintergrund-Download (`autoDownload = false`); der User entscheidet im Dialog.
    Fortschritt wird ueber `update:state` an alle Fenster gepusht, `update:install` schliesst
    Sessions + sperrt den Tresor und startet dann neu.
  - Packaging-Voraussetzung: `publish: github` in `electron-builder.yml` (erzeugt `app-update.yml`
    in der Installation und `latest*.yml` + `*.blockmap` als Release-Assets). Artifact-Namen sind
    bewusst leerzeichenfrei, sonst weicht der GitHub-Asset-Name von `latest.yml` ab (404).
  - **Update-Kanal** (`updateChannel: 'stable' | 'dev'`, UserSetting):
    `updaterChannelConfig`/`applyUpdateChannel` setzen `channel` (`latest`/`dev`),
    `allowPrerelease` (`false`/`true`) und `allowDowngrade = false`; der `ReleaseChecker` filtert
    Pre-Releases bei `'stable'` und beruecksichtigt `-dev.<n>`-Pre-Releases bei `'dev'`.
    `isNewerVersion` vergleicht SemVer-Pre-Releases korrekt. IPC `update:checkNow` loest nach
    einem Kanalwechsel einmalig einen Check im neuen Kanal aus; `app:version` liefert
    `app.getVersion()` an den Renderer.
    **Standardkanal ohne gespeicherte Einstellung**: Dev-Build (`app.getVersion()` mit
    `-dev.<n>`) -> `dev`, sonst `stable` (`resolveUpdateChannel`/`defaultUpdateChannel` in
    `services/update-channel.ts`); ein explizit gespeicherter Kanal gewinnt immer. Der Standard
    wird nicht persistiert (`UserSettings` spart `updateChannel` in `user-settings.json` aus,
    solange der User ihn nicht waehlt).
  - Release-/CI-Ablauf vollstaendig dokumentiert in `docs/releases.md`.
- **Einstellungen** sind schema-getrieben (`packages/ipc-contracts/src/setting-definitions.ts`):
  - `UserSettings` -> `%APPDATA%/@ssh-local/user-settings.json` (geräteweit; Theme/Sprache sind schon
    auf dem Login-Screen verfuegbar via `UserSettingsDialog`).
  - `VaultSettings` -> dedizierter KDBX-Eintrag "SSH Central App/Settings" (pro .kdbx, portabel).
  - Beide erben von der `SettingsProvider`-Basisklasse (`apps/desktop/src/main/services/settings-provider.ts`,
    atomar + validiert). Der Renderer haelt nur einen reaktiven IPC-Mirror
    (`store/settings-store.ts`, Namespaces `user`/`vault`, kein localStorage mehr).
  - UI: atomare `SettingComponent`/`SettingSectionComponent`/`SettingsRenderer`
    (`apps/renderer/src/components/settings/`), Dialoge `UserSettingsDialog`/`VaultSettingsDialog`.
    Es gibt kein separates allgemeines Einstellungsfenster mehr: der ausklappbare Bereich "Updates"
    (`UpdatesSection.tsx`, gemeinsame Logik `useUpdateChannelSettings.ts`/`useInstalledVersion.ts`,
    reine Kanal-Logik in `app-settings.ts`: installierte Version + Update-Kanal) ist Teil der
    geraeteweiten User-Settings und damit im Hauptfenster `Workspace.tsx` und auf dem
    Login-Screen `VaultGate.tsx` auch bei gesperrtem Vault erreichbar.
    Der Button "Nach Updates suchen" prueft manuell im aktuellen Kanal (Button waehrend der
    Pruefung gesperrt, keine parallelen Checks) und zeigt Update verfuegbar (`UpdateDialog`),
    "Du bist auf dem neuesten Stand" oder eine Fehlermeldung.
  - Wirkung im Main (Auto-Lock, SFTP-Parallelitaet) wird beim Setzen/Unlock angewandt.
  - Das generische Muster dahinter (Definition, UI-Contract, Sanitizer, Type-Mapping) ist
    framework-agnostisch beschrieben in `docs/settings-schema-concept.md`.

## Konventionen

- **Sprache**: TypeScript, strict mode. Keine Emojis in Code/Docs/Configs.
- **Naming**: funktionsbasiert & kontextbewusst — niemals Projekt-/Scope-Namen wiederholen.
  Booleans mit `is`/`has`/`should`-Präfix. Selbst-dokumentierende Namen (keine Abkürzungen).
- **Formatierung**: Prettier (2 Spaces, single quotes, LF, Zeilenbreite 120) — konfiguriert in
  `.prettierrc.json`, generierte Artefakte in `.prettierignore`. Siehe auch `.editorconfig`.
  `pnpm format` laeuft repo-weit; im Rahmen einer Aenderung nur die eigenen Dateien formatieren
  (`pnpm exec prettier --write <datei>`), sonst entstehen hunderte fremde Diffs.
- **Tests**: Vitest pro Paket (`pnpm --filter <pkg> test`). Tests liegen **separat** im Ordner
  `tests/` je Paket (nie in `src`), damit der Produktions-Build (`tsc -p tsconfig.json`, `include: src`)
  keine Testdateien nach `dist`/`out` kompiliert. Vitest-Configs filtern auf `tests/**/*.test.ts`;
  Typcheck der Tests ueber `tsconfig.test.json` (`typecheck`-Skript prueft src UND tests). Die Suite
  deckt Kernlogik + Security ab:
  `vault` (KDBX + Keychain/Fingerprints), `ssh-core` (TOFU `verifyHostKey`), `sftp`
  (TransferManager), `desktop` (Path-Guards, HostStore, Credential-Resolver), `renderer`
  (Sortier-/Filter-Pure-Funktionen). Reine Logik wird als exportierte Funktion getestet,
  um ohne Electron/React-Harness auszukommen.
- **Coverage**: `pnpm test:coverage` (Turbo) erzeugt je Paket einen v8-Coverage-Bericht
  (`text`/`html`/`json-summary` in `coverage/`) und erzwingt die **Thresholds aus den jeweiligen
  `vitest.config.ts`** (No-Regression-Ratchet). Aktuell (287 Tests): **vault ~91%**, **ssh-core
  ~96%** (connection-/session-/command-runner mit ssh2-Client-Mock), **sftp ~90%** (sftp-engine 100%),
  **desktop ~61%** (ssh-service ~97%, vault-service ~96%, release-checker/Semver getestet,
  vault-ipc/Unlock-Backoff 87%, openers 91%, app://- und plugin://-Protokoll inkl. Path-Traversal
  86-87%, windows + session-windows 77-93%; verbleibend: dünne IPC-Registrierung
  `fs/hosts/ssh/sftp/plugins.ipc` + `index.ts`-Glue), **renderer ~23%** (Stores/i18n 100%,
  useSftpActions/SFTP-Logik, FilePane 46%, VaultGate-Login 46%, Settings-Komponenten + Clipboard-Guard
  - Settings-Flow per jsdom; verbleibend: reine MUI-Präsentations-Views SftpView/HostsView/Terminal/
    Dialoge).
    **Strategie (risikoorientiert, bewusst):** Sicherheits- und Geschäftslogik ist priorisiert
    abgedeckt; die verbleibenden Lücken sind dünne Präsentation/Glue mit geringem Risiko-Zugewinn
    bei hohem Harness-Aufwand und sind als Backlog in `docs/roadmap.md` verankert. Thresholds erst
    anheben, wenn die Abdeckung real steigt.
- **Test-Fixtures fuer Settings**: Objekte vom Typ `UserSettingsValues` / `VaultSettingsValues`
  IMMER aus `USER_SETTINGS_DEFAULTS` / `VAULT_SETTINGS_DEFAULTS` (aus `ipc-contracts`) ableiten
  (`{ ...USER_SETTINGS_DEFAULTS, theme: 'light' }`) und nie von Hand nachbauen. Handgeschriebene
  Literale driften bei jedem neuen Setting auseinander und brechen den Typecheck (genau so ist
  der CI-Lauf zu `e75bf13` rot geworden).
- **Einträge bearbeiten**: Einheitliches Muster für Hosts, Passwörter, SSH-Keys und künftige
  Eintragstypen (Liste, Dialog, Speichern/Abbrechen, Kopieren mit/ohne Bestätigung,
  Clipboard-Guard, Validierung im Main, i18n, Command Palette) mit Aktionsmatrix je Typ:
  `docs/editing-entries.md`. Code map der Dateien aus Issue #7:
  `apps/renderer/src/features/vault/KeyEditDialog.tsx` (Key-Dialog) mit ausgelagerten
  Feldkomponenten `KeyPublicInfo.tsx`, `PrivateKeyEditor.tsx`, `PassphraseEditor.tsx`,
  `apps/renderer/src/features/vault/key-edit.ts` (Update-Request, pure),
  `apps/renderer/src/features/vault/CopyPasswordConfirmDialog.tsx`
  (`kind: 'password' | 'privateKey'`), `apps/desktop/src/main/context-menu.ts`
  (Einfügen-Kontextmenü), `packages/vault/src/keychain.ts` (`validateSshKey`),
  `packages/ipc-contracts/src/vault.ts` + `channels.ts` (`vault:keyUpdate`,
  `vault:keyCopyPrivate`), `apps/desktop/src/main/services/clipboard-guard.ts`
  (Main-seitiger Clipboard-Guard für Secrets, die den Renderer nie verlassen),
  `apps/renderer/src/features/command-palette/palette-utils.ts` (Keys in der Palette).
- **Ordner**: `src/` je Paket mit klarer Trennung (`src/main`, `src/preload` in Desktop).

## Commands (Root)

| Command              | Zweck                                               |
| -------------------- | --------------------------------------------------- |
| `pnpm install`       | Deps installieren                                   |
| `pnpm dev`           | Electron + Renderer (Hot Reload)                    |
| `pnpm build`         | Alle Pakete + Apps bauen                            |
| `pnpm package`       | Installer bauen (Windows NSIS / Linux AppImage+deb) |
| `pnpm test`          | Vitest für alle Pakete                              |
| `pnpm test:coverage` | Vitest mit v8-Coverage + Thresholds (No-Regression) |
| `pnpm typecheck`     | TypeScript-Prüfung aller Pakete                     |
| `pnpm lint`          | ESLint                                              |
| `pnpm verify`        | Ganze CI-Suite ohne Turbo-Cache (`--force`)         |
| `pnpm format`        | Prettier schreiben                                  |

## Dev-Modus & Troubleshooting (wichtig)

- `pnpm dev` = `concurrently` startet **Renderer-Vite** (`127.0.0.1:5173`) + **electron-vite dev**.
  Der Electron-Teil läuft über `scripts/run-electron-dev.mjs`, der `ELECTRON_RUN_AS_NODE`
  aus der Umgebung entfernt — sonst startet Electron als Node-Prozess und crasht
  (`electron.protocol is undefined`, V8-Snapshot-Assertion).
- Vite-Dev-Server muss auf `127.0.0.1` (nicht `::1`) laufen; `wait-on tcp:` statt `http://`.
- **Workspace-Pakete sind ESM-only** (`"type":"module"`). Der Electron-Main/Preload läuft als
  CJS → die `@ssh-central/*`-Pakete werden beim electron-vite-Build **eingebündelt**
  (`electron.vite.config.ts`: `externalizeDepsPlugin({ exclude: workspacePackages })`).
  Native/Transitive Deps (`ssh2`, `kdbxweb`, `argon2`, `cpu-features`) bleiben extern
  und sind direkte Deps von `@ssh-central/desktop`.
- **Native Module duerfen unter Windows nur Systembibliotheken brauchen.** Die Visual-C++-Laufzeit
  (`vcruntime140*.dll`) fehlt auf vielen PCs; `@node-rs/argon2` lud dort nicht und der Tresor blieb zu.
  Deshalb `argon2` (Laufzeit statisch gelinkt). `scripts/verify-package.mjs` prueft das als
  `afterPack`-Hook an der gepackten App, siehe `docs/releases.md`. `argon2` wird nie lokal gebaut
  (`allowBuilds: false`, `patches/` entfernt `binding.gyp`); beim Versionssprung den Patch erneuern.
- **Production-Renderer** wird über ein Custom-`app://`-Protocol serviert (`src/main/protocol.ts`),
  weil Vite ES-Module nicht über `file://` laden kann. Handler liest per `fs.readFile` (asar-bewusst).
- **ssh2 natives Crypto-Binding** (`cpu-features`) braucht VS "Desktop development with C++";
  ohne läuft Pure-JS-Fallback.

## Quality-Standards (gilt immer)

1. **Ownership**: Aufgabe zu 100% liefern; Build/Tests/Lint selbst verifizieren.
2. **Surgical edits**: `edit_file`/`insert_in_file` statt `write_file` bei bestehenden Dateien.
3. **Keine toten Imports/Code**, `console.log` entfernen.
4. **Fehlerbehandlung**: Jede async-Operation try/catch mit aussagekräftigen Meldungen.
5. **Resourcen**: Event-Listener, Timer, Streams immer sauber aufräumen (keine Leaks).
6. **Security**: Eingaben validieren; Pfade mit Safe-Path-Guard prüfen; keine Hardcoded Secrets.
7. **Keine Version-Bumps/Commits/Tags ohne expliziten User-Wunsch.**
8. **Living Documents pflegen**: `AGENTS.md`, `ARCHITECTURE.md`, `.clinerules`. `CHANGELOG.md` nur im
   Release-Branch ändern; PRs beschreiben die Änderung im Feld „Changelog“ der PR-Vorlage.
9. **OSS-Metadaten**: `CONTRIBUTING.md` (Beitragsregeln), `SECURITY.md` (verantwortungsvolle
   Offenlegung), `CODE_OF_CONDUCT.md`, Issue-/PR-Templates unter `.github/` — bei Prozess- oder
   Strukturänderungen mitziehen.
