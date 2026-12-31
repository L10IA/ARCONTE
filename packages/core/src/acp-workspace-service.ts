import { quotaPauseReason, stopWorkItem, workItem, type QuotaWorkItem } from './quota-work.ts';
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import type { AcpPermissionDecision } from '../../agents/src/acp-client.ts';
import type { DispatchPermit } from '../../agents/src/provider-account.ts';
import { isAcpDispatchId, type AcpApproval, type AcpHistoryEntry, type AcpProject, type AcpProjectRecord, type AcpTask, type AcpWorkspaceSnapshot, type AgentConfig } from '../../contracts/src/acp-workspace.ts';
import type { AuthorizeProjectDispatch, ProjectDispatchRequest } from './project-dispatch-broker.ts';
import { resolveTextOutput } from '../../storage/src/acp-outputs.ts';
import { AcpWorkspaceStore, activeWorkspace, assertLocalProjectPath, assertPlainDirectory, type StoredAcpProject } from '../../storage/src/acp-workspace-store.ts';
import { notifyProjectTurn, type ProjectTurnObserver } from './project-provider-turn.ts';
import { conversationForms, validateFormAnswers, formatFormAnswer, CONVERSATION_FORMAT_GUIDE } from '../../contracts/src/conversation-form.ts';
import { readBoundedFileByFd } from './security-primitives.ts';
import { captureProjectExtensions, type ProjectExtensionReader } from './project-extension-context.ts';

const PROTECTED_PROJECT_SEGMENTS = new Set(['.git', '.ssh', '.aws', '.gnupg', '.codex', '.claude', '.gemini', '.kube', '.azure']);
const PROTECTED_HOME_DIRECTORIES = ['.config', '.docker'];

function comparable(path: string): string {
  const resolved = resolve(path);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function contains(parent: string, child: string): boolean {
  const rest = relative(parent, child);
  return rest !== '..' && !rest.startsWith('..' + sep) && !isAbsolute(rest);
}

function isAgentWorktree(path: string, protectedIndex: number, segments: string[]): boolean {
  if (segments[protectedIndex + 1] !== 'worktrees') return false;
  const root = parse(path).root;
  // Claude coloca el checkout inmediatamente bajo worktrees; Codex puede agruparlo
  // en un directorio de identificador antes del nombre del repositorio.
  const depth = segments[protectedIndex] === '.codex' ? 2 : 1;
  for (let offset = 0; offset < depth; offset++) {
    const count = protectedIndex + 3 + offset;
    if (count > segments.length) break;
    const gitPath = join(root, ...segments.slice(0, count), '.git');
    try {
      const git = lstatSync(gitPath, { throwIfNoEntry: false });
      if (git?.isFile() && /^gitdir: [^\r\n]+(?:\r?\n)?$/.test(readBoundedFileByFd(gitPath, 4096).toString('utf8'))) {
        return true;
      }
      if (git?.isDirectory()) {
        const head = readBoundedFileByFd(join(gitPath, 'HEAD'), 4096).toString('utf8').trim();
        if (/^(?:ref: refs\/[^\r\n]+|[\da-f]{40}|[\da-f]{64})$/i.test(head)) return true;
      }
    } catch {
      // Un marcador ausente, inaccesible o enlazado no habilita el acceso al directorio protegido.
    }
  }
  return false;
}

/**
 * Una carpeta de proyecto acota lo que FORJA, el editor y los agentes pueden leer o escribir sin
 * pasar por un diálogo. No puede ser la carpeta personal ni una que la contenga, una carpeta de
 * credenciales ni los datos de ARCONTE: así una ruta escrita a mano no convierte el perfil entero
 * en un proyecto autorizado.
 */
export function assertAllowedProjectRoot(path: string, dataRoot: string): void {
  const target = comparable(realpathSync.native(path));
  const home = comparable(realpathSync.native(homedir()));
  if (contains(target, home)) throw new Error('Elige una carpeta de proyecto, no tu carpeta personal ni una que la contenga.');
  const segments = target.slice(parse(target).root.length).split(sep);
  const inProtectedTree = segments.some((segment, index) =>
    PROTECTED_PROJECT_SEGMENTS.has(segment) &&
    !((segment === '.claude' || segment === '.codex') && isAgentWorktree(target, index, segments)));
  if (inProtectedTree || PROTECTED_HOME_DIRECTORIES.some(name => contains(join(home, name), target)) ||
      /[\\/]appdata[\\/]local[\\/]arconte(?:[\\/]|$)/i.test(target) || /[\\/]windows[\\/]system32(?:[\\/]|$)/i.test(target)) {
    throw new Error('Esa carpeta está protegida: guarda credenciales o datos del sistema. Elige otra carpeta de proyecto.');
  }
  // Una carpeta que contiene los datos de ARCONTE daría a los agentes acceso a su estado. Una
  // subcarpeta dentro de ellos no: el acceso se acota a esa subcarpeta.
  if (contains(target, comparable(realpathSync.native(dataRoot)))) {
    throw new Error('Esa carpeta contiene los datos de ARCONTE. Elige otra carpeta de proyecto.');
  }
}

type Session = { sessionId: string; configOptions: unknown[]; requestedModel?: string | null; confirmedModel?: string | null; interrupted?: boolean };
export interface WorkspaceAgent {
  start(): Promise<unknown>;
  newSession(cwd: string, permit: DispatchPermit): Promise<Session>;
  resumeSession(id: string, cwd: string, permit: DispatchPermit): Promise<Session>;
  getSession(id: string): Session | undefined;
  setConfigOption(id: string, configId: string, value: string): Promise<Session>;
  selectModel(id: string, value: string): Promise<Session>;
  prompt(id: string, text: string, presentation?: string): Promise<{ stopReason: string }>;
  cancel(id: string): void | Promise<void>;
  dispose(): void | Promise<void>;
}
export interface WorkspaceAgentOptions {
  executablePath: string; cwd: string;
  onUpdate: (notification: { sessionId: string; update: Record<string, unknown> }) => void;
  onPermission: (request: { sessionId: string; toolCall: Record<string, unknown>; options: AcpApproval['options'] }, signal: AbortSignal) => Promise<AcpPermissionDecision>;
  onError: (error: Error) => void;
}
type Connection = {
  client: WorkspaceAgent; state: 'connecting' | 'connected' | 'error'; error?: string;
  sessionId: string | null; configOptions: AgentConfig[]; working: boolean;
};
const busy = (task: AcpTask): boolean => ['running', 'waiting-permission', 'cancelling'].includes(task.state);
const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);
const configs = (session: Session): AgentConfig[] => session.configOptions as AgentConfig[];
const model = (options: AgentConfig[]): AgentConfig | undefined => options.find(option => option.category === 'model' || option.id === 'model');
function rememberModel(target: AcpProject | AcpTask, session: Session | undefined): void {
  const config = session && model(configs(session));
  target.confirmedModel = config?.currentValue ?? null;
  const match = config?.options.flatMap(option => 'group' in option ? option.options : [option])
    .find(option => option.value === target.confirmedModel);
  if (match?.name) target.confirmedModelName = match.name;
  else delete target.confirmedModelName;
}
const now = (): string => new Date().toISOString();
function sessionExtensionsChanged(task: AcpTask, sha256: string | undefined): boolean {
  if (!task.sessionId) return false;
  const lastTurn = task.history.findLast(entry => entry.kind === 'user' && entry.data?.sessionId === task.sessionId);
  return lastTurn?.data?.extensionSha256 !== sha256;
}
function sessionIfPresent(client: WorkspaceAgent, id: string): Session | undefined {
  try { return client.getSession(id); } catch { return undefined; }
}

