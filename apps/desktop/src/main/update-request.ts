import type { ClientRequestConstructorOptions, Net, Session } from 'electron';
import { isUpdateAddress } from '../../../../packages/core/src/update-channel.ts';
import type { UpdateResponse } from '../../../../packages/core/src/update-service.ts';

const MAX_REDIRECTS = 5;
export type UpdateNet = Pick<Net, 'request'>;

/**
 * Única petición que ARCONTE hace para actualizarse. Usa la red de Chromium para respetar el
 * proxy de Windows, sin cookies ni identificadores, y revisa cada salto antes de seguirlo.
 */
export function openUpdate(net: UpdateNet, session: Session, url: string, signal: AbortSignal): Promise<UpdateResponse> {
  return new Promise((done, fail) => {
    if (!isUpdateAddress(url) || signal.aborted) return fail(new Error('Dirección de actualización no admitida.'));
    const options: ClientRequestConstructorOptions = { url, session, redirect: 'manual', credentials: 'omit', cache: 'no-store' };
    const request = net.request(options);
    request.setHeader('User-Agent', 'ARCONTE');
    const stop = (reason: string) => {
      fail(new Error(reason));
      request.abort();
    };
    let hops = 0;
    request.on('redirect', (_status, method, target) => {
      if (method !== 'GET' || !isUpdateAddress(target) || ++hops > MAX_REDIRECTS) return stop('Redirección no admitida.');
      request.followRedirect();
    });
    // Sin credenciales: un proxy con contraseña termina en «No se pudo comprobar».
    request.on('login', (_info, callback) => callback());
    request.on('error', fail);
    request.on('response', response => {
      done({ status: response.statusCode, body: response as unknown as AsyncIterable<Uint8Array> });
    });
    signal.addEventListener('abort', () => stop('Petición cancelada.'), { once: true });
    request.end();
  });
}
