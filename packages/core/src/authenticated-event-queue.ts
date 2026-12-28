import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  PowerE9Error,
  eventQueueScopes,
  eventQueueStatuses,
  type AuthenticatedQueueEvent,
  type EnqueueEventInput,
  type EventQueuePage,
  type EventQueueScope,
  type EventQueueStatus,
  type EventQueueSummary,
} from '../../contracts/src/power-e9.ts';
import {
  assertPlainDirectory,
  assertPlainFile,
  writeProjectState,
} from '../../storage/src/acp-workspace-store.ts';
import { isLocalAbsolutePath } from './security-primitives.ts';

const QUEUE_FORMAT = 'arconte-authenticated-event-queue';
const QUEUE_VERSION = 1;
const DEFAULT_MAX_EVENTS = 500;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const DEFAULT_MAX_BODY_BYTES = 16384;
const DEFAULT_MAX_SEEN_NONCES = 1000;
const DEFAULT_REPLAY_WINDOW_MS = 5 * 60 * 1000;
const DEFAULT_NONCE_RETENTION_MS = 10 * 60_000;
const MIN_TOKEN_LENGTH = 32;
const MAX_LINKS = 20;
const MAX_LINK_LENGTH = 2048;
const NONCE_PATTERN = /^[a-zA-Z0-9._-]{8,128}$/;
const EVENT_KINDS = ['summary', 'blocked', 'milestone', 'error', 'alert'] as const;
const ALLOWED_LINK_PROTOCOLS = new Set(['https:', 'arconte:']);

interface SeenNonce {
  nonce: string;
  at: string;
}

interface StoredQueue {
  format: typeof QUEUE_FORMAT;
  version: typeof QUEUE_VERSION;
  nextCursor: number;
  updatedAt: string;
  events: AuthenticatedQueueEvent[];
  seenNonces: SeenNonce[];
}

type RouteMatch = {
  path: string;
  scope: EventQueueScope;
  params?: { id: string };
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isEventKind(value: unknown): value is (typeof EVENT_KINDS)[number] {
  return typeof value === 'string' && (EVENT_KINDS as readonly string[]).includes(value);
}

function isEventQueueStatus(value: unknown): value is EventQueueStatus {
  return typeof value === 'string' && (eventQueueStatuses as readonly string[]).includes(value);
}

function isEventQueueScope(value: unknown): value is EventQueueScope {
  return typeof value === 'string' && (eventQueueScopes as readonly string[]).includes(value);
}

function isAuthenticatedQueueEvent(value: unknown): value is AuthenticatedQueueEvent {
  if (!isObject(value)) return false;
  return (
    typeof value.id === 'string' &&
    typeof value.cursor === 'number' &&
    Number.isInteger(value.cursor) &&
    typeof value.projectId === 'string' &&
    isEventKind(value.kind) &&
    typeof value.title === 'string' &&
    typeof value.message === 'string' &&
    typeof value.blocked === 'boolean' &&
    (value.blockingReason === null || typeof value.blockingReason === 'string') &&
    Array.isArray(value.links) &&
    value.links.every((link): link is string => typeof link === 'string') &&
    typeof value.provenance === 'string' &&
    typeof value.payloadSha256 === 'string' &&
    value.payloadSha256.length === 64 &&
    isEventQueueStatus(value.status) &&
    typeof value.createdAt === 'string' &&
    typeof value.accessibleAt === 'string' &&
    (value.consultedAt === null || typeof value.consultedAt === 'string') &&
    (value.notifiedAt === null || typeof value.notifiedAt === 'string') &&
    // Ausente en colas guardadas antes de existir el campo; `load()` lo normaliza a `null`.
    (value.resolvedAt === undefined || value.resolvedAt === null || typeof value.resolvedAt === 'string')
  );
}

function isSeenNonce(value: unknown): value is SeenNonce {
  return isObject(value) && typeof value.nonce === 'string' && typeof value.at === 'string';
}

function isStoredQueue(value: unknown): value is StoredQueue {
  if (!isObject(value)) return false;
  if (value.format !== QUEUE_FORMAT || value.version !== QUEUE_VERSION) return false;
  if (typeof value.nextCursor !== 'number' || !Number.isInteger(value.nextCursor) || value.nextCursor < 1) return false;
  if (typeof value.updatedAt !== 'string') return false;
  if (!Array.isArray(value.events) || !value.events.every(isAuthenticatedQueueEvent)) return false;
  if (!Array.isArray(value.seenNonces) || !value.seenNonces.every(isSeenNonce)) return false;
  return true;
}

function canonicalPayload(input: {
  projectId: string;
  kind: string;
  title: string;
  message: string;
  blocked: boolean;
  blockingReason: string | null;
  links: string[];
  provenance: string;
}): string {
  return JSON.stringify({
    projectId: input.projectId,
    kind: input.kind,
    title: input.title,
    message: input.message,
    blocked: input.blocked,
    blockingReason: input.blockingReason,
    links: input.links,
    provenance: input.provenance,
  });
}

function hashPayload(input: Parameters<typeof canonicalPayload>[0]): string {
  return createHash('sha256').update(canonicalPayload(input), 'utf8').digest('hex');
}

function requireText(value: unknown, max: number, field: string): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    throw new PowerE9Error('invalid-input', `El campo ${field} debe tener entre 1 y ${max} caracteres.`);
  }
  return value.trim();
}

