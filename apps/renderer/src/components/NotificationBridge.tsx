import { useEffect } from 'react';
import { IpcChannels } from '@ssh-central/ipc-contracts';
import type { SftpEvent, SshEvent } from '@ssh-central/ipc-contracts';
import { translate, type Locale } from '../i18n/translations.js';
import { useAppDispatch } from '../store/index.js';
import {
  handleSftpTransfer,
  handleSshEvent,
  setSftpBatchTotal,
  pushNotification,
} from '../store/notificationsSlice.js';
import { useSettingsStore } from '../store/settings-store.js';

interface NotificationBridgeProps {
  /** Main verdrahtet nur SSH-Status; das SFTP-Fenster verdrahtet zusaetzlich die Transfers. */
  sftp?: boolean;
}

/**
 * Verdrahtet Main-Events (SSH/SFTP) mit dem Redux-Notifications-System.
 * Hauptfenster: nur SSH-Sessions. SFTP-Fenster: zusaetzlich die SFTP-Transfer-Aggregation.
 */
export function NotificationBridge({ sftp = false }: NotificationBridgeProps) {
  const dispatch = useAppDispatch();

  useEffect(() => {
    const offSsh = window.api.onEvent(IpcChannels.sshEvent, (payload) => {
      void dispatch(handleSshEvent(payload as SshEvent));
    });
    const offSftp = window.api.onEvent(IpcChannels.sftpEvent, (payload) => {
      const event = payload as SftpEvent;
      if (event.type === 'connectionClosed') {
        // Verbindung unerwartet beendet: im Hauptfenster informieren (Fenster schliesst der Main).
        dispatch(pushNotification({ type: 'info', title: 'SFTP-Verbindung beendet', autoDismissMs: 3000 }));
      } else if (event.type === 'remoteEditFailed') {
        const language = useSettingsStore.getState().user.language as Locale;
        const reason = event.error ?? translate(language, 'sftp.editNotUploadedDisconnected');
        dispatch(
          pushNotification({
            type: 'error',
            title: translate(language, 'sftp.editNotUploaded'),
            message: `${event.remotePath}: ${reason} – ${translate(language, 'sftp.editLocalCopy')} ${event.localPath}`,
            // Bleibt stehen: der Pfad der lokalen Fassung wird noch gebraucht.
            autoDismissMs: 0,
          }),
        );
      } else if (sftp && event.type === 'transferProgress') {
        void dispatch(handleSftpTransfer(event.transfer));
      } else if (sftp && event.type === 'transferBatchTotal') {
        dispatch(setSftpBatchTotal({ total: event.total, totalBytes: event.totalBytes }));
      }
    });
    return () => {
      offSsh();
      offSftp?.();
    };
  }, [dispatch, sftp]);

  return null;
}
