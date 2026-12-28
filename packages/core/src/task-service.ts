import { createHash, randomUUID } from 'node:crypto';
import { dirname, isAbsolute, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { validateRunEvent, type AgentEvent } from '../../contracts/src/event.ts';
import { evidenceStatuses, isRunOperationKey, type CreateTaskInput, type Evidence, type Run, type RunCheckpoint,
  type ProjectDispatchReceipt, type RunControls, type RunOperation, type RunStatus, type Task, type TaskSpec, type UpdateTaskInput, type WorkScope } from '../../contracts/src/task.ts';
import { validateStartRunRequest, type StartRunRequest } from '../../contracts/src/agent.ts';
import { toLeaseProof, type LeaseProof, type WorkspaceLease } from '../../contracts/src/work-queue.ts';
import { getLease, harnessDatabasePath, openHarnessDatabase, requireLease } from '../../storage/src/harness-store.ts';
import { readBoundedProjectFile } from './workflow-studio-service.ts';
import { resolveGitExecutable, SAFE_GIT_BASE_ARGS } from './project-git.ts';
import { buildCleanGitEnv } from './security-primitives.ts';
import { migrate, transaction } from '../../storage/src/migrations/index.ts';
import { openTaskDatabase } from '../../storage/src/open-database.ts';

const terminal = new Set<RunStatus>(['succeeded', 'failed', 'interrupted', 'cancelled']);
const active: RunStatus[] = ['running', 'waiting-input', 'waiting-approval', 'waiting-quota', 'verifying'];

// The observer may read provider state. It must never resume a run or retry an external effect.
type ObserveRun = (run: Readonly<Run>) => Promise<{ status: RunStatus; observationId: string } | null>;

const runFields = '1 AS schemaVersion, runs.id, taskId, profileId, nativeSessionId, status, revision';

const textId = (v: unknown) => typeof v === 'string' && !!v.trim() && v.length <= 2048;
const hash = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);

class StaleEvidenceError extends Error {
  readonly caseId: string;
  constructor(caseId: string) {
    super('required evidence is missing, stale or not passed');
    this.caseId = caseId;
  }
}

function matchesLeaseSource(lease: WorkspaceLease, evidence: Omit<Evidence, 'stale'>): boolean {
  if (lease.stale || (lease.baseVersion !== null && lease.baseVersion !== evidence.examinedVersion)) return false;
  try {
    if (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(evidence.examinedVersion)) {
      const git = resolveGitExecutable(lease.projectRoot);
      if (!git) return false;
      const head = execFileSync(git, [...SAFE_GIT_BASE_ARGS, '-C', lease.projectRoot, 'rev-parse', '--verify', 'HEAD'], {
         cwd: dirname(git), encoding: 'utf8', timeout: 3000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
        env: buildCleanGitEnv(),
        // rev-parse --verify HEAD emite solo el hash (40/64 bytes); la clase es síncrona (DatabaseSync),
        // así que se acepta el bloqueo acotado por timeout y se acota la salida con maxBuffer pequeño.
        maxBuffer: 128,
      }).trim();
      if (head.toLowerCase() !== evidence.examinedVersion.toLowerCase()) return false;
    }
    if (!evidence.sourceRelativePath) return lease.baseSha256 !== null && evidence.sourceSha256 === lease.baseSha256;
    if (isAbsolute(evidence.sourceRelativePath)) return false;
    const path = resolve(lease.projectRoot, evidence.sourceRelativePath);
    const contents = readBoundedProjectFile(lease.projectRoot, path, 64 * 1024 * 1024);
    return createHash('sha256').update(contents).digest('hex') === evidence.sourceSha256;
  } catch { return false; }
}

