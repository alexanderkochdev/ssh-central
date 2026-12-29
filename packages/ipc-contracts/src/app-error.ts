/**
 * Fehler, die beim Nutzer ankommen. Sie entstehen im Main-Process, uebersetzt werden sie im Renderer.
 *
 * Der Code steht als Kennung am Ende der Meldung: Electron uebertraegt von einem Fehler nur die Meldung, und
 * viele Fehler reisen als reiner Text (Transfers, Kommandos, SSH-Events). Der Text davor bleibt fuer Protokoll
 * und Plugins lesbar.
 */
export type AppErrorCode =
  | 'vault.alreadyUnlocked'
  | 'vault.locked'
  | 'vault.passwordTooShort'
  | 'vault.nameTaken'
  | 'vault.unlockFailed'
  | 'vault.currentPasswordWrong'
  | 'vault.passwordChangedElsewhere'
  | 'vault.fileUnreadableAfterChange'
  | 'vault.mergeFailed'
  | 'vault.fileReplaced'
  | 'vault.fileBusy'
  | 'vault.verifyFailed'
  | 'vault.readFailed'
  | 'vault.fileMissing'
  | 'vault.saveFailed'
  | 'vault.entryMissing'
  | 'vault.encryptionUnavailable'
  | 'vault.tooManyAttempts'
  | 'vault.invalidInput'
  | 'key.generateFailed'
  | 'key.missing'
  | 'key.invalid'
  | 'key.passphraseMissing'
  | 'key.passphraseWrong'
  | 'host.missing'
  | 'host.unreadable'
  | 'ssh.hostKeyChanged'
  | 'ssh.aborted'
  | 'sftp.sessionMissing'
  | 'sftp.transferIncomplete'
  | 'path.notAbsolute'
  | 'path.invalid'
  | 'path.protected'
  | 'opener.missing'
  | 'opener.vscodeMissing'
  | 'plugin.invalidArchive'
  | 'plugin.notCommonJs'
  | 'plugin.archiveTooLarge'
  | 'plugin.invalidId'
  | 'plugin.notInstalled'
  | 'plugin.tabMissing'
  | 'plugin.loadFailed'
  | 'update.unsupported'
  | 'update.unknown';

/** Werte fuer die Platzhalter der Uebersetzung. */
export type AppErrorParams = Record<string, string | number>;

const CODE_SUFFIX = / \[#([\w.]+)(?: (\{.*\}))?\]$/s;

/** Haengt Code und Werte an eine Meldung: `new Error(withErrorCode('Host nicht gefunden.', 'host.missing'))`. */
export function withErrorCode(text: string, code: AppErrorCode, params?: AppErrorParams): string {
  return `${text} [#${code}${params ? ` ${JSON.stringify(params)}` : ''}]`;
}

/** Trennt eine Meldung in Text und Code. Der Code ist ungeprueft: Meldungen koennen von fremden Servern stammen. */
export function parseErrorCode(message: string): { text: string; code?: string; params?: AppErrorParams } {
  const match = CODE_SUFFIX.exec(message);
  if (!match) {
    return { text: message };
  }
  const text = message.slice(0, match.index);
  try {
    return { text, code: match[1], params: match[2] ? (JSON.parse(match[2]) as AppErrorParams) : undefined };
  } catch {
    return { text, code: match[1] };
  }
}
