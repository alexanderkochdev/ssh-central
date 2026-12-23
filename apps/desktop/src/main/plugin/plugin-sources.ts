import { promises as fs, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertPluginId, isValidPluginId } from './plugin-id.js';
import { parseRepoSlug } from './plugin-repo.js';

/** Gepinnte Update-Quelle je Plugin (`plugins/sources.json`: `{ "<id>": "owner/repo" }`). */
export class PluginSourceStore {
  private cache: Map<string, string> | null = null;
  private readonly filePath: string;

  constructor(private readonly pluginsDir: string) {
    this.filePath = join(pluginsDir, 'sources.json');
  }

  get(name: string): string | null {
    return this.read().get(name) ?? null;
  }

  /** Setzt die Quelle; `null` entfernt sie. */
  async set(name: string, repo: string | null): Promise<void> {
    const pluginId = assertPluginId(name);
    const slug = repo === null ? null : parseRepoSlug(repo);
    if (repo !== null && slug === null) {
      throw new Error('Ungueltiges Repo fuer die Plugin-Quelle.');
    }
    if (this.get(pluginId) === slug) return;
    const next = new Map(this.read());
    if (slug === null) next.delete(pluginId);
    else next.set(pluginId, slug);
    await fs.mkdir(this.pluginsDir, { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(Object.fromEntries(next)), 'utf8');
    await fs.rename(tmp, this.filePath);
    this.cache = next;
  }

  private read(): Map<string, string> {
    if (this.cache) return this.cache;
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.filePath, 'utf8'));
    } catch {
      raw = null;
    }
    const clean = new Map<string, string>();
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      for (const [name, value] of Object.entries(raw)) {
        const repo = parseRepoSlug(value);
        if (isValidPluginId(name) && repo) clean.set(name, repo);
      }
    }
    this.cache = clean;
    return clean;
  }
}
