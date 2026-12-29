import { StringDecoder } from 'node:string_decoder';
import {
  CommandRunner,
  ConnectionManager,
  SessionManager,
  type HostConnectionConfig,
  type TerminalSession,
} from '@ssh-central/ssh-core';
import type { CommandRunResult, SessionInfo, SshEvent } from '@ssh-central/ipc-contracts';

export type SshEventSink = (event: SshEvent) => void;

/** Obergrenze des Wiedergabepuffers je Session (Zeichen). */
const REPLAY_LIMIT = 256 * 1024;

/**
 * Orchestriert SSH-Sessions im Main-Process: baut Verbindungen auf, öffnet Terminal-
 * Kanäle und streamt Daten/Status an den Renderer. Beliebig viele parallele Sessions.
 */
export class SshService {
  private readonly connections = new ConnectionManager();
  private readonly sessions = new SessionManager(this.connections);
  private readonly runner = new CommandRunner(this.connections);
  private readonly infos = new Map<string, SessionInfo>();
  private readonly terminals = new Map<string, TerminalSession>();
  /** Ausgabe je Session bis zur ersten Uebernahme durch ein Terminal-Fenster (siehe attach). */
  private readonly replays = new Map<string, { chunks: string[]; size: number }>();
  /** Nur Sessions mit gesteuerter Eingabe (Plugin-Shells); alle anderen nehmen Eingaben immer an. */
  private readonly inputGates = new Map<string, { isOpen: boolean; hasInput: boolean }>();

  constructor(
    private readonly getConfig: (hostId: string) => Promise<HostConnectionConfig>,
    private readonly emit: SshEventSink,
    private readonly persistFingerprint: (hostId: string, fingerprint: string) => Promise<void>,
  ) {}

  async connect(hostId: string, cols = 80, rows = 24, command?: string): Promise<SessionInfo> {
    const config = await this.getConfig(hostId);
    const terminal = await this.sessions.open(hostId, config, cols, rows, command);

    const info: SessionInfo = {
      id: terminal.id,
      hostId,
      status: 'connected',
      title: `${config.username}@${config.host}`,
      startedAt: Date.now(),
    };
    this.infos.set(terminal.id, info);
    this.terminals.set(terminal.id, terminal);
    this.replays.set(terminal.id, { chunks: [], size: 0 });

    // Der Stream fliesst bereits: bis hierher und bis sessionCreated darf kein await stehen,
    // sonst gehen die ersten Ausgaben verloren.
    const decoder = new StringDecoder('utf8');
    terminal.onData((chunk) => {
      const data = decoder.write(chunk);
      this.record(terminal.id, data);
      this.emit({ type: 'sessionData', sessionId: terminal.id, data });
    });
    terminal.onClose((err) => {
      // Bereits per disconnect geschlossen -> kein doppeltes sessionClosed/Status-Event.
      if (!this.terminals.has(terminal.id)) {
        return;
      }
      const current = this.infos.get(terminal.id);
      if (current) {
        current.status = err ? 'error' : 'closed';
        current.error = err?.message;
        this.emit({
          type: 'sessionStatus',
          sessionId: terminal.id,
          status: current.status,
          error: current.error,
        });
      }
      this.emit({ type: 'sessionClosed', sessionId: terminal.id });
      this.infos.delete(terminal.id);
      this.terminals.delete(terminal.id);
      this.replays.delete(terminal.id);
      this.inputGates.delete(terminal.id);
    });

    this.emit({ type: 'sessionCreated', session: info });

    // TOFU: Nach erfolgreichem Verbindungsaufbau den Host-Key-Fingerprint persistieren
    // (nur beim ersten Mal, da HostStore bereits vorhandene Fingerprints unangetastet laesst).
    const fingerprint = this.connections.getFingerprint(hostId);
    if (fingerprint) {
      await this.persistFingerprint(hostId, fingerprint);
    }
    return info;
  }

  /**
   * Liefert die bisherige Ausgabe fuer das erste Terminal-Fenster und gibt den Puffer frei;
   * null, wenn die Session nicht (mehr) existiert.
   */
  attach(sessionId: string): string | null {
    if (!this.terminals.has(sessionId)) {
      return null;
    }
    const output = this.replays.get(sessionId)?.chunks.join('') ?? '';
    this.replays.delete(sessionId);
    return output;
  }

  /** Haelt Ausgaben fuer attach fest; ueber dem Limit fallen die aeltesten Stuecke weg. */
  private record(sessionId: string, data: string): void {
    const replay = this.replays.get(sessionId);
    if (!replay) {
      return;
    }
    replay.chunks.push(data);
    replay.size += data.length;
    while (replay.size > REPLAY_LIMIT) {
      replay.size -= replay.chunks.shift()!.length;
    }
  }

  write(sessionId: string, data: string): void {
    this.terminals.get(sessionId)?.write(data);
  }

