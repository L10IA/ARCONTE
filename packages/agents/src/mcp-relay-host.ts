import type { IncomingMessage, Server } from 'node:http';
import { PassThrough, type Duplex, type Readable, type Writable } from 'node:stream';

/** Un cliente puede reiniciar su servidor MCP dentro del mismo turno, pero no acumular conexiones. */
export const MCP_RELAY_MAX_SESSIONS = 4;

/** Lo único que recibe `ArconteMcp.exe`. Nunca viaja en un prompt ni en argumentos de proceso. */
export type McpRelayEnv = {
  ARCONTE_MCP_PORT: string;
  ARCONTE_MCP_TOKEN: string;
};

export interface McpRelaySession {
  /** El cliente cerró su lado: ya no enviará más peticiones. */
  readonly ended: AbortSignal;
  /** La conexión terminó: nadie recibirá más respuestas. */
  readonly closed: AbortSignal;
}

export interface McpRelayHostOptions {
  token: string;
  /** Al cancelar el turno o cerrar ARCONTE se cortan también los relevos conectados. */
  signal: AbortSignal;
  /** Crea la lógica MCP de una conexión (`createMcpStdioServer`). */
  open(session: McpRelaySession): {
    start(io: { input: Readable; output: Writable; err: { write(text: string): unknown } }): Promise<void>;
  };
}

/**
 * Atiende dentro de ARCONTE a `ArconteMcp.exe`, el relevo nativo que los clientes MCP lanzan como servidor stdio.
 * El relevo solo copia bytes: el protocolo, los permisos y los límites siguen en este proceso, así que el
 * ejecutable firmado no necesita el modo Node de Electron (ADR 0014).
 */
export function hostMcpRelay(server: Server, options: McpRelayHostOptions): void {
  const sockets = new Set<Duplex>();
  options.signal.addEventListener('abort', () => { for (const socket of sockets) socket.destroy(); }, { once: true });

  function accepts(request: IncomingMessage): boolean {
    const address = server.address();
    return !!address && typeof address === 'object' && !options.signal.aborted && sockets.size < MCP_RELAY_MAX_SESSIONS &&
      request.method === 'GET' && request.url === '/mcp' && request.headers.upgrade === 'arconte-mcp' &&
      request.headers.origin === undefined && request.headers.host === `127.0.0.1:${address.port}` &&
      request.headers.authorization === `Bearer ${options.token}`;
  }

  server.on('upgrade', (request, socket, head) => {
    // Un corte del cliente es normal; `close` hace la limpieza.
    socket.on('error', () => {});
    if (!accepts(request)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n', () => socket.destroy());
      return;
    }
    sockets.add(socket);
    const ended = new AbortController();
    const closed = new AbortController();
    // Flujos propios: iterar el socket lo destruiría al terminar la entrada y se perderían las respuestas pendientes.
    const input = new PassThrough();
    const output = new PassThrough();
    input.on('error', () => {});
    output.on('error', () => {});
    input.once('end', () => ended.abort());
    socket.once('close', () => {
      sockets.delete(socket);
      ended.abort();
      closed.abort();
      input.end();
      output.destroy(new Error('El cliente MCP cerró la conexión.'));
    });
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: arconte-mcp\r\n\r\n');
    if (head.length) input.write(head);
    socket.pipe(input);
    output.pipe(socket);
    void options.open({ ended: ended.signal, closed: closed.signal })
      .start({ input, output, err: { write() {} } })
      .then(() => output.end(), () => socket.destroy());
  });
}
