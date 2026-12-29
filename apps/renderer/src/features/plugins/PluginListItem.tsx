import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import ListItem from '@mui/material/ListItem';
import ListItemText from '@mui/material/ListItemText';
import Switch from '@mui/material/Switch';
import Typography from '@mui/material/Typography';
import DeleteIcon from '@mui/icons-material/Delete';
import DeleteSweepIcon from '@mui/icons-material/DeleteSweep';
import { PLUGIN_PERMISSIONS, type PluginInfo, type PluginPermission } from '@ssh-central/ipc-contracts';
import { usePluginsStore } from '../../store/plugins-store.js';
import { useTranslation } from '../../i18n/useTranslation.js';
import { PluginSource } from './PluginSource.js';

interface PluginListItemProps {
  plugin: PluginInfo;
  /** Neuladen der Liste nach einer Aenderung, die sie nicht selbst liefert. */
  onChanged: () => Promise<void>;
  onDataCleared: () => void;
}

/** Ein installiertes Plugin: Status, Quelle/Update, Freigabe, Berechtigungen, Daten. */
export function PluginListItem({ plugin, onChanged, onDataCleared }: PluginListItemProps) {
  const { t } = useTranslation();
  const { uninstall, approve, deny } = usePluginsStore();

  async function toggleAutoApprove(enabled: boolean) {
    await window.api.plugins.setOptions({ plugin: plugin.name, options: { autoApprovePermissions: enabled } });
    await onChanged();
  }
  async function toggleEnabled(enabled: boolean) {
    await window.api.plugins.setEnabled({ name: plugin.name, enabled });
    await onChanged();
  }
  async function togglePermission(permission: PluginPermission, granted: boolean) {
    if (granted) {
      await window.api.plugins.grantPermission({ plugin: plugin.name, permission });
    } else {
      await window.api.plugins.revokePermission({ plugin: plugin.name, permission });
    }
    await onChanged();
  }
  const tabCount =
    plugin.tabs.length > 0 &&
    t(plugin.tabs.length === 1 ? 'plugins.tabCountOne' : 'plugins.tabCountMany', { count: plugin.tabs.length });

  async function clearData() {
    await window.api.plugins.storageClear(plugin.name);
    onDataCleared();
  }

  return (
    <Box component="li" sx={{ border: '1px solid', borderColor: 'divider', borderRadius: 1, p: 1 }}>
      <ListItem component="div" disablePadding>
        <ListItemText primary={plugin.name} secondary={[`v${plugin.version}`, tabCount].filter(Boolean).join(' · ')} />
        <FormControlLabel
          control={
            <Switch size="small" checked={plugin.enabled} onChange={(e) => void toggleEnabled(e.target.checked)} />
          }
          label={plugin.enabled ? t('plugins.enabled') : t('plugins.disabled')}
        />
        <IconButton size="small" title={t('plugins.clearData')} onClick={() => void clearData()}>
          <DeleteSweepIcon fontSize="small" />
        </IconButton>
        <IconButton size="small" title={t('action.delete')} onClick={() => void uninstall(plugin.name)}>
          <DeleteIcon fontSize="small" />
        </IconButton>
      </ListItem>
      <PluginSource plugin={plugin} />
      {!plugin.approved && (
        <Alert
          severity="warning"
          sx={{ ml: 2, mr: 1, mt: 0.5 }}
          action={
            <>
              <Button color="inherit" size="small" onClick={() => void approve(plugin.name)}>
                {t('plugins.approve')}
              </Button>
              <Button color="inherit" size="small" onClick={() => void deny(plugin.name)}>
                {t('plugins.deny')}
              </Button>
            </>
          }
        >
          {t('plugins.pendingApproval')}
        </Alert>
      )}
      <Box sx={{ pl: 2, pt: 0.5 }}>
        <FormControlLabel
          control={
            <Switch
              size="small"
              checked={plugin.options.autoApprovePermissions}
              onChange={(e) => void toggleAutoApprove(e.target.checked)}
            />
          }
          label={t('plugins.autoApprovePermissions')}
        />
        <Typography variant="caption" color="text.secondary">
          {t('plugins.permissions')}
        </Typography>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
          {PLUGIN_PERMISSIONS.map((permission) => {
            const granted = plugin.permissions.includes(permission);
            const requested = plugin.requestedPermissions.includes(permission);
            return (
              <FormControlLabel
                key={permission}
                title={t(`plugins.permission.${permission}`)}
                control={
                  <Switch
                    size="small"
                    checked={granted}
                    onChange={(e) => void togglePermission(permission, e.target.checked)}
                  />
                }
                label={requested && !granted ? `${permission} (${t('plugins.requested')})` : permission}
              />
            );
          })}
        </Box>
      </Box>
    </Box>
  );
}