// agy reports read_file as args.Path and rawInput.Path, plus an optional location.
// Only a single, concrete text file can be represented by a project read grant.
function permissionFile(root: string, tool: Record<string, unknown>): string | null {
  if (tool.name !== 'read_file' || tool.kind !== 'read' || typeof tool.toolCallId !== 'string' || !tool.toolCallId) return null;
  if (tool.content !== undefined && (!Array.isArray(tool.content) || tool.content.length !== 0)) return null;
  const paths: string[] = [];
  for (const value of [tool.rawInput, tool.args]) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 1 || !('Path' in value) || typeof value.Path !== 'string') return null;
    paths.push(value.Path);
  }
  if (tool.locations !== undefined) {
    if (!Array.isArray(tool.locations) || tool.locations.length !== 1) return null;
    const location = tool.locations[0];
    if (!location || typeof location.path !== 'string') return null;
    paths.push(location.path);
  }
  if (paths.some(path => !path || path.length > 32000 || /^[/\\]{2}/.test(path) || /(?:^|[/\\])\.\.(?:$|[/\\])/.test(path) || path.includes('\0'))) return null;
  const targets = paths.map(value => {
    const path = process.platform === 'win32' ? value.replace(/^\/([a-z]:\/)/i, '$1') : value;
    return resolveTextOutput(root, isAbsolute(path) ? relative(root, path) : path);
  });
  return targets.every(target => target === targets[0]) ? relative(root, targets[0]!) : null;
}

/** Projects, configuration, explicit approvals and durable local history. Never retries a prompt. */

export class AcpWorkspaceService {
  private readonly connections = new Map<string, Connection>();
  private readonly approvals = new Map<string, { taskId: string; controller: AbortController }>();
  private readonly pendingSends = new Map<string, AbortController>();
  private readonly pendingIntents = new Map<string, { hash: string; taskId: string; launch: Promise<void> }>();
  private readonly turnsSettling = new Map<string, Promise<void>>();
  private lifetime = new AbortController();
  private readonly turnIds = new Map<string, string>();
  private connecting = false;
  private readonly store: AcpWorkspaceStore;
  private readonly executable: () => string;
  private readonly createAgent: (options: WorkspaceAgentOptions) => WorkspaceAgent;
  private readonly authorize: AuthorizeProjectDispatch;
  private readonly readExtensionInstructions?: ProjectExtensionReader;
  private readonly observeTurn?: ProjectTurnObserver;
  collectQuotaWork(): QuotaWorkItem[] {
    const launching = new Set([...this.pendingIntents.values()].map(intent => intent.taskId));
    const items = this.store.state.tasks.filter(task => busy(task) || launching.has(task.id) || this.turnsSettling.has(task.id))
      .map(task => workItem('acp', task.id, task.state, { taskId: task.id, projectId: task.projectId,
        sessionId: task.sessionId ?? undefined, model: task.confirmedModel ?? undefined, cursor: this.turnIds.get(task.id) }));
    if (this.connecting || (!items.length && this.hasActiveWork)) items.push(workItem('acp-connection', 'session', 'configuring'));
    return items;
  }

  async stopQuotaWork(): Promise<QuotaWorkItem[]> {
    const items = this.collectQuotaWork();
    const previous = this.lifetime;
    this.lifetime = new AbortController();
    previous.abort(new Error(quotaPauseReason));
    return Promise.all(items.map(item => stopWorkItem(item, async () => {
      if (item.source === 'acp-connection') return { ...item, outcome: 'unconfirmed', detail: 'La conexión debe comprobarse al reanudar.' };
      const task = this.task(item.id);
      const launches = [...this.pendingIntents.values()].filter(intent => intent.taskId === task.id).map(intent => intent.launch);
      await Promise.allSettled(launches);
      if (busy(task)) await this.cancel(task.id);
      await this.turnsSettling.get(task.id);
      await this.store.saveAsync();
      return { ...item, state: task.state, sessionId: task.sessionId ?? undefined,
        outcome: busy(task) || task.state === 'interrupted' ? 'unconfirmed' : 'saved' };
    })));
  }

  /** Un turno está detenido hasta que la persona responda. */
  get asking(): boolean { return this.approvals.size > 0; }

