import type { PluginPermission, PluginRemoteErrorCode } from '@ssh-central/ipc-contracts';

/** Error codes of the main process; every message names the next step. */
const errors: Record<`plugins.error.${PluginRemoteErrorCode}`, string> = {
  'plugins.error.invalidUrl': 'This is not a valid GitHub link. Expected, for example: https://github.com/owner/repo.',
  'plugins.error.notFoundOrPrivate':
    'The repo was not found or is private. Check the link. Private repos need a GitHub token with access to this repo.',
  'plugins.error.tokenRejected':
    'GitHub rejected the stored token. It has expired, was revoked or is not approved yet. Store a valid token.',
  'plugins.error.rateLimited': 'GitHub is not accepting more requests right now. Try again in about an hour.',
  'plugins.error.network': 'GitHub cannot be reached. Check your internet connection and try again.',
  'plugins.error.noRelease':
    'This repo has no stable release yet. It can be installed as soon as the author publishes one.',
  'plugins.error.noAsset': 'The release contains no plugin ZIP. Ask the author to attach it to the release.',
  'plugins.error.ambiguousAsset':
    'The release contains several ZIP files and none is clearly the plugin. Ask the author to name it <plugin-id>-<version>.zip.',
  'plugins.error.tooLarge':
    'The plugin package is too large (at most 50 MB, 200 MB and 5000 files unpacked). Contact the author.',
  'plugins.error.digestMissing':
    'GitHub provides no checksum for this file, so it will not be installed. Ask the author to upload the ZIP again.',
  'plugins.error.digestMismatch':
    'The downloaded file does not match its checksum and was discarded. Try again. If the error persists, contact the author.',
  'plugins.error.invalidPackage': 'The ZIP is not a valid SSH Central plugin. Check the link or contact the author.',
  'plugins.error.versionMismatch':
    'Release tag and plugin version do not match. Ask the author to correct the release.',
  'plugins.error.idMismatch':
    'The release contains a different plugin than the installed one. Nothing was changed. Contact the author.',
  'plugins.error.notNewer': 'There is no newer version. The plugin is already up to date.',
  'plugins.error.noSource': 'No update source is known for this plugin. Install it once using its GitHub link.',
  'plugins.error.ticketExpired': 'The preview has expired or the plugin has changed in the meantime. Start again.',
  'plugins.error.busy': 'Another operation is already running for this plugin. Wait a moment and try again.',
  'plugins.error.loadFailed':
    'The new version could not be started. The previous state was restored. Report the error to the author, the app log has the details.',
  'plugins.error.keystoreUnavailable':
    'The token cannot be stored securely on this device. Set up a system keyring (on Linux e.g. GNOME Keyring or KWallet) and try again.',
  'plugins.error.unknown': 'An unexpected error occurred. Try again. See the app log for details.',
};

/** Permissions in plain words. */
const permissions: Record<`plugins.permission.${PluginPermission}`, string> = {
  'plugins.permission.hosts': 'Read your host list (names, addresses, user names, no passwords)',
  'plugins.permission.exec': 'Run commands on your servers',
  'plugins.permission.terminal': 'Open, read and control terminal sessions on your servers',
  'plugins.permission.sftp': 'Read, change, transfer and delete files on your servers',
  'plugins.permission.windows': 'Open and close its own windows',
  'plugins.permission.settings': 'Read app and vault settings (no passwords)',
};