  /** Eingabe aus einem Terminal-Fenster; bei gesperrter Eingabe wird sie verworfen. */
  writeInput(sessionId: string, data: string): void {
    const gate = this.inputGates.get(sessionId);
    if (gate && !gate.isOpen) {
      return;
    }
    if (gate) {
      gate.hasInput = true;
    }
    this.write(sessionId, data);
  }

  /** Steuert, ob Eingaben aus dem Terminal-Fenster die Session erreichen. */
  setInputAllowed(sessionId: string, isAllowed: boolean): void {
    if (this.terminals.has(sessionId)) {
      this.inputGates.set(sessionId, {
        isOpen: isAllowed,
        hasInput: this.inputGates.get(sessionId)?.hasInput ?? false,
      });
    }
  }

  /** Meldet einmalig, ob seit dem letzten Aufruf im Fenster getippt wurde. */
  takeInputFlag(sessionId: string): boolean {
    const gate = this.inputGates.get(sessionId);
    const hasInput = gate?.hasInput ?? false;
    if (gate) {
      gate.hasInput = false;
    }
    return hasInput;
  }

  /** Zeigt Text im Terminal-Fenster an, ohne ihn an den Host zu senden. */
  show(sessionId: string, data: string): void {
    if (this.terminals.has(sessionId)) {
      this.record(sessionId, data);
      this.emit({ type: 'sessionData', sessionId, data });
    }
  }

  /** Leert den Wiedergabepuffer, solange noch kein Fenster die Session uebernommen hat. */
  clearReplay(sessionId: string): void {
    if (this.replays.has(sessionId)) {
      this.replays.set(sessionId, { chunks: [], size: 0 });
    }
  }

  disconnect(sessionId: string): void {
    if (!this.terminals.has(sessionId)) {
      return;
    }
    const current = this.infos.get(sessionId);
    // Erst aus den Tracking-Maps nehmen, damit ein (ggf. synchron beim stream.end() im
    // SessionManager) ausgeloestes close-Event den onClose-Guard trifft und kein zweites
    // sessionClosed/Status emittiert.
    this.terminals.delete(sessionId);
    this.replays.delete(sessionId);
    this.inputGates.delete(sessionId);
    if (current) {
      this.infos.delete(sessionId);
    }
    this.sessions.close(sessionId);
    // Explizites Schliessen (z.B. Terminal-Fenster zu): sessionClosed/Status SOFORT und
    // zuverlaessig emittieren - unabhaengig davon, ob der ssh2-Stream (z.B. haengende Shell)
    // ueberhaupt ein 'close'-Event liefert.
    if (current) {
      current.status = 'closed';
      this.emit({ type: 'sessionStatus', sessionId, status: 'closed' });
    }
    this.emit({ type: 'sessionClosed', sessionId });
  }

  resize(sessionId: string, cols: number, rows: number): void {
    this.sessions.resize(sessionId, cols, rows);
  }

  /** Registriert einen Listener fuer eingehende Terminal-Daten einer Session (gibt Unsubscribe zurueck). */
  onData(sessionId: string, listener: (chunk: Buffer) => void): () => void {
    const terminal = this.terminals.get(sessionId);
    return terminal ? terminal.onData(listener) : () => {};
  }

  /** Wie onData, aber als Text: Zeichen, die auf zwei Pakete verteilt ankommen, bleiben ganz. */
  onText(sessionId: string, listener: (text: string) => void): () => void {
    const decoder = new StringDecoder('utf8');
    return this.onData(sessionId, (chunk) => listener(decoder.write(chunk)));
  }

  /** Registriert einen Listener fuer das Ende einer Session (gibt Unsubscribe zurueck). */
  onClose(sessionId: string, listener: (err?: Error) => void): () => void {
    const terminal = this.terminals.get(sessionId);
    return terminal ? terminal.onClose(listener) : () => {};
  }

  listSessions(): SessionInfo[] {
    return [...this.infos.values()];
  }

  /**
   * Fuehrt ein einzelnes Kommando auf einem Host aus (nicht-interaktiv) und liefert
   * Output + Exit-Code zurueck. Laeuft ausschliesslich im Main-Process (Config wird
   * lokal aufgeloest, nie an den Renderer gesendet). Optional wird `stdin` in den
   * Kommando-Stream geschrieben und dieser danach geschlossen.
   */
  async exec(hostId: string, command: string, timeoutMs?: number, stdin?: string): Promise<CommandRunResult> {
    const config = await this.getConfig(hostId);
    const outcome = await this.runner.run(hostId, config, command, timeoutMs, stdin);
    return { hostId, ...outcome };
  }

  /** Schließt alle Sessions und Verbindungen (App-Quit / Vault-Lock). */
  async dispose(): Promise<void> {
    this.replays.clear();
    await this.sessions.closeAll();
    // Auch laufende Verbindungsaufbauten und Kommandos beenden.
    await this.connections.disposeAll();
  }

  /**
   * Schließt die Verbindung zu einem Host (z.B. nach einer Credential-Aenderung),
   * damit die naechste Verbindung die neuen Username/Passwort verwendet.
   */
  invalidateHost(hostId: string): void {
    this.connections.closeConnection(hostId);
  }
}
