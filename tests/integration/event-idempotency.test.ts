import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { TaskService } from '../../packages/core/src/task-service.ts';
import type { AgentEvent } from '../../packages/contracts/src/event.ts';

test('deduplicates replay after restart and rejects conflicting or invalid transitions', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'arconte-event-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const database = join(directory, 'test.sqlite');
  const initial = new TaskService(database);
  const task = initial.createTask({ title: 'Synthetic task', workspaceId: 'fixture-a' });
  const run = initial.createRun(task.id, 'fixture-provider', 'native-2');
  const running: AgentEvent = {
    schemaVersion: 1, payloadVersion: 1, eventId: 'stable-event-id',
    correlationId: run.id, taskId: task.id, runId: run.id, actor: 'fixture', expectedRevision: 0,
    timestamp: '2026-01-01T00:00:00.000Z', type: 'run.status', status: 'running',
  };
  assert.equal(initial.appendEvent(running).inserted, true);
  initial.close();

  const recovered = new TaskService(database);
  try {
    assert.equal(recovered.appendEvent({ ...running, timestamp: '2026-01-01T00:01:00.000Z' }).inserted, false);
    assert.throws(() => recovered.appendEvent({ ...running, status: 'failed' }), /conflicting event/);
    assert.throws(() => recovered.appendEvent({
      ...running, eventId: 'invalid-transition', expectedRevision: 1, status: 'queued',
    }), /transition/);
    recovered.appendEvent({ ...running, eventId: 'waiting', expectedRevision: 1, status: 'waiting-approval' });
    assert.throws(() => recovered.appendEvent({ ...running, eventId: 'delayed-running' }), /stale run event/);
    assert.equal(recovered.listPendingWork({})[0]?.status, 'waiting-approval');
    assert.equal(recovered.listPendingWork({})[0]?.revision, 2);
  } finally {
    recovered.close();
  }
});
