import { common } from './de/common.js';
import { hosts } from './de/hosts.js';
import { vault } from './de/vault.js';
import { settings } from './de/settings.js';
import { sftp } from './de/sftp.js';
import { terminal } from './de/terminal.js';
import { plugins } from './de/plugins.js';
import { commands } from './de/commands.js';
import { update } from './de/update.js';
import { errors } from './de/errors.js';

/** Zusammengefuehrtes deutsches Woerterbuch. */
export const de = {
  ...common,
  ...errors,
  ...hosts,
  ...vault,
  ...settings,
  ...sftp,
  ...terminal,
  ...plugins,
  ...commands,
  ...update,
};

/** Jeder gueltige Text-Schluessel; das deutsche Woerterbuch gibt ihn vor. */
export type TranslationKey = keyof typeof de;
