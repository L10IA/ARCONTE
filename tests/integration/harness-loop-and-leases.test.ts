import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { validateStartRunRequest, type StartRunRequest } from '../../packages/contracts/src/agent.ts';
import type { AgentEvent } from '../../packages/contracts/src/event.ts';
import { TaskService } from '../../packages/core/src/task-service.ts';
import { WorkQueueService } from '../../packages/core/src/work-queue-service.ts';
import { backupHarnessDatabase, harnessDatabasePath, openHarnessDatabase } from '../../packages/storage/src/harness-store.ts';

const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const controls = { workspaceId: 'ws', contextBundleId: 'bundle-7', maxTurns: 2, maxRepairCycles: 1 };
const checkpoint = { attempt: 1, turnIndex: 0, lastCursor: 'cursor', waitReason: null, pendingApprovalId: null, contextBundleId: 'bundle-7' };
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'arconte-harness-'));
  const close: Array<() => void> = [];
  t.after(() => {
    try { for (const release of close.reverse()) release(); }
    finally { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
  });
  const project = join(root, 'project');
  mkdirSync(project);
  const path = join(root, 'tasks.sqlite');
  const queue = new WorkQueueService(root, { getProjects: () => [{ id: 'p', name: 'fixture', root: project }] });
  return { root, project, path, queue, open: () => new TaskService(path), close };
}

function event(taskId: string, runId: string, status: AgentEvent['status'], revision = 0): AgentEvent {
  return { schemaVersion: 1, payloadVersion: 1, eventId: 'event-' + revision, correlationId: 'c',
    taskId, runId, expectedRevision: revision, actor: 'fixture', timestamp: new Date().toISOString(), type: 'run.status', status };
}
const owner = { workspaceId: 'ws', agentId: 'codex' };

test('durable transitions, bounded loop and uncertain-operation replay across restart', async t => {
  const f = fixture(t);
  let service = f.open();
  try {
    const task = service.createTask({ workspaceId: 'ws', title: 'task', objective: 'persist and reconcile', priority: 'urgent' });
    const run = service.createRun(task.id, 'profile', null, controls);
    assert.throws(() => service.appendEvent(event(task.id, run.id, 'running')), /fencing/);
    const lease = f.queue.acquireLease({ ...owner, projectRoot: f.project, ttlMs: 60000, runId: run.id });
    const received: number[] = [];
    const unsubscribe = service.subscribe(() => {
      const other = new DatabaseSync(f.path, { readOnly: true });
      try { received.push(Number(other.prepare('SELECT revision FROM runs WHERE id=?').get(run.id)?.revision)); }
      finally { other.close(); }
    });
    const transition = { ...event(task.id, run.id, 'running'), lease };
    assert.throws(() => service.appendEvent({ ...transition, lease: { ...lease, extra: true } } as AgentEvent), /invalid run event/);
    assert.throws(() => service.appendEvent({ ...transition, extra: true } as AgentEvent), /invalid run event/);
    service.appendEvent(transition);
    service.appendEvent(transition);
    assert.deepEqual(received, [1]);
    unsubscribe();
    service.saveCheckpoint(run.id, checkpoint, lease);
    const op = { key: 'e'.repeat(2048), payloadSha256: digest('request'), turnIndex: 0, repairCycle: 0 };
    assert.throws(() => service.prepareRunOperation(run.id, { ...op, key: op.key + 'e' }, lease), /invalid run operation/);
    assert.equal(service.prepareRunOperation(run.id, op, lease), 'dispatch');
    service.close();
    service = f.open();
    assert.deepEqual(service.getRun(run.id).checkpoint, checkpoint);
    assert.equal(service.listTasks('ws')[0]?.objective, 'persist and reconcile');
    assert.equal(service.prepareRunOperation(run.id, op, lease), 'reconcile');
    assert.throws(() => service.prepareRunOperation(run.id, { ...op, key: 'replacement' }, lease), /reconcile/);
    assert.throws(() => service.appendEvent({ ...event(task.id, run.id, 'succeeded', 1), lease }), /unconfirmed/);
    service.confirmRunOperation(run.id, op.key, op.payloadSha256, lease);
    assert.equal(service.prepareRunOperation(run.id, op, lease), 'completed');
    assert.throws(() => service.prepareRunOperation(run.id, { ...op, key: 'overflow', turnIndex: 2 }, lease), /controls/);
    assert.throws(() => service.prepareRunOperation(run.id, { ...op, key: 'overflow', repairCycle: 2 }, lease), /controls/);
    assert.equal((await service.reconcileRun(run.id, lease)).status, 'running');
    const primary = new DatabaseSync(f.path, { readOnly: true });
    try { assert.equal(primary.prepare('PRAGMA user_version').get()?.user_version, 1); } finally { primary.close(); }
  } finally { service.close(); }
});

