import { useEffect, useState, type FormEvent } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Link from '@mui/material/Link';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import type { PluginRemoteErrorCode } from '@ssh-central/ipc-contracts';
import { useTranslation } from '../../i18n/useTranslation.js';
import { inaccessiblePlugins, usePluginsStore } from '../../store/plugins-store.js';

const CREATE_TOKEN_URL = 'https://github.com/settings/personal-access-tokens/new';

interface Feedback {
  severity: 'success' | 'warning' | 'error';
  text: string;
}

/**
 * GitHub-Token fuer Plugins aus privaten Repos. Der Main-Process gibt den gespeicherten Wert nie
 * heraus; auch die Eingabe wird nach jedem Speicherversuch geleert.
 */
export function PluginTokenSection() {
  const { t } = useTranslation();
  const refreshUpdates = usePluginsStore((state) => state.refreshUpdates);
  const [isConfigured, setIsConfigured] = useState<boolean | null>(null);
  const [draft, setDraft] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  useEffect(() => {
    let isCancelled = false;
    async function loadStatus() {
      try {
        const { configured } = await window.api.plugins.tokenStatus();
        if (!isCancelled) setIsConfigured(configured);
      } catch {
        // Der Status bleibt "unbekannt"; Speichern und Loeschen melden ihre Fehler selbst.
      }
    }
    void loadStatus();
    return () => {
      isCancelled = true;
    };
  }, []);

  function errorText(code: PluginRemoteErrorCode): string {
    // Beim Speichern wird nur das Format geprueft; GitHub hat hier noch nichts abgelehnt.
    return t(code === 'tokenRejected' ? 'plugins.token.invalid' : `plugins.error.${code}`);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    const token = draft.trim();
    if (isBusy || token === '') return;
    setIsBusy(true);
    setFeedback(null);
    setDraft('');
    try {
      const result = await window.api.plugins.setToken(token);
      if (!result.ok) {
        setFeedback({ severity: 'error', text: errorText(result.code) });
        return;
      }
      setIsConfigured(result.value.configured);
      setFeedback({ severity: 'success', text: t('plugins.token.saved') });
      const blocked = inaccessiblePlugins((await refreshUpdates()) ?? []);
      if (blocked.length > 0) {
        const names = blocked.map(({ name }) => name).join(', ');
        setFeedback({ severity: 'warning', text: t('plugins.token.savedNoAccess').replace('{names}', names) });
      }
    } catch {
      setFeedback({ severity: 'error', text: t('plugins.error.unknown') });
    } finally {
      setIsBusy(false);
    }
  }

  async function remove() {
    setIsBusy(true);
    setFeedback(null);
    try {
      const { configured } = await window.api.plugins.clearToken();
      setIsConfigured(configured);
      setFeedback({ severity: 'success', text: t('plugins.token.removed') });
    } catch {
      setFeedback({ severity: 'error', text: t('plugins.error.unknown') });
    } finally {
      setIsBusy(false);
    }
  }

  const statusKey =
    isConfigured === null
      ? 'plugins.token.statusUnknown'
      : isConfigured
        ? 'plugins.token.statusSet'
        : 'plugins.token.statusUnset';

  return (
    <Box
      component="form"
      onSubmit={(event: FormEvent) => void save(event)}
      sx={{ display: 'flex', flexDirection: 'column', gap: 1, borderTop: 1, borderColor: 'divider', pt: 1.5 }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
        <Typography variant="body2" sx={{ fontWeight: 500, flex: 1 }}>
          {t('plugins.token.title')}
        </Typography>
        <Typography variant="body2" color="text.secondary">
          {t(statusKey)}
        </Typography>
      </Box>
      <Typography variant="caption" color="text.secondary">
        {t('plugins.token.hint')}{' '}
        <Link
          component="button"
          type="button"
          variant="caption"
          onClick={() => window.api.update.open(CREATE_TOKEN_URL)}
        >
          {t('plugins.token.create')}
        </Link>
      </Typography>
      <TextField
        type="password"
        label={t(isConfigured ? 'plugins.token.replaceLabel' : 'plugins.token.label')}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        disabled={isBusy}
        size="small"
        fullWidth
        autoComplete="new-password"
      />
      {feedback && <Alert severity={feedback.severity}>{feedback.text}</Alert>}
      <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1 }}>
        {isConfigured && (
          <Button size="small" color="error" disabled={isBusy} onClick={() => void remove()}>
            {t('plugins.token.remove')}
          </Button>
        )}
        <Button
          type="submit"
          size="small"
          variant="outlined"
          disabled={isBusy || draft.trim() === ''}
          startIcon={isBusy ? <CircularProgress size={16} color="inherit" /> : undefined}
        >
          {t('plugins.token.save')}
        </Button>
      </Box>
    </Box>
  );
}