  get hasActiveWork(): boolean {
    return this.connecting || this.pendingIntents.size > 0 || this.pendingSends.size > 0 || this.turnIds.size > 0 ||
      [...this.connections.values()].some(connection => connection.working);
  }

  constructor(store: AcpWorkspaceStore, executable: () => string, createAgent: (options: WorkspaceAgentOptions) => WorkspaceAgent,
    authorize: AuthorizeProjectDispatch, readExtensionInstructions?: ProjectExtensionReader, observeTurn?: ProjectTurnObserver) {
    this.store = store; this.executable = executable; this.createAgent = createAgent;
    this.authorize = authorize;
    this.readExtensionInstructions = readExtensionInstructions;
    this.observeTurn = observeTurn;
  }

  private async permit(project: AcpProject, operation: NonNullable<ProjectDispatchRequest['operation']>, signal: AbortSignal, file = '', sessionId?: string | null): Promise<DispatchPermit> {
    signal.throwIfAborted();
    const permit = await this.authorize({ agentId: 'antigravity', projectId: project.id, projectRoot: project.root, file, account: null, signal, operation,
      ...(project.requestedModel && { model: project.requestedModel }), ...(sessionId && { sessionId }) });
    signal.throwIfAborted();
    if (!permit) throw new Error('Se denegó el permiso de delegación para Antigravity.');
    return () => { signal.throwIfAborted(); permit(); };
  }