test('mutual exclusion across workspace aliases, native sessions, local heavy budget, expiry and fencing', t => {
  const f = fixture(t);
  let now = Date.now();
  const q = new WorkQueueService(f.root, { now: () => new Date(now) });
  const p2 = join(f.root, 'p2'), p3 = join(f.root, 'p3');
  mkdirSync(p2); mkdirSync(p3);
  const req = { ...owner, runId: 'r1', projectRoot: f.project, ttlMs: 1000, nativeSessionId: 'session1', heavy: true };
  const first = q.acquireLease(req);
  const other = { ...req, workspaceId: 'ws2', projectRoot: p2, runId: 'r2', nativeSessionId: 'session2' };
  assert.throws(() => q.acquireLease({ ...other, projectRoot: f.project }), /already leased/);
  assert.throws(() => q.acquireLease({ ...other, nativeSessionId: 'session1' }), /already leased/);
  q.acquireLease(other);
  assert.throws(() => q.acquireLease({ ...other, workspaceId: 'ws3', projectRoot: p3, runId: 'r3', nativeSessionId: 'session3' }), /budget/);
  const renewed = q.renewLease(first, 2000);
  assert.ok(renewed.fencingToken > first.fencingToken);
  assert.throws(() => f.queue.releaseLease(first), /stale/);
  now += 2500;
  const recovered = q.acquireLease(req);
  assert.ok(recovered.fencingToken > renewed.fencingToken);
  assert.throws(() => q.releaseLease(renewed), /stale/);
  q.releaseLease(recovered);
});

test('a single provider turn cannot be replayed under a different operation key', t => {
  const f = fixture(t), service = f.open(); f.close.push(() => service.close());
  const task = service.createTask({ workspaceId: 'ws', title: 'one provider turn' });
  const run = service.createRun(task.id, 'profile', null, { ...controls, maxTurns: 1, maxRepairCycles: 0 });
  const lease = f.queue.acquireLease({ ...owner, projectRoot: f.project, ttlMs: 60000, runId: run.id });
  const op = { key: 'provider-turn', payloadSha256: digest('request'), turnIndex: 0, repairCycle: 0 };
  assert.equal(service.prepareRunOperation(run.id, op, lease), 'dispatch');
  assert.equal(service.prepareRunOperation(run.id, op, lease), 'reconcile');
  service.confirmRunOperation(run.id, op.key, op.payloadSha256, lease);
  assert.equal(service.prepareRunOperation(run.id, op, lease), 'completed');
  assert.throws(() => service.prepareRunOperation(run.id, { ...op, key: 'repeat' }, lease), /already consumed/);
  assert.throws(() => service.prepareRunOperation(run.id, { ...op, key: 'repeat', turnIndex: 1 }, lease), /controls/);
  assert.throws(() => service.prepareRunOperation(run.id, { ...op, key: 'repeat', repairCycle: 1 }, lease), /controls/);
});

