import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join, resolve } from 'node:path';
import {
  EventFeedError,
  type EventFeedCursorQuery,
  type EventFeedEntry,
  type EventFeedQueryResult,
  type EventFeedTokenRecord,
  type IssueEventFeedTokenInput,
  type IssuedEventFeedToken,
  type PublishEventFeedInput,
} from '../../contracts/src/event-feed.ts';
import { redactSensitiveText, redactSensitiveValue } from './privacy-redaction.ts';
import {
  assertNoSymlinkSegments,
  ensurePlainDirectory,
  isLocalAbsolutePath,
  readBoundedFileByFd,
  writeBytesAtomic,
} from './security-primitives.ts';

const MAX_STORE_BYTES = 4 * 1024 * 1024;
const MAX_EVENTS_RETENTION = 2000;
const MAX_PAGE_LIMIT = 200;

interface EventFeedStoreState {
  schemaVersion: 1;
  lastSeq: number;
  events: EventFeedEntry[];
  tokens: EventFeedTokenRecord[];
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function canonicalEventChecksum(entry: Omit<EventFeedEntry, 'checksumSha256'>): string {
  return sha256Hex(JSON.stringify(entry));
}

export class EventFeedService {
  readonly dataRoot: string;
  readonly baseDir: string;
  readonly statePath: string;
  private readonly now: () => Date;

  constructor(dataRoot: string, options: { now?: () => Date } = {}) {
    if (!isLocalAbsolutePath(dataRoot)) {
      throw new EventFeedError('invalid-input', 'EventFeedService requiere dataRoot absoluto y local.');
    }
    this.dataRoot = resolve(dataRoot);
    this.baseDir = join(this.dataRoot, 'event-feed');
    this.statePath = join(this.baseDir, 'events-v1.json');
    this.now = options.now ?? (() => new Date());
  }

  private loadState(): EventFeedStoreState {
    assertNoSymlinkSegments(this.dataRoot);
    assertNoSymlinkSegments(this.statePath, { allowMissingSuffix: true });
    if (!existsSync(this.statePath)) {
      return { schemaVersion: 1, lastSeq: 0, events: [], tokens: [] };
    }
    const parsed = JSON.parse(readBoundedFileByFd(this.statePath, MAX_STORE_BYTES).toString('utf8')) as EventFeedStoreState;
    if (!parsed || parsed.schemaVersion !== 1 || !Array.isArray(parsed.events) || !Array.isArray(parsed.tokens)) {
      throw new EventFeedError('invalid-input', 'Almacén de eventos corrupto.');
    }
    return parsed;
  }

  private saveState(state: EventFeedStoreState): void {
    ensurePlainDirectory(this.baseDir);
    writeBytesAtomic(this.statePath, JSON.stringify(state, null, 2) + '\n');
  }

  issueToken(input: IssueEventFeedTokenInput): IssuedEventFeedToken {
    const label = input.label?.trim();
    if (!label || !Array.isArray(input.allowedTopics) || !Array.isArray(input.allowedProjects)) {
      throw new EventFeedError('invalid-input', 'label, allowedTopics y allowedProjects son obligatorios.');
    }
    if (input.allowedTopics.length === 0) {
      throw new EventFeedError('invalid-input', 'Debe declararse al menos un tópico autorizado (o "*").');
    }
    const rawToken = randomBytes(32).toString('hex');
    const record: EventFeedTokenRecord = {
      tokenId: randomUUID(),
      label,
      tokenHashSha256: sha256Hex(rawToken),
      allowedTopics: input.allowedTopics.map(t => t.trim()).filter(Boolean),
      allowedProjects: input.allowedProjects.map(p => p.trim()).filter(Boolean),
      expiresAt: input.expiresAt ?? null,
      revokedAt: null,
      createdAt: this.now().toISOString(),
    };
    const state = this.loadState();
    state.tokens.push(record);
    this.saveState(state);
    return { tokenId: record.tokenId, token: rawToken, record: structuredClone(record) };
  }

  revokeToken(tokenId: string): EventFeedTokenRecord {
    const state = this.loadState();
    const token = state.tokens.find(t => t.tokenId === tokenId);
    if (!token) throw new EventFeedError('not-found', `Token no encontrado: ${tokenId}`);
    token.revokedAt = this.now().toISOString();
    this.saveState(state);
    return structuredClone(token);
  }

  publishEvent(input: PublishEventFeedInput): EventFeedEntry {
    const topic = input.topic?.trim();
    const summary = redactSensitiveText(input.summary?.trim() || '');
    if (!topic || !summary) {
      throw new EventFeedError('invalid-input', 'topic y summary son obligatorios.');
    }
    const redactedPayload = redactSensitiveValue(input.payload ?? {}).value;
    const state = this.loadState();
    const seq = state.lastSeq + 1;
    state.lastSeq = seq;

    const base: Omit<EventFeedEntry, 'checksumSha256'> = {
      seq,
      eventId: randomUUID(),
      topic,
      projectId: input.projectId?.trim() || null,
      severity: input.severity,
      summary,
      payload: redactedPayload,
      createdAt: this.now().toISOString(),
    };
    const entry: EventFeedEntry = {
      ...base,
      checksumSha256: canonicalEventChecksum(base),
    };
    state.events.push(entry);
    if (state.events.length > MAX_EVENTS_RETENTION) {
      state.events = state.events.slice(-MAX_EVENTS_RETENTION);
    }
    this.saveState(state);
    return structuredClone(entry);
  }

