import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
// @ts-expect-error módulo JavaScript compartido con los puentes; no publica tipos.
import { createMcpStdioServer } from '../../mcp-bridges/src/mcp-stdio.mjs';
import type { McpRelayLaunch } from './forge-agent-launch.ts';
import { hostMcpRelay, MCP_RELAY_MAX_SESSIONS } from './mcp-relay-host.ts';

export interface LiveTool { readonly name: string; readonly description: string; readonly inputSchema: object }

export interface LiveToolReply {
  text: string;
  image?: { data: string; mimeType: string };
  isError?: boolean;
}

/** Una herramienta que se atiende sola. */
export interface LiveServedTool extends LiveTool { run(input: Record<string, unknown>): LiveToolReply | Promise<LiveToolReply> }

export interface LiveToolsOptions {
  /** `ArconteMcp.exe`. */
  relay: string;
  tools: readonly LiveTool[];
  /** Se cancela al cerrar el cliente del agente: su llave deja de valer. */
  signal: AbortSignal;
  call(tool: string, input: Record<string, unknown>): Promise<LiveToolReply>;
}

const failed = 'ARCONTE no pudo completar la petición. Vuelve a intentarlo.';

/**
 * Herramientas de ARCONTE para un agente del chat en vivo.
 *
 * Cada agente tiene su propio servidor y su propia llave, así que lo que pide lleva siempre su nombre. No se aplica el
 * filtro de datos privados de los puentes: aquí nada pasa de un agente a otro, es la persona quien le da su diseño.
 */
export async function serveLiveTools({ relay, tools, signal, call }: LiveToolsOptions): Promise<McpRelayLaunch> {
  signal.throwIfAborted();
  const token = randomBytes(32).toString('base64url');
  const server = createServer({ maxHeaderSize: 4096, requestTimeout: 10_000, headersTimeout: 5000 }, (_request, response) => {
    response.writeHead(403, { Connection: 'close' });
    response.end();
  });
  server.maxConnections = 8 + MCP_RELAY_MAX_SESSIONS;
  hostMcpRelay(server, {
    token, signal,
    open: () => createMcpStdioServer({
      name: 'arconte', version: '1.0.0', isPrivate: () => false,
      tools: tools.map(({ name, description, inputSchema }) => ({
        name, description, inputSchema,
        handler: async (input: Record<string, unknown>) => {
          const { text, image, isError } = await call(name, input).catch((): LiveToolReply => ({ text: failed, isError: true }));
          return { text, isError, ...(image && { images: [image] }) };
        },
      })),
    }),
  });
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  const stop = () => { server.close(); server.closeAllConnections(); };
  if (signal.aborted) { stop(); signal.throwIfAborted(); }
  signal.addEventListener('abort', stop, { once: true });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error(failed);
  return { name: 'arconte_live', command: relay, args: [], env: { ARCONTE_MCP_PORT: String(address.port), ARCONTE_MCP_TOKEN: token }, check: async () => {} };
}
