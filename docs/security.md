# Security-Design

Ziel: Ein sehr sicheres System zur Speicherung und Nutzung von SSH-Credentials (Passwörter &
Private Keys) unter Windows und Linux, entschlüsselt mit einem vom User gewählten Master-Passwort.

## Bedrohungsmodell

| Bedrohung                                             | Abwehr                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Diebstahl der Vault-Datei (Kopie der `.kdbx`-Datei)   | AES-256 + Argon2id (256 MiB, 3 Durchläufe, 4 Bahnen). Den Rest trägt das Master-Passwort: Eine kopierte Datei lässt sich offline und ohne Limit durchprobieren, siehe [Schlüsselableitung](#schlüsselableitung-argon2).                                                                                                                 |
| Passwort-Ausspähen im Renderer                        | Secrets leben im Main-Process; der Renderer ist sandboxed und hat keinen generischen Klartext-Zugriff. **Ausnahme:** ein bewusst ausgelöster Copy-/Anzeige-Vorgang (`vault:entryGet`) liefert genau ein Passwort an den Renderer, damit der Clipboard-Guard es kopieren kann — vorher per Dialog bestätigt, danach automatisch geleert. |
| Malware im Renderer (XSS)                             | `contextIsolation`, `nodeIntegration: false`, `sandbox: true`, CSP.                                                                                                                                                                                                                                                                     |
| Bösartiges/kompromittiertes Plugin                    | **Nicht abwehrbar** — Plugins laufen als nativer Code im Main-Process mit Benutzerrechten. Abgemildert durch: ausdrückliche Freigabe vor der ersten Ausführung, SDK-Berechtigungen (keine Sandbox), Pfad-Härtung, try/catch + Timeout-Guard. Nur vertrauenswürdige Plugins installieren.                                                |
| Keys im Klartext auf der Platte                       | Private Keys werden nur im Vault (verschlüsselt) gespeichert.                                                                                                                                                                                                                                                                           |
| Screen-Capture / HUD während Session                  | Optionale Warnung; Keys werden nie angezeigt.                                                                                                                                                                                                                                                                                           |
| Brute-Force des Master-Passworts                      | Gegen eine kopierte Datei: hoher Speicher- und Rechenaufwand je Versuch (Argon2id, 256 MiB). In der App: Rate-Limit pro Unlock-Versuch (exponentieller Backoff im Main-Process).                                                                                                                                                        |
| Manipulation von Systempfaden (z.B. via Renderer-XSS) | Destruktive FS-Ops (Loeschen/Umbenennen/Anlegen) sind fuer Dateisystem-Root und kritische Systemverzeichnisse gesperrt (`assertNotProtected`).                                                                                                                                                                                          |

## Vault (KDBX)

- **Format**: KeePass KDBX4, implementiert mit `kdbxweb`. Interoperabel mit KeePassXC.
- **Master-Passwort**: Mindestlaenge **12 Zeichen** (`MIN_MASTER_PASSWORD_LENGTH`, geteilt zwischen
  UI in `ipc-contracts` und Main-Enforcement in `packages/vault`).
- **KDF**: Argon2id (`kdbxweb.Consts.KdfId.Argon2id`), ausgefuehrt ueber die C-Referenzimplementierung
  im nativen Paket `argon2` (Prebuilt-Binary, kein Toolchain-Compile und keine Visual-C++-Laufzeit noetig).
  Laedt das Modul nicht, bleibt der Tresor zu; es gibt keinen Rueckfall auf eine schwaechere KDF.
  Werte und Umgang mit bestehenden Tresoren: [Schlüsselableitung](#schlüsselableitung-argon2).
- **Verschlüsselung**: AES-256 (KDBX4-Default) oder ChaCha20.
- **Brute-Force-Throttle**: Nach 5 Fehlversuchen beim Entsperren greift ein exponentiell wachsender
  Backoff im Main-Process; explizites Sperren setzt den Zaehler zurueck.
- **Speicherort**: `app.getPath('userData')/vaults/<name>.kdbx`.
- **Hosts**: ein Eintrag je Host in der `.kdbx`, Daten im geschützten Feld `SSHCentralHost`. Adressen,
  Benutzernamen und Host-Key-Fingerprints sind damit verschlüsselt und bei gesperrtem Tresor nicht lesbar
  (früher Klartext in `hosts.json`). Über `vault:entry*` sind Hosts weder lesbar noch änderbar.
  Im Klartext bleiben: `host-local-state.json` (zuletzt geöffnetes SFTP-Verzeichnis je Host-ID),
  `hosts.json.backup` (einmalige Sicherung bei der Übernahme) und `hosts.json` für Hosts, die sich
  keinem Tresor zuordnen lassen. Keine dieser Dateien enthält Passwörter oder Keys.
- **Mehrere Geräte**: Vor jedem Schreiben wird die Datei mit dem zuletzt gelesenen Stand verglichen und eine
  fremde Änderung zusammengeführt. Lässt sie sich mit dem aktuellen Master-Passwort nicht öffnen, ist sie
  unlesbar oder eine andere Datenbank, wird nichts überschrieben.
- **Historie**: Beim Ändern eines Eintrags bleibt der vorige Stand in der Eintrags-Historie (wie in
  KeePassXC, höchstens `HistoryMaxItems`, Standard 10), Gelöschtes liegt im Papierkorb. Alte Passwörter und
  Keys bleiben also verschlüsselt in der Datei, bis sie in KeePassXC entfernt werden.
- **In-Memory-Lebenszyklus**:
  - Nach Unlock: entschlüsselte Credentials nur im Main-Process-Speicher.
  - Bei **Lock / Auto-Lock / Quit**: Referenzen auf Key-Material durch `wiping` (Überschreiben)
    und `null`-Assignment entfernen.
  - Keine Serialisierung von Secrets in Logs (`electron-log` filtert).

### Schlüsselableitung (Argon2)

Die Tresor-Datei wandert zwischen Geräten, Sync-Ordnern und Backups. Wer eine Kopie hat, kann das
Master-Passwort offline durchprobieren; Rate-Limits der App helfen dagegen nicht. Dann zählen nur die
Länge des Passworts und die Kosten je Versuch.

| Wert       | Mindeststärke (`KDF_TARGET`) | Bis 1.6.1-dev.106 | Untere Referenz: RFC 9106, zweite Empfehlung |
| ---------- | ---------------------------- | ----------------- | -------------------------------------------- |
| Speicher   | **256 MiB**                  | 1 MiB             | 64 MiB                                       |
| Durchläufe | **3**                        | 2                 | 3                                            |
| Bahnen     | **4**                        | 1                 | 4                                            |
| Zeit (CPU) | rund 450 ms                  | rund 2 ms         |                                              |

Gemessen auf 2 Kernen; auf schnelleren Rechnern kürzer. **Korrektur:** Frühere Fassungen dieses Dokuments
nannten die alten Werte „memory-heavy“. Das war falsch: Es waren die Standardwerte von `kdbxweb`, und
1 MiB bremst Grafikkarten kaum.

- **Fest statt einstellbar**: ein Wert in `packages/vault/src/kdf.ts`, keine Kalibrierung je Gerät (die Datei
  gehört zu mehreren Geräten) und keine Einstellung. Wer mehr will, erhöht die Werte in KeePassXC.
- **Einheit**: KDBX speichert den Speicher in Bytes, das Paket `argon2` erwartet KiB (rechnet `kdbxweb` um).
- **Bestehende Tresore** werden beim Entsperren einmalig angehoben (`KdbxVault.strengthenKdf`), ebenso beim
  Wechsel des Master-Passworts. Speicher und Durchläufe steigen jeweils mindestens auf das Ziel, stärkere Werte
  und die Variante (Argon2d/Argon2id) bleiben. Die Bahnen steigen nur mit, wenn ohnehin angehoben wird: Sie
  ändern nicht den Aufwand eines Rateversuchs, verkürzen aber die Wartezeit beim Entsperren.
- **AES-KDF** (auch KDBX 3) wurde bewusst in einem anderen Programm gewählt und bleibt unverändert; es gibt nur
  einen Hinweis im Protokoll. Umstellen geht in KeePassXC unter _Datenbank-Sicherheit → Verschlüsselungseinstellungen_.
- **Sicher gegen Datenverlust**: Das Ergebnis wird vor dem Ersetzen zur Probe mit denselben Zugangsdaten
  geöffnet. Scheitert etwas (Datei schreibgeschützt, Platte voll, zu wenig Speicher), bleibt die alte Datei
  bytegleich, der Tresor offen und normal speicherbar; der nächste Unlock versucht es erneut. Es entsteht
  keine schwache Sicherungskopie.
- **Zusammenführen schwächt nie**: Je Argon2-Wert gilt der stärkere von Datei und Speicher, und Argon2 wird nicht
  durch AES-KDF ersetzt, solange der Tresor offen ist.
- **Ältere App-Versionen** öffnen verstärkte Tresore ohne Änderung. Beim Speichern behalten sie die Werte, die sie
  beim Entsperren gelesen haben. War der Tresor in Version 1.6.0 schon **vor** der Verstärkung offen, schreibt sie
  die schwachen Werte zurück (und überschreibt neuere Änderungen). 1.6.1-dev.106 übernimmt beim Speichern den Kopf der
  Datei. Der nächste Speichervorgang oder Unlock einer neuen Version stellt die Stärke wieder her.
- **Kein Zwischenspeichern des abgeleiteten Schlüssels**: Jedes Speichern leitet mit neuem Salt neu ab und dauert
  deshalb rund eine halbe Sekunde (mit fremden Änderungen etwa doppelt so lang). Die Rechnung läuft in einem
  eigenen Thread; die 256 MiB sind nur währenddessen belegt.

**Was das nicht leistet:** Alte Kopien der Datei (Backups, Versionsverlauf eines Sync-Dienstes, Konfliktkopien)
behalten den schwachen Schutz. Wer ein kurzes oder erratbares Master-Passwort hat, sollte alte Kopien löschen
und das Passwort ändern. Der Passwortwechsel schützt alte Kopien **nicht**: Sie bleiben mit dem alten
Passwort lesbar. Könnte eine solche Kopie in fremden Händen sein, müssen auch die darin gespeicherten Passwörter
und Keys ausgetauscht werden.

## Plugins (Vertrauensmodell)

- Plugins sind **nativer Erweiterungscode** und laufen im Main-Process mit den Rechten der
  Anwendung. Es gibt **keine** Prozess-Sandbox für Plugin-Logik.
- Vor der ersten Ausführung ist eine **ausdrückliche Freigabe** nötig (`consent.json`): in der
  Vorschau einer Installation per Link oder im Plugin-Dialog. Ohne Freigabe wird der Code nicht
  geladen.
- SDK-Berechtigungen (`hosts`, `exec`, `terminal`, `sftp`, `windows`, `settings`) begrenzen nur
  die Plugin-API. Manifest-Deklarationen sind eine Anfrage, keine Zustimmung; zusätzliche Rechte
  bei Updates erfordern eine erneute Zustimmung. Pro Plugin kann der Benutzer im Plugin-Dialog
  „Berechtigungen automatisch erlauben“ aktivieren (`options.json`): dann wird der
  zusaetzliche Berechtigungs-Dialog uebersprungen und die Permission direkt erteilt — die
  Code-Freigabe bleibt davon unberuehrt. Netzwerkzugriffe (z. B. ein MCP-HTTPServer)
  laufen über die Node-Rechte des Main-Processes und sind bewusst nicht über eine
  SDK-Berechtigung gegated — die Freigabe des Plugin-Codes ist hier das Vertrauens-Gate.
- Plugin-IDs und Manifest-Pfade werden zur Laufzeit validiert (Containment auf das
  Plugin-Verzeichnis), Installationen laufen über Staging + Rollback.
- Plugin-Secrets werden über Electron `safeStorage` verschlüsselt abgelegt. Ist kein sicherer
  Keystore vorhanden (oder meldet Linux `basic_text`), schlägt das Speichern fehl statt
  ungeschützt zu persistieren.
- Details: [plugins.md](plugins.md), [plugin-development.md](plugin-development.md).

### Installation und Updates über GitHub

- **Zwei Schritte:** `prepare` lädt und prüft, ohne Plugin-Code auszuführen. `commit` installiert genau
  das geprüfte Paket (Ticket, einmalig, 15 Minuten gültig, Prüfsumme wird erneut verglichen).
- **Feste Quelle:** Das Repo wird je Plugin in `sources.json` gemerkt. Ein Update kann es nicht ändern.
  Bei einer Installation aus einem anderen Repo oder über einen Bestand unbekannter Herkunft warnt die
  Vorschau; erteilte Berechtigungen und Optionen werden dann zurückgesetzt. Gespeicherte Daten und
  Secrets bleiben erhalten und sind für den neuen Code lesbar.
- **Prüfungen:** SHA-256 gegen den von GitHub gemeldeten Wert (fehlt er: Abbruch), gültiges Manifest,
  Version gleich Release-Tag, bei Updates gleiche ID und höhere Version. Grenzen: 50 MiB Download,
  200 MiB und 5000 Dateien entpackt.
- **Netzwerk:** nur HTTPS zu `api.github.com`, `github.com` und `*.githubusercontent.com`; höchstens
  fünf Weiterleitungen, jede einzeln geprüft.
- **Token für private Repos:** per Electron `safeStorage` verschlüsselt in
  `<userData>/plugin-github-token.json`. Ohne sicheren Keystore (auch `basic_text`) wird das Speichern
  abgelehnt. Er geht nur an `api.github.com` und nur, wenn ein Repo anonym nicht lesbar ist. Der
  Renderer überträgt ihn einmal beim Speichern und erhält danach nur den Status `configured`.
- **Fehler:** Der Renderer bekommt nur Fehlercodes, keine Rohmeldungen.

**Restrisiken:**

- Die Prüfsumme schützt vor Übertragungsfehlern und vertauschten Dateien, **nicht** vor einem gekaperten
  GitHub-Konto des Autors. Plugin-Pakete sind nicht signiert.
- Plugins laufen mit den Rechten der App und könnten den Token auslesen. Empfohlen ist deshalb ein
  Fine-grained Token mit `Contents: Read-only` nur für die nötigen Repos.
- Ein solcher Token kann den Quellcode der Repos lesen. Er ist kein Mittel, private Plugins ohne
  Einblick in den Quellcode an Dritte zu verteilen.
- Die Plugin-Verwaltung ist auch bei gesperrtem Tresor erreichbar. Der Tresor schützt seine Inhalte,
  nicht die Installation der App vor jemandem mit Zugriff auf das Benutzerkonto.

## SSH & Terminal

- Verbindungsaufbau **nur** im Main-Process über `ssh2`. Der Renderer sendet nur eine
  Referenz-ID; der Main-Process löst Credentials aus dem Vault auf.
- Bei Key-Auth wird der Private Key direkt an ssh2 übergeben, **ohne** ihn je an den Renderer
  zu schicken. Passphrase wird (falls nicht im Vault gespeichert) nur transient abgefragt.
- Host-Key-Verifizierung (TOFU): Nach dem **ersten erfolgreichen Verbindungsaufbau** wird der
  erhaltene Host-Key-Fingerprint im Main-Process am Host persistiert (`HostStore.setFingerprint`,
  nur wenn noch keiner gespeichert ist). Er liegt im Tresor, das Vertrauen gilt also auch auf dem zweiten Gerät. Bei jeder weiteren Verbindung wird der Fingerprint
  gegen den gespeicherten geprüft; bei Abweichung bricht die Verbindung ab (MitM-Warnung).
  Die Prüfung erfolgt in `ConnectionManager.connect()` für SSH und SFTP.

## Elektron-Härtung

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`.
- Preload exponiert nur eine schlanke, typisierte `window.api` via `contextBridge`.
- Content Security Policy für den Renderer (kein `unsafe-inline` für Skripte).
- Keine privilegierten APIs (shell, clipboard) ohne Zustimmung.
- `webSecurity` bleibt an; externe Navigation blockiert.

## Prozess-/Threading

- Vault-Entschlüsselung läuft im Main-Process; Argon2 rechnet in nativen Threads und blockiert dessen
  Event-Loop nicht. Beim Beenden wartet die App auf einen laufenden Schreibvorgang (höchstens 10 s).

## Security-Checkliste (Stand v1.1.0)

- [x] CSP aktiv und getestet
- [x] `kdbxweb` gepinnt; verwundbare transitive Dep (`@xmldom/xmldom`) per pnpm-Override auf 0.8.13+ angehoben; Argon2-Parameter festgelegt und per Test am Dateikopf geprüft
- [x] Auto-Lock getestet (Timer feuert, Speicher geleert; persistierte Einstellung greift nach Neustart)
- [x] Kein Secret in Logs/Fehlerberichten
- [x] TOFU-Host-Key-Verifizierung implementiert (Fingerprint persistieren + Prüfung erzwingen)
- [x] Unlock-Brute-Force-Throttle (exponentieller Backoff)
- [x] `pnpm audit --prod` ohne Findings (Stand nach Override)
- [x] Security-Logik automatisiert getestet (Vitest): TOFU `verifyHostKey`, Path-Guards
      (`assertSafePath`/`assertNotProtected`), Credential-Resolver (Secrets nur aus Vault),
      Keychain (Fingerprints/Public-Key-Format), HostStore-`setFingerprint` (nur beim 1. Mal),
      Settings-Provider (Atomik, Clamp, Defaults bei beschädigter Datei)
- [x] **VaultSettings liegen in der `.kdbx`** (dedizierter "SSH Central App/Settings"-Eintrag,
      portabel) und erscheinen **nicht** als Passwort-Eintrag in der Liste
