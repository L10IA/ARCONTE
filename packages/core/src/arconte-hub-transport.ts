import { randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import {
  ArconteHubError,
  arconteHubCapabilities,
  arconteHubLimits,
  arconteHubProtocolVersion,
  type ArconteHubApi,
  type ArconteHubErrorCode,
  type ArconteHubFileMode,
  type ArconteHubTextKind,
} from '../../contracts/src/arconte-hub.ts';
import { assertNoSymlinkSegments, ensurePlainDirectory, writeBytesAtomic } from './security-primitives.ts';

/**
 * E8-4 — Transporte local entre Arconte Hub (la barra nativa ArconteBar) y ARCONTE Desktop.
 *
 * - HTTP solo en 127.0.0.1, puerto efímero y llave aleatoria por arranque del conector.
 * - El archivo de encuentro (`endpoint-v1.json`) vive en el perfil local del usuario y solo existe
 *   mientras el conector está activado; revocar lo cierra y lo borra.
 * - Sin sondeo: el Hub lo lee cuando el usuario pide «Enviar a ARCONTE…». Si falta o no responde,
 *   el Hub muestra desconexión.
 * - Toda operación pasa por `ArconteHubService`: autoridad `imported-untrusted`, sin agentes,
 *   idempotencia por `requestId`, límites y validación de proyecto.
 */

export const ARCONTE_HUB_ENDPOINT_FORMAT = 'arconte-hub-endpoint' as const;
export const ARCONTE_HUB_ENDPOINT_FILE = 'endpoint-v1.json' as const;
const MAX_BODY_BYTES = arconteHubLimits.maxTextBytes + 16 * 1024;
const TOKEN_BYTES = 32;

export interface ArconteHubEndpointRecord {
  format: typeof ARCONTE_HUB_ENDPOINT_FORMAT;
  version: 1;
  protocolVersion: typeof arconteHubProtocolVersion;
  host: '127.0.0.1';
  port: number;
  token: string;
  pid: number;
  startedAt: string;
}

export type ArconteHubTransportService = Pick<
  ArconteHubApi,
  'getSnapshot' | 'setConnectorEnabled' | 'receiveTextTransfer' | 'receiveFileTransfer' | 'cancelTransfer' | 'queryFromHub'
>;

export interface ArconteHubTransportOptions {
  service: ArconteHubTransportService;
  /** Ruta absoluta de `endpoint-v1.json`. */
  endpointPath: string;
  /** Avisa a Desktop de que entró un elemento nuevo (no inicia nada más). */
  onReceived?: () => void;
  /**
   * Carpetas desde las que el Hub puede entregar archivos (su propia carpeta de datos).
   * Sin raíces, `/v1/file` se rechaza: el panel de Desktop solo acepta archivos elegidos en el diálogo.
   */
  fileSourceRoots?: readonly string[];
  now?: () => Date;
}

function isInsideRoot(candidate: string, root: string): boolean {
  const rel = relative(resolve(root), resolve(candidate));
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

class TransportError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const STATUS_BY_CODE: Record<ArconteHubErrorCode, number> = {
  'connector-disabled': 409,
  'invalid-input': 400,
  'project-not-found': 404,
  'payload-too-large': 413,
  'unsupported-extension': 415,
  'unsafe-source': 403,
  'not-found': 404,
  'integrity-mismatch': 422,
  'incompatible-store': 500,
};

function safeMessage(error: unknown): { status: number; code: string; message: string } {
  if (error instanceof TransportError) return { status: error.status, code: error.code, message: error.message };
  if (error instanceof ArconteHubError) {
    // Las rutas del perfil no salen por el transporte.
    const message = error.message.replace(/[A-Za-z]:\\[^\s"']+/g, '[ruta]').slice(0, 500);
    return { status: STATUS_BY_CODE[error.code] ?? 400, code: error.code, message };
  }
  return { status: 500, code: 'internal', message: 'ARCONTE no pudo completar la operación del Hub.' };
}

function tokensMatch(expected: string, header: string | undefined): boolean {
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  const given = Buffer.from(header.slice(7), 'utf8');
  const wanted = Buffer.from(expected, 'utf8');
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

// A local client may still be writing when we reject a body. Closing the TCP
// stream with unread bytes can mask the 413 behind a connection reset. Discard
// a bounded remainder only, without parsing it or retaining any of its bytes.
async function discardTail(request: IncomingMessage): Promise<void> {
  if (request.readableEnded || request.destroyed) return;
  await new Promise<void>(done => {
    let left = MAX_BODY_BYTES + 64 * 1024;
    const consume = (part: Buffer) => {
      left -= part.length;
      if (left <= 0) finish();
    };
    const finish = () => {
      clearTimeout(timer);
      request.off('data',consume).off('end',finish).off('close',finish).off('error',finish);
      request.pause();
      done();
    };
    const timer = setTimeout(finish, 500);
    request.once('end',finish).once('close',finish).once('error',finish);
    request.on('data',consume);
    request.resume();
  });
}

async function readJsonBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const type = String(request.headers['content-type'] ?? '');
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(type.trim())) {
    throw new TransportError(415, 'invalid-input', 'El cuerpo debe ser application/json.');
  }
  const declared = Number(request.headers['content-length'] ?? 0);
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    if (declared <= MAX_BODY_BYTES + 64 * 1024) await discardTail(request);
    throw new TransportError(413, 'payload-too-large', 'La solicitud supera el límite del Hub.');
  }
  const parts: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request.iterator({destroyOnReturn:false})) {
    bytes += (chunk as Buffer).length;
    if (bytes > MAX_BODY_BYTES) break;
    parts.push(chunk as Buffer);
  }
  if (bytes > MAX_BODY_BYTES) {
    await discardTail(request);
    throw new TransportError(413, 'payload-too-large', 'La solicitud supera el límite del Hub.');
  }
  let value: unknown;
  try {
    value = JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch {
    throw new TransportError(400, 'invalid-input', 'JSON inválido.');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TransportError(400, 'invalid-input', 'Se esperaba un objeto JSON.');
  }
  return value as Record<string, unknown>;
}

function pickString(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  return typeof value === 'string' ? value : undefined;
}

/** Lee un archivo de encuentro y lo valida (lo usan las pruebas y diagnósticos, igual que el Hub). */
export function readArconteHubEndpoint(endpointPath: string): ArconteHubEndpointRecord | null {
  if (!existsSync(endpointPath)) return null;
  const parsed = JSON.parse(readFileSync(endpointPath, 'utf8')) as Partial<ArconteHubEndpointRecord>;
  if (
    parsed?.format !== ARCONTE_HUB_ENDPOINT_FORMAT ||
    parsed.version !== 1 ||
    parsed.host !== '127.0.0.1' ||
    typeof parsed.port !== 'number' ||
    typeof parsed.token !== 'string'
  ) {
    return null;
  }
  return parsed as ArconteHubEndpointRecord;
}

export class ArconteHubTransport {
  private server: Server | null = null;
  private token = '';
  private address = '';
  private starting: Promise<void> | null = null;
  private shuttingDown = false;
  private readonly options: ArconteHubTransportOptions;

  constructor(options: ArconteHubTransportOptions) {
    this.options = options;
    if (!options.endpointPath || typeof options.endpointPath !== 'string') {
      throw new Error('ArconteHubTransport requiere endpointPath.');
    }
  }

  get listening(): boolean {
    return Boolean(this.server?.listening);
  }

  get port(): number | null {
    const socket = this.server?.address();
    return socket && typeof socket === 'object' ? socket.port : null;
  }

  /** Abre o cierra el transporte según el estado del conector. Idempotente. */
  async sync(enabled: boolean): Promise<void> {
    if (!enabled) return this.stop();
    try {
      await this.start();
    } catch (error) {
      // El panel no debe mostrar un puente habilitado si no se pudo publicar.
      await this.options.service.setConnectorEnabled(false);
      throw error;
    }
  }

  async start(): Promise<void> {
    if (this.shuttingDown || this.server?.listening) return;
    if (this.starting) return this.starting;
    this.starting = this.open().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private async open(): Promise<void> {
    const token = randomBytes(TOKEN_BYTES).toString('base64url');
    const server = createServer({ maxHeaderSize: 4096, requestTimeout: 15_000, headersTimeout: 5000 }, (req, res) => {
      void this.handle(req, res);
    });
    server.maxConnections = 8;
    const listening = once(server, 'listening');
    server.listen({ host: '127.0.0.1', port: 0, exclusive: true });
    await listening;
    if (this.shuttingDown) {
      server.close();
      return;
    }
    const socket = server.address();
    if (!socket || typeof socket === 'string') {
      server.close();
      throw new Error('No se pudo abrir el transporte del Hub.');
    }
    this.server = server;
    this.token = token;
    this.address = `127.0.0.1:${socket.port}`;
    try {
      this.writeEndpoint(socket.port, token);
    } catch (error) {
      // stop() espera el arranque en curso. Aquí somos ese mismo arranque.
      await this.closeServer();
      throw error;
    }
  }

  private writeEndpoint(port: number, token: string): void {
    const dir = dirname(this.options.endpointPath);
    ensurePlainDirectory(dir);
    assertNoSymlinkSegments(dir);
    const record: ArconteHubEndpointRecord = {
      format: ARCONTE_HUB_ENDPOINT_FORMAT,
      version: 1,
      protocolVersion: arconteHubProtocolVersion,
      host: '127.0.0.1',
      port,
      token,
      pid: process.pid,
      startedAt: (this.options.now ? this.options.now() : new Date()).toISOString(),
    };
    writeBytesAtomic(this.options.endpointPath, JSON.stringify(record, null, 2) + '\n');
  }

  private removeEndpoint(): void {
    try {
      const current = readArconteHubEndpoint(this.options.endpointPath);
      // Solo borra el archivo propio: otra instancia de prueba pudo haberlo reescrito.
      if (current && current.token === this.token) unlinkSync(this.options.endpointPath);
    } catch {
      /* Sin archivo o ilegible: el Hub verá desconexión igualmente. */
    }
  }

  async stop(): Promise<void> {
    if (this.starting) await this.starting.catch(() => undefined);
    await this.closeServer();
  }

  private async closeServer(): Promise<void> {
    const server = this.server;
    if (!server) return;
    this.removeEndpoint();
    this.server = null;
    this.token = '';
    this.address = '';
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  }

  /** Cierre síncrono para `will-quit`: borra el archivo y deja de escuchar. */
  stopSync(): void {
    this.shuttingDown = true;
    if (this.server) this.removeEndpoint();
    this.token = '';
    this.address = '';
    this.server?.close();
    this.server?.closeAllConnections();
    this.server = null;
  }

  private send(response: ServerResponse, status: number, value: unknown): void {
    if (response.headersSent || response.destroyed) return;
    response.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      Connection: 'close',
    });
    response.end(JSON.stringify(value));
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    try {
      // Navegadores y páginas web quedan fuera: sin Origin, Host exacto y llave del turno.
      if (
        request.headers.origin !== undefined ||
        request.headers.host !== this.address ||
        !tokensMatch(this.token, request.headers.authorization)
      ) {
        throw new TransportError(403, 'forbidden', 'Acceso denegado al Hub de ARCONTE.');
      }
      const route = `${request.method ?? ''} ${request.url ?? ''}`;
      const service = this.options.service;
      switch (route) {
        case 'GET /v1/hello': {
          const snapshot = await service.getSnapshot();
          this.send(response, 200, {
            ok: true,
            protocolVersion: arconteHubProtocolVersion,
            capabilities: [...arconteHubCapabilities],
            limits: { maxTextBytes: arconteHubLimits.maxTextBytes, maxFileBytes: arconteHubLimits.maxFileBytes },
            enabled: snapshot.enabled,
            projects: snapshot.enabled ? snapshot.knownProjects.map(p => ({ id: p.id, name: p.name })) : [],
          });
          return;
        }
        case 'POST /v1/text': {
          const body = await readJsonBody(request);
          const result = await service.receiveTextTransfer({
            requestId: pickString(body, 'requestId') ?? '',
            projectId: pickString(body, 'projectId') ?? '',
            kind: (pickString(body, 'kind') ?? 'text') as ArconteHubTextKind,
            title: pickString(body, 'title'),
            content: pickString(body, 'content') ?? '',
          });
          if (!result.deduplicated) this.options.onReceived?.();
          this.send(response, 200, {
            ok: true,
            deduplicated: result.deduplicated,
            item: { id: result.item.id, requestId: result.item.requestId, projectId: result.item.projectId, projectName: result.item.projectName, sha256: result.item.sha256, createdAt: result.item.createdAt },
          });
          return;
        }
        case 'POST /v1/file': {
          const body = await readJsonBody(request);
          const sourcePath = pickString(body, 'sourcePath') ?? '';
          const roots = this.options.fileSourceRoots ?? [];
          if (!sourcePath || !roots.some(root => isInsideRoot(sourcePath, root))) {
            throw new TransportError(403, 'unsafe-source', 'El Hub solo puede entregar archivos de su propia carpeta de datos.');
          }
          const result = await service.receiveFileTransfer({
            requestId: pickString(body, 'requestId') ?? '',
            projectId: pickString(body, 'projectId') ?? '',
            sourcePath,
            mode: (pickString(body, 'mode') ?? 'copy') as ArconteHubFileMode,
            note: pickString(body, 'note'),
          });
          if (!result.deduplicated) this.options.onReceived?.();
          this.send(response, 200, {
            ok: true,
            deduplicated: result.deduplicated,
            item: { id: result.item.id, requestId: result.item.requestId, projectId: result.item.projectId, projectName: result.item.projectName, sha256: result.item.sha256, createdAt: result.item.createdAt },
          });
          return;
        }
        case 'POST /v1/cancel': {
          const body = await readJsonBody(request);
          const result = await service.cancelTransfer(pickString(body, 'requestId') ?? '');
          this.send(response, 200, { ok: true, requestId: result.requestId, cancelled: result.cancelled });
          return;
        }
        case 'POST /v1/query': {
          const body = await readJsonBody(request);
          const limit = typeof body.limit === 'number' ? body.limit : undefined;
          const result = await service.queryFromHub({
            projectId: pickString(body, 'projectId'),
            query: pickString(body, 'query'),
            limit,
          });
          this.send(response, 200, {
            ok: true,
            queriedAt: result.queriedAt,
            hasIncompleteWork: result.hasIncompleteWork,
            projects: result.projects.map(p => ({ id: p.id, name: p.name })),
            tasks: result.tasks,
            workflows: result.workflows,
            items: result.items.map(item => ({
              id: item.id,
              entryType: item.entryType,
              projectId: item.projectId,
              title: item.entryType === 'text-draft' ? item.title : item.fileName,
              createdAt: item.createdAt,
            })),
          });
          return;
        }
        default:
          throw new TransportError(404, 'not-found', 'Operación desconocida del Hub.');
      }
    } catch (error) {
      const failure = safeMessage(error);
      this.send(response, failure.status, { ok: false, code: failure.code, errorMessage: failure.message });
    }
  }
}
