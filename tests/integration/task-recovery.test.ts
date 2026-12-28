import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { TaskService } from '../../packages/core/src/task-service.ts';

test('recovers a waiting run without repeating an external operation', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'arconte-recovery-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const database = join(directory, 'test.sqlite');
  const initial = new TaskService(database);
  const task = initial.createTask({ title: 'Synthetic task', workspaceId: 'fixture-a' });
  const run = initial.createRun(task.id, 'fixture-provider', 'native-1');
  initial.appendEvent({
    schemaVersion: 1, payloadVersion: 1, eventId: 'event-running',
    correlationId: run.id, taskId: task.id, runId: run.id, actor: 'fixture', expectedRevision: 0,
    timestamp: '2026-01-01T00:00:00.000Z', type: 'run.status', status: 'running',
  });
  initial.close();

  let observations = 0;
  const recovered = new TaskService(database, async (candidate) => {
    observations++;
    assert.equal(candidate.nativeSessionId, 'native-1');
    return { status: 'succeeded', observationId: 'fixture-completed' };
  });
  try {
    assert.deepEqual(recovered.listPendingWork({ workspaceId: 'fixture-b' }), []);
    assert.equal(recovered.listPendingWork({ workspaceId: 'fixture-a' })[0]?.id, run.id);
    const results = await Promise.all([recovered.reconcileRun(run.id), recovered.reconcileRun(run.id)]);
    assert.deepEqual(results.map((item) => item.status), ['succeeded', 'succeeded']);
    assert.equal((await recovered.reconcileRun(run.id)).status, 'succeeded');
    assert.equal(observations, 1);
    assert.deepEqual(recovered.listPendingWork({}), []);
  } finally {
    recovered.close();
  }
});

test('keeps the newer state when an observation returns after a concurrent write', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'arconte-concurrent-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const database = join(directory, 'test.sqlite');
  const delayed = Promise.withResolvers<{ status: 'running'; observationId: string }>();
  const first = new TaskService(database, () => delayed.promise);
  const second = new TaskService(database);
  try {
    const task = first.createTask({ title: 'Synthetic concurrent task', workspaceId: 'fixture-a' });
    const run = first.createRun(task.id, 'fixture-provider', 'native-3');
    const reconciliation = first.reconcileRun(run.id);
    second.appendEvent({
      schemaVersion: 1, payloadVersion: 1, eventId: 'event-concurrent-wait',
      correlationId: run.id, taskId: task.id, runId: run.id, actor: 'fixture', expectedRevision: 0,
      timestamp: '2026-01-01T00:00:00.000Z', type: 'run.status', status: 'waiting-approval',
    });
    delayed.resolve({ status: 'running', observationId: 'outdated-observation' });
    assert.equal((await reconciliation).status, 'waiting-approval');
    assert.equal(first.listPendingWork({})[0]?.revision, 1);
  } finally {
    first.close();
    second.close();
  }
});
