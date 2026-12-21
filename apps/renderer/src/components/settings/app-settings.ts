import type { UpdateChannel } from '@ssh-central/ipc-contracts';

/**
 * Normalisiert einen beliebigen Wert auf einen gueltigen Update-Kanal.
 * Ungueltige Werte fallen auf den Standard 'stable' zurueck (gleiche Regel wie im Sanitizer).
 */
export function parseUpdateChannel(value: unknown): UpdateChannel {
  return value === 'dev' ? 'dev' : 'stable';
}

/** true, wenn fuer diesen Kanal die Develop-Warnung sichtbar sein muss. */
export function isDevelopChannel(channel: UpdateChannel): boolean {
  return channel === 'dev';
}

/**
 * Ein sofortiger Update-Check nach dem Speichern ist nur noetig, wenn sich der Kanal
 * tatsaechlich geaendert hat - sonst wuerde jeder Speichervorgang erneut das Netz fragen.
 */
export function shouldCheckForUpdate(previous: UpdateChannel, next: UpdateChannel): boolean {
  return previous !== next;
}
