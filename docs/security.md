# Security-Design

Ziel: Ein sehr sicheres System zur Speicherung und Nutzung von SSH-Credentials (Passwörter &
Private Keys) unter Windows und Linux, entschlüsselt mit einem vom User gewählten Master-Passwort.

## Bedrohungsmodell

| Bedrohung                                             | Abwehr                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Diebstahl der Vault-Datei (Kopie der `.kdbx`-Datei)   | Starke Verschlüsselung (AES-256 + Argon2-KDF). Ohne Master-Passwort unbrauchbar.                                                                                                                                                                                                                                                        |
| Passwort-Ausspähen im Renderer                        | Secrets leben im Main-Process; der Renderer ist sandboxed und hat keinen generischen Klartext-Zugriff. **Ausnahme:** ein bewusst ausgelöster Copy-/Anzeige-Vorgang (`vault:entryGet`) liefert genau ein Passwort an den Renderer, damit der Clipboard-Guard es kopieren kann — vorher per Dialog bestätigt, danach automatisch geleert. |
| Malware im Renderer (XSS)                             | `contextIsolation`, `nodeIntegration: false`, `sandbox: true`, CSP.                                                                                                                                                                                                                                                                     |
| Bösartiges/kompromittiertes Plugin                    | **Nicht abwehrbar** — Plugins laufen als nativer Code im Main-Process mit Benutzerrechten. Abgemildert durch: ausdrückliche Freigabe vor der ersten Ausführung, SDK-Berechtigungen (keine Sandbox), Pfad-Härtung, try/catch + Timeout-Guard. Nur vertrauenswürdige Plugins installieren.                                                |
| Keys im Klartext auf der Platte                       | Private Keys werden nur im Vault (verschlüsselt) gespeichert.                                                                                                                                                                                                                                                                           |
| Screen-Capture / HUD während Session                  | Optionale Warnung; Keys werden nie angezeigt.                                                                                                                                                                                                                                                                                           |
| Brute-Force des Master-Passworts                      | Argon2id mit hohen Parametern (memory-heavy) + Rate-Limit pro Unlock-Versuch (exponentieller Backoff im Main-Process).                                                                                                                                                                                                                  |
| Manipulation von Systempfaden (z.B. via Renderer-XSS) | Destruktive FS-Ops (Loeschen/Umbenennen/Anlegen) sind fuer Dateisystem-Root und kritische Systemverzeichnisse gesperrt (`assertNotProtected`).                                                                                                                                                                                          |

## Vault (KDBX)

- **Format**: KeePass KDBX4, implementiert mit `kdbxweb`. Interoperabel mit KeePassXC.
- **Master-Passwort**: Mindestlaenge **12 Zeichen** (`MIN_MASTER_PASSWORD_LENGTH`, geteilt zwischen
  UI in `ipc-contracts` und Main-Enforcement in `packages/vault`).
- **KDF**: Argon2id (`kdbxweb.Consts.KdfId.Argon2id`), ausgefuehrt ueber die C-Referenzimplementierung
  im nativen Paket `argon2` (Prebuilt-Binary, kein Toolchain-Compile und keine Visual-C++-Laufzeit noetig).
  Laedt das Modul nicht, bleibt der Tresor zu; es gibt keinen Rueckfall auf eine schwaechere KDF.
  Standard-Parameter stammen aus kdbxweb (Memory-heavy Defaults); Werte sind konfigurierbar.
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

- Vault-Entschlüsselung läuft im Main-Process; lange KDF-Berechnungen werden nicht blockierend
  ausgeführt (Worker), damit die UI flüssig bleibt — ohne Secrets an den Renderer zu geben.

## Security-Checkliste (Stand v1.1.0)

- [x] CSP aktiv und getestet
- [x] `kdbxweb` gepinnt; verwundbare transitive Dep (`@xmldom/xmldom`) per pnpm-Override auf 0.8.13+ angehoben; Argon2id-Defaults auditiert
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
