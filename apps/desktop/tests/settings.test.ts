import { describe, it, expect, afterEach } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KdbxVault } from '@ssh-central/vault';
import {
  USER_SETTINGS_DEFAULTS,
  USER_SETTINGS_DEFINITIONS,
  VAULT_SETTINGS_DEFAULTS,
  sanitizeSettings,
  type SettingDefinition,
} from '@ssh-central/ipc-contracts';
import { UserSettings } from '../src/main/services/user-settings.js';
import { VaultSettings } from '../src/main/services/vault-settings.js';
import { KdbxVaultSettingsStorage } from '../src/main/services/kdbx-vault-settings-storage.js';
import { CHEAP_VAULT } from './helpers/cheap-kdf.js';

let dir: string | undefined;

afterEach(async () => {
  if (dir) {
    await rm(dir, { recursive: true, force: true });
    dir = undefined;
  }
});

describe('UserSettings (geräteweit, %APPDATA%/@ssh-local)', () => {
  it('persistiert Settings atomar und laedt sie beim Neustart', async () => {
    dir = await mkdtemp(join(tmpdir(), 'ssh-central-user-'));

    const settings = new UserSettings(dir);
    await settings.load();
    expect(settings.get()).toEqual(USER_SETTINGS_DEFAULTS);

    const next = await settings.update({ theme: 'light', terminalFontSize: 16 });
    expect(next.theme).toBe('light');
    expect(next.terminalFontSize).toBe(16);

    // Neu laden -> persistiert.
    const reloaded = new UserSettings(dir);
    await reloaded.load();
    expect(reloaded.get()).toEqual({ ...USER_SETTINGS_DEFAULTS, theme: 'light', terminalFontSize: 16 });
  });

  it('clammt Number-Settings auf min/max', async () => {
    dir = await mkdtemp(join(tmpdir(), 'ssh-central-user-'));
    const settings = new UserSettings(dir);
    await settings.load();

    await settings.update({ terminalFontSize: 999 });
    expect(settings.get().terminalFontSize).toBe(24); // max

    await settings.update({ terminalFontSize: -5 });
    expect(settings.get().terminalFontSize).toBe(8); // min
  });

  it('liefert Defaults bei beschädigter Datei (kein Crash)', async () => {
    dir = await mkdtemp(join(tmpdir(), 'ssh-central-user-'));
    await writeFile(join(dir, 'user-settings.json'), '{ kaputt', 'utf8');

    const settings = new UserSettings(dir);
    await settings.load();
    expect(settings.get()).toEqual(USER_SETTINGS_DEFAULTS);
  });

  it('updateChannel: Default stable, round-trip dev', async () => {
    dir = await mkdtemp(join(tmpdir(), 'ssh-central-user-'));
    const settings = new UserSettings(dir);
    await settings.load();
    expect(settings.get().updateChannel).toBe('stable');

    await settings.update({ updateChannel: 'dev' });
    expect(settings.get().updateChannel).toBe('dev');

    const reloaded = new UserSettings(dir);
    await reloaded.load();
    expect(reloaded.get().updateChannel).toBe('dev');
  });

  it('updateChannel: ungueltige Werte fallen auf stable zurueck', async () => {
    dir = await mkdtemp(join(tmpdir(), 'ssh-central-user-'));
    const settings = new UserSettings(dir);
    await settings.load();
    await settings.update({ updateChannel: 'dev' });
    await settings.update({ updateChannel: 'nightly' as never });
    expect(settings.get().updateChannel).toBe('stable');
  });

  it('updateChannel: Dev-Build ohne gespeicherte Einstellung nutzt dev und persistiert den Standard nicht', async () => {
    dir = await mkdtemp(join(tmpdir(), 'ssh-central-user-'));
    const settings = new UserSettings(dir, '1.6.1-dev.80');
    await settings.load();
    expect(settings.get().updateChannel).toBe('dev');

    // Andere Einstellung speichern -> updateChannel bleibt aus der Datei heraus.
    await settings.update({ theme: 'light' });
    const raw = JSON.parse(await readFile(join(dir, 'user-settings.json'), 'utf8')) as Record<string, unknown>;
    expect(raw.theme).toBe('light');
    expect('updateChannel' in raw).toBe(false);

    // Neu laden: Dev-Build bleibt dev, ein Stable-Build desselben Stands wird stable.
    const devReload = new UserSettings(dir, '1.6.1-dev.80');
    await devReload.load();
    expect(devReload.get().updateChannel).toBe('dev');
    const stableReload = new UserSettings(dir, '1.6.0');
    await stableReload.load();
    expect(stableReload.get().updateChannel).toBe('stable');
  });

  it('updateChannel: Stable-Build ohne gespeicherte Einstellung nutzt stable', async () => {
    dir = await mkdtemp(join(tmpdir(), 'ssh-central-user-'));
    const settings = new UserSettings(dir, '1.6.0');
    await settings.load();
    expect(settings.get().updateChannel).toBe('stable');
  });

  it('updateChannel: explizit gespeicherter Kanal gewinnt auf beiden Build-Typen', async () => {
    dir = await mkdtemp(join(tmpdir(), 'ssh-central-user-'));
    const devBuild = new UserSettings(dir, '1.6.1-dev.80');
    await devBuild.load();
    await devBuild.update({ updateChannel: 'stable' });

    const devReload = new UserSettings(dir, '1.6.1-dev.80');
    await devReload.load();
    expect(devReload.get().updateChannel).toBe('stable');

    await rm(join(dir, 'user-settings.json'));
    const stableBuild = new UserSettings(dir, '1.6.0');
    await stableBuild.load();
    await stableBuild.update({ updateChannel: 'dev' });

    const stableReload = new UserSettings(dir, '1.6.0');
    await stableReload.load();
    expect(stableReload.get().updateChannel).toBe('dev');
  });

  it('Sanitizer: updateChannel gueltig, ungueltig und fehlend', () => {
    const defaults = USER_SETTINGS_DEFAULTS as unknown as Record<string, unknown>;
    expect(sanitizeSettings(USER_SETTINGS_DEFINITIONS, defaults, { updateChannel: 'dev' }).updateChannel).toBe('dev');
    expect(sanitizeSettings(USER_SETTINGS_DEFINITIONS, defaults, { updateChannel: 'stable' }).updateChannel).toBe(
      'stable',
    );
    expect(sanitizeSettings(USER_SETTINGS_DEFINITIONS, defaults, { updateChannel: 'bogus' }).updateChannel).toBe(
      'stable',
    );

    // Fehlender Wert behaelt den bisherigen (gueltigen) Stand.
    const base: Record<string, unknown> = { ...defaults, updateChannel: 'dev' };
    expect(sanitizeSettings(USER_SETTINGS_DEFINITIONS, base, {}).updateChannel).toBe('dev');
    // Ungueltiger Wert faellt auch aus dev auf stable zurueck (fallbackToDefault).
    expect(sanitizeSettings(USER_SETTINGS_DEFINITIONS, base, { updateChannel: 123 }).updateChannel).toBe('stable');
  });

  it('Sanitizer: ungueltiger Wert anderer Settings behaelt den bisherigen Stand', () => {
    const definitions: SettingDefinition[] = [
      {
        key: 'mode',
        type: 'select',
        label: 'settings.updateChannel',
        default: 'a',
        options: [
          { value: 'a', label: 'settings.updateChannel.stable' },
          { value: 'b', label: 'settings.updateChannel.dev' },
        ],
        validate: (value) => (value === 'a' || value === 'b' ? null : 'settings.updateChannel.invalid'),
      },
    ];
    const base: Record<string, unknown> = { mode: 'b', other: 'bleibt' };
    const result = sanitizeSettings(definitions, base, { mode: 'ungueltig' });
    expect(result.mode).toBe('b');
    expect(result.other).toBe('bleibt');
  });
});

