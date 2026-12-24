import { clipboard, ipcMain } from 'electron';
import { IpcChannels, VAULT_SETTINGS_DEFAULTS } from '@ssh-central/ipc-contracts';
import { VaultError } from '@ssh-central/vault';
import log from 'electron-log';
import type {
  GenerateSshKeyRequest,
  ImportSshKeyRequest,
  SshKeyCopyPrivateRequest,
  SshKeyUpdateRequest,
  VaultChangeMasterPasswordRequest,
  VaultCreateOptions,
  VaultEntryCreateRequest,
  VaultEntryDeleteRequest,
  VaultEntryGetRequest,
  VaultEntryUpdateRequest,
  VaultUnlockRequest,
} from '@ssh-central/ipc-contracts';
import { ClipboardGuard } from '../services/clipboard-guard.js';
import { describeCauses } from '../services/error-causes.js';
import type { AppServices } from './types.js';

export interface VaultIpcOptions {
  /** Liefert die Clipboard-Clear-Frist aus den Vault-Settings (Sekunden, 0 = nie). */
  getClipboardClearSeconds?: () => number;
}

// Brute-Force-Schutz beim Entsperren: nach N Fehlversuchen greift eine (exponentiell wachsende)
// Sperrzeit. Argon2 verlangsamt Offline-Brute-Force, dieser Throttle stoppt Online-Rateing über die UI.
const MAX_FAILED_ATTEMPTS = 5;
const BASE_BACKOFF_MS = 2_000;
let failedAttempts = 0;
let lockUntil = 0;

/**
 * Haelt die technische Ursache fest (z.B. warum das native Argon2-Modul nicht laedt); der Renderer
 * bekommt nur die verstaendliche Meldung. Ohne Ursache (falsches Passwort) wird nichts protokolliert.
 */
async function withCauseLogging<T>(action: Promise<T>): Promise<T> {
  try {
    return await action;
  } catch (error) {
    const causes = describeCauses(error);
    if (causes.length > 0) {
      log.error(`[vault] ${(error as Error).message}\n${causes.join('\n')}`);
    }
    throw error;
  }
}

/**
 * Verstaerkt einen Tresor mit alten, schwachen Argon2-Werten. Wirft nie: Scheitert es (Datei
 * schreibgeschuetzt, Platte voll, zu wenig Speicher), bleibt der Tresor offen und der naechste Unlock
 * versucht es erneut.
 */