function normalizeLinks(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_LINKS) {
    throw new PowerE9Error('invalid-input', `links debe ser una lista de hasta ${MAX_LINKS} enlaces.`);
  }
  return value.map((link) => {
    if (typeof link !== 'string' || !link.trim() || link.length > MAX_LINK_LENGTH) {
      throw new PowerE9Error('invalid-input', 'Enlace inválido.');
    }
    let parsed: URL;
    try {
      parsed = new URL(link.trim());
    } catch {
      throw new PowerE9Error('invalid-input', `Enlace no analizable: ${link.slice(0, 80)}.`);
    }
    if (!ALLOWED_LINK_PROTOCOLS.has(parsed.protocol) || parsed.username || parsed.password) {
      throw new PowerE9Error('invalid-input', `Enlace no permitido (solo https: o arconte:, sin credenciales).`);
    }
    return parsed.toString();
  });
}

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

// ---------------------------------------------------------------------------
// Cola persistente
// ---------------------------------------------------------------------------

export interface AuthenticatedEventQueueOptions {
  now?: () => Date;
  maxEvents?: number;
  maxSeenNonces?: number;
  nonceRetentionMs?: number;
}

/**
 * Cola persistente de eventos de ARCONTE (E9-6). Cada evento recorre estados reales:
 * `accessible` (persistido y legible por el endpoint), `consulted` (un cliente autenticado lo
 * reconoció) y `notified` (un conector confirmó la entrega). No existe estado simulado.
 */
export class AuthenticatedEventQueue {
  readonly dataRoot: string;
  readonly queueDir: string;
  readonly statePath: string;
  private readonly now: () => Date;
  private readonly maxEvents: number;
  private readonly maxSeenNonces: number;
  private readonly nonceRetentionMs: number;

