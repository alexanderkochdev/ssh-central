# Einträge bearbeiten: einheitliches Muster

Verbindliche Konvention für alle Eintragstypen in SSH Central (Hosts, Passwörter,
SSH-Keys und künftige Typen). Ein neuer Eintragstyp übernimmt dieses Muster vollständig,
statt eigene Dialoge, Kopierwege oder Sicherheitsregeln zu erfinden.

## Grundprinzipien

1. **Renderer ist sandboxed.** Der Renderer erhält nur `VaultEntrySummary` (Titel, Benutzername,
   Key-Typ, Fingerprint, Flags wie `hasKeyData`). Passwörter, Passphrasen und private Keys
   werden nie für Liste oder Anzeige an den Renderer gesendet. Passwörter laufen über eine
   gezielte Einzelabfrage (`vault:entryGet`); private Keys verlassen den Main-Process
   grundsätzlich nicht: `vault:keyCopyPrivate` kopiert sie im Main inklusive Clipboard-Guard.
2. **Reine Logik ist exportiert und testbar.** Request-Aufbau, Formatierung und
   Validierungsergebnisse liegen in eigenen Modulen (`key-edit.ts`, `palette-utils.ts`,
   `packages/vault/src/keychain.ts`) und werden ohne React-/Electron-Harness getestet.
3. **Wiederverwendung statt Parallelvariante.** Bestehende Dialoge und Bausteine werden
   erweitert (z. B. `CopyPasswordConfirmDialog` mit `kind: 'password' | 'privateKey'`), nicht
   kopiert.
4. **Secrets werden vor dem Loggen geschützt.** Fehlermeldungen beschreiben das Problem
   (z. B. "Passphrase passt nicht"), enthalten aber nie Teile des Keys oder der Passphrase.

## Gemeinsames Muster

### Liste

- Virtualisierte Liste (`react-virtuoso`) mit Sortierung und Filterung (Sortier-/Filter-Controls,
  pure Sortier-/Filterfunktionen). Bei Vault-Einträgen über `VaultEntrySummary`, nie über
  Secrets.
- Jede Zeile zeigt Titel (Fallback `vault.untitled`) und eine kurze Sekundärinfo
  (z. B. Benutzername, Key-Typ, Fingerprint). Secrets stehen nie in der Liste.
- Die Key-Ansicht zeigt kein separates Key-Typ-Badge; der Typ ist höchstens Fallback der
  Sekundärinfo, wenn kein Fingerprint vorliegt. Die Aktionen stehen rechts in der Zeile.
- Aktionen je Zeile sind reine Icon-Buttons mit `title`/Tooltip (`action.edit`,
  `action.delete` bzw. typspezifische Kopier-Aktionen).
- Eigene Reihenfolge über `components/reordering/` (`useListReorder` + `ReorderableListItem`, reine Logik in
  `list-order.ts`): Griff links, Drag & Drop oder Pfeiltasten. Gespeichert als IDs je Liste in den
  VaultSettings (`listOrder`); Einträge ohne Position stehen am Ende. Bei aktiver Sortierung oder Filterung
  ist der Griff gesperrt, weil das Ziel dann nicht eindeutig wäre.
- Leerer Zustand über `EmptyState` mit eigenem Titel und Erklärtext.

### Detail / Bearbeiten-Dialog

- Ein Dialog pro Eintragstyp (`HostFormDialog`, `PasswordEntryDialog`, `KeyEditDialog`),
  geöffnet über Zeilenklick oder den Bearbeiten-Button.
- Der Dialog bearbeitet **nur** die editierbaren Felder. Abgeleitete oder geheime Werte
  (z. B. Public Key, Fingerprint) werden read-only angezeigt bzw. erst nach dem Speichern
  im Main-Process neu berechnet.
- Leere Eingabefelder mit "leer = beibehalten"-Semantik: Ein leeres Passwort-/Key-Feld
  überschreibt einen bestehenden Wert nicht. Ein separater Schalter entfernt optionale
  Werte (z. B. "Passphrase entfernen").
- Eingefügter oder aus einer Datei importierter Key-Text wird im Main-Process über
  `validateSshKey` validiert (OpenSSH- oder PEM-Format, bei angegebener Passphrase
  entschlüsselbar). Die Fehlermeldung ist verständlich und wird im Dialog angezeigt.
- Abgeleitete Metadaten (z. B. Public Key/Fingerprint) werden beim Speichern mitgegeben und
  für Listen gecacht, damit verschlüsselte Keys nicht bei jedem Refresh neu entschlüsselt werden.