  authenticateToken(rawToken: string): EventFeedTokenRecord {
    if (typeof rawToken !== 'string' || !rawToken.trim()) {
      throw new EventFeedError('unauthorized', 'Token de acceso requerido.');
    }
    const candidateHash = Buffer.from(sha256Hex(rawToken.trim()), 'utf8');
    const state = this.loadState();
    const nowMs = this.now().getTime();

    for (const token of state.tokens) {
      const storedHash = Buffer.from(token.tokenHashSha256, 'utf8');
      if (candidateHash.length !== storedHash.length) continue;
      if (!timingSafeEqual(candidateHash, storedHash)) continue;
      if (token.revokedAt !== null) {
        throw new EventFeedError('unauthorized', 'Token revocado.');
      }
      if (token.expiresAt && new Date(token.expiresAt).getTime() <= nowMs) {
        throw new EventFeedError('unauthorized', 'Token expirado.');
      }
      return structuredClone(token);
    }
    throw new EventFeedError('unauthorized', 'Token inválido.');
  }

  queryByCursor(query: EventFeedCursorQuery): EventFeedQueryResult {
    const token = this.authenticateToken(query.token);
    if (!Number.isInteger(query.cursor) || query.cursor < 0) {
      throw new EventFeedError('invalid-cursor', 'cursor debe ser un entero >= 0.');
    }
    const limit = query.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_LIMIT) {
      throw new EventFeedError('invalid-cursor', `limit debe estar entre 1 y ${MAX_PAGE_LIMIT}.`);
    }

    const allowAllTopics = token.allowedTopics.includes('*');
    const allowAllProjects = token.allowedProjects.includes('*');

    if (query.topic && !allowAllTopics && !token.allowedTopics.includes(query.topic)) {
      throw new EventFeedError('forbidden-scope', `Token sin acceso al tópico "${query.topic}".`);
    }
    if (query.projectId && !allowAllProjects && !token.allowedProjects.includes(query.projectId)) {
      throw new EventFeedError('forbidden-scope', `Token sin acceso al proyecto "${query.projectId}".`);
    }

    const state = this.loadState();
    const visible = state.events.filter(event => {
      if (event.seq <= query.cursor) return false;
      if (!allowAllTopics && !token.allowedTopics.includes(event.topic)) return false;
      if (!allowAllProjects) {
        if (!event.projectId || !token.allowedProjects.includes(event.projectId)) return false;
      }
      if (query.topic && event.topic !== query.topic) return false;
      if (query.projectId && event.projectId !== query.projectId) return false;
      return true;
    });

    const page = visible.slice(0, limit);
    const nextCursor = page.length > 0 ? page[page.length - 1]!.seq : query.cursor;
    return {
      events: structuredClone(page),
      nextCursor,
      hasMore: visible.length > limit,
    };
  }
}

/**
 * Servidor HTTP mínimo exclusivamente sobre loopback (`127.0.0.1`) para consulta autenticada por cursor.
 */
export function createLoopbackEventFeedServer(service: EventFeedService): Server {
  return createServer((req, res) => {
    const writeJson = (status: number, body: unknown) => {
      res.statusCode = status;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(body));
    };

    const method = req.method || 'GET';
    if (method !== 'GET') {
      writeJson(405, { error: 'method-not-allowed' });
      return;
    }

    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (url.pathname !== '/events') {
      writeJson(404, { error: 'not-found' });
      return;
    }

    const auth = req.headers.authorization || '';
    const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    const rawCursor = url.searchParams.get('cursor') ?? '0';
    const rawLimit = url.searchParams.get('limit') ?? '50';
    const cursor = /^\d+$/.test(rawCursor) ? Number(rawCursor) : -1;
    const limit = /^\d+$/.test(rawLimit) ? Number(rawLimit) : -1;
    const topic = url.searchParams.get('topic') || undefined;
    const projectId = url.searchParams.get('projectId') || undefined;

    try {
      const result = service.queryByCursor({ token: bearer, cursor, limit, topic, projectId });
      writeJson(200, result);
    } catch (error) {
      if (error instanceof EventFeedError) {
        const status =
          error.code === 'unauthorized'
            ? 401
            : error.code === 'forbidden-scope'
              ? 403
              : error.code === 'not-found'
                ? 404
                : 400;
        writeJson(status, { error: error.code, message: error.message });
        return;
      }
      writeJson(500, { error: 'internal-error' });
    }
  });
}
