import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { PLUGIN_PERMISSIONS, type PluginPermission, withErrorCode } from '@ssh-central/ipc-contracts';
import { assertPluginId, resolvePluginEntry } from './plugin-id.js';
import { parseRepositoryField } from './plugin-repo.js';
import type { PluginManifest } from './types.js';

/** Ergebnis eines Plugin-Manifests, nachdem alle externen Felder validiert wurden. */
export interface ValidatedManifest {
  name: string;
  version: string;
  description?: string;
  main: string;
  uiEntry?: string;
  tabs: { id: string; label: string }[];
  requestedPermissions: PluginPermission[];
  enabled: boolean;
  /** GitHub-Repo aus `repository`; nur Vorschlag, bis die Quelle gepinnt ist. */
  repo: string | null;
  /** Einstieg laeuft als ES-Modul; solche Pakete lassen sich nicht im laufenden Betrieb ersetzen. */
  isEsModule: boolean;
}

export async function readManifest(dir: string): Promise<PluginManifest | null> {
  try {
    return JSON.parse(await fs.readFile(join(dir, 'package.json'), 'utf8'));
  } catch {
    return null;
  }
}

/** Schreibt den Aktiv-Zustand in das Manifest (einzige Stelle, an der er gespeichert ist). */
export async function writeManifestEnabled(dir: string, enabled: boolean): Promise<void> {
  const manifest = await readManifest(dir);
  if (!manifest) {
    throw new Error('Manifest nicht aenderbar.');
  }
  manifest.sshCentral = { ...(manifest.sshCentral ?? {}), enabled };
  await fs.writeFile(join(dir, 'package.json'), JSON.stringify(manifest, null, 2), 'utf8');
}

/**
 * Liest das Manifest und validiert jedes extern beeinflussbare Feld zur Laufzeit
 * (TypeScript-Typen sind nur Compile-Zeit). Wirft bei ungueltigen Feldern; ein fehlendes
 * oder kaputtes `package.json` liefert `null`.
 */
export async function readValidatedManifest(dir: string): Promise<ValidatedManifest | null> {
  const raw = await readManifest(dir);
  if (!raw || typeof raw !== 'object') return null;
  const name = assertPluginId(raw.name);
  if (typeof raw.version !== 'string' || raw.version.trim() === '') {
    throw new Error('Manifest ohne gueltige "version".');
  }

  const main = raw.main === undefined ? 'index.js' : raw.main;
  resolvePluginEntry(dir, main, 'main');
  const uiEntryRaw = raw.sshCentral?.ui?.entry;
  if (uiEntryRaw !== undefined) {
    // Nur validieren: der Pfad wird spaeter gegen `plugin://` aufgeloest.
    resolvePluginEntry(dir, uiEntryRaw, 'sshCentral.ui.entry');
  }
  const tabs = (Array.isArray(raw.sshCentral?.tabs) ? raw.sshCentral.tabs : []).filter(
    (tab): tab is { id: string; label: string } =>
      Boolean(tab) && typeof tab.id === 'string' && typeof tab.label === 'string',
  );
  return {
    name,
    version: raw.version,
    description: typeof raw.description === 'string' ? raw.description : undefined,
    main,
    uiEntry: typeof uiEntryRaw === 'string' ? uiEntryRaw : undefined,
    tabs,
    requestedPermissions: requestedPermissionsFromManifest(raw),
    enabled: raw.sshCentral?.enabled !== false,
    repo: parseRepositoryField(raw.repository),
    isEsModule: /\.mjs$/.test(main) || (raw.type === 'module' && !/\.cjs$/.test(main)),
  };
}

/** Liest die vom Manifest ANGEFORDERTEN Berechtigungen (keine Zustimmung, nur Wunschliste). */
function requestedPermissionsFromManifest(manifest: PluginManifest): PluginPermission[] {
  const declared = manifest.sshCentral?.permissions;
  if (!declared || typeof declared !== 'object') {
    return [];
  }
  return PLUGIN_PERMISSIONS.filter((permission) => declared[permission] === true);
}

/** Findet den Ordner mit `package.json` in einem entpackten Archiv (Wurzel oder erste Ebene). */
export async function findPluginDir(root: string): Promise<string> {
  if (await hasManifest(root)) return root;
  const entries = await fs.readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory() && (await hasManifest(join(root, entry.name)))) {
      return join(root, entry.name);
    }
  }
  throw new Error(withErrorCode('Kein package.json im Plugin-Archiv gefunden.', 'plugin.invalidArchive'));
}

async function hasManifest(dir: string): Promise<boolean> {
  return fs.access(join(dir, 'package.json')).then(
    () => true,
    () => false,
  );
}
