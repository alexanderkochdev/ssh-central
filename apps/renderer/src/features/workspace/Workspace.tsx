import { useEffect, useMemo, useState } from 'react';
import AppBar from '@mui/material/AppBar';
import Toolbar from '@mui/material/Toolbar';
import Tabs from '@mui/material/Tabs';
import Tab from '@mui/material/Tab';
import IconButton from '@mui/material/IconButton';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Box from '@mui/material/Box';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import LockIcon from '@mui/icons-material/Lock';
import SearchIcon from '@mui/icons-material/Search';
import { HostsView } from '../hosts/HostsView.js';
import { VaultView } from '../vault/VaultView.js';
import { ChangePasswordDialog } from '../vault/ChangePasswordDialog.js';
import { UserSettingsDialog } from '../settings/UserSettingsDialog.js';
import { VaultSettingsDialog } from '../settings/VaultSettingsDialog.js';
import { AppSettingsDialog } from '../../components/settings/AppSettingsDialog.js';
import { PluginsDialog } from '../plugins/PluginsDialog.js';
import { PluginPanel } from '../plugins/PluginPanel.js';
import { PluginDialogHost } from '../plugins/PluginDialogHost.js';
import { SystemBar } from '../../components/SystemBar.js';
import { CommandPalette } from '../command-palette/CommandPalette.js';
import { MultiCommandDialog } from '../command-runner/MultiCommandDialog.js';
import { useVaultStore } from '../../store/vault-store.js';
import { usePluginsStore } from '../../store/plugins-store.js';
import { useSettingsStore } from '../../store/settings-store.js';
import { useWorkspaceStore, resolveActiveView } from '../../store/workspace-store.js';
import { usePaletteStore } from '../../store/palette-store.js';
import { useTranslation } from '../../i18n/useTranslation.js';

/**
 * Hauptfenster: Host-Verwaltung und Tresor (Passwort-Eintraege + SSH-Keychain).
 * Plugins koennen zusaetzliche Tabs neben Hosts/Tresor registrieren.
 * Terminal- und SFTP-Sessions laufen in eigenen, unabhaengigen Fenstern.
 */
export function Workspace() {
  const { t } = useTranslation();
  const view = useWorkspaceStore((s) => s.view);
  const setView = useWorkspaceStore((s) => s.setView);
  const openPalette = usePaletteStore((s) => s.openPalette);
  const [menuAnchor, setMenuAnchor] = useState<null | HTMLElement>(null);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [appSettingsOpen, setAppSettingsOpen] = useState(false);
  const [userSettingsOpen, setUserSettingsOpen] = useState(false);
  const [vaultSettingsOpen, setVaultSettingsOpen] = useState(false);
  const [pluginsOpen, setPluginsOpen] = useState(false);
  const lock = useVaultStore((state) => state.lock);
  // WICHTIG: stabile Referenz selektieren und Tabs per useMemo ableiten - ein Selektor,
  // der ein neues Array erzeugt, wuerde eine Endlos-Render-Schleife ausloesen.
  const showSystemBar = useSettingsStore((s) => s.user.showSystemBar);
  const plugins = usePluginsStore((s) => s.plugins);
  const loadPlugins = usePluginsStore((s) => s.load);
  const pluginTabs = useMemo(
    () =>
      plugins
        .filter((p) => p.enabled)
        .flatMap((p) => p.tabs.map((tab) => ({ key: `plugin:${p.name}:${tab.id}`, label: tab.label }))),
    [plugins],
  );

  useEffect(() => {
    void loadPlugins();
  }, [loadPlugins]);

  // Randfall: Wird ein Plugin deaktiviert/deinstalliert, waehrend sein Tab aktiv ist,
  // springt der View zurueck zu 'hosts', statt auf einem toten 'plugin:...'-View zu haengen.
  useEffect(() => {
    setView(resolveActiveView(view, plugins));
  }, [view, plugins, setView]);

  function renderView() {
    if (view.startsWith('plugin:')) {
      const [, plugin, tabId] = view.split(':');
      return <PluginPanel plugin={plugin!} tabId={tabId!} />;
    }
    if (view === 'vault') {
      return <VaultView />;
    }
    return <HostsView />;
  }

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <AppBar position="static" color="transparent" elevation={0}>
        <Toolbar variant="dense">
          <Box
            component="img"
            src="/ssh-central-logo.png"
            alt={t('app.title')}
            sx={{ height: 32, width: 'auto', objectFit: 'contain', mr: 2 }}
          />
          <Tabs value={view} onChange={(_, next) => setView(next as string)}>
            <Tab label={t('tabs.hosts')} value="hosts" />
            <Tab label={t('tabs.vault')} value="vault" />
            {pluginTabs.map((tab) => (
              <Tab key={tab.key} label={tab.label} value={tab.key} />
            ))}
          </Tabs>
          <Box sx={{ flexGrow: 1 }} />
          <IconButton title={`${t('palette.placeholder')} (Ctrl+P)`} onClick={openPalette}>
            <SearchIcon />
          </IconButton>
          <IconButton title={t('menu.options')} onClick={(e) => setMenuAnchor(e.currentTarget)}>
            <MoreVertIcon />
          </IconButton>
          <IconButton title={t('action.lock')} onClick={() => void lock()}>
            <LockIcon />
          </IconButton>
        </Toolbar>
      </AppBar>

      <Menu anchorEl={menuAnchor} open={Boolean(menuAnchor)} onClose={() => setMenuAnchor(null)}>
        <MenuItem
          onClick={() => {
            setMenuAnchor(null);
            setAppSettingsOpen(true);
          }}
        >
          {t('settings.title')}
        </MenuItem>
        <MenuItem
          onClick={() => {
            setMenuAnchor(null);
            setUserSettingsOpen(true);
          }}
        >
          {t('settings.user.title')}
        </MenuItem>
        <MenuItem
          onClick={() => {
            setMenuAnchor(null);
            setVaultSettingsOpen(true);
          }}
        >
          {t('settings.vault.title')}
        </MenuItem>
        <MenuItem
          onClick={() => {
            setMenuAnchor(null);
            setPasswordOpen(true);
          }}
        >
          {t('menu.changeMasterPassword')}
        </MenuItem>
        <MenuItem
          onClick={() => {
            setMenuAnchor(null);
            setPluginsOpen(true);
          }}
        >
          {t('plugins.title')}
        </MenuItem>
      </Menu>

      <Box sx={{ flex: 1, minHeight: 0 }}>{renderView()}</Box>

      {showSystemBar && <SystemBar />}

      <AppSettingsDialog open={appSettingsOpen} onClose={() => setAppSettingsOpen(false)} />
      <UserSettingsDialog open={userSettingsOpen} onClose={() => setUserSettingsOpen(false)} />
      <VaultSettingsDialog open={vaultSettingsOpen} onClose={() => setVaultSettingsOpen(false)} />
      <ChangePasswordDialog open={passwordOpen} onClose={() => setPasswordOpen(false)} />
      <PluginsDialog open={pluginsOpen} onClose={() => setPluginsOpen(false)} />
      <PluginDialogHost />
      <CommandPalette />
      <MultiCommandDialog />
    </Box>
  );
}
