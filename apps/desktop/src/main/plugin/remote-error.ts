import type { PluginRemoteErrorCode } from '@ssh-central/ipc-contracts';

/** Erwarteter Fehler bei Installation/Update; nur `code` erreicht den Renderer. */
export class PluginRemoteError extends Error {
  constructor(
    readonly code: PluginRemoteErrorCode,
    options?: ErrorOptions,
  ) {
    super(`Plugin-Update: ${code}`, options);
    this.name = 'PluginRemoteError';
  }
}
