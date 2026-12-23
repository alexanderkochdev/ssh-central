import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import type { PluginRemoteErrorCode } from '@ssh-central/ipc-contracts';
import { usePluginsStore } from '../../store/plugins-store.js';
import { useTranslation } from '../../i18n/useTranslation.js';

interface PluginErrorAlertProps {
  code: PluginRemoteErrorCode;
}

/** Fehlermeldung mit naechstem Schritt; bei fehlendem Zugriff direkt zur Token-Einstellung. */
export function PluginErrorAlert({ code }: PluginErrorAlertProps) {
  const { t } = useTranslation();
  const openTokenSettings = usePluginsStore((state) => state.openTokenSettings);
  const needsToken = code === 'notFoundOrPrivate' || code === 'tokenRejected';

  return (
    <Alert
      severity="error"
      action={
        needsToken ? (
          <Button color="inherit" size="small" onClick={openTokenSettings}>
            {t('plugins.token.open')}
          </Button>
        ) : undefined
      }
    >
      {t(`plugins.error.${code}`)}
    </Alert>
  );
}
