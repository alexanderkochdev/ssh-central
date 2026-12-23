import { useEffect } from 'react';
import { useAppDispatch } from '../../store/index.js';
import { pushNotification } from '../../store/notificationsSlice.js';
import { availableUpdates, usePluginsStore } from '../../store/plugins-store.js';
import { useTranslation } from '../../i18n/useTranslation.js';
import { UserSettingsDialog } from '../settings/UserSettingsDialog.js';
import { PluginDialogHost } from './PluginDialogHost.js';
import { PluginPreviewDialog } from './PluginPreviewDialog.js';
import { PluginsDialog } from './PluginsDialog.js';

/**
 * Alles, was Plugins im Hauptfenster unabhaengig vom Tresor-Zustand brauchen: Start-Check,
 * Verwaltung, Vorschau, Rueckfragen der Plugins und der direkte Weg zur Token-Einstellung.
 */
export function PluginHost() {
  const dialogOpen = usePluginsStore((state) => state.dialogOpen);
  const closeDialog = usePluginsStore((state) => state.closeDialog);
  const tokenSettingsOpen = usePluginsStore((state) => state.tokenSettingsOpen);
  const closeTokenSettings = usePluginsStore((state) => state.closeTokenSettings);
  const checkUpdatesOnStart = usePluginsStore((state) => state.checkUpdatesOnStart);

  useEffect(() => {
    void checkUpdatesOnStart();
  }, [checkUpdatesOnStart]);
  useResultToasts();

  return (
    <>
      <PluginsDialog open={dialogOpen} onClose={closeDialog} />
      <PluginPreviewDialog />
      <UserSettingsDialog open={tokenSettingsOpen} onClose={closeTokenSettings} updatesExpanded />
      <PluginDialogHost />
    </>
  );
}

/** Meldet Erfolge immer und Fehler dann, wenn weder Dialog noch Start-Hinweis sie zeigen. */
function useResultToasts(): void {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const success = usePluginsStore((state) => state.success);
  const clearSuccess = usePluginsStore((state) => state.clearSuccess);
  const failure = usePluginsStore((state) => state.failure);

  useEffect(() => {
    if (!success) return;
    clearSuccess();
    const key = success.kind === 'install' ? 'plugins.remote.installed' : 'plugins.remote.updated';
    const title = t(key).replace('{name}', success.name).replace('{version}', success.version);
    void dispatch(pushNotification({ type: 'success', title }));
  }, [success, clearSuccess, dispatch, t]);

  useEffect(() => {
    const { dialogOpen, updateNoticeOpen, updates, preview } = usePluginsStore.getState();
    if (!failure || dialogOpen || preview) return;
    // Der Start-Hinweis zeigt Fehler nur, wenn er genau dieses eine Plugin anbietet.
    const [first, ...others] = availableUpdates(updates);
    if (updateNoticeOpen && others.length === 0 && first?.name === failure.name) return;
    const title = t('plugins.remote.failed').replace('{name}', failure.name ?? '');
    const message = t(`plugins.error.${failure.code}`);
    void dispatch(pushNotification({ type: 'error', title, message, autoDismissMs: 10_000 }));
  }, [failure, dispatch, t]);
}