test('legacy queue dispatch and protected dispatch cannot claim the same physical root', async t => {
  const f = fixture(t);
  await f.queue.enqueueTask({ id: 'manual', projectId: 'p', title: 'manual', assignedAgent: 'codex', worktreeKey: 'alias' });
  const req = { ...owner, runId: 'external', projectRoot: f.project, ttlMs: 60000 };
  const lease = f.queue.acquireLease(req);
  assert.equal((await f.queue.claimNextReady()).claimed, null);
  await assert.rejects(f.queue.updateTaskStatus({ queueItemId: 'manual', status: 'running' }), /leased/);
  f.queue.releaseLease(lease);
  assert.equal((await f.queue.claimNextReady()).claimed?.id, 'manual');
  assert.throws(() => f.queue.acquireLease(req), /running queue/);
  await f.queue.updateTaskStatus({ queueItemId: 'manual', status: 'completed' });
  await f.queue.enqueueTask({ id: 'managed', projectId: 'p', title: 'managed', assignedAgent: 'codex', worktreeKey: 'ws' });
  const claim = await f.queue.claimNextReady({ lease: { runId: 'run-2', ttlMs: 60000 } });
  assert.ok(claim.lease);
  await assert.rejects(f.queue.updateTaskStatus({ queueItemId: 'managed', status: 'completed' }), /fencing/);
  const next = f.queue.renewLease(claim.lease, 60000);
  await assert.rejects(f.queue.updateTaskStatus({ queueItemId: 'managed', status: 'completed', lease: claim.lease }), /stale/);
  await f.queue.updateTaskStatus({ queueItemId: 'managed', status: 'completed', lease: next });
});

test('required skipped or changed evidence blocks acceptance, even under a valid fence', t => {
  const f = fixture(t), service = f.open(); f.close.push(() => service.close());
  const task = service.createTask({ title: 'acceptance', workspaceId: 'ws', acceptanceCriteria: [{ id: 'c', description: 'source is verified', required: true }] });
  const run = service.createRun(task.id, 'fixture', null, controls);
  const req = { ...owner, runId: run.id, projectRoot: f.project, ttlMs: 60000, baseSha256: digest('first') };
  const lease = f.queue.acquireLease(req);
  const ev = { runId: run.id, caseId: 'c', executor: 'qa', examinedVersion: 'v1', sourceSha256: digest('first') };
  const done = { ...event(task.id, run.id, 'succeeded'), lease };
  service.recordEvidence({ ...ev, status: 'skipped' }, lease);
  assert.throws(() => service.appendEvent(done), /not passed/);
  service.recordEvidence({ ...ev, status: 'passed' }, lease);
  assert.equal(f.queue.checkLeaseBaseline(lease, digest('second')).stale, true);
  assert.throws(() => service.recordEvidence({ ...ev, status: 'passed' }, lease), /stale/);
  assert.throws(() => service.appendEvent(done), /not passed/);
  f.queue.releaseLease(lease);
  const next = f.queue.acquireLease({ ...req, baseSha256: digest('second') });
  writeFileSync(join(f.project, 'source.txt'), 'first');
  service.recordEvidence({ ...ev, sourceRelativePath: 'source.txt', status: 'passed' }, next);
  writeFileSync(join(f.project, 'source.txt'), 'second');
  assert.throws(() => service.appendEvent({ ...done, lease: next }), /not passed/);
  const evidenceStore = openHarnessDatabase(harnessDatabasePath(f.path));
  try { assert.equal(evidenceStore.prepare('SELECT stale FROM evidences WHERE runId=? AND caseId=?').get(run.id, 'c')?.stale, 1); }
  finally { evidenceStore.close(); }
  assert.equal(service.reviewEvidence(run.id, 'v2', { c: digest('second') }, next)[0]?.stale, true);
  service.recordEvidence({ ...ev, examinedVersion: 'v2', sourceSha256: digest('second'), sourceRelativePath: 'source.txt', status: 'passed' }, next);
  assert.equal(service.appendEvent({ ...done, lease: next }).inserted, true);
});

test('durable native-session reservation survives a failed projection and reconciles without redispatch', async t => {
  const f = fixture(t), service = f.open(); f.close.push(() => service.close());
  const task = service.createTask({ title: 'bind', workspaceId: 'ws' });
  const run = service.createRun(task.id, 'profile', null, controls);
  const lease = f.queue.acquireLease({ ...owner, runId: run.id, projectRoot: f.project, ttlMs: 60000 });
  const main = new DatabaseSync(f.path); f.close.push(() => main.close());
  main.exec("CREATE TRIGGER fail_bind BEFORE UPDATE OF nativeSessionId ON runs BEGIN SELECT RAISE(ABORT,'interrupted bind'); END");
  assert.throws(() => service.bindNativeSession(run.id, 'native', lease), /interrupted bind/);
  main.exec('DROP TRIGGER fail_bind');
  assert.equal(service.getRun(run.id).nativeSessionId, null);
  f.queue.releaseLease(lease);
  const alt = join(f.root, 'project2'); mkdirSync(alt);
  assert.throws(() => f.queue.acquireLease({ workspaceId: 'other', runId: 'r2', agentId: 'codex', projectRoot: alt, nativeSessionId: 'native', ttlMs: 1000 }), /pending reconciliation/);
  const replacement = f.queue.acquireLease({ ...owner, runId: run.id, projectRoot: f.project, ttlMs: 60000 });
  assert.equal((await service.reconcileRun(run.id, replacement)).nativeSessionId, 'native');
});

