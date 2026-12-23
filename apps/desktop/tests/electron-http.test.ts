import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { beforeEach, expect, it, vi } from 'vitest';

class FakeRequest extends EventEmitter {
  end = vi.fn();
  abort = vi.fn();
}
const electron = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('electron', () => ({ net: { request: electron.request } }));

import { electronHttp } from '../src/main/plugin/electron-http.js';

let request: FakeRequest;
let controller: AbortController;

beforeEach(() => {
  request = new FakeRequest();
  controller = new AbortController();
  electron.request.mockReset().mockReturnValue(request);
});

function start() {
  return electronHttp({ url: 'https://api.github.com/x', headers: { Accept: 'a' }, signal: controller.signal });
}

it('liefert Status, Header und Daten', async () => {
  const pending = start();
  const response = Object.assign(Readable.from([Buffer.from('ab'), Buffer.from('c')]), {
    statusCode: 200,
    headers: { 'Content-Length': ['3'], etag: 'x' },
  });
  request.emit('response', response);
  const result = await pending;
  expect(result).toMatchObject({ status: 200, headers: { 'content-length': '3', etag: 'x' } });
  const chunks: Uint8Array[] = [];
  for await (const chunk of result.body) chunks.push(chunk);
  expect(Buffer.concat(chunks).toString()).toBe('abc');
  expect(electron.request).toHaveBeenCalledWith(expect.objectContaining({ redirect: 'manual' }));
  expect(request.end).toHaveBeenCalled();
});

it('meldet eine Weiterleitung, statt ihr zu folgen', async () => {
  const pending = start();
  request.emit('redirect', 302, 'GET', 'https://github.com/y', {});
  request.emit('error', new Error('Redirect was cancelled'));
  expect(await pending).toMatchObject({ status: 302, headers: { location: 'https://github.com/y' } });
});

it('reicht Fehler und Abbruch weiter', async () => {
  const failing = start();
  request.emit('error', new Error('net::ERR'));
  await expect(failing).rejects.toThrow('net::ERR');

  const aborted = start();
  controller.abort();
  expect(request.abort).toHaveBeenCalled();
  request.emit('abort');
  await expect(aborted).rejects.toThrow();
});
