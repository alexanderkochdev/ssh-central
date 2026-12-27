// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Host } from '@ssh-central/ipc-contracts';
import { HostFormDialog } from '../src/features/hosts/HostFormDialog.js';

const host: Host = {
  id: 'host-1',
  name: 'Web',
  host: '1.2.3.4',
  port: 22,
  username: 'root',
  authMethod: 'password',
  secrets: {},
  tags: [],
  createdAt: 1,
  updatedAt: 1,
};

describe('HostFormDialog: Host-Key zuruecksetzen', () => {
  const upsert = vi.fn();
  const list = vi.fn();

  beforeEach(() => {
    upsert.mockReset().mockResolvedValue(host);
    // Der Fingerprint entsteht erst beim Verbinden: die Host-Liste im Renderer kennt ihn noch nicht.
    list.mockReset().mockResolvedValue([{ ...host, fingerprint: 'SHA256:abc' }]);
    (window as unknown as Record<string, unknown>).api = {
      hosts: { list, upsert },
      vault: { entries: { list: vi.fn().mockResolvedValue([]) } },
    };
  });
  afterEach(() => vi.restoreAllMocks());

  async function clickResetAndSave(isConfirmed: boolean): Promise<void> {
    vi.spyOn(window, 'confirm').mockReturnValue(isConfirmed);
    render(<HostFormDialog open host={host} onClose={vi.fn()} onSaved={vi.fn()} />);
    expect(await screen.findByText('SHA256:abc')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Host-Key zurücksetzen' }));
    expect(screen.queryByText(/Wird beim Speichern zurückgesetzt/) !== null).toBe(isConfirmed);
    expect(upsert).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(upsert).toHaveBeenCalledTimes(1));
  }

  it('nach Bestaetigung wirksam beim Speichern', async () => {
    await clickResetAndSave(true);
    expect(upsert.mock.calls[0]![0]).toMatchObject({ resetHostKey: true });
  });

  it('ohne Bestaetigung bleibt der Host-Key', async () => {
    await clickResetAndSave(false);
    expect(upsert.mock.calls[0]![0].resetHostKey).toBeFalsy();
  });
});