function taskSpec(input: CreateTaskInput | TaskSpec): TaskSpec {
  const { objective, acceptanceCriteria, dependencies, priority, assignee, acceptancePolicy, completed, completedAt } = input;
  if ((objective !== undefined && !textId(objective)) || (assignee !== undefined && !textId(assignee)) ||
      (priority !== undefined && !['low', 'normal', 'high', 'urgent'].includes(priority)) ||
      (acceptancePolicy !== undefined && !['required-criteria', 'human-review'].includes(acceptancePolicy)) ||
      (completed !== undefined && typeof completed !== 'boolean') ||
      (completedAt !== undefined && completedAt !== null && !textId(completedAt)) ||
      (dependencies !== undefined && (!Array.isArray(dependencies) || !dependencies.every(textId))) ||
      (acceptanceCriteria !== undefined && (!Array.isArray(acceptanceCriteria) ||
        !acceptanceCriteria.every(c => c && textId(c.id) && textId(c.description) && typeof c.required === 'boolean') ||
        new Set(acceptanceCriteria.map(c => c.id)).size !== acceptanceCriteria.length))) throw new Error('invalid task specification');
  return {
    objective,
    acceptanceCriteria: acceptanceCriteria?.map(({ id, description, required }) => ({ id, description, required })),
    dependencies,
    priority,
    assignee,
    acceptancePolicy,
    ...(completed !== undefined ? { completed } : {}),
    ...(completedAt !== undefined ? { completedAt } : {}),
  };
}

export class TaskService {
  private readonly database: DatabaseSync;
  private readonly observeRun: ObserveRun;
  private readonly harnessPath: string;
  private harness?: DatabaseSync;
  private readonly sharedHarness: boolean;
  private readonly listeners = new Set<(event: AgentEvent) => void>();
  private readonly pendingObservations = new Map<string, Promise<Run>>();

  constructor(path: string, observeRun: ObserveRun = async () => null, harness?: DatabaseSync) {
    this.harnessPath = harnessDatabasePath(path);
    this.harness = harness;
    this.sharedHarness = harness !== undefined;
    this.database = openTaskDatabase(path);
    this.observeRun = observeRun;
    try {
      migrate(this.database);
    } catch (error) {
      this.database.close();
      throw error;
    }
  }

  createTask(input: CreateTaskInput): Task {
    const { title, workspaceId } = input;
    if (!title.trim() || title.length > 180 || !workspaceId.trim() || workspaceId.length > 180) {
      throw new Error('invalid task');
    }
    const spec = JSON.stringify(taskSpec(input));
    const task: Task = { schemaVersion: 1, id: randomUUID(), title: title.trim(), workspaceId, createdAt: new Date().toISOString(), ...JSON.parse(spec) };
    // Write the extra fields before publishing the task. An interrupted write can only leave an unreachable UUID.
    if (spec !== '{}') this.store().prepare('INSERT INTO task_specs VALUES (?, ?)').run(task.id, spec);
    this.database.prepare('INSERT INTO tasks (id, title, workspaceId, createdAt) VALUES (?, ?, ?, ?)')
      .run(task.id, task.title, task.workspaceId, task.createdAt);
    return task;
  }

  listTasks(workspaceId: string): Task[] {
    return (this.database.prepare(
      'SELECT 1 AS schemaVersion, id, title, workspaceId, createdAt FROM tasks WHERE workspaceId = ? ORDER BY createdAt DESC, id',
    ).all(workspaceId) as unknown as Task[]).map(task => this.withSpec(task));
  }

  getTask(taskId: string): Task | undefined {
    const row = this.database.prepare(
      'SELECT 1 AS schemaVersion, id, title, workspaceId, createdAt FROM tasks WHERE id = ?',
    ).get(taskId) as unknown as Task | undefined;
    return row ? this.withSpec(row) : undefined;
  }

