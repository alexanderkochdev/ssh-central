import type { TranslationKey } from './de.js';
import { common } from './en/common.js';
import { hosts } from './en/hosts.js';
import { vault } from './en/vault.js';
import { settings } from './en/settings.js';
import { sftp } from './en/sftp.js';
import { terminal } from './en/terminal.js';
import { plugins } from './en/plugins.js';
import { commands } from './en/commands.js';
import { update } from './en/update.js';
import { errors } from './en/errors.js';

/** Zusammengefuehrtes englisches Woerterbuch. */
export const en: Record<TranslationKey, string> = {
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