  constructor(dataRoot: string, options: AuthenticatedEventQueueOptions = {}) {
    if (!isLocalAbsolutePath(dataRoot)) {
      throw new PowerE9Error('invalid-input', 'AuthenticatedEventQueue requiere una ruta dataRoot local y absoluta.');
    }
    this.dataRoot = resolve(dataRoot);
    this.queueDir = join(this.dataRoot, 'governance');
    this.statePath = join(this.queueDir, 'event-queue-v1.json');
    this.now = options.now ?? (() => new Date());
    this.maxEvents = options.maxEvents ?? DEFAULT_MAX_EVENTS;
    this.maxSeenNonces = options.maxSeenNonces ?? DEFAULT_MAX_SEEN_NONCES;
    this.nonceRetentionMs = options.nonceRetentionMs ?? DEFAULT_NONCE_RETENTION_MS;
    if (!Number.isInteger(this.maxEvents) || this.maxEvents < 1) {
      throw new PowerE9Error('invalid-input', 'maxEvents debe ser un entero positivo.');
    }
    if (!Number.isInteger(this.nonceRetentionMs) || this.nonceRetentionMs < 1000) {
      throw new PowerE9Error('invalid-input', 'nonceRetentionMs debe ser un entero ≥ 1000.');
    }
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private load(): StoredQueue {
    assertPlainDirectory(this.dataRoot);
    const empty: StoredQueue = {
      format: QUEUE_FORMAT,
      version: QUEUE_VERSION,
      nextCursor: 1,
      updatedAt: this.nowIso(),
      events: [],
      seenNonces: [],
    };
    if (!existsSync(this.queueDir) || !existsSync(this.statePath)) return empty;
    assertPlainDirectory(this.queueDir);
    assertPlainFile(this.statePath);
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.statePath, 'utf8'));
    } catch (error) {
      throw new PowerE9Error(
        'incompatible-store',
        `Cola de eventos ilegible: ${error instanceof Error ? error.message : 'JSON inválido'}.`,
      );
    }
    if (!isStoredQueue(parsed)) {
      throw new PowerE9Error('incompatible-store', 'Formato de la cola de eventos incompatible.');
    }
    for (const event of parsed.events) {
      if (event.resolvedAt === undefined) event.resolvedAt = null;
    }
    return parsed;
  }

  private pruneSeenNonces(queue: StoredQueue): void {
    const cutoffMs = this.now().getTime() - this.nonceRetentionMs;
    queue.seenNonces = queue.seenNonces.filter((entry) => {
      const parsedMs = Date.parse(entry.at);
      return Number.isFinite(parsedMs) && parsedMs >= cutoffMs;
    });
    if (queue.seenNonces.length > this.maxSeenNonces) {
      queue.seenNonces = queue.seenNonces.slice(-this.maxSeenNonces);
    }
  }

  private save(queue: StoredQueue): void {
    assertPlainDirectory(this.dataRoot);
    mkdirSync(this.queueDir, { recursive: true });
    assertPlainDirectory(this.queueDir);
    if (queue.events.length > this.maxEvents) queue.events = queue.events.slice(-this.maxEvents);
    this.pruneSeenNonces(queue);
    queue.updatedAt = this.nowIso();
    writeProjectState(this.statePath, queue);
  }

  enqueue(input: EnqueueEventInput): AuthenticatedQueueEvent {
    if (!isObject(input)) throw new PowerE9Error('invalid-input', 'Evento inválido.');
    if (!isEventKind(input.kind)) throw new PowerE9Error('invalid-input', `Tipo de evento inválido: ${String(input.kind)}.`);
    const projectId = requireText(input.projectId, 200, 'projectId');
    const title = requireText(input.title, 200, 'title');
    const message = requireText(input.message, 4000, 'message');
    const provenance = requireText(input.provenance, 500, 'provenance');
    const blocked = input.blocked === true || input.kind === 'blocked';
    const blockingReason = blocked
      ? requireText(input.blockingReason ?? title, 1000, 'blockingReason')
      : null;
    const links = normalizeLinks(input.links);

    const queue = this.load();
    const at = this.nowIso();
    const event: AuthenticatedQueueEvent = {
      id: `evt-${randomUUID()}`,
      cursor: queue.nextCursor,
      projectId,
      kind: input.kind,
      title,
      message,
      blocked,
      blockingReason,
      links,
      provenance,
      payloadSha256: hashPayload({ projectId, kind: input.kind, title, message, blocked, blockingReason, links, provenance }),
      // Se escribe de forma atómica; al terminar save() el evento ya es legible por el endpoint.
      status: 'accessible',
      createdAt: at,
      accessibleAt: at,
      consultedAt: null,
      notifiedAt: null,
      resolvedAt: null,
    };
    queue.events.push(event);
    queue.nextCursor += 1;
    this.save(queue);
    return { ...event, links: [...event.links] };
  }

  getEvent(id: string): AuthenticatedQueueEvent | null {
    const found = this.load().events.find((event) => event.id === id);
    return found ? { ...found, links: [...found.links] } : null;
  }

  /** Novedades desde un cursor (exclusivo). `since = 0` devuelve desde el principio. */
  listSince(since = 0, limit = DEFAULT_LIMIT): EventQueuePage {
    if (!Number.isInteger(since) || since < 0) throw new PowerE9Error('invalid-input', 'since debe ser un entero ≥ 0.');
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
      throw new PowerE9Error('invalid-input', `limit debe ser un entero entre 1 y ${MAX_LIMIT}.`);
    }
    const queue = this.load();
    const after = queue.events.filter((event) => event.cursor > since);
    const page = after.slice(0, limit);
    const hasMore = after.length > page.length;
    return {
      events: page.map((event) => ({ ...event, links: [...event.links] })),
      latestCursor: queue.nextCursor - 1,
      nextCursor: hasMore ? page[page.length - 1]!.cursor : null,
      hasMore,
    };
  }

  /**
   * Tareas bloqueadas hoy (§15): eventos de bloqueo sin resolver. Con `includeResolved` devuelve
   * también los ya resueltos, como historial.
   */
  listBlocked(options: { includeResolved?: boolean } = {}): AuthenticatedQueueEvent[] {
    const includeResolved = options.includeResolved === true;
    return this.load()
      .events.filter((event) => event.blocked && (includeResolved || event.resolvedAt === null))
      .map((event) => ({ ...event, links: [...event.links] }));
  }

  /**
   * Marca resuelto un bloqueo: deja de aparecer en `listBlocked()` y en `/v1/blocked`. Lo llama
   * ARCONTE cuando la tarea deja de estar bloqueada; no está expuesto en el endpoint. Repetirlo no
   * cambia la fecha de resolución.
   */
  resolveBlocked(id: string): AuthenticatedQueueEvent {
    const queue = this.load();
    const event = queue.events.find((candidate) => candidate.id === id);
    if (!event) throw new PowerE9Error('not-found', `Evento no encontrado: ${id}.`);
    if (!event.blocked) {
      throw new PowerE9Error('invalid-transition', 'El evento no es un bloqueo; no hay nada que resolver.');
    }
    if (event.resolvedAt === null) {
      event.resolvedAt = this.nowIso();
      this.save(queue);
    }
    return { ...event, links: [...event.links] };
  }

  getSummary(): EventQueueSummary {
    const queue = this.load();
    const countsByStatus = Object.fromEntries(eventQueueStatuses.map((status) => [status, 0])) as Record<
      EventQueueStatus,
      number
    >;
    for (const event of queue.events) countsByStatus[event.status] += 1;
    const blocked = queue.events.filter((event) => event.blocked);
    const unresolved = blocked.filter((event) => event.resolvedAt === null).length;
    return {
      totalEvents: queue.events.length,
      latestCursor: queue.nextCursor - 1,
      blockedCount: unresolved,
      resolvedBlockedCount: blocked.length - unresolved,
      countsByStatus,
      updatedAt: queue.updatedAt,
    };
  }

  /**
   * Marca un evento como consultado. Si se pasa `nonce`, se aplica anti-replay persistente:
   * un nonce ya visto lanza `invalid-transition`.
   */
  markConsulted(id: string, nonce?: string): AuthenticatedQueueEvent {
    const queue = this.load();
    this.pruneSeenNonces(queue);
    if (nonce !== undefined) {
      if (!NONCE_PATTERN.test(nonce)) throw new PowerE9Error('invalid-input', 'Nonce inválido.');
      if (queue.seenNonces.some((seen) => seen.nonce === nonce)) {
        throw new PowerE9Error('invalid-transition', 'Solicitud repetida (nonce ya usado).');
      }
    }
    const event = queue.events.find((candidate) => candidate.id === id);
    if (!event) throw new PowerE9Error('not-found', `Evento no encontrado: ${id}.`);
    if (nonce !== undefined) queue.seenNonces.push({ nonce, at: this.nowIso() });
    if (event.status === 'accessible' || event.status === 'generated') {
      event.status = 'consulted';
      event.consultedAt = this.nowIso();
    }
    this.save(queue);
    return { ...event, links: [...event.links] };
  }

  /** Lo llama el conector de entrega (E9-7) solo cuando tiene confirmación real. */
  markNotified(id: string): AuthenticatedQueueEvent {
    const queue = this.load();
    const event = queue.events.find((candidate) => candidate.id === id);
    if (!event) throw new PowerE9Error('not-found', `Evento no encontrado: ${id}.`);
    if (event.status !== 'notified') {
      event.status = 'notified';
      event.notifiedAt = this.nowIso();
      this.save(queue);
    }
    return { ...event, links: [...event.links] };
  }

  startEndpoint(options: EventQueueEndpointOptions): Promise<AuthenticatedEventQueueEndpoint> {
    return AuthenticatedEventQueueEndpoint.start(this, options);
  }

  static generateToken(): string {
    return randomBytes(32).toString('base64url');
  }
}

