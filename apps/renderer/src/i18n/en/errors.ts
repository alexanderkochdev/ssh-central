import type { AppErrorCode } from '@ssh-central/ipc-contracts';

/** Fehler aus dem Main-Process: ein neuer Code ohne Text bricht den Typecheck. */
export const errors: Record<`error.${AppErrorCode}`, string> = {
  'error.vault.alreadyUnlocked': 'The vault is already unlocked.',
  'error.vault.locked': 'The vault is locked. Please unlock it first.',
  'error.vault.passwordTooShort': 'The master password must be at least {count} characters long.',
  'error.vault.nameTaken': 'A database with this name already exists.',
  'error.vault.unlockFailed': 'The master password is wrong or the vault file is damaged.',
  'error.vault.currentPasswordWrong': 'The current master password is wrong.',
  'error.vault.passwordChangedElsewhere':
    'The master password of this database was changed elsewhere. Nothing was saved and nothing was overwritten. Please lock the vault and unlock it with the new password.',
  'error.vault.fileUnreadableAfterChange':
    'The vault file was changed by another program and cannot be read (a sync may still be running). Nothing was saved and nothing was overwritten. Please try again later.',
  'error.vault.mergeFailed':
    'The changes from another device could not be merged. Nothing was saved and nothing was overwritten.',
  'error.vault.fileReplaced':
    'The vault file was replaced by a different database. Nothing was saved and nothing was overwritten. Please lock the vault and unlock it again.',
  'error.vault.fileBusy': 'The vault file keeps being changed by another program. Nothing was saved. Please try again.',
  'error.vault.verifyFailed': 'The newly encrypted vault could not be reopened as a test. The file was not replaced.',
  'error.vault.readFailed': 'The vault file could not be read.',
  'error.vault.fileMissing': 'No vault file found.',
  'error.vault.saveFailed':
    'The vault could not be saved ({reason}). The previous state is unchanged. Another program may be holding the file, please try again.',
  'error.vault.entryMissing': 'Entry not found.',
  'error.vault.encryptionUnavailable':
    'The encryption component (Argon2) could not be loaded. The vault is unchanged. Please reinstall SSH Central; details are in the app log.',
  'error.vault.tooManyAttempts': 'Too many failed attempts. Please try again in {seconds} s.',
  'error.vault.invalidInput': 'The input is invalid or too long.',
  'error.key.generateFailed': 'The SSH key could not be generated.',
  'error.key.missing': 'There is no private SSH key.',
  'error.key.invalid': 'Invalid private SSH key. OpenSSH or PEM format is expected.',
  'error.key.passphraseMissing': 'The private key is protected by a passphrase. Please enter the passphrase.',
  'error.key.passphraseWrong': 'The private key could not be decrypted. Please check the passphrase and format.',
  'error.host.missing': 'Host not found.',
  'error.host.unreadable': 'The host entry in the vault cannot be read and was not overwritten.',
  'error.ssh.hostKeyChanged':
    'The host key has changed. Expected: {expected}, received: {received}. This may be a man-in-the-middle attack.',
  'error.ssh.aborted': 'Connecting was aborted because the connection was closed.',
  'error.sftp.sessionMissing': 'The SFTP session was not found or has expired.',
  'error.sftp.transferIncomplete': 'Transfer incomplete: {transferred} of {total} bytes.',
  'error.path.notAbsolute': 'Only absolute paths are allowed.',
  'error.path.invalid': 'Invalid path.',
  'error.path.protected': 'This system path is protected.',
  'error.opener.missing': 'Program not found.',
  'error.opener.vscodeMissing': 'Visual Studio Code is not installed.',
  'error.plugin.invalidArchive': 'The archive does not contain a valid SSH Central plugin (package.json).',
  'error.plugin.notCommonJs': 'The plugin is an ES module. SSH Central only supports CommonJS plugins.',
  'error.plugin.archiveTooLarge': 'The plugin archive is too large.',
  'error.plugin.invalidId': 'The plugin name is invalid.',
  'error.plugin.notInstalled': 'The plugin “{name}” is not installed.',
  'error.plugin.tabMissing': 'The plugin tab was not found.',
  'error.update.unsupported': 'This version cannot update itself.',
  'error.update.unknown': 'Unknown update error.',
  'error.plugin.loadFailed': 'The plugin “{name}” could not be loaded. The previous version is active again.',
};
