import { realpathSync } from 'node:fs';
import { Module } from 'node:module';
import { isInsideDirectory } from './plugin-id.js';

/**
 * Entfernt alle geladenen Module unterhalb von `dir` aus dem `require`-Cache. Node fuehrt
 * Module unter ihrem echten Pfad, deshalb zaehlt auch das Ziel eines verlinkten Ordners.
 */
export function purgeRequireCache(dir: string, cache: NodeJS.Dict<NodeJS.Module>): void {
  const roots = new Set([dir]);
  try {
    roots.add(realpathSync.native(dir));
  } catch {
    // Ordner existiert nicht (mehr): der angegebene Pfad genuegt.
  }
  const isInside = (file: string): boolean => [...roots].some((root) => isInsideDirectory(root, file));
  for (const file of Object.keys(cache)) {
    if (isInside(file)) {
      delete cache[file];
    }
  }
  // Aufgeloeste Pfade merkt sich Node getrennt; `./lib` kann nun woanders hinzeigen.
  const resolved = (Module as unknown as { _pathCache?: Record<string, string> })._pathCache ?? {};
  for (const [request, file] of Object.entries(resolved)) {
    if (typeof file === 'string' && isInside(file)) {
      delete resolved[request];
    }
  }
}