// ---------------------------------------------------------------------------
// Endpoint HTTP autenticado (solo 127.0.0.1)
// ---------------------------------------------------------------------------

export interface EventQueueTokenGrant {
  token: string;
  scopes: EventQueueScope[];
  label?: string;
}

export interface EventQueueEndpointOptions {
  tokens: EventQueueTokenGrant[];
  port?: number;
  maxBodyBytes?: number;
  replayWindowMs?: number;
  now?: () => Date;
}

interface ResolvedGrant {
  digest: Buffer;
  scopes: Set<EventQueueScope>;
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function matchRoute(method: string, pathname: string): RouteMatch | 'method-not-allowed' | null {
  const routes: Array<{ method: string; pattern: RegExp; scope: EventQueueScope }> = [
    { method: 'GET', pattern: /^\/v1\/summary$/, scope: 'read:summary' },
    { method: 'GET', pattern: /^\/v1\/blocked$/, scope: 'read:blocked' },
    { method: 'GET', pattern: /^\/v1\/events$/, scope: 'read:feed' },
    { method: 'POST', pattern: /^\/v1\/events\/(evt-[0-9a-f-]{36})\/consulted$/, scope: 'ack:consulted' },
  ];
  let pathMatched = false;
  for (const route of routes) {
    const match = route.pattern.exec(pathname);
    if (!match) continue;
    pathMatched = true;
    if (route.method !== method) continue;
    return { path: pathname, scope: route.scope, params: match[1] ? { id: match[1] } : undefined };
  }
  return pathMatched ? 'method-not-allowed' : null;
}

export class AuthenticatedEventQueueEndpoint {
  readonly host = '127.0.0.1';
  readonly port: number;
  readonly url: string;
  private readonly server: Server;
  private closed = false;