  snapshot(): AcpWorkspaceSnapshot {
    return structuredClone({ ...activeWorkspace(this.store.state),
      connections: [...this.connections].map(([projectId, value]) => ({ projectId, state: value.state, error: value.error, sessionId: value.sessionId, configOptions: value.configOptions,
        activeTaskIds: this.store.state.tasks.filter(task => value.state === 'connected' && task.projectId === projectId && task.sessionId && sessionIfPresent(value.client, task.sessionId) && !sessionIfPresent(value.client, task.sessionId)?.interrupted).map(task => task.id) })),
      approvals: [] });
  }
  createProject(name: string, root: string): AcpProject {
    if (typeof name !== 'string' || !name.trim() || name.length > 100 || typeof root !== 'string' || !isAbsolute(root)) throw new Error('Escribe un nombre y una carpeta absoluta para el proyecto.');
    assertLocalProjectPath(root);
    const path = resolve(root);
    if (path === parse(path).root) throw new Error('Elige una carpeta de proyecto, no la raíz del disco.');
    assertPlainDirectory(path);
    assertAllowedProjectRoot(path, this.store.dataRoot);
    const existing = this.projectAt(path);
    if (existing && existing.removedAt === undefined) throw new Error('Esta carpeta ya pertenece a un proyecto.');
    if (existing) {
      // Volver a añadir la carpeta recupera el mismo proyecto, con su identificador y sus conversaciones.
      const { name: previousName, removedAt } = existing;
      existing.name = name.trim();
      delete existing.removedAt;
      try { this.store.save(); } catch (error) { existing.name = previousName; existing.removedAt = removedAt!; throw error; }
      return structuredClone(existing);
    }
    const project: AcpProject = { id: randomUUID(), name: name.trim(), root: path, createdAt: now(), requestedModel: null, confirmedModel: null, preferences: {}, agentVersion: null, executablePath: null };
    this.store.state.projects.push(project); this.store.save();
    return structuredClone(project);
  }
  private projectAt(path: string): StoredAcpProject | undefined {
    return this.store.state.projects.find(project => project.root.toLowerCase() === path.toLowerCase());
  }
  /** Indica si esa carpeta fue un proyecto que la persona quitó. */
  wasRemoved(root: string): boolean {
    return this.projectAt(resolve(root))?.removedAt !== undefined;
  }
  /** Oculta el proyecto. Conserva su carpeta, sus conversaciones y su identificador por si se vuelve a añadir. */
  async removeProject(projectId: string): Promise<void> {
    const project = this.project(projectId);
    if (this.connecting) throw new Error('Espera a que termine la conexión actual.');
    this.assertRemovable(projectId);
    this.connecting = true;
    try {
      const connection = this.connections.get(projectId);
      if (connection) await this.closeConnection(projectId, connection);
      this.assertRemovable(projectId);
      project.removedAt = now();
      try { await this.store.saveAsync(); } catch (error) { delete project.removedAt; throw error; }
    } finally { this.connecting = false; }
  }
  /** Todos los proyectos, con los ocultos. Una carpeta que ya no está se señala, no se quita. */
  records(): AcpProjectRecord[] {
    return this.store.state.projects.map(({ id, name, root, createdAt, removedAt }) => ({
      id, name, root, createdAt, conversations: this.store.state.tasks.filter(task => task.projectId === id).length,
      missing: !lstatSync(root, { throwIfNoEntry: false })?.isDirectory(), hidden: removedAt !== undefined,
    }));
  }
  /** Vuelve a mostrar un proyecto oculto, con las mismas comprobaciones que al añadirlo. */
  restoreProject(projectId: string): AcpProject {
    const project = this.store.state.projects.find(item => item.id === projectId && item.removedAt !== undefined);
    if (!project) throw new Error('Proyecto desconocido.');
    if (!lstatSync(project.root, { throwIfNoEntry: false })) throw new Error('Su carpeta ya no está en este equipo. Si la moviste, añádela desde su nueva ubicación.');
    return this.createProject(project.name, project.root);
  }
  renameProject(projectId: string, name: string): void {
    const project = this.project(projectId), previous = project.name;
    if (typeof name !== 'string' || !name.trim() || name.length > 100) throw new Error('Escribe un nombre de hasta 100 caracteres.');
    project.name = name.trim();
    try { this.store.save(); } catch (error) { project.name = previous; throw error; }
  }
  private assertRemovable(projectId: string): void {
    const launching = new Set([...this.pendingIntents.values()].map(intent => intent.taskId));
    const working = this.connections.get(projectId)?.working || this.store.state.tasks.some(task => task.projectId === projectId &&
      (busy(task) || launching.has(task.id) || this.pendingSends.has(task.id) || this.turnsSettling.has(task.id)));
    if (working) throw new Error('Este proyecto tiene trabajo en curso. Espera a que termine o cancélalo antes de quitarlo.');
  }
  private project(id: string): StoredAcpProject {
    const value = this.store.state.projects.find(project => project.id === id && project.removedAt === undefined);
    if (!value) throw new Error('Proyecto desconocido.');
    assertLocalProjectPath(value.root);
    return value;
  }
  private task(id: string): AcpTask {
    const value = this.store.state.tasks.find(task => task.id === id);
    if (!value || !this.store.state.projects.some(project => project.id === value.projectId && project.removedAt === undefined)) throw new Error('Tarea desconocida.');
    return value;
  }
  private idle(projectId: string): void {
    if (this.store.state.tasks.some(task => task.projectId === projectId && busy(task))) throw new Error('Espera a que termine la tarea o cancélala antes de cambiar la sesión.');
  }
  private entry(task: AcpTask, kind: AcpHistoryEntry['kind'], text: string, data?: Record<string, unknown>): void {
    task.history.push({ id: randomUUID(), at: now(), kind, text, turnId: this.turnIds.get(task.id) ?? 'session', ...(data ? { data } : {}) });
  }
  async connect(projectId: string): Promise<void> {
    if (this.connecting) throw new Error('Espera a que termine la conexión actual.');
    this.connecting = true;
    try { await this.connectProject(projectId); } finally { this.connecting = false; }
  }
  private async closeProjectConnections(): Promise<void> {
    for (const [id, connection] of this.connections) await this.closeConnection(id, connection);
  }
  private async closeConnection(id: string, connection: Connection): Promise<void> {
    this.idle(id);
    if (connection.working) throw new Error('Espera a que termine la conexión actual.');
    connection.working = true; connection.state = 'connecting';
    try { await connection.client.dispose(); this.connections.delete(id); }
    catch (error) {
      connection.state = 'error'; connection.error = `No se confirmó el cierre del agente anterior: ${errorText(error)}`;
      throw error;
    } finally { connection.working = false; }
  }
  private async connectProject(projectId: string, recovery?: { task: AcpTask; sessionId: string }): Promise<void> {
    const project = this.project(projectId);
    this.idle(projectId); assertPlainDirectory(project.root);
    let connection = this.connections.get(projectId);
    if (connection?.working) throw new Error('La conexión todavía está en curso.');
    if (connection?.state === 'connected' && !recovery) return;
    const requestedModel = project.requestedModel;
    const extensions = recovery && captureProjectExtensions(this.store.dataRoot, project.id, project.root, this.readExtensionInstructions);
    if (recovery && extensions && sessionExtensionsChanged(recovery.task, extensions.sha256)) {
      // Keep the local conversation. Recovering the old provider session would restore its previous instructions.
      await this.connectProject(projectId);
      const { task } = recovery;
      const oldSession = task.sessionId;
      const historyLength = task.history.length;
      task.sessionId = null;
      this.entry(task, 'status', 'Las skills o los plugins del proyecto cambiaron. El próximo mensaje abrirá una sesión nueva.');
      try { await this.store.saveAsync(); }
      catch (error) { task.sessionId = oldSession; task.history.splice(historyLength); throw error; }
      return;
    }
    const grant = await this.permit(project, recovery ? 'acp-resume' : 'acp-session', this.lifetime.signal, '', recovery?.sessionId);
    const permit = () => {
      grant();
      extensions?.assertCurrent();
      if (requestedModel !== project.requestedModel) throw new Error('El modelo del proyecto cambió durante la autorización.');
    };
    permit();
    this.idle(projectId);
    if (connection?.working) throw new Error('La conexión todavía está en curso.');
    let executablePath: string | undefined;
    if (!connection || connection.state !== 'connected' || (recovery && sessionIfPresent(connection.client, recovery.sessionId)?.interrupted)) {
      await this.closeProjectConnections();
      executablePath = this.executable();
      permit();
      const client = this.createAgent({ executablePath, cwd: project.root,
        onUpdate: notification => this.update(projectId, notification),
        onPermission: (request, signal) => this.permission(projectId, request, signal),
        onError: error => this.disconnected(projectId, error),
      });
      connection = { client, state: 'connecting', sessionId: null, configOptions: [], working: true };
      this.connections.set(projectId, connection);
    }
    const client = connection.client;
    connection.working = true;
    try {
      if (executablePath !== undefined) {
        const initialized = await client.start() as { agentInfo?: { version?: string } } | undefined;
        project.executablePath = executablePath;
        project.agentVersion = initialized?.agentInfo?.version ?? null;
      }
      permit();
      const sessionId = recovery?.sessionId;
      const active = sessionId && executablePath === undefined ? sessionIfPresent(client, sessionId) : undefined;
      let session = sessionId
        ? active ?? await client.resumeSession(sessionId, project.root, permit)
        : await client.newSession(project.root, permit);
      if (sessionId && session.sessionId !== sessionId) throw new Error('La sesión recuperada no coincide con la sesión autorizada.');
      connection.sessionId ??= session.sessionId;
      session = await this.prepare(project, client, session);
      if (connection.error || this.connections.get(projectId) !== connection) throw new Error(connection.error || 'La conexión se perdió al configurar la sesión.');
      if (connection.sessionId === session.sessionId) {
        connection.configOptions = configs(session);
        rememberModel(project, session);
      }
      connection.state = 'connected';
      if (recovery) this.recordRecovery(recovery.task, project, session);
      await this.store.saveAsync();
    } catch (error) {
      connection.state = 'error'; connection.error = errorText(error);
      if (recovery) {
        connection.error = `No se pudo recuperar la sesión: ${connection.error}`;
        if (busy(recovery.task)) recovery.task.state = 'interrupted';
        this.entry(recovery.task, 'status', connection.error, { phase: 'session-recovery-failed', sessionId: recovery.sessionId, requestedModel });
      }
      const observed = connection.sessionId ? sessionIfPresent(client, connection.sessionId) : undefined;
      rememberModel(project, observed);
      try { await this.store.saveAsync(); }
      catch (saveError) { connection.error += ` No se pudo guardar el diagnóstico: ${errorText(saveError)}`; }
      try { await client.dispose(); }
      catch (disposeError) { connection.error += ` No se confirmó el cierre del agente: ${errorText(disposeError)}`; }
      throw error;
    } finally { connection.working = false; }
  }
  private async prepare(project: AcpProject, client: WorkspaceAgent, session: Session): Promise<Session> {
    const mode = configs(session).find(option => option.category === 'mode');
    if (!mode) throw new Error('El agente no permite confirmar el modo de permisos de esta sesión.');
    session = await client.setConfigOption(session.sessionId, mode.id, 'default');
    if (configs(session).find(option => option.id === mode.id)?.currentValue !== 'default') throw new Error('El agente no confirmó el modo de revisión.');
    if (project.requestedModel) {
      session = await client.selectModel(session.sessionId, project.requestedModel);
      if (model(configs(session))?.currentValue !== project.requestedModel) throw new Error('El modelo solicitado no fue confirmado.');
    }
    for (const [id, value] of Object.entries(project.preferences)) {
      const option = configs(session).find(option => option.id === id);
      if (!option || option.category === 'mode' || option.category === 'model') continue;
      session = await client.setConfigOption(session.sessionId, id, value);
      if (configs(session).find(item => item.id === id)?.currentValue !== value) throw new Error('El agente no confirmó la configuración solicitada.');
    }
    if (configs(session).find(option => option.id === mode.id)?.currentValue !== 'default') throw new Error('El agente cambió el modo de permisos. No se iniciará la tarea.');
    return session;
  }
  async configure(projectId: string, configId: string, value: string): Promise<void> {
    if (this.connecting) throw new Error('Espera a que termine la conexión actual.');
    const project = this.project(projectId); this.idle(projectId);
    const connection = this.connections.get(projectId);
    if (!connection || connection.state !== 'connected' || !connection.sessionId || connection.working) throw new Error('Conecta el proyecto antes de elegir un modelo.');
    const option = connection.configOptions.find(item => item.id === configId);
    if (!option || option.category === 'mode') throw new Error('Opción de configuración no disponible.');
    if (option.category === 'model' || option.id === 'model') project.requestedModel = value;
    else project.preferences[configId] = value;
    await this.store.saveAsync(); connection.working = true;
    try {
      const session = option.category === 'model' || option.id === 'model' ? await connection.client.selectModel(connection.sessionId, value) : await connection.client.setConfigOption(connection.sessionId, configId, value);
      if (this.connections.get(projectId)?.state !== 'connected') throw new Error(connection.error || 'La conexión se perdió al confirmar la selección.');
      connection.configOptions = configs(session);
      if (configs(session).find(item => item.id === configId)?.currentValue !== value) throw new Error('El agente devolvió una selección diferente; no se iniciará la tarea.');
      rememberModel(project, session);
      for (const id of Object.keys(project.preferences)) if (!configs(session).some(item => item.id === id)) delete project.preferences[id];
      delete connection.error; await this.store.saveAsync();
    } catch (error) {
      const current = connection.client.getSession(connection.sessionId);
      if (current) { connection.configOptions = configs(current); rememberModel(project, current); }
      connection.error = errorText(error); await this.store.saveAsync(); throw error;
    } finally { connection.working = false; }
  }
  createTask(projectId: string, title: string): AcpTask {
    this.project(projectId);
    if (typeof title !== 'string' || !title.trim() || title.length > 180) throw new Error('Escribe un título de hasta 180 caracteres.');
    const task: AcpTask = { id: randomUUID(), projectId, title: title.trim(), createdAt: now(), sessionId: null, state: 'ready', stopReason: null, requestedModel: null, confirmedModel: null, history: [] };
    this.store.state.tasks.push(task); this.store.save(); return structuredClone(task);
  }
  async respondToForm(taskId: string, entryId: string, formId: string, input: unknown, dispatchId?: string): Promise<void> {
    const task = this.task(taskId);
    const index = task.history.findIndex(e => e.id === entryId && e.kind === 'assistant');
    const entry = task.history[index];
    if (!entry) throw new Error('Esta pregunta ya no está activa. Revisa la última respuesta del agente.');
    const form = conversationForms(entry.text).find(f => f.id === formId);
    if (!form) throw new Error('El formulario no corresponde al mensaje guardado.');
    const { answers, errors } = validateFormAnswers(form, input);
    if (Object.keys(errors).length) throw new Error(Object.values(errors)[0]);
    const response = { entryId, formId, title: form.title, ...answers };
    return this.submitIntent(task, formatFormAnswer(form, answers), dispatchId, response, () => {
      if (task.history.some(e => e.kind === 'user' && (e.data?.formResponse as { entryId?: string; formId?: string } | undefined)?.entryId === entryId
        && (e.data?.formResponse as { formId?: string }).formId === formId)) throw new Error('Esta respuesta ya está registrada. No se ha reenviado.');
      if (task.state !== 'completed' || entry.data?.formSessionId !== task.sessionId || !Array.isArray(entry.data?.forms)
        || task.history.slice(index + 1).some(e => e.kind === 'user' || (e.kind === 'assistant' && e.turnId !== entry.turnId))) throw new Error('Esta pregunta ya no está activa. Revisa la última respuesta del agente.');
    });
  }
  async send(taskId: string, text: string, dispatchId?: string): Promise<void> {
    return this.submitIntent(this.task(taskId), text, dispatchId);
  }
  private async submitIntent(task: AcpTask, text: string, suppliedId?: string, formResponse?: Record<string, unknown>, validateNew?: () => void): Promise<void> {
    if (typeof text !== 'string' || !text.trim() || text.length > 50000) throw new Error('Escribe una instrucción de hasta 50 000 caracteres.');
    const id = suppliedId === undefined ? randomUUID() : suppliedId;
    if (!isAcpDispatchId(id)) throw new Error('Identificador de despacho ACP inválido.');
    const dispatchId = id.toLowerCase();
    const project = this.project(task.projectId);
    const hash = createHash('sha256').update(JSON.stringify([project.id, project.root, task.id, text, formResponse ?? null])).digest('hex');
    const pending = this.pendingIntents.get(dispatchId);
    for (const other of this.store.state.tasks) {
      const saved = other.history.find(e => e.kind === 'user' && e.data?.dispatchId === dispatchId);
      if (!saved) continue;
      if (other.id !== task.id || saved.data?.dispatchSha256 !== hash) throw new Error('El despacho ACP pertenece a otra instrucción o tarea.');
      return pending?.launch;
    }
    if (pending) {
      if (pending.hash !== hash) throw new Error('El despacho ACP pertenece a otra instrucción o tarea.');
      return pending.launch;
    }
    validateNew?.();
    const epoch = this.lifetime.signal;
    const launch = Promise.resolve().then(() => {
      epoch.throwIfAborted();
      return this.sendTurn(task, project, text, dispatchId, hash, formResponse);
    });
    this.pendingIntents.set(dispatchId, { hash, taskId: task.id, launch });
    try { await launch; } finally { this.pendingIntents.delete(dispatchId); }
  }
  private async sendTurn(task: AcpTask, project: AcpProject, text: string, dispatchId: string, dispatchSha256: string, formResponse?: Record<string, unknown>): Promise<void> {
    if (this.connecting) throw new Error('Espera a que termine la conexión actual.');
    this.idle(project.id); assertPlainDirectory(project.root);
    const connection = this.connections.get(project.id);
    if (!connection || connection.state !== 'connected' || connection.working) throw new Error('Conecta el proyecto antes de enviar la tarea.');
    if (!project.requestedModel || project.confirmedModel !== project.requestedModel || connection.error) throw new Error('Selecciona y confirma el modelo antes de iniciar la tarea.');
    const extensions = captureProjectExtensions(this.store.dataRoot, project.id, project.root, this.readExtensionInstructions);
    const changed = sessionExtensionsChanged(task, extensions.sha256);
    if (changed && formResponse) throw new Error('Las extensiones cambiaron desde esa pregunta. Envía un mensaje nuevo.');
    const originalSession = task.sessionId;
    const priorSession = changed ? null : originalSession;
    if (priorSession && (!sessionIfPresent(connection.client, priorSession) || sessionIfPresent(connection.client, priorSession)?.interrupted)) throw new Error('Recupera la sesión guardada antes de continuar. No se ha reenviado ninguna instrucción.');
    connection.working = true;
    const controller = new AbortController();
    this.pendingSends.set(task.id, controller);
    const signal = AbortSignal.any([controller.signal, this.lifetime.signal]);
    let preparing = false;
    try {
      const permit = await this.permit(project, 'acp-prompt', signal, '', priorSession);
      const verify = () => {
        permit();
        extensions.assertCurrent();
        if (connection.state !== 'connected' || this.connections.get(project.id) !== connection) throw new Error('La conexión cambió durante la autorización.');
      };
      verify();
      preparing = true;
      let session = priorSession ? connection.client.getSession(priorSession)! : await connection.client.newSession(project.root, verify);
      if (changed && session.sessionId === task.sessionId) throw new Error('El agente no creó una sesión nueva para el alcance actual.');
      session = await this.prepare(project, connection.client, session);
      verify();
      task.sessionId = session.sessionId; task.requestedModel = project.requestedModel;
      rememberModel(task, session);
      if (task.requestedModel !== task.confirmedModel) throw new Error('El modelo de la tarea no coincide con el solicitado.');
      const historyBefore = task.history.length;
      const previousState = task.state; const previousStopReason = task.stopReason;
      const needsFormatGuide = !task.history.some(e => e.kind === 'user' && e.data?.sessionId === task.sessionId && e.data?.presentationVersion === 1 && e.data?.presentationConfirmed === true);
      const turnId = dispatchId;
      task.state = 'running'; task.stopReason = null; this.turnIds.set(task.id, turnId);
      if (changed) this.entry(task, 'status', 'ARCONTE inició una sesión nueva con las skills y los plugins vigentes para este proyecto.');
      this.entry(task, 'user', text, { dispatchId, dispatchSha256, sessionId: task.sessionId, requestedModel: task.requestedModel,
        confirmedModel: task.confirmedModel, agentVersion: project.agentVersion, configOptions: configs(session), presentationVersion: 1,
        ...(extensions.sha256 && { extensionSha256: extensions.sha256 }),
        ...(formResponse ? { formResponse } : {}) });
      let saved = false;
      try {
        await this.store.saveAsync(); saved = true;
        verify();
      } catch (error) {
        // No remote prompt was dispatched. Do not show a response as recorded when its save failed.
        task.history.splice(historyBefore); task.state = previousState; task.stopReason = previousStopReason;
        if (changed) task.sessionId = originalSession;
        this.turnIds.delete(task.id);
        if (saved) await this.store.saveAsync();
        throw error;
      }
      // The UI receives the running state immediately. Completion is recorded separately.
      const notice = { id: turnId, projectId: project.id, projectName: project.name,
        model: task.confirmedModel, provider: 'antigravity' as const };
      notifyProjectTurn(this.observeTurn, { ...notice, status: 'running', output: '' });
      const settled = connection.client.prompt(task.sessionId, extensions.withPrompt(text), needsFormatGuide ? CONVERSATION_FORMAT_GUIDE : undefined).then(result => {
        task.stopReason = result.stopReason;
        task.state = result.stopReason === 'cancelled' ? 'cancelled' : result.stopReason === 'end_turn' && task.confirmedModel === task.requestedModel && connection.state === 'connected' ? 'completed' : 'interrupted';
        if (task.state === 'completed') {
          const userEntry = task.history.find(e => e.kind === 'user' && e.turnId === turnId);
          if (userEntry?.data) userEntry.data.presentationConfirmed = true;
          const messages = task.history.filter(e => e.kind === 'assistant' && e.turnId === turnId);
          const candidates = messages.flatMap(entry => conversationForms(entry.text).map(form => ({ entry, form })));
          // One actionable form per completed turn; multiple questions belong in its fields.
          if (candidates.length === 1) {
            const { entry, form } = candidates[0]!;
            entry.data = { ...entry.data, forms: [form], formSessionId: task.sessionId };
          }
        }
        this.entry(task, 'status', result.stopReason === 'end_turn' ? 'El agente terminó su respuesta.' : result.stopReason === 'cancelled' ? 'Cancelación confirmada por el agente.' : `El agente se detuvo: ${result.stopReason}`);
      }, error => {
        task.state = 'interrupted'; task.stopReason = null;
        this.entry(task, 'status', `No se confirmó la terminación: ${errorText(error)}`);
      }).finally(async () => {
        this.dismissApprovals(task.id); this.turnIds.delete(task.id); await this.store.saveAsync();
      }).then(() => {
        if (!this.observeTurn) return;
        const status = task.state === 'completed' || task.state === 'cancelled' ? task.state : 'interrupted';
        const output = task.history.findLast(entry => entry.kind === 'assistant' && entry.turnId === turnId)?.text ?? '';
        notifyProjectTurn(this.observeTurn, { ...notice, status, output });
      }).catch(error => {
        notifyProjectTurn(this.observeTurn, { ...notice, status: 'interrupted', output: '' });
        connection.error = `${connection.error ? connection.error + ' ' : ''}No se pudo guardar el resultado: ${errorText(error)}`;
      });
      this.turnsSettling.set(task.id, settled);
      void settled.then(() => { if (this.turnsSettling.get(task.id) === settled) this.turnsSettling.delete(task.id); });
    } catch (error) {
      if (!preparing) throw error;
      connection.state = 'error'; connection.error = errorText(error);
      if (busy(task)) task.state = 'interrupted';
      try { await connection.client.dispose(); }
      catch (disposeError) { connection.error += ` No se confirmó el cierre del agente: ${errorText(disposeError)}`; }
      throw error;
    } finally { connection.working = false; this.pendingSends.delete(task.id); }
  }
  async cancel(taskId: string): Promise<void> {
    const task = this.task(taskId);
    const beforeSend = this.pendingSends.get(taskId);
    if (beforeSend) { beforeSend.abort(); return; }
    if (!busy(task) || !task.sessionId) throw new Error('No hay una ejecución activa que cancelar.');
    const connection = this.connections.get(task.projectId);
    if (!connection) throw new Error('La sesión está desconectada; no se puede confirmar la cancelación.');
    task.state = 'cancelling'; this.entry(task, 'status', 'Cancelación solicitada; esperando confirmación.');
    // Stopping remote work must not depend on the local audit file being writable.
    // Only the prompt response may acknowledge cancellation; sending this signal cannot.
    const failures: unknown[] = [];
    const diagnostics: string[] = [];
    try { await connection.client.cancel(task.sessionId); }
    catch (error) { failures.push(error); diagnostics.push(`No se pudo enviar la cancelación: ${errorText(error)}`); }
    try { this.dismissApprovals(task.id); await this.store.saveAsync(); }
    catch (error) { failures.push(error); diagnostics.push(`No se pudo guardar la solicitud de cancelación: ${errorText(error)}`); }
    if (failures.length === 0) return;

    connection.state = 'error'; connection.error = diagnostics.join(' ');
    if (busy(task)) { task.state = 'interrupted'; task.stopReason = null; }
    this.entry(task, 'status', `${connection.error} Se intentará cerrar el agente; esto no confirma la cancelación del turno.`, { phase: 'cancellation-unconfirmed' });
    try { await connection.client.dispose(); }
    catch (disposeError) { connection.error += ` No se confirmó el cierre del agente: ${errorText(disposeError)}`; }
    try { await this.store.saveAsync(); }
    catch (saveError) { connection.error += ` No se pudo guardar el diagnóstico: ${errorText(saveError)}`; }
    throw failures[0];
  }
  async recover(taskId: string): Promise<void> {
    if (this.connecting) throw new Error('Espera a que termine la conexión actual.');
    this.connecting = true;
    try {
      const task = this.task(taskId);
      if (!task.sessionId) throw new Error('Esta tarea todavía no tiene sesión guardada.');
      if (!this.project(task.projectId).requestedModel) throw new Error('Selecciona un modelo para el proyecto antes de recuperar la sesión.');
      await this.connectProject(task.projectId, { task, sessionId: task.sessionId });
    } finally { this.connecting = false; }
  }
  private recordRecovery(task: AcpTask, project: AcpProject, session: Session): void {
    // The current project preferences govern the next turn. Preserve the original turn settings in history.
    if (model(configs(session))?.currentValue !== project.requestedModel) throw new Error('El modelo solicitado no fue confirmado al recuperar la sesión.');
    const previousRequestedModel = task.requestedModel;
    const previousConfirmedModel = task.confirmedModel;
    task.requestedModel = project.requestedModel;
    rememberModel(task, session);
    this.entry(task, 'status', 'Sesión recuperada con la configuración actual del proyecto, sin reenviar instrucciones. El historial local se conserva.', {
      phase: 'session-recovered', sessionId: task.sessionId, previousRequestedModel, previousConfirmedModel,
      requestedModel: task.requestedModel, confirmedModel: task.confirmedModel, configOptions: configs(session),
    });
  }
  private update(projectId: string, notification: { sessionId: string; update: Record<string, unknown> }): void {
    const connection = this.connections.get(projectId);
    const update = notification.update;
    if (update.sessionUpdate === 'config_option_update' && connection?.sessionId === notification.sessionId) {
      const session = connection.client.getSession(notification.sessionId);
      if (session) {
        connection.configOptions = configs(session);
        rememberModel(this.project(projectId), session);
        this.store.save();
      }
    }
    const task = this.store.state.tasks.find(item => item.projectId === projectId && item.sessionId === notification.sessionId);
    if (!task || !this.turnIds.has(task.id)) return;
    if (update.sessionUpdate === 'agent_message_chunk') {
      const content = update.content as { type?: string; text?: string } | undefined;
      if (content?.type !== 'text' || typeof content.text !== 'string') return;
      const turnId = this.turnIds.get(task.id)!;
      const previous = task.history.at(-1);
      if (previous?.kind === 'assistant' && previous.turnId === turnId
        && previous.data?.confirmedModel === task.confirmedModel && previous.data?.confirmedModelName === task.confirmedModelName) {
        previous.text += content.text;
      } else {
        this.entry(task, 'assistant', content.text, { confirmedModel: task.confirmedModel,
          ...(task.confirmedModelName && { confirmedModelName: task.confirmedModelName }) });
      }
    } else if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
      if (typeof update.toolCallId !== 'string') return;
      const previous = task.history.findLast(entry => entry.kind === 'tool' && entry.turnId === this.turnIds.get(task.id) && entry.data?.toolCallId === update.toolCallId);
      if (previous) {
        previous.data = { ...previous.data, ...update };
        if (typeof update.title === 'string') previous.text = update.title;
      } else this.entry(task, 'tool', typeof update.title === 'string' ? update.title : 'Operación del agente', update);
    } else if (update.sessionUpdate === 'config_option_update') {
      const session = connection?.client.getSession(notification.sessionId);
      if (session) {
        rememberModel(task, session);
        if (configs(session).find(option => option.category === 'mode')?.currentValue !== 'default') {
          void connection!.client.cancel(notification.sessionId);
          throw new Error('El agente cambió el modo de permisos durante la tarea.');
        }
      }
    } else return;
    this.store.save();
  }
  private async permission(projectId: string, request: { sessionId: string; toolCall: Record<string, unknown>; options: AcpApproval['options'] }, incoming: AbortSignal): Promise<AcpPermissionDecision> {
    const task = this.store.state.tasks.find(item => item.projectId === projectId && item.sessionId === request.sessionId);
    if (!task || !busy(task) || task.state === 'cancelling' || incoming.aborted) return null;
    const project = this.project(projectId);
    const id = randomUUID();
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, incoming, this.lifetime.signal]);
    const turnId = this.turnIds.get(task.id);
    if (!turnId) return null;
    const checkTurn = () => {
      signal.throwIfAborted();
      if (this.turnIds.get(task.id) !== turnId || (task.state !== 'running' && task.state !== 'waiting-permission')) throw new Error('El turno ACP dejó de estar activo.');
    };
    let decision: AcpPermissionDecision = null;
    let reason = 'La operación supera el alcance de una lectura individual de texto.';
    try {
      const file = permissionFile(project.root, request.toolCall);
      const once = request.options.filter(option => option.kind === 'allow_once');
      if (file && once.length === 1) {
        this.approvals.set(id, { taskId: task.id, controller });
        task.state = 'waiting-permission';
        this.entry(task, 'permission', 'Solicitud de lectura de Antigravity.', { phase: 'requested', approvalId: id, file });
        // Persist synchronously before opening the permit promise so callers observe the pending request in the same turn.
        this.store.save();
        const permit = await this.permit(project, 'acp-read', signal, file, task.sessionId);
        const verify = () => { checkTurn(); permit(); };
        verify();
        decision = { optionId: once[0]!.optionId, verify };
        reason = 'Lectura autorizada para esta solicitud.';
      }
    } catch (error) {
      reason = errorText(error);
    } finally {
      this.approvals.delete(id);
      if (this.turnIds.get(task.id) === turnId && task.state === 'waiting-permission' && ![...this.approvals.values()].some(value => value.taskId === task.id)) task.state = 'running';
    }
    if (this.turnIds.get(task.id) !== turnId) return null;
    this.entry(task, 'permission', reason, { phase: 'resolved', approvalId: id, optionId: decision?.optionId ?? null });
    try { await this.store.saveAsync(); }
    catch (error) {
      task.history.pop();
      this.entry(task, 'permission', 'No se pudo guardar la decisión. Se canceló el permiso.', { phase: 'storage-failed', approvalId: id, optionId: null });
      task.state = 'interrupted';
      const connection = this.connections.get(projectId);
      if (connection) {
        connection.state = 'error'; connection.error = `No se guardó el permiso: ${errorText(error)}`;
        void Promise.resolve(connection.client.dispose()).catch(() => {});
      }
      return null;
    }
    return decision;
  }
  respondPermission(id: string, optionId: string | null): void {
    const pending = this.approvals.get(id);
    if (!pending) throw new Error('Este permiso ya no está pendiente.');
    if (optionId !== null) throw new Error('La delegación solo puede autorizarse en el diálogo de permisos.');
    pending.controller.abort();
  }
  private dismissApprovals(taskId: string): void {
    for (const value of this.approvals.values()) if (value.taskId === taskId) value.controller.abort();
  }
  private disconnected(projectId: string, error: Error): void {
    const connection = this.connections.get(projectId);
    if (connection) { connection.state = 'error'; connection.error = error.message; }
    for (const [taskId, controller] of this.pendingSends) {
      if (this.task(taskId).projectId === projectId) controller.abort();
    }
    for (const task of this.store.state.tasks) if (task.projectId === projectId && busy(task)) {
      task.state = 'interrupted'; this.dismissApprovals(task.id);
      this.entry(task, 'status', `Conexión perdida: ${error.message}. No se reenviará la instrucción.`);
    }
    this.store.save();
  }
  async dispose(): Promise<void> {
    this.lifetime.abort();
    for (const controller of this.pendingSends.values()) controller.abort();
    for (const connection of this.connections.values()) await connection.client.dispose();
    this.connections.clear();
  }
}