  updateTask(taskId: string, patch: UpdateTaskInput): Task {
    if (!textId(taskId) || !patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new Error('invalid task update');
    }
    const existing = this.getTask(taskId);
    if (!existing) throw new Error('unknown task');

    if (patch.title !== undefined) {
      if (typeof patch.title !== 'string' || !patch.title.trim() || patch.title.length > 180) {
        throw new Error('invalid task title');
      }
      this.database.prepare('UPDATE tasks SET title = ? WHERE id = ?').run(patch.title.trim(), taskId);
    }

    if (patch.completed !== undefined || patch.objective !== undefined) {
      if (patch.completed !== undefined && typeof patch.completed !== 'boolean') {
        throw new Error('invalid task completed flag');
      }
      if (patch.objective !== undefined && typeof patch.objective !== 'string') {
        throw new Error('invalid task objective');
      }
      const trimmedObjective = patch.objective !== undefined ? patch.objective.trim() : existing.objective;
      const nextCompleted = patch.completed !== undefined ? patch.completed : existing.completed;
      const nextCompletedAt =
        patch.completed === true
          ? new Date().toISOString()
          : patch.completed === false
            ? null
            : existing.completedAt;
      const mergedSpec = taskSpec({
        ...existing,
        objective: trimmedObjective ? trimmedObjective : undefined,
        completed: nextCompleted,
        completedAt: nextCompletedAt,
      });
      const encoded = JSON.stringify(mergedSpec);
      if (encoded === '{}') {
        this.existingStore()?.prepare('DELETE FROM task_specs WHERE taskId = ?').run(taskId);
      } else {
        this.store()
          .prepare('INSERT INTO task_specs VALUES (?, ?) ON CONFLICT(taskId) DO UPDATE SET spec = excluded.spec')
          .run(taskId, encoded);
      }
    }

    return this.getTask(taskId)!;
  }

  deleteTask(taskId: string): { deleted: boolean } {
    if (!textId(taskId)) throw new Error('invalid task');
    const hasRuns = this.database.prepare('SELECT 1 FROM runs WHERE taskId = ?').get(taskId);
    if (hasRuns) throw new Error('cannot delete a task with recorded runs');
    this.existingStore()?.prepare('DELETE FROM task_specs WHERE taskId = ?').run(taskId);
    const result = this.database.prepare('DELETE FROM tasks WHERE id = ?').run(taskId);
    return { deleted: result.changes > 0 };
  }

  /** Full source snapshot; workspace identifiers remain opaque, including legacy values. */
  listAllTasks(): Task[] {
    return (this.database.prepare(
      'SELECT 1 AS schemaVersion, id, title, workspaceId, createdAt FROM tasks ORDER BY createdAt DESC, id',
    ).all() as unknown as Task[]).map(task => this.withSpec(task));
  }

  createRunFromRequest(request: StartRunRequest): Run {
    validateStartRunRequest(request);
    return this.createRun(request.taskId, request.profileId, null, {
      workspaceId: request.workspaceId, contextBundleId: request.contextBundleId,
      maxTurns: request.limits.maxTurns ?? 1, maxRepairCycles: request.limits.maxRepairCycles ?? 0,
    });
  }

  createRun(taskId: string, profileId: string, nativeSessionId: string | null, controls?: RunControls): Run {
    const id = randomUUID();
    if (controls) {
      const { workspaceId, contextBundleId, maxTurns, maxRepairCycles } = controls;
      const task = this.database.prepare('SELECT workspaceId FROM tasks WHERE id=?').get(taskId);
      if (!task || workspaceId !== task.workspaceId || !textId(contextBundleId) ||
          !Number.isSafeInteger(maxTurns) || maxTurns < 1 || !Number.isSafeInteger(maxRepairCycles) || maxRepairCycles < 0) {
        throw new Error('invalid run controls');
      }
      this.store().prepare('INSERT INTO run_controls VALUES (?,?)').run(id, JSON.stringify({ workspaceId, contextBundleId, maxTurns, maxRepairCycles }));
    }
    this.database.prepare(
      'INSERT INTO runs (id, taskId, profileId, nativeSessionId, status) VALUES (?, ?, ?, ?, ?)',
    ).run(id, taskId, profileId, nativeSessionId, 'queued');
    return this.readRun(id);
  }

  getRun(runId: string): Run {
    return this.readRun(runId);
  }

  findRun(runId: string): Run | undefined {
    const row = this.database.prepare(`SELECT ${runFields} FROM runs WHERE id=?`).get(runId);
    return row ? this.withCheckpoint(row as unknown as Run) : undefined;
  }

