import { createServer, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import type {
  LienzoActor,
  LienzoExportTarget,
  LienzoOperation,
  LienzoTouchedTargets,
} from '../../contracts/src/lienzo.ts';
import { compileLienzoDocument } from '../../core/src/lienzo-codegen.ts';
import { LienzoError, type LienzoService } from '../../core/src/lienzo-service.ts';
// @ts-expect-error módulo JavaScript compartido con los puentes; no publica tipos.
import { createLienzoMcpServer } from '../../mcp-bridges/src/lienzo-mcp-server.mjs';
import { hostMcpRelay, MCP_RELAY_MAX_SESSIONS, type McpRelayEnv } from './mcp-relay-host.ts';

const MAX_BODY_BYTES = 128 * 1024;
const ALLOWED_AGENT_ACTORS: readonly LienzoActor[] = ['claude-code', 'codex', 'antigravity'];
const denied = 'El puente MCP de LIENZO rechazó la operación.';

export interface LienzoMcpBrokerOptions {
  projectId: string;
  /** Identidad autenticada del agente; nunca se acepta desde el payload del agente. */
  actor: Exclude<LienzoActor, 'user'>;
  service: Pick<LienzoService, 'getDocument' | 'applyOperations' | 'undo' | 'listDocuments'>;
  signal: AbortSignal;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function sanitizeError(error: unknown): { code: string; message: string } {
  if (error instanceof LienzoError) {
    return { code: error.code, message: error.message };
  }
  const msg = error instanceof Error && error.message
    ? error.message.replace(/[A-Za-z]:\\[^\s"']+/g, '[ruta]').slice(0, 400)
    : denied;
  return { code: 'operation-failed', message: msg };
}

/**
 * Broker HTTP loopback efímero por sesión para que un agente (Codex, Claude Code
 * o Antigravity) edite documentos de LIENZO en vivo mediante MCP.
 * - Fija `projectId` y `actor` en el host (un agente no puede suplantar otro actor ni otro proyecto).
 * - Un agente solo puede hacer `undo` de sus propias operaciones.
 */
export async function openLienzoMcpBroker(options: LienzoMcpBrokerOptions) {
  options.signal.throwIfAborted();
  if (typeof options.projectId !== 'string' || !options.projectId.trim() || options.projectId === 'global') {
    throw new Error('Proyecto fuera del alcance del puente MCP de LIENZO.');
  }
  if (!ALLOWED_AGENT_ACTORS.includes(options.actor)) {
    throw new Error('Actor de agente inválido para el puente MCP de LIENZO.');
  }

  const { projectId, actor, service } = options;
  const auth = randomBytes(32).toString('base64url');
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, options.signal]);
  let address = '';

  const send = (res: ServerResponse, status: number, body: unknown) => {
    if (res.headersSent || res.destroyed) return;
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Connection: 'close' });
    res.end(JSON.stringify(body));
  };

  const server = createServer({ maxHeaderSize: 4096, requestTimeout: 10_000, headersTimeout: 5000 }, async (req, res) => {
    if (
      req.method !== 'POST' ||
      req.headers.origin !== undefined ||
      req.headers.host !== address ||
      req.headers.authorization !== 'Bearer ' + auth ||
      signal.aborted
    ) {
      send(res, 403, { ok: false, errorCode: 'forbidden', errorMessage: denied });
      return;
    }

    const url = req.url ?? '';
    if (!['/list-documents', '/get-document', '/apply-ops', '/undo', '/compile-preview'].includes(url)) {
      send(res, 404, { ok: false, errorCode: 'not-found', errorMessage: denied });
      return;
    }

    let payload: Record<string, unknown>;
    try {
      const parts: Buffer[] = [];
      let total = 0;
      for await (const chunk of req) {
        total += (chunk as Buffer).length;
        if (total > MAX_BODY_BYTES) {
          send(res, 413, { ok: false, errorCode: 'payload-too-large', errorMessage: 'Solicitud supera 128 KiB.' });
          return;
        }
        parts.push(chunk as Buffer);
      }
      const parsed: unknown = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}');
      if (!isPlainObject(parsed)) {
        send(res, 400, { ok: false, errorCode: 'invalid-input', errorMessage: 'Payload JSON debe ser un objeto plano.' });
        return;
      }
      payload = parsed;
    } catch {
      send(res, 400, { ok: false, errorCode: 'invalid-input', errorMessage: 'JSON inválido.' });
      return;
    }

    try {
      if (url === '/list-documents') {
        const documents = await service.listDocuments(projectId);
        send(res, 200, { ok: true, documents });
        return;
      }

      const documentId = typeof payload.documentId === 'string' ? payload.documentId.trim() : '';
      if (!documentId || documentId.length > 128) {
        send(res, 400, { ok: false, errorCode: 'invalid-input', errorMessage: 'documentId es obligatorio.' });
        return;
      }

      if (url === '/get-document') {
        const document = await service.getDocument(projectId, documentId);
        send(res, 200, { ok: true, document });
        return;
      }

      if (url === '/apply-ops') {
        const operations = Array.isArray(payload.operations) ? (payload.operations as LienzoOperation[]) : null;
        if (!operations || operations.length === 0) {
          send(res, 400, { ok: false, errorCode: 'invalid-input', errorMessage: 'operations debe ser un arreglo no vacío.' });
          return;
        }
        const baseRevision = typeof payload.baseRevision === 'number' ? payload.baseRevision : undefined;
        const touched = isPlainObject(payload.touched) ? (payload.touched as LienzoTouchedTargets) : undefined;
        // Actor siempre proviene de la sesión autenticada del broker, nunca del payload.
        const document = await service.applyOperations({
          projectId,
          documentId,
          actor,
          operations,
          ...(baseRevision !== undefined ? { baseRevision } : {}),
          ...(touched ? { touched } : {}),
        });
        send(res, 200, { ok: true, document });
        return;
      }

      if (url === '/undo') {
        const document = await service.undo(projectId, documentId, actor);
        send(res, 200, { ok: true, document });
        return;
      }

      if (url === '/compile-preview') {
        const target: LienzoExportTarget = payload.target === 'react-tailwind' ? 'react-tailwind' : 'html-css';
        const frameId = typeof payload.frameId === 'string' && payload.frameId.trim() ? payload.frameId.trim() : null;
        const doc = await service.getDocument(projectId, documentId);
        const compiled = compileLienzoDocument(doc, { target, frameId });
        send(res, 200, {
          ok: true,
          compiled: {
            documentId: compiled.documentId,
            revision: compiled.revision,
            target: compiled.target,
            bundleSha256: compiled.bundleSha256,
            previewSha256: compiled.previewSha256,
            filePaths: compiled.files.map(f => f.path),
            warnings: compiled.warnings,
          },
        });
        return;
      }
    } catch (error) {
      const safe = sanitizeError(error);
      const status = safe.code === 'conflict' ? 409 : safe.code === 'locked' ? 423 : safe.code === 'not-found' ? 404 : 400;
      send(res, status, { ok: false, errorCode: safe.code, errorMessage: safe.message });
    }
  });

  server.maxConnections = 8 + MCP_RELAY_MAX_SESSIONS;
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  const sock = server.address();
  if (!sock || typeof sock === 'string') {
    server.close();
    throw new Error(denied);
  }
  address = `127.0.0.1:${sock.port}`;
  const env: McpRelayEnv = { ARCONTE_MCP_PORT: String(sock.port), ARCONTE_MCP_TOKEN: auth };
  // Las ediciones ya recibidas terminan aunque el cliente cierre su entrada.
  hostMcpRelay(server, { token: auth, signal, open: ({ closed }) => createLienzoMcpServer({ port: sock.port, token: auth, signal: closed }) });

  const stop = () => {
    server.close();
    server.closeAllConnections();
  };
  signal.addEventListener('abort', stop, { once: true });

  return {
    actor,
    projectId,
    env,
    async close() {
      controller.abort();
      signal.removeEventListener('abort', stop);
    },
  };
}
