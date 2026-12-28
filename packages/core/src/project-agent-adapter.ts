import { createHash } from 'node:crypto';
import { validateStartRunRequest, type AgentAdapter, type ImportedSession, type ResumeRunRequest,
  type RunHandle, type RuntimeInspection, type StartRunRequest } from '../../contracts/src/agent.ts';
import type { AgentEvent } from '../../contracts/src/event.ts';
import type { ApprovalResponse } from '../../contracts/src/permission.ts';
import type { CodexProjectRequest, CodexProjectRun, CodexSandboxMode } from '../../contracts/src/codex-project.ts';
import type { CliAgentRequest, CliAgentRun } from '../../contracts/src/cli-agent-project.ts';
import type { ContextMemoryService } from './context-memory-service.ts';
import type { CodexProjectService } from './codex-project-service.ts';
import type { CliAgentService } from './cli-agent-service.ts';
import type { PrepareProviderTurn, ProjectProviderTurn } from './project-provider-turn.ts';

/** Returned only after the host resolves the context and grants and reserves the operation under its lease. */
export interface ReservedAgentDispatch extends ProjectProviderTurn {
  workspaceId: string;
  contextBundleId: string;
  taskId: string;
  prompt: string;
  file: string;
  mode: CodexSandboxMode;
}

export interface AgentAdapterHost {
  inspectProfile(profileId: string): Promise<RuntimeInspection>;
  reserve(request: StartRunRequest | ResumeRunRequest): Promise<ReservedAgentDispatch>;
  events(runId: string): AsyncIterable<AgentEvent>;
  respondApproval(profileId: string, workspaceId: string, response: ApprovalResponse): Promise<void>;
}

type ProviderService = { provider: 'codex'; service: CodexProjectService } | { provider: 'claude'; service: CliAgentService };
type ProjectRequest = CodexProjectRequest | CliAgentRequest;
type Handoff = ProjectProviderTurn | PrepareProviderTurn;

export interface DesktopDispatchIntent {
  profileId: 'desktop:codex' | 'desktop:claude';
  request: ProjectRequest;
  projectRoot: string;
  settings: unknown[];
}
type ReserveDesktopAction = (intent: DesktopDispatchIntent, launch: (turn: PrepareProviderTurn) => void | Promise<void>) => Promise<void>;

/** A single authorized runtime profile and workspace. Uses provider histories and the imported native transcript. */
export class ProjectAgentAdapter implements AgentAdapter {
  private readonly provider: ProviderService;
  private readonly profileId: string;
  private readonly workspaceId: string;
  private readonly host: AgentAdapterHost;
  private readonly memory: Pick<ContextMemoryService, 'getSnapshot' | 'getConversation'>;

  constructor(provider: ProviderService, profileId: string, workspaceId: string, host: AgentAdapterHost,
    memory: Pick<ContextMemoryService, 'getSnapshot' | 'getConversation'>) {
    this.provider = provider;
    this.profileId = profileId;
    this.workspaceId = workspaceId;
    this.host = host;
    this.memory = memory;
  }

  private assertProfile(id: string) {
    if (id !== this.profileId) throw new Error('El perfil no pertenece a este adaptador.');
  }

  async inspect(id: string): Promise<RuntimeInspection> {
    this.assertProfile(id);
    const inspection = await this.host.inspectProfile(id);
    if (inspection.profile.id !== id || inspection.profile.provider !== this.provider.provider) {
      throw new Error('El proveedor inspeccionado no coincide con el perfil.');
    }
    return inspection;
  }

  private history(): Array<CliAgentRun | CodexProjectRun> {
    const runs = this.provider.provider === 'codex'
      ? this.provider.service.snapshot(this.workspaceId, Number.MAX_SAFE_INTEGER).runs
      : this.provider.service.snapshot(this.workspaceId, 'claude', Number.MAX_SAFE_INTEGER).runs;
    return runs.filter(run => run.profileId === this.profileId);
  }

  private sessions(): string[] {
    return [...new Set(this.history().map(row => 'provider' in row ? row.sessionId : row.threadId).filter((id): id is string => !!id))].sort();
  }

  async listSessions(id: string, cursor?: string) {
    this.assertProfile(id);
    const remaining = this.sessions().filter(sid => !cursor || sid > cursor);
    const nativeSessionIds = remaining.slice(0, 50);
    return { schemaVersion: 1 as const, nativeSessionIds,
      ...(remaining.length > 50 ? { nextCursor: nativeSessionIds[nativeSessionIds.length - 1] } : {}) };
  }

