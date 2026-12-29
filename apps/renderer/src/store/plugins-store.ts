import { create } from 'zustand';
import type {
  PluginInfo,
  PluginInstallPreview,
  PluginPrepareRequest,
  PluginRemoteErrorCode,
  PluginRemoteResult,
  PluginUpdateStatus,
} from '@ssh-central/ipc-contracts';
import { errorText } from '../i18n/error-text.js';
import { useSettingsStore } from './settings-store.js';

type RemoteKind = PluginPrepareRequest['kind'];

/** Laufender Vorgang; es gibt immer hoechstens einen. */
export interface PluginRemoteTask {
  kind: RemoteKind;
  /** Plugin-ID; `null`, solange sie bei einer Neuinstallation noch unbekannt ist. */
  name: string | null;
  phase: 'preparing' | 'committing';
}

export interface PluginRemoteFailure {
  kind: RemoteKind;
  name: string | null;
  code: PluginRemoteErrorCode;
}

export interface PluginRemoteSuccess {
  kind: RemoteKind;
  name: string;
  version: string;
}

export type UpdateCheckOutcome = 'idle' | 'checked' | 'failed';

interface PluginsState {
  plugins: PluginInfo[];
  loading: boolean;
  error: string | null;

  /** Verwaltung liegt im Hauptfenster ueber Tresor-Login UND Workspace. */
  dialogOpen: boolean;
  tokenSettingsOpen: boolean;

  installUrl: string;
  task: PluginRemoteTask | null;
  /** Wartet auf die Zustimmung des Nutzers; das Ticket muss eingeloest oder verworfen werden. */
  preview: { kind: RemoteKind; data: PluginInstallPreview } | null;
  failure: PluginRemoteFailure | null;
  success: PluginRemoteSuccess | null;

  updates: PluginUpdateStatus[];
  checking: boolean;
  /** Ergebnis der letzten vom Nutzer ausgeloesten Suche. */
  manualCheck: UpdateCheckOutcome;
  startupChecked: boolean;
  /** Hinweise des Start-Checks; "Spaeter" gilt bis zum naechsten Start. */
  updateNoticeOpen: boolean;
  accessNoticeOpen: boolean;

  load: () => Promise<void>;
  install: () => Promise<void>;
  uninstall: (name: string) => Promise<void>;
  approve: (name: string) => Promise<void>;
  deny: (name: string) => Promise<void>;

  openDialog: () => void;
  closeDialog: () => void;
  openTokenSettings: () => void;
  closeTokenSettings: () => void;

  setInstallUrl: (url: string) => void;
  installFromUrl: () => Promise<void>;
  updatePlugin: (name: string) => Promise<void>;
  confirmPreview: () => Promise<void>;
  cancelPreview: () => void;
  clearSuccess: () => void;

  refreshUpdates: () => Promise<PluginUpdateStatus[] | null>;
  checkUpdates: () => Promise<void>;
  checkUpdatesOnStart: () => Promise<void>;
  dismissUpdateNotice: () => void;
  dismissAccessNotice: () => void;
}

export function availableUpdates(updates: PluginUpdateStatus[]): PluginUpdateStatus[] {
  return updates.filter((status) => status.available && status.latest !== null);
}

/** Plugins mit bekannter Quelle, fuer die ein (anderer) Token noetig ist. */
export function inaccessiblePlugins(updates: PluginUpdateStatus[]): PluginUpdateStatus[] {
  return updates.filter(
    ({ repo, error }) => repo !== null && (error === 'tokenRejected' || error === 'notFoundOrPrivate'),
  );
}

/** Verwirft Pruefergebnisse, die sich auf einen nicht mehr installierten Stand beziehen. */
function matchingUpdates(updates: PluginUpdateStatus[], plugins: PluginInfo[]): PluginUpdateStatus[] {
  return updates.filter((status) =>
    plugins.some(
      (plugin) => plugin.name === status.name && plugin.version === status.current && plugin.repo === status.repo,
    ),
  );
}

