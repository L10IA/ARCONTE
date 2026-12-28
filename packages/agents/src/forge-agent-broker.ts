import { AsyncLocalStorage } from 'node:async_hooks';
import { createServer, type ServerResponse } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { forgeAgentTurnBudgetMs } from '../../contracts/src/forge.ts';
// @ts-expect-error módulo JavaScript compartido con los puentes; no publica tipos.
import { createForgeMcpServer } from '../../mcp-bridges/src/forge-mcp-server.mjs';
import { hostMcpRelay, MCP_RELAY_MAX_SESSIONS, type McpRelayEnv } from './mcp-relay-host.ts';

const MAX_SET_TIMEOUT_MS = 2_147_483_647;
const guestOutputScope = new AsyncLocalStorage<() => void>();

/**
 * Señala al broker activo (si lo hay) que el invitado de FORJA ya devolvió su salida
 * y solo resta la limpieza del clon (`finally`), evitando descartar un resultado válido
 * por vencimiento del presupuesto durante `restoreAfterShutdown()`.
 */
export function markForgeGuestOutput(): void {
  guestOutputScope.getStore()?.();
}

export type ForgeProvider = 'codex' | 'claude-code' | 'antigravity';
export interface ForgeAgentSession {
  readonly provider: ForgeProvider;
  readonly projectId: string;
  readonly sessionId: string;
  readonly activationId: string;
}
export interface ForgeAgentAccess {
  provider: ForgeProvider;
  projectId: string;
  text: string;
  signal: AbortSignal;
  list: (session: Omit<ForgeAgentSession, 'activationId'>) => Promise<string | null>;
  invoke: (session: ForgeAgentSession, text: string, signal: AbortSignal, markOutputObtained?: () => void) => Promise<string>;
  /** Solo para pruebas del anfitrión. Por defecto, `forgeAgentTurnBudgetMs`. */
  executionBudgetMs?: number;
}

