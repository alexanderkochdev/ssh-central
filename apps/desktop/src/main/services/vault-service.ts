import path from 'node:path';
import { createHash } from 'node:crypto';
import { promises as fs, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { app } from 'electron';
import { KdbxVault, VaultError, generateSshKey, importSshKey, validateSshKey } from '@ssh-central/vault';
import type { KdbxVaultOptions, KdfCheckResult, SshKeyInfo } from '@ssh-central/vault';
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
import { withErrorCode } from '@ssh-central/ipc-contracts';

/**
 * Verwaltet mehrere KeePass/KDBX-Vault-Datenbanken (benannte .kdbx-Dateien in userData/vaults).
 * Die aktive Datenbank wird über eine kleine Konfiguration persistiert. Entschlüsseltes
 * Material lebt ausschließlich im Main-Process (nie im Renderer).
 */
interface CachedKeySummary {
  /** Hash aus Key-Text und Passphrase: erkennt Aenderungen ohne Secrets zu duplizieren. */
  digest: string;
  publicKey?: string;
  fingerprint?: string;
  keyType?: string;
}

export class VaultService {
  private readonly vaultsDir: string;
  private readonly configPath: string;
  private vault: KdbxVault;
  private activeName = 'default';
  /** Cache der teuren Key-Analyse (Public Key/Fingerprint), invalidiert beim Sperren/Wechsel. */
  private readonly keySummaryCache = new Map<string, CachedKeySummary>();

  /** `vaultOptions` nutzen nur Tests; die App erzeugt den Service ohne Argument. */
  constructor(private readonly vaultOptions: KdbxVaultOptions = {}) {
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
    return new KdbxVault(path.join(this.vaultsDir, `${name}.kdbx`), this.vaultOptions);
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
    this.activate(name, this.makeVault(name));
    return this.status();
  }

  async create(name: string, masterPassword: string): Promise<void> {
    // Erst nach Erfolg wechseln: ein abgelehnter Name laesst die aktive Datenbank unberuehrt.
    const created = this.makeVault(name);
    await created.create(masterPassword);
    this.activate(name, created);
  }

  /** Macht `next` zur aktiven Datenbank und verwirft das entschluesselte Material der bisherigen. */
  private activate(name: string, next: KdbxVault): void {
    this.vault.lock();
    this.keySummaryCache.clear();
    this.vault = next;
    this.activeName = name;
    this.persistConfig();
  }

  async status(): Promise<VaultInfo> {
    const exists = await this.vault.exists();
    const status = !exists ? 'no-vault' : this.vault.state === 'unlocked' ? 'unlocked' : 'locked';
    return { status, exists, fileName: exists ? `${this.activeName}.kdbx` : undefined };
  }

  async unlock(masterPassword: string): Promise<void> {
    await this.vault.unlock(masterPassword);
  }

  /** Hebt schwache Argon2-Werte des entsperrten Tresors an, siehe `KdbxVault.strengthenKdf`. */
  async strengthenKdf(): Promise<KdfCheckResult> {
    return this.vault.strengthenKdf();
  }

  lock(): void {
    this.keySummaryCache.clear();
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
        const keySummary = this.summarizeKey(entry.id, entry.fields.keyData, passphrase);
        summary.publicKey = keySummary.publicKey;
        summary.fingerprint = keySummary.fingerprint;
        summary.keyType = keySummary.keyType;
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
    this.keySummaryCache.delete(id);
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
    assertKeyUpdateRequest(request);
    const entry = this.vault.listEntries().find((candidate) => candidate.id === request.id);
    const existingKey = entry?.fields.keyData;
    if (!entry || !existingKey) {
      throw new VaultError(withErrorCode('Key-Eintrag nicht gefunden.', 'vault.entryMissing'));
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
    this.cacheKeySummary(request.id, info.privateKey, passphrase, info);

    return this.toKeyResult(request.id, title, info);
  }

  /** Liefert den privaten Key eines Eintrags - NUR fuer den Main-internen Copy-Vorgang. */
  getEntryPrivateKey(id: string): string | undefined {
    assertEntryId(id);
    return this.vault.getSecret(id, 'keyData') || undefined;
  }

  private async storeKey(info: SshKeyInfo, title: string, passphrase?: string, notes?: string): Promise<SshKeyResult> {
    const id = await this.vault.createEntry({
      title,
      keyData: info.privateKey,
      ...(passphrase ? { password: passphrase } : {}),
      ...(notes !== undefined ? { notes } : {}),
    });
    this.cacheKeySummary(id, info.privateKey, passphrase, info);
    return this.toKeyResult(id, title, info);
  }

  /**
   * Liefert Public Key/Fingerprint/Keytyp eines Eintrags. Die Analyse (bei verschluesselten
   * Keys inklusive Entschluesselung) laeuft nur, wenn sich Key-Text oder Passphrase geaendert
   * haben; sonst kommt das Ergebnis aus dem Cache.
   */
  private summarizeKey(id: string, keyData: string, passphrase: string | undefined): CachedKeySummary {
    const digest = keyDigest(keyData, passphrase);
    const cached = this.keySummaryCache.get(id);
    if (cached && cached.digest === digest) {
      return cached;
    }
    const validation = validateSshKey(keyData, passphrase);
    const entry: CachedKeySummary = validation.isValid ? this.buildCachedSummary(digest, validation.info) : { digest };
    this.keySummaryCache.set(id, entry);
    return entry;
  }

  private cacheKeySummary(id: string, keyData: string, passphrase: string | undefined, info: SshKeyInfo): void {
    this.keySummaryCache.set(id, this.buildCachedSummary(keyDigest(keyData, passphrase), info));
  }

  private buildCachedSummary(digest: string, info: SshKeyInfo): CachedKeySummary {
    return {
      digest,
      publicKey: info.publicSsh,
      fingerprint: info.fingerprint,
      keyType: info.keyType,
    };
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

const MAX_ENTRY_ID_LENGTH = 200;
const MAX_TITLE_LENGTH = 500;
const MAX_NOTES_LENGTH = 20_000;
const MAX_PRIVATE_KEY_LENGTH = 100_000;
const MAX_PASSPHRASE_LENGTH = 4096;

/** Prueft die Eintrags-ID aus einer IPC-Anfrage (String, nicht leer, begrenzte Laenge). */
function assertEntryId(id: unknown): asserts id is string {
  if (typeof id !== 'string' || id.trim().length === 0 || id.length > MAX_ENTRY_ID_LENGTH) {
    throw new VaultError(withErrorCode('Ungueltige Eintrags-ID.', 'vault.invalidInput'));
  }
}

/** Prueft optionale String-Felder einer IPC-Anfrage (Typ + Laengenbegrenzung). */
function assertOptionalString(value: unknown, field: string, maxLength: number): void {
  if (value === undefined) {
    return;
  }
  if (typeof value !== 'string' || value.length > maxLength) {
    throw new VaultError(withErrorCode(`Ungueltiges Feld: ${field}.`, 'vault.invalidInput'));
  }
}

/** Prueft eine optionale Passphrase (String, null zum Entfernen, begrenzte Laenge). */
function assertOptionalPassphrase(value: unknown): void {
  if (value === undefined || value === null) {
    return;
  }
  if (typeof value !== 'string' || value.length > MAX_PASSPHRASE_LENGTH) {
    throw new VaultError(withErrorCode('Ungueltige Passphrase.', 'vault.invalidInput'));
  }
}

/** Validiert die komplette Update-Anfrage, bevor Secrets beruehrt werden. */
function assertKeyUpdateRequest(request: unknown): asserts request is SshKeyUpdateRequest {
  if (request === null || typeof request !== 'object') {
    throw new VaultError(withErrorCode('Ungueltige Anfrage.', 'vault.invalidInput'));
  }
  const candidate = request as Record<string, unknown>;
  assertEntryId(candidate.id);
  assertOptionalString(candidate.title, 'title', MAX_TITLE_LENGTH);
  assertOptionalString(candidate.notes, 'notes', MAX_NOTES_LENGTH);
  assertOptionalString(candidate.privateKey, 'privateKey', MAX_PRIVATE_KEY_LENGTH);
  assertOptionalPassphrase(candidate.passphrase);
}

/** Cache-Schluessel fuer die Key-Analyse: Hash statt Klartext, damit keine Secrets dupliziert werden. */
function keyDigest(keyData: string, passphrase: string | undefined): string {
  return createHash('sha256')
    .update(keyData)
    .update('\u0000')
    .update(passphrase ?? '')
    .digest('hex');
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