/** Ein abgelehnter IPC-Aufruf ist fuer die Oberflaeche ein Fehlercode wie jeder andere. */
async function callRemote<T>(call: () => Promise<PluginRemoteResult<T>>): Promise<PluginRemoteResult<T>> {
  try {
    return await call();
  } catch {
    return { ok: false, code: 'unknown' };
  }
}

function discardTicket(ticket: string): void {
  window.api.plugins.cancelRemote(ticket).catch(() => {
    // Der Main-Process raeumt nicht verworfene Pakete nach Ablauf selbst auf.
  });
}

/** Zentrale Plugin-Verwaltung: Liste, Freigabe, Installation (Link/ZIP), Updates und Hinweise. */
export const usePluginsStore = create<PluginsState>((set, get) => {
  /** Kennung des letzten Vorbereitungslaufs; ein aelterer Lauf darf nichts mehr anzeigen. */
  let prepareRun = 0;
  let activeDownload: { link: string; done: Promise<unknown> } | null = null;
  /** Abgebrochene Downloads je Link: im Main-Process laufen sie weiter und halten die Sperre. */
  const abandonedDownloads = new Map<string, Promise<unknown>>();

  function applyPlugins(plugins: PluginInfo[]): void {
    set((state) => ({ plugins, updates: matchingUpdates(state.updates, plugins) }));
  }

  async function runListChange(change: () => Promise<PluginInfo[]>): Promise<void> {
    set({ loading: true, error: null });
    try {
      applyPlugins(await change());
      set({ loading: false });
    } catch (error) {
      set({ loading: false, error: errorText(error, useSettingsStore.getState().t) });
    }
  }

  async function fail(failure: PluginRemoteFailure): Promise<void> {
    set({ task: null, failure });
    // Der Fehler kann daher kommen, dass sich der installierte Stand geaendert hat.
    await window.api.plugins.list().then(applyPlugins, () => undefined);
  }

  async function prepare(request: PluginPrepareRequest): Promise<void> {
    if (get().task || get().preview) return;
    const { kind } = request;
    const name = request.kind === 'update' ? request.name : null;
    const run = ++prepareRun;
    set({ task: { kind, name, phase: 'preparing' }, failure: null });
    const link = request.kind === 'install' ? request.url.trim() : null;
    if (link !== null && abandonedDownloads.has(link)) {
      await abandonedDownloads.get(link);
      if (run !== prepareRun) return;
    }
    const pending = callRemote(() => window.api.plugins.prepareRemote(request));
    activeDownload = link === null ? null : { link, done: pending };
    const result = await pending;
    if (run !== prepareRun) {
      if (result.ok) discardTicket(result.value.ticket);
      return;
    }
    if (!result.ok) return fail({ kind, name, code: result.code });
    if (kind === 'update' && result.value.addedPermissions.length === 0) {
      return commit(kind, result.value);
    }
    set({ task: null, preview: { kind, data: result.value } });
  }

  async function commit(kind: RemoteKind, data: PluginInstallPreview): Promise<void> {
    const { name, version, ticket } = data;
    set({ task: { kind, name, phase: 'committing' }, failure: null });
    const result = await callRemote(() => window.api.plugins.commitRemote(ticket));
    if (result.ok) {
      applyPlugins(result.value);
      set({ task: null, preview: null, success: { kind, name, version } });
      if (kind === 'install') set({ installUrl: '' });
      return;
    }
    if (result.code === 'busy' && get().preview) {
      // Das Ticket gilt weiter: die Vorschau bleibt fuer einen neuen Versuch offen.
      set({ task: null, failure: { kind, name, code: 'busy' } });
      return;
    }
    if (result.code === 'busy') discardTicket(ticket);
    set({ preview: null });
    await fail({ kind, name, code: result.code });
  }

  return {
    plugins: [],
    loading: false,
    error: null,
    dialogOpen: false,
    tokenSettingsOpen: false,
    installUrl: '',
    task: null,
    preview: null,
    failure: null,
    success: null,
    updates: [],
    checking: false,
    manualCheck: 'idle',
    startupChecked: false,
    updateNoticeOpen: false,
    accessNoticeOpen: false,

    load: () => runListChange(() => window.api.plugins.list()),
    install: () => {
      const { t } = useSettingsStore.getState();
      const labels = { title: t('plugins.installDialog.title'), fileType: t('plugins.installDialog.fileType') };
      return runListChange(() => window.api.plugins.install(labels));
    },
    uninstall: (name) => runListChange(() => window.api.plugins.uninstall(name)),
    approve: (name) => runListChange(() => window.api.plugins.approve({ name })),
    deny: (name) => runListChange(() => window.api.plugins.deny({ name })),

    openDialog: () => set({ dialogOpen: true, failure: null, manualCheck: 'idle' }),
    closeDialog: () => {
      set({ dialogOpen: false, failure: null });
      const { task } = get();
      // Eine Neuinstallation braucht noch die Zustimmung in der Vorschau; ohne Dialog entfaellt sie.
      // Ein angeklicktes Update laeuft dagegen im Hintergrund zu Ende.
      if (task?.kind === 'install' && task.phase === 'preparing') {
        prepareRun += 1;
        if (activeDownload) {
          const { link, done } = activeDownload;
          abandonedDownloads.set(link, done);
          void done.then(() => abandonedDownloads.delete(link));
        }
        set({ task: null });
      }
    },
    openTokenSettings: () => set({ tokenSettingsOpen: true }),
    closeTokenSettings: () => set({ tokenSettingsOpen: false }),

    setInstallUrl: (installUrl) =>
      set((state) => ({ installUrl, failure: state.failure?.kind === 'install' ? null : state.failure })),
    installFromUrl: async () => {
      const url = get().installUrl.trim();
      if (url !== '') await prepare({ kind: 'install', url });
    },
    updatePlugin: (name) => prepare({ kind: 'update', name }),
    confirmPreview: async () => {
      const { preview, task } = get();
      if (preview && !task) await commit(preview.kind, preview.data);
    },
    cancelPreview: () => {
      const { preview, task } = get();
      // Waehrend der Installation ist das Ticket bereits eingeloest.
      if (!preview || task) return;
      set({ preview: null, failure: null });
      discardTicket(preview.data.ticket);
    },
    clearSuccess: () => set({ success: null }),

    /** Fragt den Stand aller Plugins ab; `null`, wenn die Abfrage selbst scheitert. */
    refreshUpdates: async () => {
      set({ checking: true });
      try {
        const updates = await window.api.plugins.checkUpdates();
        // Erst danach: waehrend der Abfrage kann ein Plugin aktualisiert oder entfernt worden sein.
        const plugins = await window.api.plugins.list();
        set({ plugins, updates: matchingUpdates(updates, plugins), checking: false });
        return get().updates;
      } catch {
        set({ checking: false });
        return null;
      }
    },
    checkUpdates: async () => {
      if (get().checking) return;
      set({ manualCheck: 'idle' });
      const updates = await get().refreshUpdates();
      set({ manualCheck: updates ? 'checked' : 'failed' });
    },
    checkUpdatesOnStart: async () => {
      if (get().startupChecked) return;
      set({ startupChecked: true });
      const updates = await get().refreshUpdates();
      if (updates) set({ updateNoticeOpen: true, accessNoticeOpen: true });
    },
    dismissUpdateNotice: () =>
      set((state) => ({
        updateNoticeOpen: false,
        failure: state.failure?.kind === 'update' ? null : state.failure,
      })),
    dismissAccessNotice: () => set({ accessNoticeOpen: false }),
  };
});