/** Plugins (English). */
export const plugins = {
  'plugins.title': 'Plugins',
  'plugins.install': 'Install ZIP',
  'plugins.empty': 'No plugins installed yet. Paste the GitHub link of a plugin above.',
  'plugins.tabsHint': 'Plugins can add extra tabs next to Hosts and Vault.',
  'plugins.enabled': 'Enabled',
  'plugins.disabled': 'Disabled',
  'plugins.permissions': 'Permissions',
  'plugins.autoApprovePermissions': 'Automatically allow permissions',
  'plugins.requested': 'requested',
  'plugins.approved': 'Approved',
  'plugins.approve': 'Approve',
  'plugins.deny': 'Deny',
  'plugins.pendingApproval': 'Not approved: the plugin code is only loaded and executed after your consent.',
  'plugins.trustWarning':
    'Plugins are native extension code. They run with the privileges of the application and can access everything your user account can (files, network, the decrypted vault). The permissions below only limit the plugin API, not the Node privileges. Install plugins from trustworthy sources only.',
  'plugins.clearData': 'Clear data',
  'plugins.dataCleared': 'Plugin data deleted.',
  'plugins.logs': 'Logs',
  'plugins.logsTitle': 'Plugin Logs',
  'plugins.noLogs': 'No log entries.',
  'plugins.all': 'All',
  'plugins.link.label': 'GitHub link',
  'plugins.link.hint': 'Paste the link of the plugin repo, for example from the address bar.',
  'plugins.link.install': 'Install',
  'plugins.remote.preparing': 'Downloading and verifying plugin …',
  'plugins.remote.committing': 'Installing …',
  'plugins.remote.installed': '{name} {version} is installed and enabled.',
  'plugins.remote.updated': '{name} was updated to {version}.',
  'plugins.remote.failed': '{name}: installation failed',
  'plugins.source': 'Source:',
  'plugins.source.none': 'No update source known.',
  'plugins.updates.check': 'Check for updates',
  'plugins.updates.none': 'No new versions found.',
  'plugins.updates.available': 'New versions are available. Update them directly at the respective plugin.',
  'plugins.updates.partial': 'Not all plugins could be checked. The reason is shown at the respective plugin.',
  'plugins.updates.misplaced':
    'Cannot be updated: the plugin folder is not named like the plugin ID. Quit SSH Central, rename the folder in the plugin directory to "{name}" and start the app again.',
  'plugins.updates.failed': 'The check failed. Try again.',
  'plugins.update.action': 'Update',
  'plugins.update.toVersion': 'Update to {version}',
  'plugins.update.running': 'Updating …',
  'plugins.preview.installTitle': 'Install plugin?',
  'plugins.preview.updateTitle': 'Update needs new permissions',
  'plugins.preview.release': 'View release',
  'plugins.preview.installed':
    'Already installed: v{version}. This version will be replaced, stored plugin data is kept.',
  'plugins.preview.replacesRepo':
    'Warning, different source: this plugin is already installed from {old}. If you continue, it will be replaced by the code from {new} and will only receive updates from there. Granted permissions and options are reset, stored data and secrets are kept and can be read by the new code. Continue only if you expect this change.',
  'plugins.preview.replacesUnknownSource':
    'Warning, previous source unknown: this plugin is already installed, but there is no proof that it came from {new}. If you continue, it will be replaced by the code from there and will only receive updates from that repo. Granted permissions and options are reset, stored data and secrets are kept and can be read by the new code. Continue only if you know that it is the same plugin.',
  'plugins.preview.permissions': 'The plugin wants to:',
  'plugins.preview.addedPermissions': 'The plugin additionally wants to:',
  'plugins.preview.noPermissions': 'No special permissions.',
  'plugins.preview.trust':
    'Plugins run with all privileges of your user account, regardless of this list. Only install plugins whose author you trust.',
  'plugins.preview.installAndEnable': 'Install and enable',
  'plugins.notice.single': 'Plugin update available',
  'plugins.notice.singleBody': '{name} {version} is available.',
  'plugins.notice.multiple': 'Several plugin updates available',
  'plugins.notice.show': 'Show',
  'plugins.notice.access': 'Plugin updates cannot be checked',
  'plugins.notice.tokenRejected': 'GitHub rejected the stored token. Affected: {names}',
  'plugins.notice.noAccess': 'The repo is private or no longer exists. Affected: {names}',
  'plugins.token.title': 'GitHub token for private plugins',
  'plugins.token.label': 'GitHub token',
  'plugins.token.replaceLabel': 'New GitHub token',
  'plugins.token.open': 'Set up token',
  'plugins.token.create': 'Create token on GitHub',
  'plugins.token.hint':
    'Only needed for plugins from private repos. Create a fine-grained token for selected repos with the permission "Contents: Read-only".',
  'plugins.token.save': 'Save token',
  'plugins.token.remove': 'Delete token',
  'plugins.token.statusSet': 'Stored',
  'plugins.token.statusUnset': 'Not stored',
  'plugins.token.statusUnknown': 'Status unknown',
  'plugins.token.saved': 'Token stored encrypted.',
  'plugins.token.savedNoAccess':
    'Token stored, but still no access to: {names}. Check the repo selection and the permission of the token.',
  'plugins.token.removed': 'Token deleted.',
  'plugins.token.invalid': 'This is not a valid token. Copy it completely and without spaces.',
  ...errors,
  ...permissions,
  'plugins.tabCountOne': '1 tab',
  'plugins.tabCountMany': '{count} tabs',
  'plugins.installDialog.title': 'Install SSH Central plugin',
  'plugins.installDialog.fileType': 'SSH Central plugin (ZIP)',
  'plugins.permissionRequest.title': 'Plugin permission requested',
  'plugins.permissionRequest.body': 'The plugin “{name}” wants to: {permission}. Allow?',
  'plugins.permissionRequest.allow': 'Allow',
  'plugins.permissionRequest.deny': 'Deny',
};
