import { useEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import List from '@mui/material/List';
import Typography from '@mui/material/Typography';
import AddIcon from '@mui/icons-material/Add';
import { usePluginsStore } from '../../store/plugins-store.js';
import { useTranslation } from '../../i18n/useTranslation.js';
import { PluginLinkInstall } from './PluginLinkInstall.js';
import { PluginListItem } from './PluginListItem.js';
import { PluginLogsDialog } from './PluginLogsDialog.js';
import { PluginUpdateCheck } from './PluginUpdateCheck.js';

interface PluginsDialogProps {
  open: boolean;
  onClose: () => void;
}

/** Plugin-Verwaltung: Installation per Link oder ZIP, Updates, Freigabe, Berechtigungen, Daten. */
export function PluginsDialog({ open, onClose }: PluginsDialogProps) {
  const { t } = useTranslation();
  const { plugins, loading, error, load, install, task } = usePluginsStore();
  const [notice, setNotice] = useState<string | null>(null);
  const [logsOpen, setLogsOpen] = useState(false);

  async function reload() {
    await load();
    setNotice(null);
  }
  useEffect(() => {
    if (!open) return;
    void load();
  }, [open, load]);

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm" aria-label={t('plugins.title')}>
      <DialogTitle>{t('plugins.title')}</DialogTitle>
      <DialogContent sx={{ pt: '8px !important', display: 'flex', flexDirection: 'column', gap: 2 }}>
        <PluginLinkInstall />
        {error && <Alert severity="error">{error}</Alert>}
        {notice && <Alert severity="success">{notice}</Alert>}
        <Alert severity="warning">{t('plugins.trustWarning')}</Alert>
        {plugins.length > 0 && <PluginUpdateCheck />}
        {loading ? (
          <Box sx={{ display: 'grid', placeItems: 'center', py: 3 }}>
            <CircularProgress />
          </Box>
        ) : plugins.length === 0 ? (
          <Typography variant="body2" color="text.secondary">
            {t('plugins.empty')}
          </Typography>
        ) : (
          <List dense disablePadding sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            {plugins.map((plugin) => (
              <PluginListItem
                key={plugin.name}
                plugin={plugin}
                onChanged={reload}
                onDataCleared={() => setNotice(t('plugins.dataCleared'))}
              />
            ))}
          </List>
        )}
        <Typography variant="caption" color="text.secondary">
          {t('plugins.tabsHint')}
        </Typography>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('action.close')}</Button>
        <Button onClick={() => setLogsOpen(true)}>{t('plugins.logs')}</Button>
        <Button startIcon={<AddIcon />} onClick={() => void install()} disabled={loading || task !== null}>
          {t('plugins.install')}
        </Button>
      </DialogActions>
      <PluginLogsDialog open={logsOpen} plugins={plugins} onClose={() => setLogsOpen(false)} />
    </Dialog>
  );
}
