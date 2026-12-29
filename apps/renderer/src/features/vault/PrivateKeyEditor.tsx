import { useRef, type ChangeEvent } from 'react';
import Button from '@mui/material/Button';
import Box from '@mui/material/Box';
import TextField from '@mui/material/TextField';
import { useTranslation } from '../../i18n/useTranslation.js';

interface PrivateKeyEditorProps {
  value: string;
  isDisabled: boolean;
  onChange: (value: string) => void;
  onError: (message: string | null) => void;
}

/** Eingabefeld fuer einen privaten Key (Einfuegen oder Datei-Import). Der Wert wird nie angezeigt. */
export function PrivateKeyEditor({ value, isDisabled, onChange, onError }: PrivateKeyEditorProps) {
  const { t } = useTranslation();
  const fileInputRef = useRef<HTMLInputElement>(null);

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) {
      return;
    }
    try {
      onChange(await file.text());
      onError(null);
    } catch {
      onError(t('vault.keyFileReadFailed'));
    }
  }

  return (
    <>
      <TextField
        label={t('vault.privateKeyKeep')}
        placeholder={t('vault.privateKeyPlaceholder')}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={isDisabled}
        multiline
        minRows={4}
        fullWidth
        sx={{ '& textarea, & input': { fontFamily: 'monospace' } }}
      />
      <Box>
        <Button variant="outlined" size="small" disabled={isDisabled} onClick={() => fileInputRef.current?.click()}>
          {t('vault.importKeyFile')}
        </Button>
        <Box
          component="input"
          ref={fileInputRef}
          type="file"
          hidden
          accept=".pem,.key,.txt"
          onChange={(e: ChangeEvent<HTMLInputElement>) => void handleFileChange(e)}
        />
      </Box>
    </>
  );
}
