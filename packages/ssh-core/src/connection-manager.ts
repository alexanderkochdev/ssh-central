import { Client } from 'ssh2';
import { createHash } from 'node:crypto';
import type { HostConnectionConfig } from './types.js';
import { withErrorCode } from '@ssh-central/ipc-contracts';

/**
 * TOFU-Host-Key-Pruefung: Wirft, wenn ein erwarteter Fingerprint vorliegt und der empfangene
 * abweicht (moeglicher Man-in-the-Middle). Kein erwarteter oder kein empfangener Fingerprint
 * => keine Pruefung (reine Funktion, separat testbar).
 */
export function verifyHostKey(expectedFingerprint: string | undefined, receivedFingerprint: string | undefined): void {
  if (expectedFingerprint && receivedFingerprint && receivedFingerprint !== expectedFingerprint) {
    throw new Error(
      withErrorCode(
        `Host-Key geändert! Erwartet ${expectedFingerprint}, erhalten ${receivedFingerprint}. Möglicher Man-in-the-Middle-Angriff.`,
        'ssh.hostKeyChanged',
        { expected: expectedFingerprint, received: receivedFingerprint },
      ),
    );
  }
}

/**
 * Bildet den OpenSSH-Fingerprint (`SHA256:<base64>`) eines Host-Key-Blobs. Reine Funktion,
 * damit sie ohne Verbindung testbar ist.
 */
export function fingerprintOf(publicKey: Buffer): string {
  return `SHA256:${createHash('sha256').update(publicKey).digest('base64')}`;
}

interface ManagedConnection {
  client: Client;
  config: HostConnectionConfig;
  /** Anzahl aktiver Session-/SFTP-Nutzer. Verbindung wird bei 0 geschlossen. */
  refCount: number;
  /** Erhaltener Host-Key-Fingerprint der etablierten Verbindung (TOFU). */
  fingerprint?: string;
  /** Ergebnis des Verbindungsaufbaus; alle Nutzer warten auf dasselbe Promise. */
  ready?: Promise<void>;
  /** Bricht den laufenden Aufbau ab; nur gesetzt, solange er laeuft. */
  abort?: (err: Error) => void;
}

/** Meldung, wenn eine Verbindung waehrend des Aufbaus geschlossen wird (Sperren, Host geaendert). */
export const ABORTED_MESSAGE = withErrorCode(
  'Verbindungsaufbau abgebrochen: Die Verbindung wurde geschlossen.',
  'ssh.aborted',
);

/**
 * Verwaltet ssh2-Client-Verbindungen pro Host. Eine physikalische Verbindung kann von
 * mehreren Sessions (Terminal-Kanaele, SFTP) genutzt werden (Multiplexing) -> spart
 * Ressourcen bei vielen parallelen Sessions.
 */
export class ConnectionManager {
  /** Bestehende UND im Aufbau befindliche Verbindungen. */
  private readonly connections = new Map<string, ManagedConnection>();

  /**
   * Stellt sicher, dass fuer hostId genau eine Verbindung besteht, und referenziert sie.
   * Schlaegt der Aufbau fehl, bleibt keine Referenz zurueck (kein release() noetig).
   */
  async acquire(hostId: string, config: HostConnectionConfig): Promise<Client> {
    let managed = this.connections.get(hostId);
    if (!managed) {
      managed = { client: new Client(), config, refCount: 0 };
      this.connections.set(hostId, managed);
      managed.ready = this.connect(hostId, managed);
    }
    managed.refCount += 1;
    await managed.ready;
    // Zwischen `ready` und hier geschlossen: nicht mehr herausgeben.
    if (!this.isCurrent(hostId, managed.client)) {
      throw new Error(ABORTED_MESSAGE);
    }
    return managed.client;
  }

  /**
   * Gibt eine Referenz frei; schliesst die Verbindung, wenn niemand mehr sie nutzt.
   * Mit `client` (aus acquire()) wirkt die Freigabe nur auf genau diese Verbindung, nie auf
   * eine inzwischen neu aufgebaute desselben Hosts.
   */
  release(hostId: string, client?: Client): void {
    const managed = this.connections.get(hostId);
    if (!managed || (client && managed.client !== client)) {
      return;
    }
    managed.refCount -= 1;
    if (managed.refCount <= 0) {
      this.closeConnection(hostId);
    }
  }

  /** true, solange `client` die aktuelle (nicht geschlossene) Verbindung zu hostId ist. */
  isCurrent(hostId: string, client: Client): boolean {
    return this.connections.get(hostId)?.client === client;
  }

  /** Liefert den Host-Key-Fingerprint einer etablierten Verbindung (TOFU). */
  getFingerprint(hostId: string): string | undefined {
    return this.connections.get(hostId)?.fingerprint;
  }

  /** Erzwingt das Schliessen aller Verbindungen (z.B. bei Vault-Lock/App-Quit). */
  async disposeAll(): Promise<void> {
    for (const hostId of [...this.connections.keys()]) {
      this.closeConnection(hostId);
    }
  }

  /**
   * Erzwingt das Schliessen der Verbindung zu hostId und verwirft den gemerkten Zustand
   * (z.B. nach einer Credential-Aenderung, damit die naechste Verbindung die NEUEN
   * Username/Passwort verwendet statt die gecachte alte Verbindung wiederzuverwenden).
   * Ein laufender Aufbau wird abgebrochen.
   */
  closeConnection(hostId: string): void {
    const managed = this.connections.get(hostId);
    if (!managed) {
      return;
    }
    this.connections.delete(hostId);
    if (managed.abort) {
      managed.abort(new Error(ABORTED_MESSAGE));
      managed.client.destroy();
    } else {
      managed.client.end();
    }
  }

  private async connect(hostId: string, managed: ManagedConnection): Promise<void> {
    const { client, config } = managed;
    let fingerprint: string | undefined;
    let hostKeyError: Error | undefined;

    const forget = (): void => {
      if (this.connections.get(hostId) === managed) {
        this.connections.delete(hostId);
      }
    };
    client.on('close', () => {
      forget();
      managed.abort?.(new Error(ABORTED_MESSAGE));
    });

    try {
      await new Promise<void>((resolve, reject) => {
        managed.abort = reject;
        client.once('ready', () => {
          managed.abort = undefined;
          managed.fingerprint = fingerprint;
          resolve();
        });
        client.once('error', (err) => reject(hostKeyError ?? err));
        client.connect({
          host: config.host,
          port: config.port,
          username: config.username,
          password: config.password,
          privateKey: config.privateKey,
          passphrase: config.passphrase,
          readyTimeout: config.readyTimeout ?? 15_000,
          keepaliveInterval: config.keepaliveInterval ?? 15_000,
          keepaliveCountMax: 3,
          // TOFU WAEHREND des Handshakes: ssh2 uebergibt den Host-Key-Blob, bevor
          // authentifiziert wird. Ein abweichender Key bricht die Verbindung sofort ab
          // (kein Passwort geht an einen fremden Host) - und der Aufbau kostet keinen
          // zusaetzlichen Roundtrip. Das frueher benutzte `hostkeys`-Event kommt erst
          // NACH der Authentifizierung und nur von OpenSSH-Servern.
          hostVerifier: (key: Buffer) => {
            fingerprint = fingerprintOf(key);
            try {
              verifyHostKey(config.expectedFingerprint, fingerprint);
              return true;
            } catch (err) {
              hostKeyError = err as Error;
              return false;
            }
          },
        });
      });
    } catch (err) {
      forget();
      client.end();
      throw err;
    }
  }
}
