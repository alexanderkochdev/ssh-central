import { create } from 'zustand';
import {
  USER_SETTINGS_DEFAULTS,
  VAULT_SETTINGS_DEFAULTS,
  type ListOrder,
  type ListOrderKind,
  type UserSettingsValues,
  type VaultSettingsValues,
} from '@ssh-central/ipc-contracts';
import { translate, type Locale, type Translate } from '../i18n/translations.js';

interface SettingsState {
  /** Geräteweite Settings (theme, language, ...) - in %APPDATA%/@ssh-local. */
  user: UserSettingsValues;
  /** Pro-Vault-Settings (autoLock, sftpConcurrency, ...) - in der .kdbx. */
  vault: VaultSettingsValues;
  /** True, sobald die initialen Werte per IPC geladen wurden. */
  loaded: boolean;
  setUser: (patch: Partial<UserSettingsValues>) => void;
  setVault: (patch: Partial<VaultSettingsValues>) => void;
  /** Noch nicht gespeicherte Reihenfolgen; haben Vorrang vor `vault.listOrder`, bis der Tresor geschrieben ist. */
  pendingListOrder: Partial<ListOrder>;
  /** Speichert die Reihenfolge einer Liste. Schlaegt das fehl, gilt wieder der alte Stand und der Fehler geht weiter. */
  saveListOrder: (kind: ListOrderKind, ids: string[]) => Promise<void>;
  /** Laedt User+Vault per IPC und abonniert `settings:changed` (z.B. nach Unlock). Gibt Cleanup zurueck. */
  init: () => () => void;
  /** Fuer Code ausserhalb von React; Komponenten nutzen `useTranslation()`. */
  t: Translate;
}

/** Listen, deren Reihenfolge gerade geschrieben wird: je Liste laeuft hoechstens ein (teurer) Tresor-Schreibvorgang. */
const savingListOrders = new Set<ListOrderKind>();

/**
 * Reaktiver Mirror der Settings. Der Renderer persistiert NIE selbst (kein localStorage):
 * - `setUser`/`setVault` optimistisch in den Store, Persistenz + Validierung ueber IPC im Main.
 * - Der Main validiert/clammt und pusht den gültigen Stand per `settings:changed` zurueck.
 * - `init()` laedt die Werte und haelt sie ueber den Push-Kanal synchron.
 */
export const useSettingsStore = create<SettingsState>((set, get) => ({
  user: { ...USER_SETTINGS_DEFAULTS },
  vault: { ...VAULT_SETTINGS_DEFAULTS },
  loaded: false,
  pendingListOrder: {},
  setUser: (patch) => {
    set((state) => ({ user: { ...state.user, ...patch } }));
    void window.api.settings.setUser(patch).then((values) => set({ user: values }));
  },
  setVault: (patch) => {
    set((state) => ({ vault: { ...state.vault, ...patch } }));
    void window.api.settings.setVault(patch).then((values) => set({ vault: values }));
  },
  saveListOrder: async (kind, ids) => {
    set((state) => ({ pendingListOrder: { ...state.pendingListOrder, [kind]: ids } }));
    if (savingListOrders.has(kind)) {
      return; // Der laufende Speichervorgang nimmt den neuen Stand im Anschluss mit.
    }
    savingListOrders.add(kind);
    try {
      let next: string[] | undefined = ids;
      while (next) {
        const vault: VaultSettingsValues = await window.api.settings.setVault({ listOrder: { [kind]: next } });
        const latest: string[] | undefined = get().pendingListOrder[kind];
        next = latest === next ? undefined : latest;
        set({ vault });
      }
    } finally {
      savingListOrders.delete(kind);
      set((state) => ({ pendingListOrder: { ...state.pendingListOrder, [kind]: undefined } }));
    }
  },
  init: () => {
    void Promise.all([window.api.settings.getUser(), window.api.settings.getVault()]).then(
      ([user, vault]) => set({ user, vault, loaded: true }),
      // Ohne gespeicherte Werte gelten die Defaults; die App muss trotzdem starten.
      () => set({ loaded: true }),
    );
    // Main pusht Aenderungen (z.B. VaultSettings nach dem Unlock) -> synchron halten.
    return window.api.settings.onChanged((payload) => {
      if (payload.scope === 'user') {
        set({ user: payload.values as UserSettingsValues });
      } else {
        set({ vault: payload.values as VaultSettingsValues });
      }
    });
  },
  t: (key, params) => translate(get().user.language as Locale, key, params),
}));
