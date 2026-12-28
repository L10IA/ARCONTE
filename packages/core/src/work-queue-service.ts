import { randomBytes, randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  unlinkSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { AGENT_IDS } from '../../contracts/src/agent.ts';
import {
  assertCanonicalProjectPath,
  assertNoSymlinkSegments,
  hashAndReadBoundedFileByFd,
  hashBoundedFileByFd,
  isPathWithinRoot,
  isSensitiveProjectPath,
  readBoundedFileByFd,
  writeBytesAtomic,
  ensurePlainDirectory,
} from './security-primitives.ts';
import type { PolicyAgentId } from '../../contracts/src/policy-broker.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { LeaseProof, LeaseRequest, WorkspaceLease } from '../../contracts/src/work-queue.ts';
import { acquireLease, acquireObservationLease, checkLeaseBaseline, openHarnessDatabase, releaseLease, renewLease, requireLease } from '../../storage/src/harness-store.ts';
import { transaction } from '../../storage/src/migrations/index.ts';
import {
  restorePointLimits,
  workQueuePriorities,
  workQueueStatuses,
  workQueueWaitingStatuses,
  type ClaimNextReadyInput,
  type ClaimNextReadyResult,
  type CreateTaskRestorePointInput,
  type EnqueueWorkItemInput,
  type RestorePointFileEntry,
  type RestoreTaskPointInput,
  type RestoreTaskPointResult,
  type TaskRestorePointManifest,
  type UpdateWorkItemStatusInput,
  type WorkQueueApi,
  type WorkQueueItem,
  type WorkQueuePriority,
  type WorkQueueSnapshot,
  type WorkQueueStatus,
} from '../../contracts/src/work-queue.ts';
import {
  assertPlainDirectory,
  assertPlainFile,
  maxProjectStateBytes,
  readAcpWorkspaceSources,
  writeProjectState,
} from '../../storage/src/acp-workspace-store.ts';
import { sha256Buffer } from './forge-paths.ts';
import type { WorkflowProjectInfo } from './workflow-studio-service.ts';

const VALID_AGENTS = new Set<PolicyAgentId>(AGENT_IDS);
const PRIORITY_SET = new Set<WorkQueuePriority>(workQueuePriorities);
const PRIORITY_RANK: Record<WorkQueuePriority, number> = {
  urgent: 0,
  high: 1,
  normal: 2,
  low: 3,
};
const STATUS_SET = new Set<WorkQueueStatus>(workQueueStatuses);
const WAITING_SET = new Set<WorkQueueStatus>(workQueueWaitingStatuses);

export interface WorkQueueServiceOptions {
  maxHeavyJobs?: number;
  harnessDatabase?: DatabaseSync;
  getProjects?: () => readonly WorkflowProjectInfo[];
  now?: () => Date;
}

interface PersistedWorkQueueState {
  version: 1;
  updatedAt: string;
  items: WorkQueueItem[];
  restorePoints: TaskRestorePointManifest[];
}

function isWaitingStatus(status: WorkQueueStatus): boolean {
  return WAITING_SET.has(status);
}

function computeRestoreManifestDigest(
  manifest: Omit<TaskRestorePointManifest, 'manifestSha256'>,
): string {
  const canonical = JSON.stringify({
    restorePointId: manifest.restorePointId,
    schemaVersion: manifest.schemaVersion,
    queueItemId: manifest.queueItemId,
    projectId: manifest.projectId,
    projectRoot: manifest.projectRoot,
    label: manifest.label,
    createdAt: manifest.createdAt,
    totalBytes: manifest.totalBytes,
    files: [...manifest.files].sort((a, b) => a.relativePath.localeCompare(b.relativePath)),
  });
  return sha256Buffer(Buffer.from(canonical, 'utf8'));
}

export class WorkQueueService implements WorkQueueApi {
  readonly dataRoot: string;
  readonly statePath: string;
  readonly restorePointsRoot: string;
  private readonly options: WorkQueueServiceOptions;
  private readonly now: () => Date;
  private readonly maxHeavyJobs: number;

  constructor(dataRoot: string, options: WorkQueueServiceOptions = {}) {
    if (!dataRoot || !isAbsolute(dataRoot)) {
      throw new Error('WorkQueueService requiere una ruta dataRoot absoluta.');
    }
    this.dataRoot = dataRoot;
    this.options = options;
    this.maxHeavyJobs = options.maxHeavyJobs ?? 2;
    if (!Number.isSafeInteger(this.maxHeavyJobs) || this.maxHeavyJobs < 1) throw new Error('invalid heavy job budget');
    this.now = options.now ?? (() => new Date());
    this.statePath = join(dataRoot, 'work-queue', 'work-queue-v1.json');
    this.restorePointsRoot = join(dataRoot, 'work-queue', 'restore-points');
  }

  private withLock<T>(operation: (db: DatabaseSync) => T): T {
    if (this.options.harnessDatabase) return transaction(this.options.harnessDatabase, () => operation(this.options.harnessDatabase!));
    const db = openHarnessDatabase(join(this.dataRoot, 'harness-v1.sqlite'));
    try { return transaction(db, () => operation(db)); } finally { db.close(); }
  }

  acquireLease(request: LeaseRequest): WorkspaceLease {
    return this.withLock(db => {
      const running = this.loadState(db).items.filter(item => item.status === 'running' && !item.leaseOwner);
      if (running.some(item => item.worktreeKey === request.workspaceId || this.samePhysicalProject(item, request.projectRoot))) {
        throw new Error('workspace already in use by a running queue item');
      }
      return acquireLease(db, request, this.now().getTime(), this.maxHeavyJobs);
    });
  }

  renewLease(proof: LeaseProof, ttlMs: number): WorkspaceLease {
    return this.withLock(db => renewLease(db, proof, ttlMs, this.now().getTime()));
  }

  assertActiveLease(proof: LeaseProof): void {
    this.withLock(db => { requireLease(db, proof, this.now().getTime()); });
  }

  acquireObservationLease(runId: string, ttlMs: number, nativeSessionId: string | null): WorkspaceLease {
    return this.withLock(db => acquireObservationLease(db, runId, ttlMs, nativeSessionId, this.now().getTime()));
  }

  releaseLease(proof: LeaseProof): void {
    this.withLock(db => releaseLease(db, proof, this.now().getTime()));
  }

  checkLeaseBaseline(proof: LeaseProof, sha256: string, version?: string): WorkspaceLease {
    return this.withLock(db => checkLeaseBaseline(db, proof, sha256, this.now().getTime(), version));
  }

  private verifyItemLease(db: DatabaseSync, item: WorkQueueItem, proof?: LeaseProof) {
    const owner = item.leaseOwner;
    if (owner) {
      if (!proof || proof.runId !== owner.runId || proof.workspaceId !== owner.workspaceId || proof.agentId !== owner.agentId) {
        throw new Error('queue item requires its lease fencing token');
      }
      requireLease(db, proof, this.now().getTime());
    } else if (this.activeLeases(db).some(row => row.workspaceId === item.worktreeKey || this.samePhysicalProject(item, String(row.projectRoot)))) {
      throw new Error('workspace already leased');
    }
  }

  private activeLeases(db: DatabaseSync) {
    return db.prepare('SELECT workspaceId,projectRoot FROM workspace_leases WHERE released=0 AND expiresAt>?').all(this.now().getTime());
  }

  listActiveQuotaActors(): (string | null)[] {
    // TaskService reads the live lease owners from the verified harness database.
    // A legacy running item without a lease has no confirmed account owner.
    assertNoSymlinkSegments(this.statePath, { allowMissingSuffix: true });
    if (!lstatSync(this.statePath, { throwIfNoEntry: false })) return [];
    const { items } = this.readStoredState();
    const unknown = items.some(item => !STATUS_SET.has(item.status) || (item.status === 'running' &&
      !(item.leaseOwner?.agentId && item.leaseOwner.runId && item.leaseOwner.workspaceId)));
    return unknown ? [null] : [];
  }

  private readStoredState(): Partial<PersistedWorkQueueState> & Pick<PersistedWorkQueueState, 'items'> {
    const stored = readBoundedFileByFd(this.statePath, maxProjectStateBytes, { projectRoot: this.dataRoot });
    const parsed = JSON.parse(stored.toString('utf8')) as Partial<PersistedWorkQueueState>;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.items)) {
      throw new Error('El estado de la cola inteligente guardado es incompatible; se conserva sin modificar.');
    }
    return { ...parsed, items: parsed.items };
  }

  private samePhysicalProject(item: WorkQueueItem, root: string) {
    // An unresolved project cannot be proven independent of a protected writer.
    // Excepción: una carpeta que ya no existe (movida o borrada) no puede ser la misma carpeta
    // real que otra que sí existe. Tratarla como coincidente dejaba que un solo elemento
    // `running` sin lease bloqueara el despacho de todos los proyectos.
    const missing = (error: unknown): boolean => {
      const code = (error as NodeJS.ErrnoException | null)?.code ??
        ((error as Error | null)?.cause as NodeJS.ErrnoException | undefined)?.code;
      return code === 'ENOENT' || code === 'ENOTDIR';
    };
    let itemRoot: string;
    try { itemRoot = realpathSync.native(this.resolveProjectRoot(item.projectId)); }
    catch (error) { return !missing(error); }
    try { return relative(itemRoot, realpathSync.native(root)) === ''; }
    catch (error) { return !missing(error); }
  }

  private loadState(db: DatabaseSync): PersistedWorkQueueState {
    assertPlainDirectory(this.dataRoot);
    const dir = join(this.dataRoot, 'work-queue');
    assertNoSymlinkSegments(this.statePath, { allowMissingSuffix: true });
    if (existsSync(dir)) assertPlainDirectory(dir);
    assertPlainFile(this.statePath);

    if (!existsSync(this.statePath)) {
      const empty: PersistedWorkQueueState = {
        version: 1,
        updatedAt: this.now().toISOString(),
        items: [],
        restorePoints: [],
      };
      mkdirSync(dir, { recursive: true });
      writeProjectState(this.statePath, empty);
      return empty;
    }

    const parsed = this.readStoredState();
    // On loss of a lease, surface uncertain work for reconciliation. Never replay its effects automatically.
    for (const item of parsed.items) {
      if (item.status !== 'running' || !item.leaseOwner) continue;
      const { runId, workspaceId, agentId } = item.leaseOwner;
      if (!db.prepare('SELECT 1 FROM workspace_leases WHERE runId=? AND workspaceId=? AND agentId=? AND released=0 AND expiresAt>?')
        .get(runId, workspaceId, agentId, this.now().getTime())) {
        item.status = 'waiting-input';
        item.incompleteWork = true;
        item.waitReason = 'Lease vencido: reconciliar el efecto anterior antes de continuar.';
      }
    }
    return {
      version: 1,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : this.now().toISOString(),
      items: parsed.items,
      restorePoints: Array.isArray(parsed.restorePoints) ? parsed.restorePoints : [],
    };
  }

  private toSnapshot(state: PersistedWorkQueueState, projectId?: string): WorkQueueSnapshot {
    const items = projectId ? state.items.filter(i => i.projectId === projectId) : state.items;
    const waitingItems = items.filter(i => i.incompleteWork || isWaitingStatus(i.status));
    const restorePoints = projectId
      ? state.restorePoints.filter(rp => rp.projectId === projectId)
      : state.restorePoints;
    return structuredClone({
      statePath: this.statePath,
      restorePointsRoot: this.restorePointsRoot,
      updatedAt: state.updatedAt,
      incompleteWork: waitingItems.length > 0,
      incompleteCount: waitingItems.length,
      items,
      waitingItems,
      restorePoints,
    });
  }

  private saveState(state: PersistedWorkQueueState): WorkQueueSnapshot {
    state.updatedAt = this.now().toISOString();
    const dir = join(this.dataRoot, 'work-queue');
    mkdirSync(dir, { recursive: true });
    assertPlainDirectory(dir);
    writeProjectState(this.statePath, state);
    return this.toSnapshot(state);
  }

  private recomputeQueuedReadiness(state: PersistedWorkQueueState): void {
    const byId = new Map(state.items.map(item => [item.id, item]));
    for (const item of state.items) {
      if (item.status !== 'queued') continue;
      const depsCompleted = item.dependsOn.every(depId => byId.get(depId)?.status === 'completed');
      if (depsCompleted) {
        item.status = 'ready';
        item.updatedAt = this.now().toISOString();
      }
    }
  }

  private resolveProjectRoot(projectId: string, explicitRoot?: string): string {
    const candidate = explicitRoot?.trim();
    if (candidate) {
      if (!isAbsolute(candidate) || candidate.includes('\0')) {
        throw new Error('La carpeta del proyecto debe ser una ruta absoluta.');
      }
      const resolved = resolve(candidate);
      assertPlainDirectory(resolved);
      return resolved;
    }
    const custom = this.options.getProjects?.() ?? [];
    const fromCustom = custom.find(p => p.id === projectId && p.root);
    if (fromCustom?.root) {
      const resolved = resolve(fromCustom.root);
      assertPlainDirectory(resolved);
      return resolved;
    }
    let acpFailure: unknown;
    try {
      const acp = readAcpWorkspaceSources(this.dataRoot).projects.find(p => p.id === projectId);
      if (acp?.root) {
        const resolved = resolve(acp.root);
        assertPlainDirectory(resolved);
        return resolved;
      }
    } catch (error) {
      /* Fallback to missing root error below; la causa distingue una carpeta que ya no existe. */
      acpFailure = error;
    }
    throw new Error(`No se encontró una carpeta raíz válida para el proyecto ${projectId}.`,
      acpFailure === undefined ? undefined : { cause: acpFailure });
  }

  private resolveSafeProjectFile(projectRoot: string, rawRelative: string): { absPath: string; relPath: string } {
    const raw = rawRelative?.trim();
    if (!raw || raw.includes('\0') || raw.includes(':') || isAbsolute(raw)) {
      throw new Error(`[work-queue:unsafe-path] Ruta relativa inválida: ${String(rawRelative)}`);
    }
    const segments = raw.replaceAll('\\', '/').split('/').filter(Boolean);
    if (segments.length === 0 || segments.some(seg => seg === '.' || seg === '..')) {
      throw new Error(`[work-queue:unsafe-path] La ruta "${rawRelative}" no puede contener "." ni "..".`);
    }
    // Configuración de Git y de agentes, .env y llaves no se copian a un punto de restauración
    // ni se reescriben desde él, igual que en el editor y el chat lateral.
    if (isSensitiveProjectPath(segments.join('/'))) {
      throw new Error(`[work-queue:sensitive-path] La ruta "${rawRelative}" es una ruta protegida del proyecto.`);
    }
    assertPlainDirectory(projectRoot);
    const absPath = resolve(projectRoot, ...segments);
    assertNoSymlinkSegments(absPath, { allowMissingSuffix: true });
    if (!isPathWithinRoot(projectRoot, absPath)) {
      throw new Error(`[work-queue:unsafe-path] La ruta "${rawRelative}" queda fuera del proyecto.`);
    }
    if (existsSync(absPath)) {
      // Un nombre corto 8.3 («GIT~1») resolvería a una carpeta protegida sin pasar por la lista.
      try {
        assertCanonicalProjectPath(projectRoot, absPath);
      } catch {
        throw new Error(`[work-queue:unsafe-path] La ruta "${rawRelative}" usa un alias del sistema de archivos.`);
      }
      const stat = lstatSync(absPath);
      if (!stat.isFile() || stat.isSymbolicLink()) {
        throw new Error(`[work-queue:symlink-rejected] El archivo debe ser regular (sin symlinks): ${segments.join('/')}`);
      }
    }
    return { absPath, relPath: segments.join('/') };
  }

  private captureRestorePointFiles(input: {
    restorePointId: string;
    queueItemId: string;
    projectId: string;
    projectRoot: string;
    relativePaths: string[];
    label: string;
    allowMissing: boolean;
  }): TaskRestorePointManifest {
    // Todas las rutas se validan antes de crear la carpeta del punto: un rechazo no deja copias a medias.
    const deduped = new Map<string, { absPath: string; relPath: string }>();
    for (const rawRel of input.relativePaths) {
      const resolved = this.resolveSafeProjectFile(input.projectRoot, rawRel);
      const key = process.platform === 'win32' ? resolved.relPath.toLowerCase() : resolved.relPath;
      deduped.set(key, resolved);
    }

    const baseDir = join(this.dataRoot, 'work-queue');
    mkdirSync(baseDir, { recursive: true });
    assertPlainDirectory(baseDir);
    mkdirSync(this.restorePointsRoot, { recursive: true });
    assertPlainDirectory(this.restorePointsRoot);

    const pointDir = join(this.restorePointsRoot, input.restorePointId);
    const filesDir = join(pointDir, 'files');
    ensurePlainDirectory(filesDir);
    assertPlainDirectory(pointDir);
    assertPlainDirectory(filesDir);

    let totalBytes = 0;
    const entries: RestorePointFileEntry[] = [];
    for (const { absPath, relPath } of deduped.values()) {
      if (!existsSync(absPath)) {
        if (!input.allowMissing) {
          throw new Error(`[work-queue:missing-file] El archivo no existe en disco: ${relPath}`);
        }
        entries.push({
          relativePath: relPath,
          existed: false,
          sha256: null,
          sizeBytes: 0,
          blobRelativePath: null,
        });
        continue;
      }

      const budget = Math.min(restorePointLimits.maxFileBytes, restorePointLimits.maxTotalBytes - totalBytes);
      let file;
      try {
        file = hashAndReadBoundedFileByFd(absPath, budget, { projectRoot: input.projectRoot });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ERR_FILE_TOO_LARGE') {
          const detail = budget < restorePointLimits.maxFileBytes
            ? 'El punto de restauración supera el tope total de 10 MB.'
            : `"${relPath}" supera el tope de 2 MB por archivo.`;
          throw new Error('[work-queue:size-limit] ' + detail, { cause: error });
        }
        throw error;
      }
      const { content, sha256: digest } = file;
      const blobRel = join('files', relPath).split(sep).join('/');
      const blobAbs = resolve(pointDir, 'files', ...relPath.split('/'));
      ensurePlainDirectory(dirname(blobAbs));
      writeBytesAtomic(blobAbs, content);

      totalBytes += content.byteLength;
      entries.push({
        relativePath: relPath,
        existed: true,
        sha256: digest,
        sizeBytes: content.byteLength,
        blobRelativePath: blobRel,
      });
    }

    const baseManifest: Omit<TaskRestorePointManifest, 'manifestSha256'> = {
      restorePointId: input.restorePointId,
      schemaVersion: 1,
      queueItemId: input.queueItemId,
      projectId: input.projectId,
      projectRoot: input.projectRoot,
      label: input.label,
      createdAt: this.now().toISOString(),
      totalBytes,
      files: entries,
    };
    const manifest: TaskRestorePointManifest = {
      ...baseManifest,
      manifestSha256: computeRestoreManifestDigest(baseManifest),
    };
    writeProjectState(join(pointDir, 'manifest.json'), manifest);
    return manifest;
  }

  async getSnapshot(projectId?: string): Promise<WorkQueueSnapshot> {
    return this.withLock(db => this.toSnapshot(this.loadState(db), projectId));
  }

  async enqueueTask(
    input: EnqueueWorkItemInput,
  ): Promise<{ snapshot: WorkQueueSnapshot; item: WorkQueueItem }> {
    return this.withLock(db => this.enqueueLocked(db, input));
  }

  private enqueueLocked(db: DatabaseSync, input: EnqueueWorkItemInput): { snapshot: WorkQueueSnapshot; item: WorkQueueItem } {
    const projectId = input.projectId?.trim();
    const title = input.title?.trim();
    const worktreeKey = input.worktreeKey?.trim();
    const priority = input.priority ?? 'normal';

    if (!projectId) throw new Error('Indica el proyecto de la tarea en cola.');
    if (!title || title.length > 200) {
      throw new Error('Indica un título válido (1–200 caracteres) para la tarea en cola.');
    }
    if (!worktreeKey || worktreeKey.length > 200 || /[\u0000-\u001f]/.test(worktreeKey)) {
      throw new Error('Indica un worktreeKey válido para coordinar bloqueos de trabajo.');
    }
    if (!PRIORITY_SET.has(priority)) {
      throw new Error(`Prioridad de cola inválida: ${String(priority)}`);
    }
    if (!VALID_AGENTS.has(input.assignedAgent)) {
      throw new Error(`Agente asignado inválido: ${String(input.assignedAgent)}`);
    }

    const state = this.loadState(db);
    const id = input.id?.trim() || `wq-${Date.now()}-${randomUUID().slice(0, 6)}`;
    if (!/^[a-zA-Z0-9._-]+$/.test(id) || id.length > 100) {
      throw new Error('Identificador de tarea en cola inválido.');
    }
    if (state.items.some(item => item.id === id)) {
      throw new Error(`Ya existe una tarea en cola con el identificador ${id}.`);
    }

    const dependsOn = Array.isArray(input.dependsOn)
      ? [...new Set(input.dependsOn.map(d => d.trim()).filter(Boolean))]
      : [];
    const byId = new Map(state.items.map(item => [item.id, item]));
    for (const depId of dependsOn) {
      if (depId === id || !byId.has(depId)) {
        throw new Error(`Dependencia inválida o inexistente en cola: ${depId}`);
      }
    }

    const depsCompleted = dependsOn.every(depId => byId.get(depId)?.status === 'completed');
    const nowIso = this.now().toISOString();
    const item: WorkQueueItem = {
      id,
      projectId,
      taskId: input.taskId?.trim() || null,
      title,
      priority,
      dependsOn,
      worktreeKey,
      assignedAgent: input.assignedAgent,
      status: depsCompleted ? 'ready' : 'queued',
      incompleteWork: false,
      waitReason: null,
      resultNote: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      startedAt: null,
      finishedAt: null,
    };

    state.items.push(item);
    const snapshot = this.saveState(state);
    return { snapshot, item: structuredClone(item) };
  }

  async claimNextReady(input: ClaimNextReadyInput = {}): Promise<ClaimNextReadyResult> {
    return this.withLock(db => this.claimLocked(db, input));
  }

  private claimLocked(db: DatabaseSync, input: ClaimNextReadyInput): ClaimNextReadyResult {
    const state = this.loadState(db);
    this.recomputeQueuedReadiness(state);

    const filterWorktree = input.worktreeKey?.trim() || null;
    const filterAgent = input.agentId ?? null;
    if (filterAgent && !VALID_AGENTS.has(filterAgent)) {
      throw new Error(`Agente inválido para reclamar cola: ${String(filterAgent)}`);
    }

    const runningWorktrees = new Set(
      state.items.filter(item => item.status === 'running').map(item => item.worktreeKey),
    );
    const activeLeases = this.activeLeases(db);

    const matchingReady = state.items.filter(
      item =>
        item.status === 'ready' &&
        (!filterWorktree || item.worktreeKey === filterWorktree) &&
        (!filterAgent || item.assignedAgent === filterAgent),
    );

    const claimable = matchingReady
      .filter(item => !runningWorktrees.has(item.worktreeKey) && !activeLeases.some(row =>
        row.workspaceId === item.worktreeKey || this.samePhysicalProject(item, String(row.projectRoot))))
      .filter(item => !input.lease || !state.items.some(other => other.status === 'running' && !other.leaseOwner &&
        this.samePhysicalProject(other, this.resolveProjectRoot(item.projectId))))
      .sort(
        (a, b) =>
          PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
          a.createdAt.localeCompare(b.createdAt) ||
          a.id.localeCompare(b.id),
      );

    if (claimable.length === 0) {
      const blockedByRunningWorktree = matchingReady.length > 0;
      const snapshot = this.saveState(state);
      return {
        snapshot,
        claimed: null,
        blockedByRunningWorktree,
        reason: blockedByRunningWorktree
          ? 'Existe trabajo activo (running) en el mismo worktreeKey; espera a que finalice o quede en espera.'
          : 'No hay tareas listas que cumplan sus dependencias.',
      };
    }

    const target = claimable[0]!;
    const lease = input.lease ? acquireLease(db, { ...input.lease, workspaceId: target.worktreeKey,
      agentId: target.assignedAgent, projectRoot: this.resolveProjectRoot(target.projectId) }, this.now().getTime(), this.maxHeavyJobs) : undefined;
    if (lease) target.leaseOwner = { workspaceId: lease.workspaceId, runId: lease.runId, agentId: lease.agentId };
    const nowIso = this.now().toISOString();
    target.status = 'running';
    target.incompleteWork = false;
    target.waitReason = null;
    target.startedAt ??= nowIso;
    target.updatedAt = nowIso;

    const snapshot = this.saveState(state);
    return {
      snapshot,
      claimed: structuredClone(target),
      ...(lease && { lease }),
      blockedByRunningWorktree: false,
      reason: `Tarea "${target.title}" reclamada en ${target.worktreeKey}.`,
    };
  }

  async updateTaskStatus(
    input: UpdateWorkItemStatusInput,
  ): Promise<{ snapshot: WorkQueueSnapshot; item: WorkQueueItem }> {
    return this.withLock(db => this.updateLocked(db, input));
  }

  private updateLocked(db: DatabaseSync, input: UpdateWorkItemStatusInput): { snapshot: WorkQueueSnapshot; item: WorkQueueItem } {
    if (!STATUS_SET.has(input.status)) {
      throw new Error(`Estado de tarea en cola inválido: ${String(input.status)}`);
    }

    const state = this.loadState(db);
    const item = state.items.find(row => row.id === input.queueItemId);
    if (!item) throw new Error(`Tarea en cola no encontrada: ${input.queueItemId}`);
    this.verifyItemLease(db, item, input.lease);

    const byId = new Map(state.items.map(row => [row.id, row]));
    if (
      (input.status === 'running' || input.status === 'ready' || input.status === 'completed') &&
      !item.dependsOn.every(depId => byId.get(depId)?.status === 'completed')
    ) {
      throw new Error(
        `[work-queue:unmet-dependencies] La tarea "${item.title}" tiene dependencias sin completar.`,
      );
    }

    if (
      input.status === 'running' &&
      state.items.some(
        other => other.id !== item.id && other.worktreeKey === item.worktreeKey && other.status === 'running',
      )
    ) {
      throw new Error(
        `[work-queue:worktree-busy] Ya existe otra tarea en estado running sobre el worktreeKey "${item.worktreeKey}".`,
      );
    }

    const nowIso = this.now().toISOString();
    item.status = input.status;
    item.incompleteWork = isWaitingStatus(input.status);
    item.waitReason = item.incompleteWork
      ? input.waitReason?.trim() || `En espera (${input.status})`
      : null;
    if (input.resultNote !== undefined) {
      item.resultNote = input.resultNote.trim() || null;
    }
    if (input.status === 'running') {
      item.startedAt ??= nowIso;
    }
    if (input.status === 'completed' || input.status === 'failed' || input.status === 'cancelled') {
      item.finishedAt = nowIso;
      if (item.leaseOwner && input.lease) releaseLease(db, input.lease, this.now().getTime());
    }
    item.updatedAt = nowIso;

    if (input.status === 'completed') {
      this.recomputeQueuedReadiness(state);
    }

    const snapshot = this.saveState(state);
    return { snapshot, item: structuredClone(item) };
  }

  async createTaskRestorePoint(
    input: CreateTaskRestorePointInput,
  ): Promise<{ snapshot: WorkQueueSnapshot; restorePoint: TaskRestorePointManifest }> {
    return this.withLock(db => this.createRestorePointLocked(db, input));
  }

  private createRestorePointLocked(db: DatabaseSync, input: CreateTaskRestorePointInput): { snapshot: WorkQueueSnapshot; restorePoint: TaskRestorePointManifest } {
    if (!Array.isArray(input.relativePaths) || input.relativePaths.length === 0) {
      throw new Error('Indica al menos una ruta relativa dentro del proyecto para el punto de restauración.');
    }

    const state = this.loadState(db);
    const item = state.items.find(row => row.id === input.queueItemId);
    if (!item) throw new Error(`Tarea en cola no encontrada: ${input.queueItemId}`);

    const projectRoot = this.resolveProjectRoot(item.projectId, input.projectRoot);
    this.verifyItemLease(db, item, input.lease);
    this.verifyProjectLease(db, projectRoot, input.lease);
    const stamp = this.now().toISOString().replace(/[:.]/g, '-');
    const restorePointId = `rp-${stamp}-${randomBytes(3).toString('hex')}`;
    const label = input.label?.trim() || `Checkpoint de ${item.title}`;

    const restorePoint = this.captureRestorePointFiles({
      restorePointId,
      queueItemId: item.id,
      projectId: item.projectId,
      projectRoot,
      relativePaths: input.relativePaths,
      label,
      allowMissing: false,
    });

    state.restorePoints.unshift(restorePoint);
    const snapshot = this.saveState(state);
    return { snapshot, restorePoint: structuredClone(restorePoint) };
  }

  async restoreTaskPoint(
    input: RestoreTaskPointInput,
  ): Promise<{ snapshot: WorkQueueSnapshot; result: RestoreTaskPointResult }> {
    return this.withLock(db => this.restoreLocked(db, input));
  }

  private restoreLocked(db: DatabaseSync, input: RestoreTaskPointInput): { snapshot: WorkQueueSnapshot; result: RestoreTaskPointResult } {
    const id = input.restorePointId?.trim();
    if (!id || !/^[a-zA-Z0-9._-]+$/.test(id)) {
      throw new Error(`Identificador de punto de restauración inválido: ${String(input.restorePointId)}`);
    }

    const state = this.loadState(db);
    const record = state.restorePoints.find(rp => rp.restorePointId === id);
    if (!record) throw new Error(`Punto de restauración no encontrado: ${id}`);

    const pointDir = join(this.restorePointsRoot, id);
    const manifestPath = join(pointDir, 'manifest.json');
    assertPlainDirectory(this.restorePointsRoot);
    assertPlainDirectory(pointDir);
    assertPlainFile(manifestPath);
    if (!existsSync(manifestPath)) {
      throw new Error(`Falta el manifiesto del punto de restauración ${id}.`);
    }

    const manifest = JSON.parse(readBoundedFileByFd(manifestPath, maxProjectStateBytes, { projectRoot: pointDir }).toString('utf8')) as TaskRestorePointManifest;
    const expectedManifestDigest = computeRestoreManifestDigest({
      restorePointId: manifest.restorePointId,
      schemaVersion: manifest.schemaVersion,
      queueItemId: manifest.queueItemId,
      projectId: manifest.projectId,
      projectRoot: manifest.projectRoot,
      label: manifest.label,
      createdAt: manifest.createdAt,
      totalBytes: manifest.totalBytes,
      files: manifest.files,
    });
    if (expectedManifestDigest !== manifest.manifestSha256) {
      throw new Error(
        `[work-queue:tampered-restore-point] Manifiesto alterado en ${id} (manifestSha256 inválido).`,
      );
    }

    // Verify all stored blobs and SHA-256 BEFORE touching project files.
    const verifiedBlobs = new Map<string, Buffer>();
    let remainingBytes: number = restorePointLimits.maxTotalBytes;
    for (const entry of manifest.files) {
      if (!entry.existed) continue;
      if (!entry.blobRelativePath || !entry.sha256) {
        throw new Error(`Entrada incompleta en manifiesto ${id}: ${entry.relativePath}`);
      }
      const blobPath = resolve(pointDir, ...entry.blobRelativePath.split('/'));
      if (!isPathWithinRoot(pointDir, blobPath)) {
        throw new Error(`Ruta de blob inválida en ${id}: ${entry.blobRelativePath}`);
      }
      assertNoSymlinkSegments(blobPath, { allowMissingSuffix: true });
      assertPlainFile(blobPath);
      if (!existsSync(blobPath)) {
        throw new Error(`Falta el archivo respaldado en ${id}: ${entry.relativePath}`);
      }
      let blob;
      try {
        blob = hashAndReadBoundedFileByFd(blobPath, Math.min(remainingBytes, restorePointLimits.maxFileBytes), { projectRoot: pointDir });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ERR_FILE_TOO_LARGE') {
          throw new Error('[work-queue:tampered-restore-point] El archivo respaldado supera el límite permitido.', { cause: error });
        }
        throw error;
      }
      const { content: bytes, sha256 } = blob;
      remainingBytes -= bytes.length;
      if (bytes.byteLength !== entry.sizeBytes || sha256 !== entry.sha256) {
        throw new Error(
          `[work-queue:tampered-restore-point] Hash SHA-256 corrupto en ${entry.relativePath} dentro de ${id}.`,
        );
      }
      verifiedBlobs.set(entry.relativePath, bytes);
    }

    const projectRoot = this.resolveProjectRoot(
      manifest.projectId,
      input.projectRoot ?? manifest.projectRoot,
    );
    const queueItem = state.items.find(item => item.id === manifest.queueItemId);
    if (!queueItem) throw new Error('Unknown restore-point task');
    this.verifyItemLease(db, queueItem, input.lease);
    this.verifyProjectLease(db, projectRoot, input.lease);

    // Validate all destination paths against traversal and symlinks before capturing pre-restore.
    const destinationMap = new Map<string, string>();
    for (const entry of manifest.files) {
      const { absPath, relPath } = this.resolveSafeProjectFile(projectRoot, entry.relativePath);
      destinationMap.set(entry.relativePath, absPath);
      if (relPath !== entry.relativePath) {
        destinationMap.set(relPath, absPath);
      }
    }

    const stamp = this.now().toISOString().replace(/[:.]/g, '-');
    const preRestorePointId = `pre-restore-${stamp}-${randomBytes(3).toString('hex')}`;
    const preRestoreManifest = this.captureRestorePointFiles({
      restorePointId: preRestorePointId,
      queueItemId: manifest.queueItemId,
      projectId: manifest.projectId,
      projectRoot,
      relativePaths: manifest.files.map(file => file.relativePath),
      label: `Pre-restauración automática (${id})`,
      allowMissing: true,
    });

    // El punto previo se registra antes de la primera escritura: si un archivo queda
    // bloqueado a media restauración, el respaldo sigue listado y se puede deshacer.
    state.restorePoints.unshift(preRestoreManifest);
    const snapshot = this.saveState(state);

    let restoredFiles = 0;
    let currentPath = '';
    const touched = new Set<string>();
    const targetKey = (absPath: string) => (process.platform === 'win32' ? absPath.toLowerCase() : absPath);
    try {
      for (const entry of manifest.files) {
        currentPath = entry.relativePath;
        const absTarget = destinationMap.get(entry.relativePath)!;
        if (!entry.existed) {
          assertNoSymlinkSegments(absTarget, { allowMissingSuffix: true });
          const current = lstatSync(absTarget, { throwIfNoEntry: false });
          if (current) {
            if (!current.isFile() || current.nlink !== 1) throw new Error('[work-queue:unsafe-path] El destino dejó de ser un archivo regular único.');
            unlinkSync(absTarget);
            touched.add(targetKey(absTarget));
            restoredFiles++;
          }
          continue;
        }
        const bytes = verifiedBlobs.get(entry.relativePath)!;
        ensurePlainDirectory(dirname(absTarget));
        writeBytesAtomic(absTarget, bytes);
        touched.add(targetKey(absTarget));
        if (hashBoundedFileByFd(absTarget, restorePointLimits.maxFileBytes, { projectRoot }).sha256 !== entry.sha256) {
          throw new Error(`Verificación SHA-256 post-escritura falló en ${entry.relativePath}.`);
        }
        restoredFiles++;
      }
    } catch (error) {
      // Reversión de mejor esfuerzo: solo los archivos que esta restauración llegó a cambiar.
      const prePointDir = join(this.restorePointsRoot, preRestorePointId);
      const notReverted: string[] = [];
      for (const previous of preRestoreManifest.files) {
        const absTarget = destinationMap.get(previous.relativePath);
        if (!absTarget || !touched.has(targetKey(absTarget))) continue;
        try {
          assertNoSymlinkSegments(absTarget, { allowMissingSuffix: true });
          if (!previous.existed || !previous.blobRelativePath) {
            const current = lstatSync(absTarget, { throwIfNoEntry: false });
            if (current) {
              if (!current.isFile() || current.nlink !== 1) throw new Error('unsafe');
              unlinkSync(absTarget);
            }
            continue;
          }
          const blobPath = resolve(prePointDir, ...previous.blobRelativePath.split('/'));
          const blob = hashAndReadBoundedFileByFd(blobPath, restorePointLimits.maxFileBytes, { projectRoot: prePointDir });
          if (blob.sha256 !== previous.sha256) throw new Error('blob');
          ensurePlainDirectory(dirname(absTarget));
          writeBytesAtomic(absTarget, blob.content);
        } catch {
          notReverted.push(previous.relativePath);
        }
      }
      const cause = error instanceof Error ? error.message : String(error);
      const outcome = notReverted.length === 0
        ? `Los ${touched.size} archivo(s) ya escritos se devolvieron a su estado anterior.`
        : `No se pudo revertir ${notReverted.length} archivo(s) (${notReverted.slice(0, 5).join(', ')}); el proyecto quedó restaurado a medias.`;
      throw new Error(
        `[work-queue:restore-incomplete] La restauración de ${id} se interrumpió en "${currentPath}": ${cause} ${outcome} ` +
        `El estado previo está guardado en el punto ${preRestorePointId}.`,
        { cause: error },
      );
    }

    const restoredAt = this.now().toISOString();
    return {
      snapshot,
      result: {
        restorePointId: id,
        preRestorePointId,
        restoredAt,
        restoredFiles,
        detail: `Restaurados ${restoredFiles} archivo(s) verificados por SHA-256 desde ${id} (respaldo previo ${preRestorePointId}).`,
      },
    };
  }

  private verifyProjectLease(db: DatabaseSync, root: string, proof?: LeaseProof): void {
    const canonical = realpathSync.native(root);
    const key = process.platform === 'win32' ? canonical.toLowerCase() : canonical;
    const row = db.prepare('SELECT fencingToken FROM workspace_leases WHERE projectRoot=? AND released=0 AND expiresAt>?')
      .get(key, this.now().getTime());
    if (row || proof) {
      if (!proof || row?.fencingToken !== proof.fencingToken) throw new Error('lease does not authorize project root');
      requireLease(db, proof, this.now().getTime());
    }
  }
}