  /** Publish the task and run together after the controls are durable, under the caller's workspace lease. */
  createProjectDispatchRun(title: string, proof: LeaseProof, contextBundleId: string, requestSha256: string): Run {
    const { runId, workspaceId, agentId } = proof;
    if (!title.trim() || title.length > 180 || !hash(requestSha256) ||
        !/^sha256:[0-9a-f]{64}$/.test(contextBundleId)) throw new Error('invalid dispatch controls');
    const controls: RunControls = { workspaceId, contextBundleId, dispatchRequestSha256: requestSha256,
      maxTurns: 1, maxRepairCycles: 0 };
    const db = this.store();
    transaction(db, () => {
      requireLease(db, proof, Date.now());
      const json = JSON.stringify(controls);
      const row = db.prepare('SELECT controls FROM run_controls WHERE runId=?').get(runId);
      if (row && row.controls !== json) throw new Error('conflicting dispatch context');
      if (!row) db.prepare('INSERT INTO run_controls VALUES (?,?)').run(runId, json);
    });
    return transaction(db, () => {
      requireLease(db, proof, Date.now());
      return transaction(this.database, () => {
        const existing = this.findRun(runId);
        if (existing) {
          if (existing.profileId !== agentId || existing.controls?.workspaceId !== workspaceId) throw new Error('conflicting dispatch identity');
          return existing;
        }
        const taskId = randomUUID();
        this.database.prepare('INSERT INTO tasks (id,title,workspaceId,createdAt) VALUES (?,?,?,?)')
          .run(taskId, title, workspaceId, new Date().toISOString());
        this.database.prepare('INSERT INTO runs (id,taskId,profileId,status) VALUES (?,?,?,?)').run(runId, taskId, agentId, 'queued');
        return this.readRun(runId);
      });
    });
  }

  projectDispatchReceipts(workspaceId: string, profileId: string, limit: number): ProjectDispatchReceipt[] {
    const rows = this.database.prepare(`SELECT ${runFields}, tasks.createdAt FROM runs JOIN tasks ON runs.taskId=tasks.id
      WHERE tasks.workspaceId=? AND runs.profileId=? AND runs.id LIKE 'desktop:%'
      ORDER BY tasks.createdAt DESC, runs.id LIMIT ?`).all(workspaceId, profileId, limit);
    return rows.flatMap(row => {
      const run = this.withCheckpoint(row as unknown as Run);
      return run.controls?.dispatchRequestSha256 ? [{ runId: run.id, taskId: run.taskId, status: run.status,
        createdAt: String(row.createdAt), unconfirmed: run.checkpoint?.waitReason === 'unconfirmed' }] : [];
    });
  }

  bindNativeSession(runId: string, nativeSessionId: string, proof?: LeaseProof): Run {
    if (!textId(nativeSessionId)) throw new Error('invalid native session ID');
    this.guarded(runId, proof, db => {
      const run = this.readRun(runId);
      if (run.nativeSessionId && run.nativeSessionId !== nativeSessionId) throw new Error('run already has a native session');
      if (db.prepare('SELECT 1 FROM workspace_leases WHERE nativeSessionId=? AND runId<>? AND released=0 AND expiresAt>?')
        .get(nativeSessionId, runId, Date.now())) throw new Error('native session already leased');
      if (proof) {
        const claim = db.prepare('UPDATE workspace_leases SET nativeSessionId=? WHERE fencingToken=? AND (nativeSessionId IS NULL OR nativeSessionId=?)')
          .run(nativeSessionId, proof.fencingToken, nativeSessionId);
        if (!claim.changes) throw new Error('lease already bound to another session');
      }
      const previous = db.prepare('SELECT nativeSessionId FROM pending_bindings WHERE runId=?').get(runId);
      if (previous && previous.nativeSessionId !== nativeSessionId) throw new Error('run has a pending session binding');
      if (!previous) db.prepare('INSERT INTO pending_bindings VALUES (?,?)').run(runId, nativeSessionId);
    });
    // Keep the reservation durable across both commits. A retry repairs the projection in tasks.sqlite.
    return this.guarded(runId, proof, db => {
      if (db.prepare('SELECT nativeSessionId FROM pending_bindings WHERE runId=?').get(runId)?.nativeSessionId !== nativeSessionId) {
        const existing = this.readRun(runId);
        if (existing.nativeSessionId === nativeSessionId) return existing;
        throw new Error('missing durable session reservation');
      }
      const updated = this.database.prepare('UPDATE runs SET nativeSessionId=? WHERE id=? AND (nativeSessionId IS NULL OR nativeSessionId=?)')
        .run(nativeSessionId, runId, nativeSessionId);
      if (!updated.changes) throw new Error('run already has a native session');
      db.prepare('DELETE FROM pending_bindings WHERE runId=?').run(runId);
      return this.readRun(runId);
    });
  }

