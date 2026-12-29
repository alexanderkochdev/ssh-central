import { useEffect, useState, type FormEvent } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import TextField from '@mui/material/TextField';
import Alert from '@mui/material/Alert';
import type { VaultEntrySummary } from '@ssh-central/ipc-contracts';
import { useTranslation } from '../../i18n/useTranslation.js';
import { errorText } from '../../i18n/error-text.js';

interface PasswordEntryDialogProps {
  open: boolean;
  entry: VaultEntrySummary | null;
  onClose: () => void;
  onSaved: () => void;
}

/** Username:Passwort-Eintrag anlegen/bearbeiten (verschluesselt im KeePass-Vault). */
export function PasswordEntryDialog({ open, entry, onClose, onSaved }: PasswordEntryDialogProps) {
  const { t } = useTranslation();
  const [title, setTitle] = useState('');
  const [userName, setUserName] = useState('');
  const [password, setPassword] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setTitle(entry?.title ?? '');
      setUserName(entry?.userName ?? '');
      setPassword('');
      setError(null);
    }
  }, [open, entry]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!password && !entry) {
      setError(t('vault.passwordRequired'));
      return;
    }
    setError(null);
    setIsSaving(true);
    try {
      const fields = { title, userName, ...(password ? { password } : {}) };
      if (entry) {
        await window.api.vault.entries.update({ id: entry.id, fields });
      } else {
        await window.api.vault.entries.create({ fields });
      }
      onSaved();
    } catch (e) {
      setError(errorText(e, t));
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="xs">
      <DialogTitle>{entry ? t('vault.editEntry') : t('vault.addEntry')}</DialogTitle>
      <Box component="form" onSubmit={submit}>
        <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: '8px !important' }}>
          {error && <Alert severity="error">{error}</Alert>}
          <TextField
            label={t('vault.entryTitle')}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            fullWidth
            required
            autoFocus
          />
          <TextField
            label={t('vault.username')}
            value={userName}
            onChange={(e) => setUserName(e.target.value)}
            fullWidth
          />
          <TextField
            label={entry ? t('vault.newPassword') : t('vault.password')}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            type="password"
            fullWidth
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose}>{t('action.cancel')}</Button>
          <Button type="submit" variant="contained" disabled={isSaving}>
            {t('action.save')}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}
