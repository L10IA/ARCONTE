import assert from 'node:assert/strict';
import test from 'node:test';
import { QuotaOperationTracker, stopWorkItem, waitForQuotaWork, workItem } from '../../packages/core/src/quota-work.ts';
import { createQuotaCheckpointWork } from '../../apps/desktop/src/main/quota-checkpoint-work.ts';

test('El checkpoint señala todos los trabajos, espera su guardado y admite otra ejecución más tarde', async () => {
  const tracker = new QuotaOperationTracker();
  const external = new AbortController();
  const flush = Promise.withResolvers<void>();
  const stopped: string[] = [];
  const saved = tracker.run(workItem('test', 'saved', 'running', { provider: 'codex' }), async signal => {
    signal.addEventListener('abort', () => stopped.push('saved'), { once: true });
    await flush.promise;
  }, external.signal);
  const uncertain = tracker.run(workItem('test', 'uncertain', 'running', { provider: 'other' }), async signal => {
    await new Promise<void>((_, reject) => signal.addEventListener('abort', () => {
      stopped.push('uncertain'); reject(signal.reason);
    }, { once: true }));
  });
  const rejected = assert.rejects(uncertain);
  const checkpoint = tracker.stopQuotaWork();
  assert.deepEqual(stopped, ['saved', 'uncertain']);
  assert.equal(external.signal.aborted, false);
  assert.deepEqual(tracker.activeQuotaProviders(), ['codex', 'other']);
  assert.equal(tracker.collectQuotaWork().length, 2);
  flush.resolve();
  await Promise.all([saved, rejected]);
  assert.deepEqual((await checkpoint).map(({ id, outcome }) => [id, outcome]), [['saved', 'saved'], ['uncertain', 'unconfirmed']]);
  assert.deepEqual(tracker.collectQuotaWork(), []);
  assert.equal(await tracker.run(workItem('test', 'later', 'running'), async () => 5), 5);
});

test('El timeout y el fallo de guardado conservan incertidumbre y no filtran el mensaje privado del proveedor', async () => {
  const never = Promise.withResolvers<void>();
  await assert.rejects(waitForQuotaWork(never.promise, 5), /no confirmó/);
  never.resolve();
  const failed = await stopWorkItem(workItem('provider', 'id', 'running'), async () => { throw new Error('CONTENIDO PRIVADO'); });
  assert.equal(failed.outcome, 'unconfirmed');
  assert.doesNotMatch(JSON.stringify(failed), /CONTENIDO PRIVADO/);
});

test('La factoría sigue guardando otras fuentes si falla una, y mantiene los propietarios desconocidos pendientes', async () => {
  const tracker = new QuotaOperationTracker();
  const api = createQuotaCheckpointWork(() => ({
    tasks: { listActiveQuotaActors: () => ['claude-code'], listPendingWork: () => [{ schemaVersion: 1, id: 'r', taskId: 't', profileId: 'otro', nativeSessionId: 'native', status: 'running', revision: 1 }] },
    governance: {
      workQueue: { listActiveQuotaActors: () => [], getSnapshot: async () => {
        const external = { id: 'q', taskId: 't', projectId: 'w', title: 'Trabajo ajeno', priority: 'normal' as const,
          dependsOn: [], worktreeKey: 'local', assignedAgent: 'codex' as const, status: 'running' as const,
          incompleteWork: true, waitReason: null, resultNote: null, createdAt: '', updatedAt: '', startedAt: '', finishedAt: null,
          leaseOwner: { workspaceId: 'w', agentId: 'externo', runId: 'r' } };
        return { statePath: '', restorePointsRoot: '', updatedAt: '', incompleteWork: true, incompleteCount: 1,
          items: [external, { ...external, id: 'pasiva', status: 'queued' as const }], waitingItems: [], restorePoints: [] };
      } },
      teamExecution: tracker, workflowStudio: { quotaWork: tracker }, visualStudio: { quotaWork: tracker },
      sideChat: { quotaWork: tracker }, lienzoBlender: { quotaWork: tracker }, lienzo11: { quotaWork: tracker },
    },
    forge: { activeQuotaProviders: () => ['other'], collectQuotaWork: () => [], stopQuotaWork: async () => { throw new Error(); } },
    codex: { ...tracker, collectQuotaWork: () => [], stopQuotaWork: async () => [workItem('codex', 'r', 'stopped', { outcome: 'saved' })] },
  }));
  assert.deepEqual(api.activeQuotaProviders().sort(), ['claude-code', 'other']);
  assert.ok((await api.collect()).some(row => row.id === 'r' && row.sessionId === 'native'));
  const result = await api.stop();
  assert.ok(result.some(row => row.source === 'forge' && row.outcome === 'unconfirmed'));
  assert.ok(result.some(row => row.source === 'tasks' && row.id === 'r' && row.outcome === 'unconfirmed'));
  assert.ok(result.some(row => row.id === 'q' && row.outcome === 'unconfirmed'));
  assert.ok(result.some(row => row.id === 'pasiva' && row.outcome === 'saved'));
});
