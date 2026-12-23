import { useEffect } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Link from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import type { PluginPermission } from '@ssh-central/ipc-contracts';
import { usePluginsStore } from '../../store/plugins-store.js';
import { useTranslation } from '../../i18n/useTranslation.js';
import { formatBytes } from '../update/progress.js';
import { PluginErrorAlert } from './PluginErrorAlert.js';

/**
 * Zustimmung vor der Installation per Link bzw. vor einem Update mit neuen Berechtigungen.
 * Jeder Ausgang ausser der Installation verwirft das vorbereitete Paket.
 */
export function PluginPreviewDialog() {
  const { t } = useTranslation();
  const { preview, task, failure, confirmPreview, cancelPreview } = usePluginsStore();

  useEffect(() => () => usePluginsStore.getState().cancelPreview(), []);

  if (!preview) return null;
  const { kind, data } = preview;
  const isUpdate = kind === 'update';
  const isCommitting = task !== null;
  const title = t(isUpdate ? 'plugins.preview.updateTitle' : 'plugins.preview.installTitle');

  return (
    <Dialog open onClose={cancelPreview} fullWidth maxWidth="sm" aria-label={title}>
      <DialogTitle>{title}</DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        {data.replacesUnknownSource && (
          <Alert severity="error" variant="filled">
            {t('plugins.preview.replacesUnknownSource').replace('{new}', data.repo)}
          </Alert>
        )}
        {data.replacesRepo && (
          <Alert severity="error" variant="filled">
            {t('plugins.preview.replacesRepo').replace('{old}', data.replacesRepo).replace('{new}', data.repo)}
          </Alert>
        )}
        <Box sx={{ wordBreak: 'break-word' }}>
          <Typography variant="h6" component="p">
            {data.name}{' '}
            <Typography component="span" color="text.secondary">
              v{data.version}
            </Typography>
          </Typography>
          {data.description && <Typography variant="body2">{data.description}</Typography>}
          <Typography variant="body2" color="text.secondary">
            {data.repo} · {formatBytes(data.sizeBytes)} ·{' '}
            <Link
              component="button"
              type="button"
              variant="body2"
              onClick={() => window.api.update.open(data.releaseUrl)}
            >
              {t('plugins.preview.release')}
            </Link>
          </Typography>
          {data.currentVersion && (
            <Typography variant="body2" sx={{ mt: 1 }}>
              {t('plugins.preview.installed').replace('{version}', data.currentVersion)}
            </Typography>
          )}
        </Box>
        <PermissionList
          title={t(isUpdate ? 'plugins.preview.addedPermissions' : 'plugins.preview.permissions')}
          permissions={isUpdate ? data.addedPermissions : data.requestedPermissions}
        />
        <Alert severity="warning">{t('plugins.preview.trust')}</Alert>
        {failure && <PluginErrorAlert code={failure.code} />}
      </DialogContent>
      <DialogActions>
        <Button onClick={cancelPreview} disabled={isCommitting}>
          {t('action.cancel')}
        </Button>
        <Button
          variant="contained"
          onClick={() => void confirmPreview()}
          disabled={isCommitting}
          startIcon={isCommitting ? <CircularProgress size={16} color="inherit" /> : undefined}
        >
          {t(
            isCommitting
              ? 'plugins.remote.committing'
              : isUpdate
                ? 'plugins.update.action'
                : 'plugins.preview.installAndEnable',
          )}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

interface PermissionListProps {
  title: string;
  permissions: PluginPermission[];
}

function PermissionList({ title, permissions }: PermissionListProps) {
  const { t } = useTranslation();
  return (
    <Box>
      <Typography variant="subtitle2">{title}</Typography>
      {permissions.length === 0 ? (
        <Typography variant="body2">{t('plugins.preview.noPermissions')}</Typography>
      ) : (
        <Box component="ul" sx={{ m: 0, pl: 3 }}>
          {permissions.map((permission) => (
            <Typography key={permission} component="li" variant="body2">
              {t(`plugins.permission.${permission}`)}
            </Typography>
          ))}
        </Box>
      )}
    </Box>
  );
}
