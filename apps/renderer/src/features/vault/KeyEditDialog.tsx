import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import type { VaultEntrySummary } from '@ssh-central/ipc-contracts';
import { useTranslation } from '../../i18n/useTranslation.js';
import { buildKeyUpdateRequest } from './key-edit.js';

interface KeyEditDialogProps {
  open: boolean;
  entry: VaultEntrySummary | null;
  onClose: () => void;
  onSaved: () => void;
}

/**
 * Bearbeitet einen SSH-Key-Eintrag: Name, Kommentar/Notizen, Passphrase setzen/entfernen
 * und den privaten Key per Einfuegen oder Datei-Import ersetzen. Der private Key selbst
 * wird nie angezeigt.
 */
export function KeyEditDialog({ open, entry, onClose, onSaved }: KeyEditDialogProps) {
  const { t } = useTranslation();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [privateKey, setPrivateKey] = useState('');
  const [newPassphrase, setNewPassphrase] = useState('');
  const [isPassphraseRemoved, setIsPassphraseRemoved] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setTitle(entry?.title ?? '');
      setNotes(entry?.notes ?? '');
      setPrivateKey('');
      setNewPassphrase('');
      setIsPassphraseRemoved(false);
      setIsSaving(false);
      setError(null);
    }
  }, [open, entry]);

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) {
      return;
    }
    try {
      setPrivateKey(await file.text());
      setError(null);
    } catch {
      setError(t('vault.keyFileReadFailed'));
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!entry) {
      return;
    }
    setError(null);
    setIsSaving(true);
    try {
      await window.api.vault.keys.update(
        buildKeyUpdateRequest(entry, {
          title,
          notes,
          privateKey,
          newPassphrase,
          isPassphraseRemoved,
        }),
      );
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>{t('vault.keyEditTitle')}</DialogTitle>
      <form onSubmit={submit}>
        <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          {error && <Alert severity="error">{error}</Alert>}
          <TextField
            label={t('vault.entryTitle')}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            fullWidth
            autoFocus
          />
          <TextField
            label={t('vault.keyNotes')}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            multiline
            minRows={2}
            fullWidth
          />
          {entry?.publicKey && (
            <TextField
              label={t('vault.publicKey')}
              value={entry.publicKey}
              multiline
              minRows={2}
              fullWidth
              slotProps={{ htmlInput: { readOnly: true } }}
              sx={{ '& textarea, & input': { fontFamily: 'monospace' } }}
            />
          )}
          {entry?.fingerprint && (
            <Typography variant="body2" color="text.secondary" sx={{ fontFamily: 'monospace' }}>
              {`${t('vault.fingerprint')}: ${entry.fingerprint}`}
            </Typography>
          )}
          <TextField
            label={t('vault.privateKeyKeep')}
            placeholder={t('vault.privateKeyPlaceholder')}
            value={privateKey}
            onChange={(e) => setPrivateKey(e.target.value)}
            multiline
            minRows={4}
            fullWidth
            sx={{ '& textarea, & input': { fontFamily: 'monospace' } }}
          />
          <Box>
            <Button variant="outlined" size="small" disabled={isSaving} onClick={() => fileInputRef.current?.click()}>
              {t('vault.importKeyFile')}
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              hidden
              accept=".pem,.key,.txt"
              onChange={(e) => void handleFileChange(e)}
            />
          </Box>
          <TextField
            label={t('vault.newPassphraseKeep')}
            value={newPassphrase}
            onChange={(e) => setNewPassphrase(e.target.value)}
            type="password"
            fullWidth
            disabled={isPassphraseRemoved}
          />
          {entry?.hasPassphrase && (
            <FormControlLabel
              control={
                <Checkbox
                  checked={isPassphraseRemoved}
                  onChange={(e) => {
                    setIsPassphraseRemoved(e.target.checked);
                    if (e.target.checked) {
                      setNewPassphrase('');
                    }
                  }}
                />
              }
              label={t('vault.passphraseRemove')}
            />
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose}>{t('action.cancel')}</Button>
          <Button type="submit" variant="contained" disabled={isSaving}>
            {t('action.save')}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
