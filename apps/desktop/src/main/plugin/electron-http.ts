import { net } from 'electron';
import type { Readable } from 'node:stream';
import type { HttpPort } from './github-http.js';

/**
 * `net.request` nutzt die System-Proxy-Einstellungen. `net.fetch` scheidet aus, weil es
 * `redirect: 'manual'` nicht unterstuetzt.
 */
export const electronHttp: HttpPort = ({ url, headers, signal }) =>
  new Promise((resolve, reject) => {
    const request = net.request({ url, headers, redirect: 'manual', cache: 'no-store' });
    signal.addEventListener('abort', () => request.abort(), { once: true });
    request.on('redirect', (status, _method, location) => {
      resolve({ status, headers: { location }, body: emptyBody() });
    });
    request.on('response', (response) => {
      // Fehlerantworten liest niemand; ohne Listener wuerde ein Abbruch den Main-Process treffen.
      (response as unknown as Readable).on('error', () => {});
      const flat = Object.entries(response.headers).map(([name, value]) => [
        name.toLowerCase(),
        Array.isArray(value) ? (value[0] ?? '') : String(value),
      ]);
      // Electrons IncomingMessage ist laut Doku ein Readable, die Typen kennen nur EventEmitter.
      resolve({
        status: response.statusCode,
        headers: Object.fromEntries(flat),
        body: response as unknown as Readable,
      });
    });
    // Nach `redirect` meldet Electron zusaetzlich einen Fehler; das Promise ist dann schon erfuellt.
    request.on('error', reject);
    request.on('abort', () => reject(new Error('Anfrage abgebrochen.')));
    request.end();
  });

async function* emptyBody(): AsyncGenerator<Uint8Array> {}
