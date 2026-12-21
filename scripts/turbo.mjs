#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Turbo resolves the package manager binary (pnpm) through PATH. In corepack-only
// environments (e.g. CI images without a global pnpm shim) that lookup fails before any
// task runs. Prepending our own forwarding shim makes `turbo` work there as well.

const rootDirectory = join(dirname(fileURLToPath(import.meta.url)), '..');
const shimDirectory = join(rootDirectory, 'scripts', 'bin');
const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === 'path') ?? 'PATH';
const currentPath = process.env[pathKey] ?? '';

const turboBinary = join(rootDirectory, 'node_modules', '.bin', process.platform === 'win32' ? 'turbo.cmd' : 'turbo');
const result = spawnSync(turboBinary, process.argv.slice(2), {
  cwd: rootDirectory,
  stdio: 'inherit',
  env: {
    ...process.env,
    [pathKey]: `${shimDirectory}${delimiter}${currentPath}`,
  },
});

if (result.error) {
  console.error(`Failed to run turbo: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
