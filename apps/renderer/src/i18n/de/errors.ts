import type { AppErrorCode } from '@ssh-central/ipc-contracts';

/** Fehler aus dem Main-Process: ein neuer Code ohne Text bricht den Typecheck. */
export const errors: Record<`error.${AppErrorCode}`, string> = {
  'error.vault.alreadyUnlocked': 'Der Tresor ist bereits entsperrt.',
  'error.vault.locked': 'Der Tresor ist gesperrt. Bitte zuerst entsperren.',
  'error.vault.passwordTooShort': 'Das Master-Passwort muss mindestens {count} Zeichen lang sein.',
  'error.vault.nameTaken': 'Eine Datenbank mit diesem Namen existiert bereits.',
  'error.vault.unlockFailed': 'Das Master-Passwort ist falsch oder die Tresor-Datei ist beschädigt.',
  'error.vault.currentPasswordWrong': 'Das aktuelle Master-Passwort ist falsch.',
  'error.vault.passwordChangedElsewhere':
    'Das Master-Passwort dieser Datenbank wurde an anderer Stelle geändert. Es wurde nichts gespeichert und nichts überschrieben. Bitte den Tresor sperren und mit dem neuen Passwort entsperren.',
  'error.vault.fileUnreadableAfterChange':
    'Die Tresor-Datei wurde von außen geändert und ist nicht lesbar (vielleicht läuft noch eine Synchronisierung). Es wurde nichts gespeichert und nichts überschrieben. Bitte später erneut versuchen.',
  'error.vault.mergeFailed':
    'Die Änderungen eines anderen Geräts konnten nicht zusammengeführt werden. Es wurde nichts gespeichert und nichts überschrieben.',
  'error.vault.fileReplaced':
    'Die Tresor-Datei wurde durch eine andere Datenbank ersetzt. Es wurde nichts gespeichert und nichts überschrieben. Bitte den Tresor sperren und erneut entsperren.',
  'error.vault.fileBusy':
    'Die Tresor-Datei wird gerade laufend von außen geändert. Es wurde nichts gespeichert. Bitte erneut versuchen.',
  'error.vault.verifyFailed':
    'Der neu verschlüsselte Tresor ließ sich zur Probe nicht wieder öffnen. Die Datei wurde nicht ersetzt.',
  'error.vault.readFailed': 'Die Tresor-Datei konnte nicht gelesen werden.',
  'error.vault.fileMissing': 'Keine Tresor-Datei gefunden.',
  'error.vault.saveFailed':
    'Der Tresor konnte nicht gespeichert werden ({reason}). Der bisherige Stand ist unverändert. Vielleicht hält ein anderes Programm die Datei fest, bitte erneut versuchen.',
  'error.vault.entryMissing': 'Eintrag nicht gefunden.',
  'error.vault.encryptionUnavailable':
    'Die Verschlüsselungskomponente (Argon2) konnte nicht geladen werden. Der Tresor ist unverändert. Bitte SSH Central neu installieren; Details stehen im Protokoll der App.',
  'error.vault.tooManyAttempts': 'Zu viele Fehlversuche. Bitte in {seconds} s erneut versuchen.',
  'error.vault.invalidInput': 'Die Eingabe ist ungültig oder zu lang.',
  'error.key.generateFailed': 'Der SSH-Key konnte nicht erzeugt werden.',
  'error.key.missing': 'Es ist kein privater SSH-Key vorhanden.',
  'error.key.invalid': 'Ungültiger privater SSH-Key. Erwartet wird das OpenSSH- oder PEM-Format.',
  'error.key.passphraseMissing': 'Der private Key ist mit einer Passphrase geschützt. Bitte die Passphrase angeben.',
  'error.key.passphraseWrong': 'Der private Key konnte nicht entschlüsselt werden. Bitte Passphrase und Format prüfen.',
  'error.host.missing': 'Host nicht gefunden.',
  'error.host.unreadable': 'Der Host-Eintrag im Tresor ist nicht lesbar und wurde nicht überschrieben.',
  'error.ssh.hostKeyChanged':
    'Der Host-Key hat sich geändert. Erwartet: {expected}, erhalten: {received}. Das kann ein Man-in-the-Middle-Angriff sein.',
  'error.ssh.aborted': 'Der Verbindungsaufbau wurde abgebrochen, weil die Verbindung geschlossen wurde.',
  'error.sftp.sessionMissing': 'Die SFTP-Sitzung wurde nicht gefunden oder ist abgelaufen.',
  'error.sftp.transferIncomplete': 'Übertragung unvollständig: {transferred} von {total} Bytes.',
  'error.path.notAbsolute': 'Nur absolute Pfade sind erlaubt.',
  'error.path.invalid': 'Ungültiger Pfad.',
  'error.path.protected': 'Dieser Systempfad ist geschützt.',
  'error.opener.missing': 'Programm nicht gefunden.',
  'error.opener.vscodeMissing': 'Visual Studio Code ist nicht installiert.',
  'error.plugin.invalidArchive': 'Das Archiv enthält kein gültiges SSH-Central-Plugin (package.json).',
  'error.plugin.notCommonJs': 'Das Plugin ist ein ES-Modul. SSH Central unterstützt nur CommonJS-Plugins.',
  'error.plugin.archiveTooLarge': 'Das Plugin-Archiv ist zu groß.',
  'error.plugin.invalidId': 'Der Name des Plugins ist ungültig.',
  'error.plugin.notInstalled': 'Das Plugin „{name}“ ist nicht installiert.',
  'error.plugin.tabMissing': 'Der Tab des Plugins wurde nicht gefunden.',
  'error.update.unsupported': 'Diese Version kann sich nicht selbst aktualisieren.',
  'error.update.unknown': 'Unbekannter Update-Fehler.',
  'error.plugin.loadFailed': 'Das Plugin „{name}“ konnte nicht geladen werden. Es gilt wieder der vorherige Stand.',
};
