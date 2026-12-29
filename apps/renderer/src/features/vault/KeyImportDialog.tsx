import { useState } from 'react';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import TextField from '@mui/material/TextField';
import Alert from '@mui/material/Alert';
import { useTranslation } from '../../i18n/useTranslation.js';
import { errorText } from '../../i18n/error-text.js';

interface KeyImportDialogProps {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
}

/** Importiert einen vorhandenen Private Key (OpenSSH/PEM) und speichert ihn verschluesselt. */
export function KeyImportDialog({ open, onClose, onSaved }: KeyImportDialogProps) {
  const { t } = useTranslation();
  const [privateKey, setPrivateKey] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setError(null);
    if (!privateKey.trim()) {
      setError(t('vault.privateKeyRequired'));
      return;
    }
    setIsSaving(true);
    try {
      await window.api.vault.keys.import({
        privateKey,
        passphrase: passphrase || undefined,
        title: t('vault.keyImportedTitle'),
      });
      setPrivateKey('');
      setPassphrase('');
      onSaved();
    } catch (e) {
      setError(errorText(e, t));
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>{t('vault.keyImportTitle')}</DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: '8px !important' }}>
        {error && <Alert severity="error">{error}</Alert>}
        <TextField
          label={t('vault.privateKey')}
          value={privateKey}
          onChange={(e) => setPrivateKey(e.target.value)}
          multiline
          minRows={4}
          fullWidth
        />
        <TextField
          label={t('vault.keyPassphrase')}
          value={passphrase}
          onChange={(e) => setPassphrase(e.target.value)}
          type="password"
          fullWidth
        />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('action.cancel')}</Button>
        <Button variant="contained" onClick={submit} disabled={isSaving}>
          {t('vault.import')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