describe('VaultSettings (pro .kdbx, portabel)', () => {
  it('folgt der aktiven Datenbank: nach einem Wechsel gelten und landen Werte im neuen Tresor', async () => {
    dir = await mkdtemp(join(tmpdir(), 'ssh-central-vaultset-'));
    const first = new KdbxVault(join(dir, 'first.kdbx'), CHEAP_VAULT);
    const second = new KdbxVault(join(dir, 'second.kdbx'), CHEAP_VAULT);
    await first.create('pw-1234567890');
    await second.create('pw-1234567890');
    let active = first;
    const settings = new VaultSettings(new KdbxVaultSettingsStorage(() => active));
    await settings.load();
    await settings.update({ autoLockMinutes: 5 });

    active = second;
    await settings.load();
    expect(settings.get().autoLockMinutes).toBe(VAULT_SETTINGS_DEFAULTS.autoLockMinutes);
    await settings.update({ autoLockMinutes: 60 });
    expect(await second.readSettings()).toMatchObject({ autoLockMinutes: 60 });
    expect(await first.readSettings()).toMatchObject({ autoLockMinutes: 5 });
  });

  it('round-trip ueber KdbxVaultSettingsStorage inkl. lock/unlock', async () => {
    dir = await mkdtemp(join(tmpdir(), 'ssh-central-vaults-'));
    const vault = new KdbxVault(join(dir, 'vault.kdbx'), CHEAP_VAULT);
    await vault.create('pw-1234567890');

    const settings = new VaultSettings(new KdbxVaultSettingsStorage(() => vault));
    await settings.load();
    expect(settings.get()).toEqual(VAULT_SETTINGS_DEFAULTS);

    await settings.update({ autoLockMinutes: 60, clipboardClearSeconds: 30 });
    expect(settings.get().autoLockMinutes).toBe(60);
    expect(settings.get().clipboardClearSeconds).toBe(30);

    // Persistiert ueber lock/unlock (jede .kdbx = portable Einheit).
    vault.lock();
    await new Promise((r) => setTimeout(r, 50));
    await vault.unlock('pw-1234567890');

    const reloaded = new VaultSettings(new KdbxVaultSettingsStorage(() => vault));
    await reloaded.load();
    expect(reloaded.get().autoLockMinutes).toBe(60);
    expect(reloaded.get().clipboardClearSeconds).toBe(30);

    // App-Settings erscheinen NICHT als Passwort-Eintrag.
    expect(vault.listEntries()).toHaveLength(0);
  });

  it('listOrder: uebersteht lock/unlock, ungueltige und fehlende Listen behalten den Stand', async () => {
    dir = await mkdtemp(join(tmpdir(), 'ssh-central-vaults-'));
    const vault = new KdbxVault(join(dir, 'vault.kdbx'), CHEAP_VAULT);
    await vault.create('pw-1234567890');
    const settings = new VaultSettings(new KdbxVaultSettingsStorage(() => vault));
    await settings.load();

    await settings.update({ listOrder: { hosts: ['b', 'a', 'b'], passwords: ['p'], keys: [] } });
    await settings.update({ listOrder: { hosts: 'kaputt', keys: ['k', 1] } as never });
    await settings.update({ autoLockMinutes: 60 });

    vault.lock();
    await vault.unlock('pw-1234567890');
    const reloaded = new VaultSettings(new KdbxVaultSettingsStorage(() => vault));
    await reloaded.load();
    expect(reloaded.get().listOrder).toEqual({ hosts: ['b', 'a'], passwords: ['p'], keys: [] });
  });

  it('fileOpeners: uebersteht lock/unlock, ergaenzt je Endung und verwirft ungueltige Werte', async () => {
    dir = await mkdtemp(join(tmpdir(), 'ssh-central-vaults-'));
    const vault = new KdbxVault(join(dir, 'vault.kdbx'), CHEAP_VAULT);
    await vault.create('pw-1234567890');
    const settings = new VaultSettings(new KdbxVaultSettingsStorage(() => vault));
    await settings.load();

    await settings.update({ fileOpeners: { txt: 'notepad', md: 'vscode' } });
    await settings.update({ fileOpeners: { txt: 'vscode', log: 1, conf: '' } as never });
    await settings.update({ fileOpeners: 'kaputt' as never });

    vault.lock();
    await vault.unlock('pw-1234567890');
    const reloaded = new VaultSettings(new KdbxVaultSettingsStorage(() => vault));
    await reloaded.load();
    expect(reloaded.get().fileOpeners).toEqual({ txt: 'vscode', md: 'vscode' });
  });

  it('zwei Geraete: eine Aenderung ueberschreibt keine fremden Settings', async () => {
    dir = await mkdtemp(join(tmpdir(), 'ssh-central-vaults-'));
    const file = join(dir, 'vault.kdbx');
    const vaultA = new KdbxVault(file, CHEAP_VAULT);
    await vaultA.create('pw-1234567890');
    const vaultB = new KdbxVault(file, CHEAP_VAULT);
    await vaultB.unlock('pw-1234567890');
    const deviceA = new VaultSettings(new KdbxVaultSettingsStorage(() => vaultA));
    const deviceB = new VaultSettings(new KdbxVaultSettingsStorage(() => vaultB));
    await deviceA.load();
    await deviceB.load();

    await deviceB.update({ autoLockMinutes: 60, listOrder: { hosts: ['b', 'a'] } });
    const merged = await deviceA.update({ listOrder: { passwords: ['p'] } });

    expect(merged).toMatchObject({ autoLockMinutes: 60, listOrder: { hosts: ['b', 'a'], passwords: ['p'], keys: [] } });
    expect(await vaultA.readSettings()).toEqual(merged);
  });

  it('gescheitertes Speichern laesst den bisherigen Stand gelten', async () => {
    const settings = new VaultSettings({
      loadSettings: async () => ({}),
      saveSettings: async (change) => {
        change({});
        throw new Error('Datei gesperrt');
      },
    });
    await settings.load();
    await expect(settings.update({ autoLockMinutes: 60 })).rejects.toThrow('Datei gesperrt');
    expect(settings.get()).toEqual(VAULT_SETTINGS_DEFAULTS);
  });

  it('clammt und validiert Vault-Settings', async () => {
    dir = await mkdtemp(join(tmpdir(), 'ssh-central-vaults-'));
    const vault = new KdbxVault(join(dir, 'vault.kdbx'), CHEAP_VAULT);
    await vault.create('pw-1234567890');

    const settings = new VaultSettings(new KdbxVaultSettingsStorage(() => vault));
    await settings.load();
    await settings.update({ clipboardClearSeconds: 999 });
    expect(settings.get().clipboardClearSeconds).toBe(300); // max clamp
  });
});
