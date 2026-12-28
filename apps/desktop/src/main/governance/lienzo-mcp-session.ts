import { randomUUID } from 'node:crypto';
import type { LienzoActor } from '../../../../../packages/contracts/src/lienzo.ts';
import type { LienzoService } from '../../../../../packages/core/src/lienzo-service.ts';
import { openLienzoMcpBroker } from '../../../../../packages/agents/src/lienzo-mcp-broker.ts';
import type { McpRelayEnv } from '../../../../../packages/agents/src/mcp-relay-host.ts';

export type LienzoLiveAgentActor = Exclude<LienzoActor, 'user'>;

export interface LienzoLiveMcpPublicSession {
  sessionId: string;
  projectId: string;
  actor: LienzoLiveAgentActor;
  port: number;
  active: boolean;
  startedAt: string;
}

export interface LienzoLiveMcpSpawnConfig {
  sessionId: string;
  command: string;
  args: [];
  env: McpRelayEnv;
}

interface InternalLiveSession {
  sessionId: string;
  projectId: string;
  actor: LienzoLiveAgentActor;
  port: number;
  env: McpRelayEnv;
  startedAt: string;
  controller: AbortController;
  close(): Promise<void>;
}

const VALID_AGENT_ACTORS = new Set<LienzoLiveAgentActor>(['codex', 'claude-code', 'antigravity']);
/** Cada sesión abre un puerto local; el tope evita acumularlos sin límite. */
const MAX_LIVE_SESSIONS = 12;

/**
 * Gestor del proceso principal para sesiones activas del broker MCP en vivo de LIENZO.
 * - El token `ARCONTE_MCP_TOKEN` NUNCA se devuelve al renderer; solo se entrega
 *   a través de `getSpawnConfig()` en el proceso principal al lanzar agentes.
 * - Mantiene como máximo una sesión activa por par `(projectId, actor)`.
 */
export function createLienzoLiveMcpManager(
  service: Pick<LienzoService, 'getDocument' | 'applyOperations' | 'undo' | 'listDocuments'>,
  resolveRelayExecutable: () => string | null,
) {
  const sessions = new Map<string, InternalLiveSession>();
  /** Aperturas en curso por proyecto y actor: dos clics seguidos comparten la misma sesión. */
  const opening = new Map<string, Promise<LienzoLiveMcpPublicSession>>();

  const toPublic = (s: InternalLiveSession): LienzoLiveMcpPublicSession => ({
    sessionId: s.sessionId,
    projectId: s.projectId,
    actor: s.actor,
    port: s.port,
    active: !s.controller.signal.aborted,
    startedAt: s.startedAt,
  });

  async function stopSession(sessionId: string): Promise<{ stopped: boolean; sessionId: string }> {
    const existing = sessions.get(sessionId);
    if (!existing) return { stopped: false, sessionId };
    sessions.delete(sessionId);
    existing.controller.abort();
    await existing.close();
    return { stopped: true, sessionId };
  }

  return {
    async startSession(input: { projectId: string; actor: LienzoLiveAgentActor }): Promise<LienzoLiveMcpPublicSession> {
      const projectId = typeof input.projectId === 'string' ? input.projectId.trim() : '';
      if (!projectId || projectId === 'global' || projectId.length > 1000) {
        throw new Error('Selecciona un proyecto válido para abrir la sesión MCP en vivo.');
      }
      if (!VALID_AGENT_ACTORS.has(input.actor)) {
        throw new Error('Actor de agente inválido para sesión MCP en vivo.');
      }

      // Reutilizar si ya existe sesión activa para el mismo proyecto y actor.
      for (const existing of sessions.values()) {
        if (existing.projectId === projectId && existing.actor === input.actor && !existing.controller.signal.aborted) {
          return toPublic(existing);
        }
      }

      // Antes, dos peticiones simultáneas pasaban ambas la comprobación anterior y
      // abrían dos puertos; el segundo quedaba huérfano hasta cerrar la aplicación.
      const key = `${projectId}\u0000${input.actor}`;
      const pending = opening.get(key);
      if (pending) return pending;
      if (sessions.size + opening.size >= MAX_LIVE_SESSIONS) {
        throw new Error('Hay demasiadas sesiones MCP en vivo abiertas. Detén alguna antes de abrir otra.');
      }

      const actor = input.actor;
      const open = (async (): Promise<LienzoLiveMcpPublicSession> => {
        const controller = new AbortController();
        const broker = await openLienzoMcpBroker({ projectId, actor, service, signal: controller.signal });
        const sessionId = randomUUID();
        const internal: InternalLiveSession = {
          sessionId,
          projectId,
          actor,
          port: Number(broker.env.ARCONTE_MCP_PORT),
          env: broker.env,
          startedAt: new Date().toISOString(),
          controller,
          close: broker.close,
        };
        sessions.set(sessionId, internal);
        return toPublic(internal);
      })();
      opening.set(key, open);
      try {
        return await open;
      } finally {
        opening.delete(key);
      }
    },

    listActiveSessions(projectId?: string): LienzoLiveMcpPublicSession[] {
      const list: LienzoLiveMcpPublicSession[] = [];
      for (const s of sessions.values()) {
        if (s.controller.signal.aborted) continue;
        if (projectId && s.projectId !== projectId) continue;
        list.push(toPublic(s));
      }
      return list;
    },

    /** Solo para uso interno del proceso principal al inyectar MCP a un agente. */
    getSpawnConfig(projectId: string, actor: LienzoLiveAgentActor): LienzoLiveMcpSpawnConfig | null {
      const command = resolveRelayExecutable();
      if (!command) return null;
      for (const s of sessions.values()) {
        if (s.projectId === projectId && s.actor === actor && !s.controller.signal.aborted) {
          return { sessionId: s.sessionId, command, args: [], env: { ...s.env } };
        }
      }
      return null;
    },

    stopSession,

    async closeAll(): Promise<void> {
      // Una apertura en curso termina de registrarse antes de cerrar, para no dejar su puerto abierto.
      await Promise.allSettled([...opening.values()]);
      const ids = [...sessions.keys()];
      await Promise.all(ids.map(id => stopSession(id)));
    },
  };
}