  async readSession(id: string, nativeSessionId: string): Promise<ImportedSession> {
    this.assertProfile(id);
    if (!this.sessions().includes(nativeSessionId)) throw new Error('Sesión ajena al perfil o al proyecto.');
    const source = this.provider.provider === 'claude' ? 'claude-code' : 'codex';
    const snapshot = this.memory.getSnapshot();
    const matches = snapshot.conversations.filter(c => c.provider === source && c.sessionId === nativeSessionId &&
      c.projectIds.length === 1 && c.projectIds[0] === this.workspaceId && c.provisionalMessages === 0);
    if (matches.length !== 1) throw new Error('Falta una transcripción nativa importada y vinculada al proyecto.');
    const detail = this.memory.getConversation(matches[0]!.key);
    const versions = detail.sourcePaths.map(path => snapshot.files.find(file => file.filePath === path && file.provider === source)?.fileSha256);
    if (!versions.length || versions.some(hash => !hash || !/^[a-f0-9]{64}$/i.test(hash))) {
      throw new Error('La transcripción nativa carece de una versión de origen verificable.');
    }
    const sourceVersion = 'sha256:' + createHash('sha256').update(JSON.stringify(versions.sort())).digest('hex');
    return { schemaVersion: 1, profileId: id, nativeSessionId, sourceVersion,
      messages: detail.messages.map(message => ({ nativeEventId: message.eventKey, role: message.role, text: message.text })) };
  }

  start(request: StartRunRequest) { return this.dispatch(request, false); }
  resume(request: ResumeRunRequest) { return this.dispatch(request, true); }