async function strengthenVault(vault: AppServices['vault']): Promise<void> {
  try {
    const result = await vault.strengthenKdf();
    if (result === 'strengthened') {
      log.info('[vault] Schluesselableitung (Argon2) des Tresors verstaerkt.');
    } else if (result === 'foreign') {
      log.info('[vault] Der Tresor nutzt kein Argon2; seine Schluesselableitung bleibt unveraendert.');
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    log.error(
      ['[vault] Verstaerken der Schluesselableitung fehlgeschlagen: ' + reason, ...describeCauses(error)].join('\n'),
    );
  }
}

/** Registriert die Vault-Ipc-Handler (Tresor + Einträge + SSH-Keychain). */
export function registerVaultIpc(
  services: AppServices,
  onLock: () => void,
  onUnlock: () => void,
  options: VaultIpcOptions = {},
): void {
  const privateKeyClipboardGuard = new ClipboardGuard({
    readText: () => clipboard.readText(),
    writeText: (text) => clipboard.writeText(text),
  });
  ipcMain.handle(IpcChannels.vaultStatus, () => services.vault.status());

  ipcMain.handle(IpcChannels.vaultList, () => services.vault.listVaults());

  ipcMain.handle(IpcChannels.vaultSwitch, (_event, name: string) => services.vault.switchVault(name));

  /**
   * Erst wenn die Hosts bereitstehen, meldet der IPC-Aufruf den Tresor als entsperrt. Die Uebernahme
   * laeuft bewusst VOR dem Verstaerken: Ihr Schreibvorgang kostet mit den alten Werten nur Millisekunden,
   * und sie gelingt auch, wenn das Verstaerken scheitert.
   */
  const finishUnlock = async (): Promise<void> => {
    await services.hosts.importLegacyHosts();
    await strengthenVault(services.vault);
    onUnlock();
  };

  ipcMain.handle(IpcChannels.vaultCreate, async (_event, request: VaultCreateOptions) => {
    await withCauseLogging(services.vault.create(request.name, request.masterPassword));
    await finishUnlock();
  });

  ipcMain.handle(IpcChannels.vaultUnlock, async (_event, request: VaultUnlockRequest) => {
    const now = Date.now();
    if (now < lockUntil) {
      const waitSec = Math.ceil((lockUntil - now) / 1000);
      throw new Error(`Zu viele Fehlversuche. Bitte in ${waitSec}s erneut versuchen.`);
    }
    try {
      await withCauseLogging(services.vault.unlock(request.masterPassword));
      failedAttempts = 0;
    } catch (error) {
      failedAttempts += 1;
      if (failedAttempts >= MAX_FAILED_ATTEMPTS) {
        const factor = failedAttempts - MAX_FAILED_ATTEMPTS + 1;
        lockUntil = now + BASE_BACKOFF_MS * factor;
      }
      throw error;
    }
    await finishUnlock();
  });

  ipcMain.handle(IpcChannels.vaultLock, () => {
    // Beim Sperren alle SSH-/SFTP-Verbindungen kappen (Credential-Speicher wird geleert).
    void services.ssh.dispose();
    void services.sftp.dispose();
    // Einen noch bewachten privaten Key sofort aus der Zwischenablage entfernen.
    privateKeyClipboardGuard.clear();
    services.vault.lock();
    // Explizites Sperren hebt einen laufenden Throttle auf.
    failedAttempts = 0;
    lockUntil = 0;
    onLock();
  });

  ipcMain.handle(IpcChannels.vaultChangeMasterPassword, (_event, request: VaultChangeMasterPasswordRequest) =>
    withCauseLogging(services.vault.changeMasterPassword(request.currentPassword, request.newPassword)),
  );

  // ----------------------------------------------------------------- Eintraege

  ipcMain.handle(IpcChannels.vaultEntriesList, () => services.vault.listEntries());

  ipcMain.handle(IpcChannels.vaultEntryCreate, (_event, request: VaultEntryCreateRequest) =>
    services.vault.createEntry(request.fields),
  );

  ipcMain.handle(IpcChannels.vaultEntryUpdate, (_event, request: VaultEntryUpdateRequest) =>
    services.vault.updateEntry(request.id, request.fields),
  );

  ipcMain.handle(IpcChannels.vaultEntryDelete, (_event, request: VaultEntryDeleteRequest) =>
    services.vault.deleteEntry(request.id),
  );

  // Passwort fuer einen expliziten Copy-Vorgang (Clipboard-Guard) abrufen.
  ipcMain.handle(IpcChannels.vaultEntryGet, (_event, request: VaultEntryGetRequest) =>
    services.vault.getEntryPassword(request.id),
  );

  // ----------------------------------------------------------------- Keychain

  ipcMain.handle(IpcChannels.vaultKeyGenerate, (_event, request: GenerateSshKeyRequest) =>
    services.vault.generateKey(request),
  );

  ipcMain.handle(IpcChannels.vaultKeyImport, (_event, request: ImportSshKeyRequest) =>
    services.vault.importKey(request),
  );

  ipcMain.handle(IpcChannels.vaultKeyUpdate, (_event, request: SshKeyUpdateRequest) =>
    services.vault.updateKey(request),
  );

  // Privaten Key nach Bestaetigung im Main-Process in die Zwischenablage kopieren.
  // Der Key-Text verlaesst den Main-Process nie; der Clipboard-Guard leert die
  // Zwischenablage nach der konfigurierten Frist (Vault-Setting clipboardClearSeconds).
  ipcMain.handle(IpcChannels.vaultKeyCopyPrivate, (_event, request: SshKeyCopyPrivateRequest) => {
    if (!services.vault.underlying.isUnlocked) {
      throw new VaultError('Der Tresor muss entsperrt sein.');
    }
    // Die ID-Validierung liegt allein im VaultService (assertEntryId).
    const privateKey = services.vault.getEntryPrivateKey(request?.id);
    if (!privateKey) {
      throw new VaultError('Kein privater Schluessel vorhanden.');
    }
    const seconds = options.getClipboardClearSeconds?.() ?? VAULT_SETTINGS_DEFAULTS.clipboardClearSeconds;
    privateKeyClipboardGuard.copy(privateKey, seconds * 1000);
  });
}