- Normales Einfügen (Strg+V und Kontextmenü) muss in allen Textfeldern funktionieren.
  Dafür hängt `apps/desktop/src/main/context-menu.ts` ein Standard-Kontextmenü
  (Ausschneiden/Kopieren/Einfügen/Alles auswählen) an Fenster.

### Speichern und Abbrechen

- Speichern ruft den typisierten IPC-Kanal auf und schließt den Dialog erst nach Erfolg.
- Bei Erfolg wird die Liste neu geladen (`onSaved`/`refresh()`); bei Fehlern bleibt der
  Dialog offen und zeigt die Meldung im Dialog an.
- Abbrechen schließt den Dialog ohne Änderung; der Entwurfszustand wird verworfen.
- Die Eintrags-ID bleibt über ein Update stabil. Referenzen anderer Einträge (z. B.
  `Host.keyRef`) zeigen weiter auf dieselbe ID und bleiben gültig.

### Löschen

- Destruktives Löschen wird durch einen Bestätigungsdialog abgesichert (Titel, betroffener
  Eintrag, Abbrechen/Löschen). SSH-Keys nutzen diesen Dialog, weil ein Key von Hosts
  referenziert sein kann und das Entfernen Verbindungen bricht.
- **Bewusste Abweichung im Bestand:** Hosts und Passwörter löschen in ihren bestehenden
  Ansichten weiterhin ohne Dialog (Bestandsverhalten, nicht Teil von Issue #7). Neue
  Eintragstypen folgen dem sicheren Muster der SSH-Keys und bestätigen das Löschen.
- Beim Löschen eines Eintrags werden auch gecachte abgeleitete Metadaten (z. B.
  Key-Analyse) verworfen.

### Kopier-Aktionen und Bestätigung

- **Secrets** (Passwort, private Key, Passphrase) werden nur nach expliziter Bestätigung im
  `CopyPasswordConfirmDialog` kopiert. Der Dialog nennt Eintragsnamen, Clear-Frist und die
  Konsequenzen; `kind: 'privateKey'` wählt die passenden Texte.
- **Keine Secrets** (Benutzername, öffentlicher Key, Fingerprint) werden ohne Bestätigung über
  `window.api.clipboard.write` kopiert und nicht automatisch geleert.
- Das Secret wird erst nach der Bestätigung über den Main-Process kopiert. Passwörter
  werden dafür per `vault:entryGet` abgefragt und im Renderer über den Clipboard-Guard
  kopiert; private Keys werden über `vault:keyCopyPrivate` direkt im Main in die
  Zwischenablage geschrieben und dort bewacht (der Key verlässt den Main nie).

### Clipboard-Guard

- `apps/renderer/src/lib/clipboard-guard.ts` kopiert ein Secret und leert die Zwischenablage
  nach dem Vault-Setting `clipboardClearSeconds` (Default 10 s, `0` = nie).
- Das Leeren läuft über `clipboard:*` im Main-Process, damit es auch ohne Renderer-Fokus
  zuverlässig greift. Timer und Clipboard sind injizierbare Ports (testbar).
- Secrets, die den Renderer nie verlassen sollen (private Keys), nutzt der Main-Guard
  `apps/desktop/src/main/services/clipboard-guard.ts` mit derselben Frist.
- Neue Secret-Kopierwege nutzen ausschließlich einen Clipboard-Guard, nie direkt
  `navigator.clipboard`.

### Validierung

- Eingaben werden im Main-Process validiert (Längen, Formate, Pfade). Der Renderer validiert
  nur für unmittelbares Feedback (z. B. Pflichtfelder, Passwort-Wiederholung).
- Key-Text-Validierung als reine Funktion in `packages/vault/src/keychain.ts`
  (`validateSshKey`), die auch `importSshKey` und das Update nutzen. Ergebnisse sind
  strukturiert (`{ isValid: true, info } | { isValid: false, error }`).

### i18n

- Alle Labels, Tooltips, Dialogtexte und Notifications laufen über `useTranslation().t('key')`.
- Strings werden in **beiden** Sprachen gepflegt (`apps/renderer/src/i18n/de/*.ts` und
  `apps/renderer/src/i18n/en/*.ts`). Vault-Texte liegen in `vault.ts`, Clipboard-Texte in
  `translations.ts`, Paletten-/Command-Texte in `commands.ts`.
- Platzhalter (z. B. `{seconds}`, `{title}`) sind in beiden Sprachen identisch.

### Command Palette (Strg+P)

- Die Palette findet Vault-Einträge über `buildVaultPaletteItems` in `palette-utils.ts`.
- Passwörter bieten "Passwort kopieren" (mit Bestätigung), SSH-Keys "Öffentlichen Key
  kopieren" (ohne Bestätigung). Neue Eintragstypen ergänzen hier ihre unkritische
  Standardaktion.

## Aktionen je Eintragstyp

| Aktion                            | Host                      | Passwort-Eintrag                  | SSH-Key                                                                                                   |
| --------------------------------- | ------------------------- | --------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Anlegen                           | `HostFormDialog`          | `PasswordEntryDialog` (Neu)       | Generieren / Importieren (`KeyGenerateDialog`, `KeyImportDialog`)                                         |
| Liste mit Suche/Filter/Sortierung | Ja                        | Ja                                | Ja (Titel, Benutzername, Key-Typ, Fingerprint)                                                            |
| Bearbeiten                        | Ja (`HostFormDialog`)     | Ja (`PasswordEntryDialog`)        | Ja (`KeyEditDialog`: Titel, Passphrase, privater Key per Einfügen/Datei-Import; Notizen bleiben erhalten) |
| Löschen                           | Ja (ohne Dialog)          | Ja (ohne Dialog)                  | Ja (mit Bestätigungsdialog)                                                                               |
| Kopieren ohne Bestätigung         | -                         | Benutzername (Copy-Icon)          | Öffentlicher Key                                                                                          |
| Kopieren mit Bestätigung          | -                         | Passwort (Schlüssel-Icon)         | Privater Key                                                                                              |
| Clipboard-Guard                   | -                         | Ja (`clipboardClearSeconds`)      | Ja (`clipboardClearSeconds`)                                                                              |
| Secret-Kopieren im Main           | -                         | `vault:entryGet` + Renderer-Guard | `vault:keyCopyPrivate` (Main-Guard, Secret bleibt im Main)                                                |
| Validierung im Main               | Host-Felder               | Pflichtfelder                     | `validateSshKey` (OpenSSH/PEM, Passphrase)                                                                |
| Command-Palette-Aktion            | Verbinden / SFTP öffnen   | Passwort kopieren                 | Öffentlichen Key kopieren                                                                                 |
| Abgeleitete Felder                | -                         | -                                 | Public Key, Fingerprint (nach Speichern neu, für Listen gecacht)                                          |
| Stabile Referenz                  | `Host.id` (`Host.keyRef`) | `VaultEntrySummary.id`            | `VaultEntrySummary.id` (Host-`keyRef` bleibt)                                                             |

## Vorgabe für künftige Eintragstypen

Ein neuer Eintragstyp ist fertig, wenn er:

1. einen `Summary`-Typ in `packages/ipc-contracts` hat und Secrets nur über gezielte
   Main-IPC-Abfragen liefert;
2. Liste, Detail/Bearbeiten-Dialog, Speichern/Abbrechen und Löschen nach dem obigen Muster
   anbietet (Wiederverwendung der bestehenden Komponenten);
3. Secrets nur bestätigt und über den Clipboard-Guard kopiert, nicht-geheime Werte ohne
   Bestätigung;
4. Eingaben im Main-Process validiert und validierbare Logik als reine Funktion exportiert;
5. alle Texte in DE und EN pflegt;
6. Referenzen über eine stabile ID auflöst und sich in die Command Palette einreiht;
7. in der Tabelle oben ergänzt und im Feld „Changelog“ des PRs beschrieben wird.

## Code map

| Bereich                   | Datei                                                                                                                                    |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Key-Update (Main + IPC)   | `apps/desktop/src/main/services/vault-service.ts`, `apps/desktop/src/main/ipc/vault.ipc.ts`                                              |
| Key-Validierung (pure)    | `packages/vault/src/keychain.ts` (`validateSshKey`, `importSshKey`)                                                                      |
| IPC-Verträge              | `packages/ipc-contracts/src/vault.ts`, `packages/ipc-contracts/src/channels.ts` (`vault:keyUpdate`, `vault:keyCopyPrivate`)              |
| Key-Bearbeiten (Renderer) | `apps/renderer/src/features/vault/KeyEditDialog.tsx`, `key-edit.ts`, `KeyPublicInfo.tsx`, `PrivateKeyEditor.tsx`, `PassphraseEditor.tsx` |
| Bestätigungsdialog        | `apps/renderer/src/features/vault/CopyPasswordConfirmDialog.tsx`                                                                         |
| Clipboard-Guard           | `apps/renderer/src/lib/clipboard-guard.ts`, `apps/desktop/src/main/services/clipboard-guard.ts`                                          |
| Einfügen-Kontextmenü      | `apps/desktop/src/main/context-menu.ts`                                                                                                  |
| Command Palette           | `apps/renderer/src/features/command-palette/palette-utils.ts`                                                                            |