  appendEvent(event: AgentEvent): { inserted: boolean; event: AgentEvent } {
    validateRunEvent(event);
    const result = this.guarded(event.runId, event.lease, () =>
      transaction(this.database, () => this.persistEvent(event)));
    if (result.inserted) this.notify(result.event);
    return result;
  }

  subscribe(listener: (event: AgentEvent) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private notify(event: AgentEvent) {
    for (const listener of this.listeners) {
      try { listener(structuredClone(event)); } catch (error) { process.emitWarning('Run event subscriber failed: ' + String(error)); }
    }
  }

  private store(): DatabaseSync {
    return this.harness ??= openHarnessDatabase(this.harnessPath);
  }

  private existingStore(): DatabaseSync | undefined {
    if (this.harness) return this.harness;
    if (this.harnessPath === ':memory:' || !lstatSync(this.harnessPath, { throwIfNoEntry: false })) return;
    return this.store();
  }

  private withSpec(task: Task): Task {
    const row = this.existingStore()?.prepare('SELECT spec FROM task_specs WHERE taskId=?').get(task.id);
    return row ? { ...task, ...JSON.parse(String(row.spec)) } : task;
  }

  private currentLease(db: DatabaseSync, runId: string, proof: LeaseProof, nativeSessionId?: string): WorkspaceLease {
    const owner = this.database.prepare('SELECT tasks.workspaceId, runs.nativeSessionId FROM tasks JOIN runs ON runs.taskId=tasks.id WHERE runs.id=?').get(runId);
    if (proof.runId !== runId || !owner || owner.workspaceId !== proof.workspaceId) throw new Error('lease belongs to another run or workspace');
    const lease = requireLease(db, proof, Date.now());
    if ((owner.nativeSessionId && lease.nativeSessionId !== owner.nativeSessionId) ||
        (nativeSessionId !== undefined && lease.nativeSessionId !== nativeSessionId)) throw new Error('lease does not protect the native session');
    return lease;
  }

  /** Check immediately before an external dispatch. This operation never renews or modifies a lease. */
  assertCurrentLease(runId: string, proof: LeaseProof, nativeSessionId?: string): void {
    const db = this.existingStore();
    if (!db || !proof) throw new Error('missing lease fencing token');
    if (this.currentLease(db, runId, proof, nativeSessionId).stale) throw new Error('stale workspace baseline');
  }

  private guarded<T>(runId: string, proof: LeaseProof | undefined, write: (db: DatabaseSync) => T): T {
    const db = this.store();
    const result = transaction(db, () => {
      if (proof) {
        this.currentLease(db, runId, proof);
      } else {
        const run = this.database.prepare('SELECT tasks.workspaceId,runs.nativeSessionId FROM runs JOIN tasks ON tasks.id=runs.taskId WHERE runs.id=?').get(runId);
        if (db.prepare('SELECT 1 FROM run_controls WHERE runId=?').get(runId) ||
            db.prepare('SELECT 1 FROM workspace_leases WHERE runId=? OR (released=0 AND expiresAt>? AND (workspaceId=? OR nativeSessionId=?))')
          .get(runId, Date.now(), String(run?.workspaceId ?? ''), typeof run?.nativeSessionId === 'string' ? run.nativeSessionId : null)) {
          throw new Error('lease fencing token required');
        }
      }
      try { return { value: write(db) } as const; } catch (error) {
        if (!(error instanceof StaleEvidenceError)) throw error;
        // The primary event has rolled back. Commit the observed drift independently of its rejected acceptance.
        db.prepare('UPDATE evidences SET stale=1 WHERE runId=? AND caseId=?').run(runId, error.caseId);
        return { error } as const;
      }
    });
    if (result.error) throw result.error;
    return result.value as T;
  }

  saveCheckpoint(runId: string, checkpoint: RunCheckpoint, proof: LeaseProof): Run {
    const { attempt, turnIndex, lastCursor, pendingApprovalId, waitReason, contextBundleId } = checkpoint;
    if (!Number.isSafeInteger(attempt) || attempt < 1 || !Number.isSafeInteger(turnIndex) || turnIndex < 0 ||
        !textId(contextBundleId) || ![lastCursor, pendingApprovalId, waitReason].every(v => v === null || textId(v))) throw new Error('invalid run checkpoint');
    return this.guarded(runId, proof, db => {
      const run = this.readRun(runId);
      if (terminal.has(run.status)) throw new Error('run is terminal');
      if (run.controls && (turnIndex >= run.controls.maxTurns || contextBundleId !== run.controls.contextBundleId)) {
        throw new Error('checkpoint exceeds run controls');
      }
      if (run.checkpoint && (attempt < run.checkpoint.attempt || (attempt === run.checkpoint.attempt && turnIndex < run.checkpoint.turnIndex))) {
        throw new Error('stale checkpoint');
      }
      const json = JSON.stringify({ attempt, turnIndex, lastCursor, pendingApprovalId, waitReason, contextBundleId });
      db.prepare('INSERT INTO run_checkpoints VALUES (?,?) ON CONFLICT(runId) DO UPDATE SET checkpoint=excluded.checkpoint').run(runId, json);
      return this.readRun(runId);
    });
  }

  /** Reserve an external effect durably before dispatch. A duplicate reservation can only observe or reconcile it. */
  prepareRunOperation(runId: string, operation: RunOperation, proof: LeaseProof): 'dispatch' | 'reconcile' | 'completed' {
    const { key, payloadSha256, turnIndex, repairCycle } = operation;
    if (!isRunOperationKey(key) || !hash(payloadSha256) || !Number.isSafeInteger(turnIndex) || turnIndex < 0 ||
        !Number.isSafeInteger(repairCycle) || repairCycle < 0) throw new Error('invalid run operation');
    return this.guarded(runId, proof, db => {
      const old = db.prepare('SELECT * FROM run_operations WHERE runId=? AND operationKey=?').get(runId, key);
      if (old) {
        if (old.payloadSha256 !== payloadSha256 || old.turnIndex !== turnIndex || old.repairCycle !== repairCycle) throw new Error('conflicting operation key');
        return old.completed ? 'completed' : 'reconcile';
      }
      const run = this.readRun(runId);
      if (!run.controls || (run.status !== 'running' && run.status !== 'queued') ||
          turnIndex >= run.controls.maxTurns || repairCycle > run.controls.maxRepairCycles ||
          (run.checkpoint && turnIndex < run.checkpoint.turnIndex)) throw new Error('operation exceeds run controls');
      if (db.prepare('SELECT 1 FROM run_operations WHERE runId=? AND completed=0').get(runId)) {
        throw new Error('reconcile the previous external effect before continuing');
      }
      if (getLease(db, proof.fencingToken).stale) throw new Error('stale workspace baseline');
      if (db.prepare('SELECT 1 FROM run_operations WHERE runId=? AND (turnIndex>? OR (turnIndex=? AND repairCycle>=?))')
        .get(runId, turnIndex, turnIndex, repairCycle)) throw new Error('turn or repair cycle already consumed');
      db.prepare('INSERT INTO run_operations(runId,operationKey,payloadSha256,turnIndex,repairCycle) VALUES (?,?,?,?,?)')
        .run(runId, key, payloadSha256, turnIndex, repairCycle);
      return 'dispatch';
    });
  }

  confirmRunOperation(runId: string, key: string, payloadSha256: string, proof: LeaseProof): void {
    this.guarded(runId, proof, db => {
      if (!db.prepare('UPDATE run_operations SET completed=1 WHERE runId=? AND operationKey=? AND payloadSha256=?')
        .run(runId, key, payloadSha256).changes) throw new Error('unknown external effect');
    });
  }

  recordEvidence(evidence: Omit<Evidence, 'stale'>, proof: LeaseProof): void {
    const { runId, caseId, executor, status, examinedVersion, sourceSha256, sourceRelativePath } = evidence;
    if (![caseId, executor, examinedVersion].every(textId) || !hash(sourceSha256) || !evidenceStatuses.includes(status)) throw new Error('invalid evidence');
    this.guarded(runId, proof, db => {
      if (!matchesLeaseSource(getLease(db, proof.fencingToken), evidence)) throw new Error('stale or unverifiable evidence source');
      db.prepare('INSERT INTO evidences VALUES (?,?,?,?,?,?,?,0) ON CONFLICT(runId,caseId) DO UPDATE SET executor=excluded.executor,status=excluded.status,examinedVersion=excluded.examinedVersion,sourceSha256=excluded.sourceSha256,sourceRelativePath=excluded.sourceRelativePath,stale=0')
        .run(runId, caseId, executor, status, examinedVersion, sourceSha256, sourceRelativePath ?? null);
    });
  }

  reviewEvidence(runId: string, version: string, hashes: Readonly<Record<string, string>>, proof: LeaseProof): Evidence[] {
    if (!textId(version) || !hashes || !Object.values(hashes).every(hash)) throw new Error('invalid source revision');
    return this.guarded(runId, proof, db => {
      const rows = db.prepare('SELECT * FROM evidences WHERE runId=? ORDER BY caseId').all(runId);
      return rows.map(row => {
        const stale = !!row.stale || row.examinedVersion !== version || row.sourceSha256 !== hashes[String(row.caseId)] ||
          !matchesLeaseSource(getLease(db, proof.fencingToken), row as unknown as Evidence);
        if (stale && !row.stale) db.prepare('UPDATE evidences SET stale=1 WHERE runId=? AND caseId=?').run(runId, String(row.caseId));
        return { ...row, sourceRelativePath: row.sourceRelativePath ?? undefined, stale } as unknown as Evidence;
      });
    });
  }

  reconcileRun(runId: string, proof?: LeaseProof): Promise<Run> {
    const key = JSON.stringify([runId, proof?.workspaceId, proof?.agentId, proof?.fencingToken]);
    const current = this.pendingObservations.get(key);
    if (current) return current;
    const observation = this.observeAndPersist(runId, proof).finally(() => this.pendingObservations.delete(key));
    this.pendingObservations.set(key, observation);
    return observation;
  }

  listActiveQuotaActors(): string[] {
    const profiles = this.database.prepare("SELECT DISTINCT profileId FROM runs WHERE status IN ('running','verifying')")
      .all().map(row => String(row.profileId));
    // Use the same verified harness connection as durable runs. A lease may
    // already be active before its task/queue row has been created.
    const leases = this.existingStore()?.prepare('SELECT DISTINCT agentId FROM workspace_leases WHERE released=0 AND expiresAt>?')
      .all(Date.now()).map(row => String(row.agentId)) ?? [];
    return [...new Set([...profiles, ...leases])];
  }

  listPendingWork(scope: WorkScope): Run[] {
    const inWorkspace = scope.workspaceId === undefined ? '' : ' AND tasks.workspaceId = ?';
    const parameters = scope.workspaceId === undefined ? active : [...active, scope.workspaceId];
    const states = active.map(() => '?').join(', ');
    const runs = this.database.prepare(`
      SELECT ${runFields} FROM runs JOIN tasks ON runs.taskId = tasks.id
      WHERE status IN ('queued', ${states})${inWorkspace} ORDER BY runs.id
    `).all(...parameters) as unknown as Run[];
    return runs.map(run => this.withCheckpoint(run));
  }

  close(): void {
    this.listeners.clear();
    if (!this.sharedHarness) this.harness?.close();
    this.database.close();
  }

  private readRun(runId: string): Run {
    const run = this.database.prepare(`SELECT ${runFields} FROM runs WHERE id = ?`).get(runId);
    if (!run) throw new Error('unknown run');
    return this.withCheckpoint(run as unknown as Run);
  }

  private withCheckpoint(run: Run): Run {
    const db = this.existingStore();
    if (!db) return run;
    const row = db.prepare('SELECT checkpoint FROM run_checkpoints WHERE runId=?').get(run.id);
    const controls = db.prepare('SELECT controls FROM run_controls WHERE runId=?').get(run.id);
    return { ...run, ...(row && { checkpoint: JSON.parse(String(row.checkpoint)) }),
      ...(controls && { controls: JSON.parse(String(controls.controls)) }) };
  }

  private persistEvent(event: AgentEvent): { inserted: boolean; event: AgentEvent } {
    const previous = this.database.prepare('SELECT eventJson FROM events WHERE eventId = ?').get(event.eventId);
    if (previous) {
      const stored = JSON.parse(String(previous.eventJson)) as AgentEvent;
      if (stored.runId !== event.runId || stored.taskId !== event.taskId ||
          stored.status !== event.status || stored.actor !== event.actor ||
          stored.correlationId !== event.correlationId || stored.expectedRevision !== event.expectedRevision) {
        throw new Error('conflicting event identifier');
      }
      return { inserted: false, event: stored };
    }
    const run = this.readRun(event.runId);
    if (run.taskId !== event.taskId) throw new Error('event belongs to another task');
    if (run.revision !== event.expectedRevision) throw new Error('stale run event');
    if (run.status !== event.status && (terminal.has(run.status) || event.status === 'queued')) {
      throw new Error('invalid run transition');
    }

    if (event.status === 'succeeded') {
      if (this.store().prepare('SELECT 1 FROM run_operations WHERE runId=? AND completed=0').get(run.id)) {
        throw new Error('cannot accept a run with an unconfirmed external effect');
      }
      const spec = this.store().prepare('SELECT spec FROM task_specs WHERE taskId=?').get(run.taskId);
      const criteria = spec ? JSON.parse(String(spec.spec)) as TaskSpec : undefined;
      if (criteria?.acceptancePolicy === 'human-review') throw new Error('verified human review is required before acceptance');
      const required = criteria?.acceptanceCriteria?.filter(c => c.required) ?? [];
      for (const criterion of required) {
        const evidence = this.store().prepare('SELECT * FROM evidences WHERE runId=? AND caseId=?').get(run.id, criterion.id);
        if (!event.lease || !evidence || evidence.stale || evidence.status !== 'passed') {
          throw new Error('required evidence is missing, stale or not passed');
        }
        if (!matchesLeaseSource(getLease(this.store(), event.lease.fencingToken), evidence as unknown as Evidence)) {
          throw new StaleEvidenceError(criterion.id);
        }
      }
    }
    const persisted: AgentEvent = {
      schemaVersion: 1, payloadVersion: 1, type: 'run.status', eventId: event.eventId,
      correlationId: event.correlationId, taskId: event.taskId, runId: event.runId,
      expectedRevision: event.expectedRevision,
      actor: event.actor, timestamp: event.timestamp, status: event.status,
      ...(event.lease && { lease: toLeaseProof(event.lease) }),
    };
    this.database.prepare('INSERT INTO events (eventId, runId, eventJson) VALUES (?, ?, ?)')
      .run(event.eventId, event.runId, JSON.stringify(persisted));
    const updated = this.database.prepare(
      'UPDATE runs SET status = ?, revision = revision + 1 WHERE id = ? AND revision = ?',
    ).run(event.status, event.runId, event.expectedRevision);
    if (updated.changes !== 1) throw new Error('stale run event');
    return { inserted: true, event: persisted };
  }

  private async observeAndPersist(runId: string, proof?: LeaseProof): Promise<Run> {
    const pending = this.existingStore()?.prepare('SELECT nativeSessionId FROM pending_bindings WHERE runId=?').get(runId);
    const before = pending ? this.bindNativeSession(runId, String(pending.nativeSessionId), proof) : this.readRun(runId);
    if (terminal.has(before.status) || !before.nativeSessionId) return before;
    const observed = await this.observeRun(before);
    let inserted: AgentEvent | undefined;
    const result = this.guarded(runId, proof, () => transaction(this.database, () => {
      const latest = this.readRun(runId);
      if (!observed || latest.revision !== before.revision || latest.status === observed.status) return latest;
      const event: AgentEvent = {
        schemaVersion: 1, payloadVersion: 1, type: 'run.status',
        eventId: `reconcile:${runId}:${observed.observationId}`,
        correlationId: runId, taskId: latest.taskId, runId, actor: 'reconciler', expectedRevision: latest.revision,
        timestamp: new Date().toISOString(), status: observed.status,
        ...(proof && { lease: toLeaseProof(proof) }),
      };
      validateRunEvent(event);
      if (this.persistEvent(event).inserted) inserted = event;
      return this.readRun(runId);
    }));
    if (inserted) this.notify(inserted);
    return result;
  }
}
