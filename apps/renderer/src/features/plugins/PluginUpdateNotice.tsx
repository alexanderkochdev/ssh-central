import type { ReactNode } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import LinearProgress from '@mui/material/LinearProgress';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import { availableUpdates, inaccessiblePlugins, usePluginsStore } from '../../store/plugins-store.js';
import { useTranslation } from '../../i18n/useTranslation.js';

/**
 * Hinweise des Start-Checks (unten rechts). Bewusst nicht im Notification-Slice: dort wuerden sie
 * durch die Begrenzung auf fuenf Toasts verdraengt. Sie bleiben stehen, bis der Nutzer reagiert.
 */
export function PluginUpdateNotice() {
  const { updates, dialogOpen, updateNoticeOpen, accessNoticeOpen } = usePluginsStore();
  // Der Plugin-Dialog zeigt dieselben Angaben bereits je Plugin.
  if (dialogOpen) return null;
  return (
    <>
      {accessNoticeOpen && inaccessiblePlugins(updates).length > 0 && <AccessNotice />}
      {updateNoticeOpen && availableUpdates(updates).length > 0 && <UpdatesNotice />}
    </>
  );
}

function UpdatesNotice() {
  const { t } = useTranslation();
  const { updates, task, preview, failure, updatePlugin, openDialog, dismissUpdateNotice } = usePluginsStore();
  const available = availableUpdates(updates);
  const single = available.length === 1 ? available[0]! : null;
  const isUpdating = single !== null && task?.kind === 'update' && task.name === single.name;
  const failureCode = failure?.kind === 'update' && failure.name === single?.name && !preview ? failure.code : null;

  function showAll() {
    dismissUpdateNotice();
    openDialog();
  }

  return (
    <NoticeCard
      title={t(single ? 'plugins.notice.single' : 'plugins.notice.multiple')}
      body={
        single
          ? t('plugins.notice.singleBody')
              .replace('{name}', single.name)
              .replace('{version}', single.latest ?? '')
          : available.map(({ name, latest }) => `${name} ${latest}`).join(', ')
      }
      error={failureCode && t(`plugins.error.${failureCode}`)}
      busy={isUpdating}
      actions={
        <>
          <Button size="small" disabled={isUpdating} onClick={dismissUpdateNotice}>
            {t('update.later')}
          </Button>
          {single ? (
            <Button
              size="small"
              variant="contained"
              disabled={task !== null || preview !== null}
              onClick={() => void updatePlugin(single.name)}
            >
              {t(isUpdating ? 'plugins.update.running' : 'plugins.update.action')}
            </Button>
          ) : (
            <Button size="small" variant="contained" onClick={showAll}>
              {t('plugins.notice.show')}
            </Button>
          )}
        </>
      }
    />
  );
}

function AccessNotice() {
  const { t } = useTranslation();
  const { updates, openTokenSettings, dismissAccessNotice } = usePluginsStore();
  const plugins = inaccessiblePlugins(updates);
  const isRejected = plugins.some(({ error }) => error === 'tokenRejected');

  function openSettings() {
    dismissAccessNotice();
    openTokenSettings();
  }

  return (
    <NoticeCard
      title={t('plugins.notice.access')}
      body={t(isRejected ? 'plugins.notice.tokenRejected' : 'plugins.notice.noAccess').replace(
        '{names}',
        plugins.map(({ name }) => name).join(', '),
      )}
      actions={
        <>
          <Button size="small" onClick={dismissAccessNotice}>
            {t('update.later')}
          </Button>
          <Button size="small" variant="contained" onClick={openSettings}>
            {t('plugins.token.open')}
          </Button>
        </>
      }
    />
  );
}

interface NoticeCardProps {
  title: string;
  body: string;
  error?: string | null;
  busy?: boolean;
  actions: ReactNode;
}

function NoticeCard({ title, body, error, busy = false, actions }: NoticeCardProps) {
  return (
    <Paper component="section" aria-label={title} elevation={4} sx={{ p: 1.5 }}>
      <Box role="status">
        <Typography variant="body2" sx={{ fontWeight: 600 }}>
          {title}
        </Typography>
        <Typography variant="caption" component="p" sx={{ wordBreak: 'break-word' }}>
          {body}
        </Typography>
        {error && (
          <Typography variant="caption" component="p" sx={{ color: 'error.main' }}>
            {error}
          </Typography>
        )}
      </Box>
      {busy && <LinearProgress sx={{ mt: 1 }} />}
      <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1, mt: 1 }}>{actions}</Box>
    </Paper>
  );
}
