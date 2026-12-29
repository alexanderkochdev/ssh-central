import { useState } from 'react';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import TextField from '@mui/material/TextField';
import MenuItem from '@mui/material/MenuItem';
import Alert from '@mui/material/Alert';
import type { SshKeyType } from '@ssh-central/ipc-contracts';
import { useTranslation } from '../../i18n/useTranslation.js';
import { SSH_KEY_TYPE_NAMES } from '../../lib/ssh-key-types.js';
import { errorText } from '../../i18n/error-text.js';

interface KeyGenerateDialogProps {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
}

/** Erzeugt ein neues SSH-Schluesselpaar und speichert den Private Key verschluesselt. */
export function KeyGenerateDialog({ open, onClose, onSaved }: KeyGenerateDialogProps) {
  const { t } = useTranslation();
  const [keyType, setKeyType] = useState<SshKeyType>('ed25519');
  const [comment, setComment] = useState('ssh-central');
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setError(null);
    setIsSaving(true);
    try {
      await window.api.vault.keys.generate({
        keyType,
        comment: comment.trim() || 'ssh-central',
        title: comment.trim() || t('vault.keyDefaultTitle'),
      });
      onSaved();
    } catch (e) {
      setError(errorText(e, t));
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="xs">
      <DialogTitle>{t('vault.keyGenerateTitle')}</DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: '8px !important' }}>
        {error && <Alert severity="error">{error}</Alert>}
        <TextField
          select
          label={t('vault.keyType')}
          value={keyType}
          onChange={(e) => setKeyType(e.target.value as SshKeyType)}
          fullWidth
        >
          <MenuItem value="ed25519">{t('vault.keyRecommended', { type: SSH_KEY_TYPE_NAMES.ed25519 })}</MenuItem>
          <MenuItem value="rsa">{SSH_KEY_TYPE_NAMES.rsa}</MenuItem>
        </TextField>
        <TextField
          label={t('vault.keyComment')}
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          fullWidth
        />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('action.cancel')}</Button>
        <Button variant="contained" onClick={submit} disabled={isSaving}>
          {t('vault.generate')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