const denied = 'La sesión de FORJA o la capacidad ya no están disponibles.';
export async function openForgeAgentBroker(options: ForgeAgentAccess) {
  options.signal.throwIfAborted();
  if (!['codex', 'claude-code', 'antigravity'].includes(options.provider) || !options.projectId || options.projectId === 'global' ||
      typeof options.text !== 'string' || !options.text.isWellFormed() || Buffer.byteLength(options.text) > 8192) {
    throw new Error('Proyecto, proveedor o texto fuera del alcance de FORJA.');
  }
  const binding = { provider: options.provider, projectId: options.projectId, sessionId: randomUUID() };
  const activationId = await options.list(binding);
  if (!activationId) throw new Error(denied);
  const session = Object.freeze({ ...binding, activationId });
  const token = randomBytes(32).toString('base64url');
  const controller = new AbortController();
  // Sin plazo mientras el usuario decide: la espera humana solo la corta `options.signal` (cancelar o cerrar).
  // El presupuesto de ejecución arranca en `permit()`.
  const signal = AbortSignal.any([controller.signal, options.signal]);
  const budgetMs = options.executionBudgetMs ?? forgeAgentTurnBudgetMs;
  if (!Number.isSafeInteger(budgetMs) || budgetMs < 1 || budgetMs > MAX_SET_TIMEOUT_MS) {
    throw new Error('Presupuesto de ejecución de FORJA inválido.');
  }
  let deadline: NodeJS.Timeout | undefined;
  let deadlineAt: number | undefined;
  let guestOutputObtained = false;
  let permitted = false;
  let claimed = false;
  let output: string | undefined;
  let running: Promise<void> | undefined;
  const markOutputObtained = () => {
    if (guestOutputObtained || signal.aborted) return;
    if (deadlineAt !== undefined && performance.now() >= deadlineAt) return;
    guestOutputObtained = true;
    clearTimeout(deadline);
    deadline = undefined;
  };
  const available = async () => !signal.aborted && activationId === await options.list(binding);
  async function check() {
    if (!await available()) {
      controller.abort(new Error(denied));
      throw new Error(denied);
    }
    signal.throwIfAborted();
  }
  const send = (response: ServerResponse, status: number, value: unknown) => {
    response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Connection: 'close' });
    response.end(JSON.stringify(value));
  };
  const server = createServer({ maxHeaderSize: 4096, requestTimeout: 5000, headersTimeout: 5000 }, async (request, response) => {
    if (request.method !== 'POST' || request.headers.origin !== undefined || request.headers.host !== address ||
        request.headers.authorization !== 'Bearer ' + token || signal.aborted ||
        !['/inventory', '/crc32'].includes(request.url ?? '')) {
      send(response, 403, { error: denied });
      return;
    }
    try {
      const parts: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of request) {
        bytes += chunk.length;
        if (bytes > 52_000) { send(response, 413, {}); return; }
        parts.push(chunk);
      }
      const value: unknown = JSON.parse(Buffer.concat(parts).toString('utf8'));
      if (!value || typeof value !== 'object' || Array.isArray(value)) { send(response, 400, {}); return; }
      if (request.url === '/inventory') {
        if (Object.keys(value).length) { send(response, 400, {}); return; }
        send(response, 200, { active: await available() });
        return;
      }
      if (!('text' in value) || Object.keys(value).length !== 1 || value.text !== options.text || !permitted || !await available() || claimed) {
        send(response, 403, { error: denied });
        return;
      }
      claimed = true;
      const disconnected = new AbortController();
      const disconnect = () => disconnected.abort(new Error('El cliente MCP cerró la conexión.'));
      response.once('close', disconnect);
      const workSignal = AbortSignal.any([signal, disconnected.signal]);
      running = (async () => {
        workSignal.throwIfAborted();
        const result = await guestOutputScope.run(markOutputObtained, () =>
          options.invoke(session, options.text, workSignal, markOutputObtained));
        if (!/^[0-9A-F]{8}$/.test(result) || !await available()) throw new Error(denied);
        workSignal.throwIfAborted();
        output = result;
        send(response, 200, { output: result });
      })().finally(() => response.removeListener('close', disconnect));
      await running;
    } catch {
      if (!response.headersSent && !response.destroyed) send(response, 400, { error: denied });
    }
  });
  let address = '';
  server.maxConnections = 8 + MCP_RELAY_MAX_SESSIONS;
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  const socket = server.address();
  if (!socket || typeof socket === 'string') { server.close(); throw new Error(denied); }
  address = '127.0.0.1:' + socket.port;
  const env: McpRelayEnv = { ARCONTE_MCP_PORT: String(socket.port), ARCONTE_MCP_TOKEN: token };
  hostMcpRelay(server, { token, signal, open: ({ ended }) => createForgeMcpServer({ port: socket.port, token, signal: ended }) });
  let checking = false;
  const watch = setInterval(() => {
    if (!permitted || checking) return;
    checking = true;
    void check().catch(() => controller.abort(new Error(denied))).finally(() => { checking = false; });
  }, 250);
  watch.unref();
  const stop = () => {
    clearTimeout(deadline);
    clearInterval(watch);
    server.close();
    server.closeAllConnections();
  };
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) { stop(); signal.throwIfAborted(); }
  return {
    session, signal, check,
    // Delivered only to the native client and its stdio child. Never include these in a prompt or process arguments.
    env,
    permit() {
      signal.throwIfAborted();
      permitted = true;
      // Una sola vez: las revalidaciones posteriores al consentimiento no reinician el plazo.
      if (!deadline && !guestOutputObtained) {
        deadlineAt = performance.now() + budgetMs;
        deadline = setTimeout(() => controller.abort(new Error('Se agotó el tiempo de la operación de FORJA.')), budgetMs);
        deadline.unref();
      }
    },
    async result() {
      signal.throwIfAborted();
      if (output === undefined || !await available()) throw new Error('El cliente no confirmó una llamada MCP válida de FORJA.');
      signal.throwIfAborted();
      return output;
    },
    async close() {
      controller.abort();
      signal.removeEventListener('abort', stop);
      // A shutdown/restoration failure must reach Desktop even when the MCP consumer disconnected.
      await running;
    },
  };
}