  private constructor(server: Server, port: number) {
    this.server = server;
    this.port = port;
    this.url = `http://127.0.0.1:${port}`;
  }

  static async start(queue: AuthenticatedEventQueue, options: EventQueueEndpointOptions): Promise<AuthenticatedEventQueueEndpoint> {
    if (!options || !Array.isArray(options.tokens) || options.tokens.length === 0) {
      throw new PowerE9Error('invalid-input', 'El endpoint requiere al menos un token con alcances.');
    }
    const grants: ResolvedGrant[] = options.tokens.map((grant) => {
      if (typeof grant.token !== 'string' || grant.token.length < MIN_TOKEN_LENGTH || /\s/.test(grant.token)) {
        throw new PowerE9Error('invalid-input', `Cada token debe tener al menos ${MIN_TOKEN_LENGTH} caracteres sin espacios.`);
      }
      if (!Array.isArray(grant.scopes) || grant.scopes.length === 0 || !grant.scopes.every(isEventQueueScope)) {
        throw new PowerE9Error('invalid-input', 'Alcances de token inválidos.');
      }
      return { digest: sha256(grant.token), scopes: new Set(grant.scopes) };
    });
    const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
    const replayWindowMs = options.replayWindowMs ?? DEFAULT_REPLAY_WINDOW_MS;
    const now = options.now ?? (() => new Date());
    const port = options.port ?? 0;
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      throw new PowerE9Error('invalid-input', 'Puerto inválido.');
    }

    const authenticate = (header: string | undefined): ResolvedGrant | null => {
      if (typeof header !== 'string') return null;
      const match = /^Bearer ([A-Za-z0-9._~+/=-]+)$/.exec(header);
      if (!match) return null;
      const presented = sha256(match[1]!);
      // Recorre todos los tokens sin salida temprana; comparación en tiempo constante.
      let found: ResolvedGrant | null = null;
      for (const grant of grants) {
        if (timingSafeEqual(presented, grant.digest) && !found) found = grant;
      }
      return found;
    };

