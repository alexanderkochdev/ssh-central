import { promises as fs } from 'node:fs';
import { dirname } from 'node:path';
import type { PluginTokenStatus } from '@ssh-central/ipc-contracts';
import { isInsecureStorageBackend } from '../services/safe-storage.js';
import { PluginRemoteError } from './remote-error.js';

/** Sichtbares ASCII: schliesst Zeilenumbrueche und damit eingeschleuste Header aus. */
const TOKEN_PATTERN = /^[\x21-\x7e]{1,512}$/;

/**
 * Geraeteweiter GitHub-Token fuer private Plugin-Repos, verschluesselt per `safeStorage`.
 * Die Datei liegt ausserhalb von `plugins/`, damit das plugin://-Protokoll sie nie ausliefert.
 */
export class GitHubTokenStore {
  constructor(
    private readonly filePath: string,
    private readonly safeStorage: () => Electron.SafeStorage | undefined,
  ) {}

  async status(): Promise<PluginTokenStatus> {
    return { configured: (await this.read()) !== null };
  }

  async set(value: unknown): Promise<PluginTokenStatus> {
    const token = typeof value === 'string' ? value.trim() : '';
    if (!TOKEN_PATTERN.test(token)) throw new PluginRemoteError('tokenRejected');
    const safe = this.secureStorage();
    if (!safe) throw new PluginRemoteError('keystoreUnavailable');
    const encrypted = safe.encryptString(token).toString('base64');
    await fs.mkdir(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    await fs.writeFile(tmp, JSON.stringify({ token: encrypted }), { encoding: 'utf8', mode: 0o600 });
    await fs.rename(tmp, this.filePath);
    return { configured: true };
  }

  async clear(): Promise<PluginTokenStatus> {
    await fs.rm(this.filePath, { force: true });
    return { configured: false };
  }

  /** Nur fuer den Main-Process. Unlesbare oder unsicher gespeicherte Token gelten als nicht gesetzt. */
  async read(): Promise<string | null> {
    const safe = this.secureStorage();
    if (!safe) return null;
    try {
      const { token } = JSON.parse(await fs.readFile(this.filePath, 'utf8')) as { token?: unknown };
      if (typeof token !== 'string') return null;
      const value = safe.decryptString(Buffer.from(token, 'base64'));
      return TOKEN_PATTERN.test(value) ? value : null;
    } catch {
      return null;
    }
  }

  private secureStorage(): Electron.SafeStorage | null {
    const safe = this.safeStorage();
    return safe?.isEncryptionAvailable() && !isInsecureStorageBackend(safe) ? safe : null;
  }
}
