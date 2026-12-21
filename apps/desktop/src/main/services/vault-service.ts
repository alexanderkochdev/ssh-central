import path from 'node:path';
import { promises as fs, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { app } from 'electron';
import { KdbxVault, VaultError, generateSshKey, importSshKey, validateSshKey } from '@ssh-central/vault';
import type { SshKeyInfo } from '@ssh-central/vault';
import type {
  GenerateSshKeyRequest,
  ImportSshKeyRequest,
  SshKeyResult,
  SshKeyUpdateRequest,
  VaultEntryFields,
  VaultEntrySummary,
  VaultInfo,
  VaultMeta,
} from '@ssh-central/ipc-contracts';

/**
 * Verwaltet mehrere KeePass/KDBX-Vault-Datenbanken (benannte .kdbx-Dateien in userData/vaults).
 * Die aktive Datenbank wird über eine kleine Konfiguration persistiert. Entschlüsseltes
 * Material lebt ausschließlich im Main-Process (nie im Renderer).
 */
export class VaultService {
  private readonly vaultsDir: string;
  private readonly configPath: string;
  private vault: KdbxVault;
  private activeName = 'default';

  constructor() {
    const userData = app.getPath('userData');
    this.vaultsDir = path.join(userData, 'vaults');
    this.configPath = path.join(userData, 'vault-config.json');
    this.activeName = this.loadConfig().active ?? 'default';
    this.vault = this.makeVault(this.activeName);
  }

  get underlying(): KdbxVault {
    return this.vault;
  }

  private makeVault(name: string): KdbxVault {
    return new KdbxVault(path.join(this.vaultsDir, `${name}.kdbx`));
  }

  private loadConfig(): { active?: string } {
    try {
      return JSON.parse(readFileSync(this.configPath, 'utf8')) as { active?: string };
    } catch {
      return {};
    }
  }

  private persistConfig(): void {
    mkdirSync(this.vaultsDir, { recursive: true });
    writeFileSync(this.configPath, JSON.stringify({ active: this.activeName }));
  }

  // ------------------------------------------------------------- Vault-Verwaltung

  async listVaults(): Promise<VaultMeta[]> {
    await fs.mkdir(this.vaultsDir, { recursive: true });
    const files = await fs.readdir(this.vaultsDir);
    const names = files.filter((f) => f.endsWith('.kdbx')).map((f) => f.replace(/\.kdbx$/, ''));
    const unique = [...new Set([this.activeName, ...names])];
    return unique.map((name) => ({ name, exists: names.includes(name), active: name === this.activeName }));
  }

  async switchVault(name: string): Promise<VaultInfo> {
    this.vault = this.makeVault(name);
    this.activeName = name;
    this.persistConfig();
    return this.status();
  }

  async create(name: string, masterPassword: string): Promise<void> {
    this.vault = this.makeVault(name);
    this.activeName = name;
    this.persistConfig();
    await this.vault.create(masterPassword);
  }

  async status(): Promise<VaultInfo> {
    const exists = await this.vault.exists();
    const status = !exists ? 'no-vault' : this.vault.state === 'unlocked' ? 'unlocked' : 'locked';
    return { status, exists, fileName: exists ? `${this.activeName}.kdbx` : undefined };
  }

  async unlock(masterPassword: string): Promise<void> {
    await this.vault.unlock(masterPassword);
  }

  lock(): void {
    this.vault.lock();
  }

  async changeMasterPassword(current: string, next: string): Promise<void> {
    await this.vault.changeMasterPassword(current, next);
  }

  // ------------------------------------------------------------- Eintraege (CRUD)

  listEntries(): VaultEntrySummary[] {
    return this.vault.listEntries().map((entry) => {
      const summary: VaultEntrySummary = {
        id: entry.id,
        title: entry.fields.title,
        userName: entry.fields.userName,
        notes: entry.fields.notes,
        hasKeyData: Boolean(entry.fields.keyData),
      };
      if (entry.fields.keyData) {
        // Passphrase (falls hinterlegt) wird nur zum Analyse-Zeitpunkt im Main verwendet.
        const passphrase = entry.fields.password || undefined;
        summary.hasPassphrase = Boolean(passphrase);
        const validation = validateSshKey(entry.fields.keyData, passphrase);
        if (validation.isValid) {
          summary.publicKey = validation.info.publicSsh;
          summary.fingerprint = validation.info.fingerprint;
          summary.keyType = validation.info.keyType;
        }
      }
      return summary;
    });
  }

  async createEntry(fields: VaultEntryFields): Promise<string> {
    return this.vault.createEntry(fields);
  }

  async updateEntry(id: string, fields: VaultEntryFields): Promise<void> {
    await this.vault.updateEntry(id, fields);
  }

  async deleteEntry(id: string): Promise<void> {
    await this.vault.deleteEntry(id);
  }

  /**
   * Holt das Passwort eines Eintrags - NUR fuer einen expliziten Copy-Vorgang des Users
   * (Clipboard-Guard). Das Secret verlaeuft dabei kurzzeitig an den Renderer.
   */
  getEntryPassword(id: string): string | undefined {
    return this.vault.getSecret(id, 'password');
  }

  // ------------------------------------------------------------- SSH-Keychain

  async generateKey(request: GenerateSshKeyRequest): Promise<SshKeyResult> {
    const info = generateSshKey(request.keyType, request.comment ?? 'ssh-central');
    return this.storeKey(info, request.title ?? request.comment ?? 'SSH Key');
  }

  async importKey(request: ImportSshKeyRequest): Promise<SshKeyResult> {
    const info = importSshKey(request.privateKey, request.passphrase, request.title);
    return this.storeKey(info, request.title ?? 'SSH Key', request.passphrase, request.notes);
  }

  /**
   * Aktualisiert einen Key-Eintrag: Name, Kommentar/Notizen, Passphrase (setzen/entfernen)
   * und optional den privaten Key. Der Key-Text wird im Main-Process validiert; oeffentlicher
   * Key und Fingerprint werden daraus neu berechnet. Die Eintrags-ID bleibt unveraendert,
   * damit Hosts mit `keyRef` weiterhin auf denselben Eintrag zeigen.
   */
  async updateKey(request: SshKeyUpdateRequest): Promise<SshKeyResult> {
    const entry = this.vault.listEntries().find((candidate) => candidate.id === request.id);
    const existingKey = entry?.fields.keyData;
    if (!entry || !existingKey) {
      throw new VaultError('Key-Eintrag nicht gefunden.');
    }

    const keyData = request.privateKey !== undefined ? request.privateKey : existingKey;
    const existingPassphrase = entry.fields.password || undefined;
    const passphrase = resolvePassphrase(request.passphrase, existingPassphrase);

    const validation = validateSshKey(keyData, passphrase);
    if (!validation.isValid) {
      throw new VaultError(validation.error);
    }
    const info = validation.info;
    const title = request.title !== undefined ? request.title : (entry.fields.title ?? 'SSH Key');

    await this.vault.updateEntry(request.id, {
      title,
      notes: request.notes !== undefined ? request.notes : entry.fields.notes,
      keyData: info.privateKey,
      // null entfernt die Passphrase aus dem Eintrag, undefined laesst sie unveraendert.
      password: request.passphrase === undefined ? undefined : (passphrase ?? null),
    });

    return this.toKeyResult(request.id, title, info);
  }

  /** Liefert den privaten Key eines Eintrags - NUR fuer einen bestaetigten Copy-Vorgang. */
  getEntryPrivateKey(id: string): string | undefined {
    return this.vault.getSecret(id, 'keyData') || undefined;
  }

  private async storeKey(info: SshKeyInfo, title: string, passphrase?: string, notes?: string): Promise<SshKeyResult> {
    const id = await this.vault.createEntry({
      title,
      keyData: info.privateKey,
      ...(passphrase ? { password: passphrase } : {}),
      ...(notes !== undefined ? { notes } : {}),
    });
    return this.toKeyResult(id, title, info);
  }

  private toKeyResult(id: string, title: string, info: SshKeyInfo): SshKeyResult {
    return {
      id,
      title,
      keyType: info.keyType,
      publicSsh: info.publicSsh,
      publicPem: info.publicPem,
      fingerprint: info.fingerprint,
      comment: info.comment,
    };
  }
}

/** Leitet die effektive Passphrase aus dem Request ab (undefined = unveraendert). */
function resolvePassphrase(requested: string | null | undefined, existing: string | undefined): string | undefined {
  if (requested === undefined) {
    return existing;
  }
  if (requested === null || requested === '') {
    return undefined;
  }
  return requested;
}
