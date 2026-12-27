import { ipcMain } from 'electron';
import { IpcChannels } from '@ssh-central/ipc-contracts';
import type {
  AttachRequest,
  CommandRunRequest,
  ConnectRequest,
  DisconnectRequest,
  ResizeRequest,
  SshReplayEvent,
  WriteRequest,
} from '@ssh-central/ipc-contracts';
import type { AppServices } from './types.js';

/** Registriert die SSH-Ipc-Handler. */
export function registerSshIpc(services: AppServices): void {
  ipcMain.handle(IpcChannels.sshConnect, async (_event, request: ConnectRequest) => {
    const session = await services.ssh.connect(
      request.hostId,
      request.cols ?? 80,
      request.rows ?? 24,
    );
    return { sessionId: session.id };
  });

  // Die Wiedergabe geht als Event raus, nicht als Antwort: Electron stellt Events und invoke-Antworten
  // ueber getrennte Mojo-Pipes zu, nur Events untereinander behalten ihre Reihenfolge. Zwischen
  // attach() und send() darf kein await stehen, sonst schieben sich neuere Daten davor.
  ipcMain.handle(IpcChannels.sshAttach, (event, { sessionId }: AttachRequest) => {
    const data = services.ssh.attach(sessionId);
    if (data === null) {
      return false;
    }
    event.sender.send(IpcChannels.sshEvent, { type: 'sessionReplay', sessionId, data } satisfies SshReplayEvent);
    return true;
  });

  ipcMain.handle(IpcChannels.sshWrite, (_event, request: WriteRequest) =>
    services.ssh.write(request.sessionId, request.data),
  );

  ipcMain.handle(IpcChannels.sshDisconnect, (_event, request: DisconnectRequest) =>
    services.ssh.disconnect(request.sessionId),
  );

  ipcMain.handle(IpcChannels.sshResize, (_event, request: ResizeRequest) =>
    services.ssh.resize(request.sessionId, request.cols, request.rows),
  );

  ipcMain.handle(IpcChannels.sshListSessions, () => services.ssh.listSessions());

  ipcMain.handle(IpcChannels.sshExec, (_event, request: CommandRunRequest) =>
    services.ssh.exec(request.hostId, request.command, request.timeoutMs),
  );
}