  /** Desktop accepts a click as soon as the native service has accepted the durable handoff.
   * The provider reads the exact context before calling prepare; interactive run handles wait for native identity. */
  static dispatchProject(target: ProviderService, input: unknown, reserve: ReserveDesktopAction): Promise<void> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Solicitud de proyecto inválida.');
    const request = input as ProjectRequest;
    const workspaceId = request.projectId;
    const profileId = target.provider === 'codex' ? 'desktop:codex' : 'desktop:claude';
    const launch = this.nativeDispatch(target, profileId, workspaceId, request, false);
    const settings = 'provider' in request
      ? [request.continueSession, request.sessionId, request.readOnly, ...(request.textOnly ? ['text-only'] : [])]
      : [request.ephemeral, request.resumeThreadId, request.sandboxMode];
    // Preserve old dispatch IDs for requests that leave the level to the runtime.
    if (request.effort !== undefined) settings.push('effort', request.effort);
    return reserve({ profileId, request, projectRoot: target.service.projectRoot(workspaceId), settings }, launch);
  }

  /** Both entries enforce the same target, mode and fenced result ownership before crediting any native outcome. */
  private static nativeDispatch(target: ProviderService, profileId: string, workspaceId: string, request: ProjectRequest,
    canRequestWrite: boolean): (turn: Handoff) => void | Promise<void> {
    if (!workspaceId || request.projectId !== workspaceId) throw new Error('La solicitud no pertenece al proyecto del adaptador.');
    const cli = 'provider' in request;
    if ((target.provider === 'claude') !== cli || (cli && request.provider !== 'claude')) {
      throw new Error('El proveedor no coincide con el adaptador de proyecto.');
    }
    if (cli ? request.readOnly !== undefined && request.readOnly !== true :
        request.sandboxMode !== undefined && request.sandboxMode !== 'read-only' && !(canRequestWrite && request.sandboxMode === 'workspace-write')) {
      throw new Error('Este despacho requiere solo lectura o un permiso de escritura verificado.');
    }
    const checked = (turn: ProjectProviderTurn): ProjectProviderTurn => {
      if (turn.profileId !== profileId) throw new Error('La reserva pertenece a otro perfil.');
      if (!cli && request.sandboxMode === 'workspace-write' && !turn.onApprovalRequest) throw new Error('Falta el permiso de escritura verificado.');
      turn.signal.throwIfAborted();
      turn.assertCurrent();
      return { ...turn,
        onFinished(row) {
          if (row.projectId !== workspaceId || ('provider' in row ? row.provider !== target.provider : target.provider !== 'codex') ||
              row.profileId !== profileId || row.harnessRunId !== turn.runId || row.operationKey !== turn.operationKey ||
              row.turnIndex !== turn.turnIndex || row.repairCycle !== turn.repairCycle) throw new Error('El resultado no pertenece al turno reservado.');
          turn.onFinished(row);
        },
      };
    };
    return handoff => {
      if (handoff.profileId !== profileId) throw new Error('La reserva pertenece a otro perfil.');
      const turn = 'prepare' in handoff ? { profileId, prepare: (...args: Parameters<PrepareProviderTurn['prepare']>) =>
        checked(handoff.prepare(...args)) } : checked(handoff);
      if (target.provider === 'codex') return target.service.run(request, turn);
      return target.service.run({ ...request, readOnly: true }, turn);
    };
  }

  private async dispatch(request: StartRunRequest | ResumeRunRequest, resume: boolean): Promise<RunHandle> {
    const grants = validateStartRunRequest(request);
    const sid = 'nativeSessionId' in request ? request.nativeSessionId : undefined;
    if (request.workspaceId !== this.workspaceId || grants.some(grant => grant.projectId !== this.workspaceId) ||
        (resume ? !sid || !this.sessions().includes(sid) : sid !== undefined)) {
      throw new Error('La solicitud no pertenece al alcance autorizado.');
    }
    const inspection = await this.inspect(request.profileId);
    const reservation = await this.host.reserve(request);
    if (reservation.workspaceId !== this.workspaceId || reservation.profileId !== this.profileId ||
      reservation.taskId !== request.taskId || reservation.contextBundleId !== request.contextBundleId ||
      !reservation.prompt?.trim() || !['read-only', 'workspace-write'].includes(reservation.mode)) {
      throw new Error('La reserva no coincide con la tarea y su contexto.');
    }
    const project = { projectId: this.workspaceId, file: reservation.file, prompt: reservation.prompt,
      model: request.model ?? inspection.profile.preferredModel };
    const native = this.provider.provider === 'codex'
      ? { ...project, ephemeral: false, resumeThreadId: sid, sandboxMode: reservation.mode }
      : { ...project, provider: 'claude' as const, readOnly: reservation.mode === 'read-only', continueSession: !!sid, sessionId: sid };
    const launch = ProjectAgentAdapter.nativeDispatch(this.provider, this.profileId, this.workspaceId, native, grants.length > 0);
    const signal = AbortSignal.any([reservation.signal, AbortSignal.timeout(Math.min(request.limits.timeoutMs, 240_000))]);
    signal.throwIfAborted();
    const ready = Promise.withResolvers<RunHandle>();
    const aborted = () => ready.reject(new Error('La operación se interrumpió antes de confirmar la sesión nativa.'));
    signal.addEventListener('abort', aborted, { once: true });
    const tracked: ProjectProviderTurn = {
      ...reservation, signal, assertCurrent: () => reservation.assertCurrent(),
      onIdentity: (nativeSessionId, nativeTurnId) => {
        reservation.onIdentity(nativeSessionId, nativeTurnId);
        ready.resolve({ schemaVersion: 1, runId: reservation.runId, nativeSessionId });
      },
      onFinished: run => {
        try { reservation.onFinished(run); }
        finally {
          signal.removeEventListener('abort', aborted);
          ready.reject(new Error(run.message || 'El proveedor terminó antes de confirmar su sesión.'));
        }
      },
      onSettled: () => {
        try { reservation.onSettled?.(); }
        finally { ready.reject(new Error('El turno se cerró antes de confirmar su sesión.')); }
      },
    };
    try {
      void Promise.resolve(launch(tracked)).catch(error => ready.reject(error));
      return await ready.promise;
    } finally {
      signal.removeEventListener('abort', aborted);
    }
  }

  async interrupt(runId: string) {
    const run = this.history().find(row => row.harnessRunId === runId && (row.status === 'running' || row.status === 'cancelling'));
    if (!run) throw new Error('El perfil no tiene una ejecución activa con ese identificador.');
    this.provider.service.cancel(this.workspaceId, run.id);
  }

  respondApproval(request: ApprovalResponse) {
    return this.host.respondApproval(this.profileId, this.workspaceId, request);
  }

  events(runId: string) {
    if (!this.history().some(row => row.harnessRunId === runId)) throw new Error('La ejecución no pertenece al perfil.');
    return this.host.events(runId);
  }
}
