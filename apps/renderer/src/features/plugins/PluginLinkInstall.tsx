import type { FormEvent } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import TextField from '@mui/material/TextField';
import { usePluginsStore } from '../../store/plugins-store.js';
import { useTranslation } from '../../i18n/useTranslation.js';
import { PluginErrorAlert } from './PluginErrorAlert.js';

/** Hauptweg der Installation: GitHub-Link einfuegen, Rest erledigt die App. */
export function PluginLinkInstall() {
  const { t } = useTranslation();
  const { installUrl, setInstallUrl, installFromUrl, task, preview, failure } = usePluginsStore();
  const isPreparing = task?.kind === 'install' && task.phase === 'preparing';
  const isBlocked = task !== null || preview !== null;

  function submit(event: FormEvent) {
    event.preventDefault();
    void installFromUrl();
  }

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      <Box component="form" onSubmit={submit} sx={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}>
        <TextField
          label={t('plugins.link.label')}
          placeholder="https://github.com/owner/repo"
          helperText={t('plugins.link.hint')}
          value={installUrl}
          onChange={(event) => setInstallUrl(event.target.value)}
          disabled={isPreparing}
          size="small"
          fullWidth
          autoComplete="off"
          slotProps={{ htmlInput: { spellCheck: false } }}
        />
        <Button
          type="submit"
          variant="contained"
          disabled={isBlocked || installUrl.trim() === ''}
          startIcon={isPreparing ? <CircularProgress size={16} color="inherit" /> : undefined}
          sx={{ height: 40, flexShrink: 0 }}
        >
          {t('plugins.link.install')}
        </Button>
      </Box>
      {isPreparing && <Alert severity="info">{t('plugins.remote.preparing')}</Alert>}
      {failure?.kind === 'install' && !preview && <PluginErrorAlert code={failure.code} />}
    </Box>
  );
}