    const handler = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
      const send = (status: number, body: unknown, extraHeaders: Record<string, string> = {}) => {
        if (response.headersSent) return;
        const data = JSON.stringify(body);
        response.writeHead(status, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(data),
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          ...extraHeaders,
        });
        response.end(data);
      };
      try {
        // Defensa frente a DNS rebinding: solo se aceptan nombres de bucle local.
        const host = request.headers.host ?? '';
        if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host)) throw new HttpError(403, 'Host no permitido.');

        const grant = authenticate(request.headers.authorization);
        if (!grant) {
          send(401, { error: 'unauthorized', message: 'Se requiere un token Bearer válido.' }, {
            'WWW-Authenticate': 'Bearer realm="arconte-events"',
          });
          request.resume();
          return;
        }

        const url = new URL(request.url ?? '/', 'http://127.0.0.1');
        const route = matchRoute(request.method ?? 'GET', url.pathname);
        if (route === null) throw new HttpError(404, 'Ruta no encontrada.');
        if (route === 'method-not-allowed') throw new HttpError(405, 'Método no permitido.');
        if (!grant.scopes.has(route.scope)) throw new HttpError(403, `El token no tiene el alcance ${route.scope}.`);

        // Límite de cuerpo (las rutas no necesitan cuerpo, pero se rechaza el exceso).
        let received = 0;
        for await (const chunk of request) {
          received += (chunk as Buffer).length;
          if (received > maxBodyBytes) throw new HttpError(413, 'Cuerpo demasiado grande.');
        }

        switch (route.scope) {
          case 'read:summary':
            send(200, { summary: queue.getSummary() });
            return;
          case 'read:blocked':
            send(200, { events: queue.listBlocked() });
            return;
          case 'read:feed': {
            const sinceRaw = url.searchParams.get('since') ?? '0';
            const limitRaw = url.searchParams.get('limit') ?? String(DEFAULT_LIMIT);
            if (!/^\d{1,15}$/.test(sinceRaw) || !/^\d{1,3}$/.test(limitRaw)) {
              throw new HttpError(400, 'Parámetros since/limit inválidos.');
            }
            send(200, queue.listSince(Number(sinceRaw), Number(limitRaw)));
            return;
          }
          case 'ack:consulted': {
            const nonce = request.headers['x-arconte-nonce'];
            const timestamp = request.headers['x-arconte-timestamp'];
            if (typeof nonce !== 'string' || !NONCE_PATTERN.test(nonce)) throw new HttpError(400, 'Falta X-Arconte-Nonce válido.');
            const at = typeof timestamp === 'string' && /^\d{10,16}$/.test(timestamp) ? Number(timestamp) : NaN;
            if (!Number.isFinite(at) || Math.abs(now().getTime() - at) > replayWindowMs) {
              throw new HttpError(400, 'X-Arconte-Timestamp ausente o fuera de la ventana permitida.');
            }
            const event = queue.markConsulted(route.params!.id, nonce);
            send(200, { event });
            return;
          }
        }
      } catch (error) {
        if (error instanceof HttpError) {
          send(error.status, { error: 'request-rejected', message: error.message });
        } else if (error instanceof PowerE9Error) {
          const status =
            error.code === 'not-found' ? 404 : error.code === 'invalid-transition' ? 409 : error.code === 'invalid-input' ? 400 : 500;
          send(status, { error: error.code, message: error.message });
        } else {
          send(500, { error: 'internal', message: 'Error interno.' });
        }
        request.resume();
      }
    };

    const server = createServer((request, response) => {
      void handler(request, response);
    });
    server.headersTimeout = 10_000;
    server.requestTimeout = 15_000;
    await new Promise<void>((resolvePromise, reject) => {
      server.once('error', reject);
      server.listen({ host: '127.0.0.1', port, exclusive: true }, () => {
        server.off('error', reject);
        resolvePromise();
      });
    });
    const address = server.address() as AddressInfo;
    return new AuthenticatedEventQueueEndpoint(server, address.port);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await new Promise<void>((resolvePromise, reject) => {
      this.server.close((error) => (error ? reject(error) : resolvePromise()));
      this.server.closeAllConnections();
    });
  }
}