test('verified snapshot includes committed WAL state and refuses to overwrite existing backup', t => {
  const f = fixture(t);
  const source = harnessDatabasePath(f.path);
  const db = openHarnessDatabase(source); f.close.push(() => db.close());
  db.exec("PRAGMA wal_autocheckpoint=0; INSERT INTO task_specs VALUES ('task','{}')");
  assert.ok(existsSync(source + '-wal'));
  const dest = join(f.root, 'backup.sqlite');
  backupHarnessDatabase(source, dest);
  const copy = new DatabaseSync(dest, { readOnly: true });
  try { assert.equal(copy.prepare('SELECT taskId FROM task_specs').get()?.taskId, 'task'); } finally { copy.close(); }
  const bytes = readFileSync(dest);
  assert.throws(() => backupHarnessDatabase(source, dest), /already exists/);
  assert.deepEqual(readFileSync(dest), bytes);
  assert.throws(() => harnessDatabasePath('\\\\server\\share\\tasks.sqlite'), /local/);
  assert.throws(() => openHarnessDatabase('\\\\server\\share\\harness-v1.sqlite'), /local/);
});

test('provider preflight validates a live fence and bound session without renewing or changing the baseline', t => {
  const f = fixture(t);
  const db = openHarnessDatabase(':memory:'); f.close.push(() => db.close());
  let now = Date.now();
  const queue = new WorkQueueService(f.root, { harnessDatabase: db, now: () => new Date(now) });
  const service = new TaskService(':memory:', undefined, db); f.close.push(() => service.close());
  const task = service.createTask({ title: 'Preflight', workspaceId: 'ws' });
  const run = service.createRun(task.id, 'profile', null, controls);
  const req = { ...owner, runId: run.id, projectRoot: f.project, ttlMs: 60000, nativeSessionId: 'native', baseSha256: digest('source') };
  const live = queue.acquireLease(req);
  service.bindNativeSession(run.id, 'native', live);
  const before = db.prepare('SELECT * FROM workspace_leases').all();
  service.assertCurrentLease(run.id, live);
  service.assertCurrentLease(run.id, live, 'native');
  assert.throws(() => service.assertCurrentLease(run.id, live, 'other'), /native session/);
  assert.deepEqual(db.prepare('SELECT * FROM workspace_leases').all(), before);
  assert.equal(queue.checkLeaseBaseline(live, digest('drift')).stale, true);
  assert.throws(() => service.assertCurrentLease(run.id, live), /baseline/);
  queue.releaseLease(live);
  now -= 120000;
  const expired = queue.acquireLease(req);
  assert.throws(() => service.assertCurrentLease(run.id, expired, 'native'), /stale lease/);
});

test('agent start requests accept opaque references and reject inline secrets, raw context and unlimited loops', () => {
  const req: StartRunRequest = { schemaVersion: 1, taskId: 't', workspaceId: 'w', contextBundleId: 'ctx', profileId: 'p',
    criteria: ['verified'], limits: { timeoutMs: 1000, maxTurns: 3, maxRepairCycles: 1 }, permissions: [] };
  validateStartRunRequest(req);
  const { permissions, ...base } = req;
  validateStartRunRequest({ ...base, permissionRefs: permissions });
  assert.throws(() => validateStartRunRequest({ ...req, permissionRefs: [] } as unknown as StartRunRequest), /invalid/);
  for (const extra of [{ contextBundle: { credentials: 'fixture' } }, { apiKey: 'fixture' }, { limits: { timeoutMs: 1000, maxTurns: Infinity } }]) {
    assert.throws(() => validateStartRunRequest({ ...req, ...extra }), /invalid/);
  }
});
