import { ipcMain } from 'electron';
import { IpcChannels, withErrorCode } from '@ssh-central/ipc-contracts';
import type { HostDeleteRequest, HostSecretRefs, HostUpsertRequest } from '@ssh-central/ipc-contracts';
import type { AppServices } from './types.js';
import type { ResolvedHostInput } from '../services/host-store.js';
import { withCauseLogging } from '../services/error-causes.js';

/**
 * Registriert die Host-Ipc-Handler. Secrets werden hier im Main-Process aus den
 * transienten `request.secrets` in den (entsperrten) Vault geschrieben; der Host selbst
 * enthält nur Referenzen, nie Klartext. Bei gesperrtem Tresor ist die Host-Liste leer.
 */
export function registerHostsIpc(services: AppServices): void {
  ipcMain.handle(IpcChannels.hostsList, () => services.hosts.list());

  ipcMain.handle(IpcChannels.hostsUpsert, async (_event, request: HostUpsertRequest) => {
    const vault = services.vault.underlying;
    if (vault.state !== 'unlocked') {
      throw new Error(withErrorCode('Der Tresor muss entsperrt sein.', 'vault.locked'));
    }

    const secrets = request.secrets ?? {};
    const existing = request.host.id ? services.hosts.getById(request.host.id) : undefined;
    const refs: HostSecretRefs = { ...existing?.secrets };

    // Direkte Referenzen (aus der Keychain gewählte/erzeugte Einträge) übernehmen.
    if (secrets.keyRef) {
      refs.keyRef = secrets.keyRef;
    }
    if (secrets.passwordRef) {
      refs.passwordRef = secrets.passwordRef;
    }

    // Neue/geänderte Passwort-Secrets in den Vault schreiben.
    if (request.host.authMethod === 'password' && secrets.password) {
      const fields = {
        title: secrets.passwordTitle || `${request.host.name} · Passwort`,
        userName: secrets.userName,
        password: secrets.password,
      };
      // Nur einen vorhandenen Eintrag aktualisieren, den kein anderer Host nutzt.
      const canUpdate =
        vault.listEntries().some((entry) => entry.id === refs.passwordRef) &&
        !services.hosts
          .list()
          .some((host) => host.id !== request.host.id && host.secrets.passwordRef === refs.passwordRef);
      if (refs.passwordRef && canUpdate) {
        await withCauseLogging(vault.updateEntry(refs.passwordRef, fields));
      } else {
        refs.passwordRef = await withCauseLogging(vault.createEntry(fields));
      }
    }

    // Neue/geänderte Key-Secrets in den Vault schreiben.
    if (request.host.authMethod === 'key' && secrets.privateKey) {
      const fields = {
        title: `${request.host.name} · SSH Key`,
        keyData: secrets.privateKey,
        password: secrets.keyPassphrase,
      };
      if (refs.keyRef) {
        await vault.updateEntry(refs.keyRef, fields);
      } else {
        refs.keyRef = await vault.createEntry(fields);
      }
    }

    const resolved: ResolvedHostInput = { ...request.host, secrets: refs };
    const saved = await withCauseLogging(services.hosts.upsert(resolved, request.resetHostKey));

    // Ziel, Credentials oder Host-Key geaendert -> bestehende SSH-/SFTP-Verbindungen invalidiert, damit die
    // naechste Verbindung die NEUEN Username/Passwort verwendet (der ConnectionManager
    // cached sonst die alte, bereits authentifizierte Verbindung). Ein neues Passwort aendert den
    // Vault-Eintrag an Ort und Stelle: die Referenz bleibt dann gleich.
    const credentialsChanged =
      Boolean(existing) &&
      (Boolean(request.resetHostKey || secrets.password || secrets.privateKey) ||
        existing!.host !== request.host.host ||
        existing!.port !== request.host.port ||
        existing!.username !== request.host.username ||
        existing!.authMethod !== request.host.authMethod ||
        JSON.stringify(existing!.secrets) !== JSON.stringify(refs));
    if (credentialsChanged) {
      services.ssh.invalidateHost(saved.id);
      services.sftp.invalidateHost(saved.id);
    }
    return saved;
  });

  ipcMain.handle(IpcChannels.hostsDelete, (_event, request: HostDeleteRequest) =>
    withCauseLogging(services.hosts.remove(request)),
  );
}
