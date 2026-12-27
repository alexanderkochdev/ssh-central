import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ssh2, { type AuthContext, type Connection, type ServerChannel } from 'ssh2';
import { ConnectionManager } from '../src/connection-manager.js';
import { SessionManager } from '../src/session-manager.js';
import type { HostConnectionConfig } from '../src/types.js';

/**
 * Ablaeufe mit echtem ssh2-Server auf 127.0.0.1. Wie OpenSSH beendet er eine Shell NICHT,
 * wenn der Client nur EOF sendet.
 */
// ecdsa statt ed25519: ssh2 serialisiert etwa jeden 256. ed25519-Key fehlerhaft.
const hostKey = ssh2.utils.generateKeyPairSync('ecdsa', { bits: 256 }).private;

describe('Lebenszyklus geteilter Verbindungen (echter ssh2-Server)', () => {
  let server: InstanceType<typeof ssh2.Server>;
  let config: HostConnectionConfig;
  let clients: Set<Connection>;
  let shells: Set<ServerChannel>;
  let shellCount: number;
  let onAuth: (ctx: AuthContext) => void;
  let connections: ConnectionManager;
  let sessions: SessionManager;

  beforeEach(async () => {
    clients = new Set();
    shells = new Set();
    shellCount = 0;
    onAuth = (ctx) => ctx.accept();
    connections = new ConnectionManager();
    sessions = new SessionManager(connections);
    server = new ssh2.Server({ hostKeys: [hostKey] }, (client) => {
      clients.add(client);
      client.on('close', () => clients.delete(client));
      client.on('error', () => {});
      client.on('authentication', (ctx) => onAuth(ctx));
      client.on('session', (accept) => {
        const session = accept();
        session.on('pty', (acceptPty) => acceptPty?.());
        session.on('shell', (acceptShell) => {
          const shell = acceptShell();
          shellCount += 1;
          shells.add(shell);
          shell.on('close', () => shells.delete(shell));
          shell.on('data', (chunk: Buffer) => shell.write(chunk));
        });
      });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    config = { host: '127.0.0.1', port: (server.address() as AddressInfo).port, username: 'u', password: 'p' };
  });

  afterEach(async () => {
    await connections.disposeAll();
    for (const client of clients) {
      client.end();
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('nach einem Fehlversuch bleibt beim Schliessen keine Verbindung uebrig', async () => {
    onAuth = (ctx) => ctx.reject();
    await expect(sessions.open('h1', config, 80, 24)).rejects.toThrow();
    onAuth = (ctx) => ctx.accept();
    const session = await sessions.open('h1', config, 80, 24);

    session.close();

    await vi.waitFor(() => expect([clients.size, shells.size]).toEqual([0, 0]), 4000);
  });

  it('Schliessen eines Terminals beendet nur dessen Shell, das zweite laeuft weiter', async () => {
    const first = await sessions.open('h1', config, 80, 24);
    const second = await sessions.open('h1', config, 80, 24);
    expect([clients.size, shells.size]).toEqual([1, 2]);
    const firstClosed = new Promise<void>((resolve) => first.onClose(() => resolve()));

    first.close();
    await vi.waitFor(() => expect(shells.size).toBe(1), 4000);
    await firstClosed;

    const echo = new Promise<string>((resolve) => second.onData((chunk) => resolve(chunk.toString())));
    second.write('hallo');
    await expect(echo).resolves.toBe('hallo');

    second.close();
    await vi.waitFor(() => expect([clients.size, shells.size]).toEqual([0, 0]), 4000);
  });

  it('Sperren waehrend des Verbindungsaufbaus verwirft die Sitzung, danach geht es normal weiter', async () => {
    const reachedAuth = new Promise<void>((resolve) => {
      onAuth = () => resolve(); // Anmeldung bleibt haengen
    });
    const opening = sessions.open('h1', config, 80, 24);
    const rejected = expect(opening).rejects.toThrow('abgebrochen');
    await reachedAuth;

    await sessions.closeAll();
    await connections.disposeAll();
    onAuth = (ctx) => ctx.accept();
    const session = await sessions.open('h1', config, 80, 24);

    await rejected;
    expect(sessions.listSessionIds()).toEqual([session.id]);
    expect(shellCount).toBe(1);
    await vi.waitFor(() => expect(clients.size).toBe(1), 4000);
    session.close();
    await vi.waitFor(() => expect([clients.size, shells.size]).toEqual([0, 0]), 4000);
  });
});
