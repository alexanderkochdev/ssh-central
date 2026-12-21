import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { useTranslation } from '../../i18n/useTranslation.js';

interface KeyPublicInfoProps {
  publicKey?: string;
  fingerprint?: string;
}

/** Schreibgeschuetzte Anzeige von oeffentlichem Key und Fingerprint (keine Secrets). */
export function KeyPublicInfo({ publicKey, fingerprint }: KeyPublicInfoProps) {
  const { t } = useTranslation();
  if (!publicKey && !fingerprint) {
    return null;
  }
  return (
    <>
      {publicKey && (
        <TextField
          label={t('vault.publicKey')}
          value={publicKey}
          multiline
          minRows={2}
          fullWidth
          slotProps={{ htmlInput: { readOnly: true } }}
          sx={{ '& textarea, & input': { fontFamily: 'monospace' } }}
        />
      )}
      {fingerprint && (
        <Typography variant="body2" color="text.secondary" sx={{ fontFamily: 'monospace' }}>
          {`${t('vault.fingerprint')}: ${fingerprint}`}
        </Typography>
      )}
    </>
  );
}
