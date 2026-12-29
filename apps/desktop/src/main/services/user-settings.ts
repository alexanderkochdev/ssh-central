import { promises as fs } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  USER_SETTINGS_DEFAULTS,
  USER_SETTINGS_DEFINITIONS,
  type SettingDefinition,
  type UserSettingsValues,
} from '@ssh-central/ipc-contracts';
import { SettingsProvider } from './settings-provider.js';
import { resolveUpdateChannel } from './update-channel.js';
import { renameWithRetry } from '@ssh-central/vault';

/**
 * Geräteweite UserSettings (Theme, Sprache, Terminal, Debug).
 *
 * Gespeichert in `%APPDATA%/@ssh-local/user-settings.json` - AUSSERHALB des Vaults,
 * damit sie bereits auf dem Login-Screen verfügbar sind (vor dem Unlock).
 * Schreiben ist atomar (tmp + rename), validiert über das gemeinsame Schema.
 *
 * Ohne gespeicherten Update-Kanal folgt der effektive Kanal der installierten Version
 * (Dev-Build -> dev). Dieser Standard wird nicht persistiert: solange der User den Kanal
 * nicht explizit waehlt, bleibt `updateChannel` in der Datei ausgespart.
 */
export class UserSettings extends SettingsProvider<UserSettingsValues> {
  private readonly filePath: string;
  private hasStoredUpdateChannel = false;

  constructor(
    baseDir: string,
    private readonly appVersion = '',
  ) {
    super(USER_SETTINGS_DEFAULTS);
    this.filePath = join(baseDir, 'user-settings.json');
  }

  override definitions(): SettingDefinition[] {
    return USER_SETTINGS_DEFINITIONS;
  }

  override async load(): Promise<void> {
    let storedChannel: UserSettingsValues['updateChannel'] | undefined;
    try {
      const raw = JSON.parse(await fs.readFile(this.filePath, 'utf8')) as Partial<UserSettingsValues> | null;
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error('user-settings.json enthaelt kein Objekt.');
      }
      storedChannel = raw.updateChannel === 'stable' || raw.updateChannel === 'dev' ? raw.updateChannel : undefined;
      this.value = this.sanitize(raw, this.value);
    } catch {
      // Datei fehlt oder ist beschädigt -> Defaults (beschädigte Settings nie rendern/ausliefern).
      storedChannel = undefined;
      this.value = { ...USER_SETTINGS_DEFAULTS };
    }
    this.hasStoredUpdateChannel = storedChannel !== undefined;
    // Ohne gespeicherten Kanal entscheidet die installierte Version (Dev-Build -> dev).
    this.value = { ...this.value, updateChannel: resolveUpdateChannel(storedChannel, this.appVersion) };
  }

  override async update(patch: Partial<UserSettingsValues>): Promise<UserSettingsValues> {
    if (Object.prototype.hasOwnProperty.call(patch, 'updateChannel')) {
      this.hasStoredUpdateChannel = true;
    }
    return super.update(patch);
  }

  override async save(): Promise<void> {
    await fs.mkdir(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    const payload: Partial<UserSettingsValues> = { ...this.value };
    if (!this.hasStoredUpdateChannel) {
      delete payload.updateChannel;
    }
    await fs.writeFile(tmp, JSON.stringify(payload, null, 2), 'utf8');
    await renameWithRetry(tmp, this.filePath);
  }
}
