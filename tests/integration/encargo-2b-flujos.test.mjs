import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { CollaborationService } from '../../packages/core/src/collaboration-service.ts';
import { DeliverablesService, saveProjectDriftTask } from '../../packages/core/src/deliverables-service.ts';
import { OrganizationService } from '../../packages/core/src/organization-service.ts';
import { PolicyBrokerService } from '../../packages/core/src/policy-broker-service.ts';
import { TaskService } from '../../packages/core/src/task-service.ts';
import { WorkflowStudioService } from '../../packages/core/src/workflow-studio-service.ts';
import { OrganizationStore } from '../../packages/storage/src/organization-store.ts';

const sha = value => createHash('sha256').update(value).digest('hex');

function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), 'arconte-f1f4-'));
  const close = [];
  t.after(() => {
    for (const resource of close.reverse()) resource.close();
    assert.equal(dirname(base), tmpdir());
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const data = join(base, 'state'), root = join(base, 'project');
  mkdirSync(data); mkdirSync(root);
  const getProjects = () => [{ id: 'project', name: 'Proyecto', root }];
  return { data, root, close, getProjects, workflowStudio: new WorkflowStudioService(data, { getProjects }) };
}

test('F1 exige acuse de la tarea por las dos rutas y conserva el bloqueo si la cola falla', async t => {
  const w = fixture(t);
  let queueDown = true;
  const service = new CollaborationService(w.data, { ...w,
    hasUncertainWrite() {
      if (queueDown) throw Error('cola desconectada');
      return { uncertain: false, detail: null };
    },
    getTaskSessionObservedAt: (p, task, agent, s) =>
      p === 'project' && task === 't1' && agent === 'codex' && s === 'observada' ? '2026-11-24T17:00:00Z' : null,
    now: () => new Date('2026-11-24T16:00:00Z'),
  });
  const input = { projectId: 'project', taskId: 't1', fromAgentId: 'antigravity', toAgentId: 'codex',
    objective: 'Revisar la entrega', nextStep: 'Leer el informe', reason: 'Cambio de turno' };
  const { handoff } = await service.prepareHandoff(input);
  assert.equal(handoff.status, 'blocked-uncertain-write');
  const reconcile = resolutionNote => service.reconcileHandoffWrite({ handoffId: handoff.id, resolutionNote });
  await assert.rejects(reconcile(' '), /invalid-reconciliation/);
  await assert.rejects(reconcile('Examiné el archivo local.'), /uncertain-write/);
  queueDown = false;
  const ready = await reconcile('Examiné el archivo local.');
  assert.equal(ready.handoff.reconciliationNote, 'Examiné el archivo local.');
  const card = ready.snapshot.pendingDecisions[0];
  const decide = note => service.resolveDecision({ itemId: card.id, kind: card.kind, action: 'approve',
    expectedVersionTag: card.reviewedVersionTag, note });
  await assert.rejects(decide(), /missing-receipt/);
  await assert.rejects(service.confirmHandoff({ handoffId: handoff.id }), /missing-receipt/);
  await assert.rejects(service.confirmHandoff({ handoffId: handoff.id, toSessionId: 'otra' }), /unknown-session/);
  const pending = await service.getSnapshot();
  assert.equal(pending.handoffs[0].dispatchedAt, null);
  assert.deepEqual(pending.handoffs[0].linkedSessions, []);
  assert.deepEqual(pending.decisionHistory, []);
  const receipt = { handoffId: handoff.id, projectId: 'project', taskId: 'otra', toAgentId: 'codex', receivedBy: 'revisora' };
  const path = join(w.root, 'acuse.json');
  writeFileSync(path, JSON.stringify(receipt));
  await assert.rejects(decide('acuse.json'), /invalid-receipt/);
  writeFileSync(path, JSON.stringify({ ...receipt, taskId: 't1' }));
  const manual = await decide('acuse.json');
  const delivered = manual.snapshot.handoffs[0];
  assert.equal(delivered.status, 'draft');
  assert.equal(delivered.dispatchedAt, null);
  assert.equal(delivered.deliveryReceipt.declaration, 'Acuse declarado, no verificado');
  assert.match(manual.receipt.note, /Acuse declarado, no verificado/);
  assert.equal(delivered.deliveryReceipt.sha256, sha(readFileSync(path)));
  assert.equal(delivered.linkedSessions.length, 0);
  const declaredLegacy = JSON.parse(readFileSync(service.statePath, 'utf8'));
  declaredLegacy.handoffs[0].status = 'dispatched';
  declaredLegacy.handoffs[0].dispatchedAt = declaredLegacy.updatedAt;
  delete declaredLegacy.handoffs[0].deliveryReceipt.declaration;
  declaredLegacy.decisionHistory[0].note = 'acuse.json';
  writeFileSync(service.statePath, JSON.stringify(declaredLegacy));
  const migrated = await service.getSnapshot();
  assert.equal(migrated.handoffs[0].dispatchedAt, null);
  assert.match(migrated.decisionHistory[0].note, /Acuse declarado, no verificado/);
  const second = (await service.prepareHandoff(input)).handoff;
  queueDown = true;
  await assert.rejects(service.confirmHandoff({ handoffId: second.id, toSessionId: 'observada' }), /uncertain-write/);
  queueDown = false;
  await service.reconcileHandoffWrite({ handoffId: second.id, resolutionNote: 'Revisé la cola y el archivo.' });
  const session = await service.confirmHandoff({ handoffId: second.id, toSessionId: 'observada' });
  assert.equal(session.handoff.linkedSessions[0].sessionId, 'observada');
  const legacy = JSON.parse(readFileSync(service.statePath, 'utf8'));
  for (const h of legacy.handoffs) delete h.deliveryReceipt;
  writeFileSync(service.statePath, JSON.stringify(legacy));
  const restored = await service.getSnapshot();
  assert.equal(restored.handoffs.find(h => h.id === second.id).deliveryReceipt.reference, 'observada');
  assert.equal(restored.handoffs.find(h => h.id === handoff.id).status, 'draft');
  assert.equal(JSON.parse(readFileSync(service.statePath, 'utf8')).handoffs.find(h => h.id === handoff.id).dispatchedAt, null);
});

test('F1 rechaza sesiones anteriores o simultáneas y conserva la bandeja con un historial ilegible', async t => {
  const w = fixture(t);
  const createdAt = '2026-11-24T16:00:00.000Z';
  let observedAt = '2026-11-24T15:59:59.999Z';
  const service = new CollaborationService(w.data, { ...w, now: () => new Date(createdAt),
    getTaskSessionObservedAt() { if (!observedAt) throw Error('Historial corrupto'); return observedAt; } });
  const input = { projectId: 'project', taskId: 't1', fromAgentId: 'antigravity', toAgentId: 'codex',
    objective: 'Revisar la entrega', nextStep: 'Leer el informe', reason: 'Cambio de turno' };
  const { handoff } = await service.prepareHandoff(input);
  const confirm = () => service.confirmHandoff({ handoffId: handoff.id, toSessionId: 'registrada' });
  await assert.rejects(confirm(), /posterior/);
  observedAt = createdAt;
  await assert.rejects(confirm(), /posterior/);
  observedAt = '2026-11-24T16:00:00.001Z';
  assert.equal((await confirm()).handoff.deliveryReceipt.observedAt, observedAt);
  const legacy = JSON.parse(readFileSync(service.statePath, 'utf8'));
  delete legacy.handoffs[0].deliveryReceipt.observedAt;
  writeFileSync(service.statePath, JSON.stringify(legacy));
  observedAt = '';
  for (let i = 0; i < 2; i++) {
    const snapshot = await service.getSnapshot();
    assert.equal(snapshot.handoffs[0].status, 'draft');
    assert.match(snapshot.handoffs[0].deliveryPendingReason, /historial/);
    assert.equal(snapshot.pendingDecisions[0].id, handoff.id);
  }
});

test('F2 muestra los bytes sellados tras reabrir y rechaza deriva o ausencia al votar desde ambas entradas', async t => {
  const w = fixture(t);
  const studio = w.workflowStudio;
  await studio.createTemplate({ id: 'control', name: 'Control', steps: [{ id: 'plan', title: 'Plano',
    kind: 'plan', agentId: 'codex', dependsOn: [], promptTemplate: 'Revisar', requiredCapabilities: [],
    gateRequiresApproval: true }] });
  const { run } = await studio.instantiateWorkflow({ templateId: 'control', projectId: 'project', title: 'Revisión' });
  const path = join(w.root, 'plano.txt'), original = 'x'.repeat(2 * 1024 * 1024);
  writeFileSync(path, original);
  await studio.completeStep({ runId: run.id, stepId: 'plan', trackedFilePaths: ['plano.txt'] });
  const collab = new CollaborationService(w.data, w);
  const inbox = () => collab.getSnapshot().then(s => s.pendingDecisions[0]);
  const item = await inbox();
  assert.ok(Buffer.byteLength(JSON.stringify(item)) < 4096, 'La tarjeta lleva solo metadatos de la evidencia de 2 MiB.');
  assert.equal(JSON.stringify(item.evidenceRefs).includes(original), false);
  assert.equal((await collab.readEvidenceVersion(item.evidenceRefs[0].versionId)).content, original);
  assert.equal(item.evidenceRefs[0].sha256, sha(original));
  const vote = () => collab.resolveDecision({ kind: item.kind, itemId: item.id, expectedVersionTag: item.reviewedVersionTag, action: 'approve' });
  for (const change of [() => writeFileSync(path, 'alterado'), () => rmSync(path)]) {
    change();
    const stale = await inbox();
    assert.equal('content' in stale.evidenceRefs[0], false);
    const preview = await collab.readEvidenceVersion(stale.evidenceRefs[0].versionId);
    assert.equal(preview.content, original);
    assert.match(preview.unavailable, /Copia archivada/);
    await assert.rejects(vote(), /stale-version|ENOENT/);
    await assert.rejects(studio.approveStepGate({ runId: run.id, stepId: 'plan', expectedVersionTag: item.reviewedVersionTag }));
    assert.equal((await collab.getSnapshot()).decisionHistory.length, 0);
  }
  writeFileSync(path, original);
  assert.equal((await vote()).receipt.reviewedVersionTag, item.reviewedVersionTag);
  await assert.rejects(collab.readEvidenceVersion(item.evidenceRefs[0].versionId), /stale-version/);
});

test('F3 recupera la tarea real después de interrumpir su confirmación y deduplica comprobaciones concurrentes', async t => {
  const w = fixture(t);
  const catalog = new OrganizationService(new OrganizationStore(w.data));
  w.close.push(catalog);
  const project = catalog.create({ kind: 'project', name: 'Vigilancia' }).entities.find(e => e.kind === 'project');
  const tasks = new TaskService(join(w.data, 'arconte.sqlite'));
  w.close.push(tasks);
  let failAfterInsert = true;
  const options = {
    getProjects: () => [{ id: project.id, name: project.name, root: w.root }],
    async createDraftTask(change) {
      const task = saveProjectDriftTask(w.data, change, tasks.listAllTasks());
      if (failAfterInsert) { failAfterInsert = false; throw Error('cierre tras insertar tarea'); }
      return task;
    },
  };
  let service = new DeliverablesService(w.data, options);
  const { deliverable } = await service.createDeliverable({ projectId: project.id, title: 'Resumen', relativePath: 'resumen.md',
    content: '# Resumen', provenance: { kind: 'user-authored', authority: 'local-authored', sourceNote: 'Inicial' } });
  const path = join(w.root, 'fuente.csv'), deliverableId = deliverable.id;
  writeFileSync(path, 'a');
  await service.linkWatchedSource({ deliverableId, relativePath: 'fuente.csv' });
  writeFileSync(path, 'b');
  const interrupted = await service.checkWatchedSources({ deliverableId });
  assert.match(interrupted.deliverable.watchedSources[0].pendingTaskError, /cierre tras insertar/);
  assert.equal(tasks.listAllTasks().length, 1);
  service = new DeliverablesService(w.data, options);
  const [first, second] = await Promise.all([service.checkWatchedSources({ deliverableId }), service.checkWatchedSources({ deliverableId })]);
  assert.deepEqual(first.createdTasks, []);
  const watch = first.deliverable.watchedSources[0];
  const [ref] = watch.taskReferences;
  assert.equal(ref.currentSha256, sha('b')); assert.equal(ref.previousSha256, sha('a'));
  assert.equal(ref.projectId, project.id); assert.equal(ref.deliverableId, deliverableId);
  assert.equal(ref.sourceId, watch.id); assert.equal(ref.relativePath, 'fuente.csv');
  assert.equal(ref.taskId, tasks.listAllTasks()[0].id);
  assert.equal(watch.pendingTask, undefined);
  assert.deepEqual(second.createdTasks, []);
  writeFileSync(path, 'c');
  const checks = await Promise.all([service.checkWatchedSources({ deliverableId }), service.checkWatchedSources({ deliverableId })]);
  assert.equal(checks.flatMap(c => c.createdTasks).length, 1);
  const refs = catalog.syncSources({ tasks: tasks.listAllTasks(), acpProjects: [], acpTasks: [] }).taskReferences;
  assert.equal(refs.length, 2);
  assert.ok(refs.every(r => r.contextId === project.id));

  const metric = { deliverableId, metricName: 'Latencia', baselineValue: '20', targetValue: '15', unit: 'ms', checkDate: '2026-12-01' };
  await service.recordOutcome(metric);
  const reopened = new DeliverablesService(w.data, options);
  const selected = (await reopened.getSnapshot(project.id)).deliverables[0].outcomes[0];
  await reopened.recordOutcome({ ...selected, outcomeId: selected.id, deliverableId, measuredValue: '12', status: 'met' });
  const saved = (await new DeliverablesService(w.data, options).getSnapshot()).deliverables[0].outcomes;
  assert.equal(saved.length, 1);
  assert.deepEqual([saved[0].id, saved[0].baselineValue, saved[0].targetValue, saved[0].measuredValue], [selected.id, '20', '15', '12']);
});

test('F3 comprueba las demás fuentes y conserva observaciones y ediciones mientras reintenta la pendiente', async t => {
  const w = fixture(t);
  let blocked = true;
  let service;
  const options = { ...w, async createDraftTask(change) {
    if (change.relativePath === 'b' && blocked) {
      await service.recordOutcome({ deliverableId: change.deliverableId, metricName: 'Velocidad', baselineValue: '1',
        targetValue: '2', checkDate: '2027-01-01' });
      throw Error('Proyecto archivado en Organización');
    }
    return { id: change.key, title: change.title };
  } };
  service = new DeliverablesService(w.data, options);
  const { deliverable: { id: deliverableId } } = await service.createDeliverable({ projectId: 'project',
    title: 'Informe', relativePath: 'r.md', content: 'R', provenance: { kind: 'user-authored', authority: 'local-authored', sourceNote: 'Prueba' } });
  for (const name of ['a', 'b', 'c']) {
    writeFileSync(join(w.root, name), '1');
    await service.linkWatchedSource({ deliverableId, relativePath: name });
  }
  rmSync(join(w.root, 'a'));
  writeFileSync(join(w.root, 'b'), '2');
  writeFileSync(join(w.root, 'c'), '3');
  const first = await service.checkWatchedSources({ deliverableId });
  assert.deepEqual([first.checkedCount, first.changedCount, first.missingCount], [3, 2, 1]);
  assert.deepEqual(first.createdTasks.map(task => task.relativePath), ['c']);
  assert.equal(first.deliverable.watchedSources[0].status, 'missing');
  assert.match(first.deliverable.watchedSources[1].driftTaskTitle, /Pendiente.*Proyecto archivado/);
  assert.equal(first.deliverable.outcomes.length, 1);
  service = new DeliverablesService(w.data, options);
  writeFileSync(join(w.root, 'b'), '4');
  writeFileSync(join(w.root, 'c'), '5');
  const second = await service.checkWatchedSources({ deliverableId });
  assert.deepEqual(second.createdTasks.map(task => task.relativePath), ['c']);
  assert.match(second.deliverable.watchedSources[1].pendingTaskError, /Proyecto archivado/);
  blocked = false;
  const done = await service.checkWatchedSources({ deliverableId });
  assert.deepEqual(done.createdTasks.map(task => task.currentSha256), [sha('2'), sha('4')]);
  assert.equal(done.deliverable.watchedSources[1].pendingTask, undefined);
  assert.equal(done.deliverable.outcomes.length, 2);
});

test('F3 calcula la huella en el límite exacto de 2 MiB y rechaza excesos y archivos con varios nombres', async t => {
  const w = fixture(t);
  const service = new DeliverablesService(w.data, w);
  const { deliverable } = await service.createDeliverable({ projectId: 'project', title: 'Resumen', relativePath: 'resumen.md',
    content: 'Resumen', provenance: { kind: 'user-authored', authority: 'local-authored', sourceNote: 'Inicial' } });
  const path = join(w.root, 'fuente'), bytes = Buffer.alloc(2 * 1024 * 1024, 127);
  writeFileSync(path, bytes);
  const linked = await service.linkWatchedSource({ deliverableId: deliverable.id, relativePath: 'fuente' });
  assert.equal(linked.deliverable.watchedSources[0].lastObservedSha256, sha(bytes));
  // Una fuente que crece mientras está abierta no puede aumentar el presupuesto ni producir una huella válida.
  const target = fs.statSync(path, { bigint: true });
  const readOriginal = fs.readSync;
  let consumed = 0;
  const read = t.mock.method(fs, 'readSync', function (fd, buffer, offset, size, position) {
    const n = readOriginal.call(fs, fd, buffer, offset, size, position);
    const source = fs.fstatSync(fd, { bigint: true });
    if (source.dev === target.dev && source.ino === target.ino) {
      if (consumed === 0) fs.appendFileSync(path, 'x');
      consumed += n;
    }
    return n;
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(service.checkWatchedSources({ deliverableId: deliverable.id }), /source-changed/);
    assert.equal(consumed, bytes.length);
  } finally {
    read.mock.restore();
    syncBuiltinESMExports();
  }
  writeFileSync(path, Buffer.concat([bytes, Buffer.alloc(1)]));
  await assert.rejects(service.checkWatchedSources({ deliverableId: deliverable.id }), /source-too-large/);
  writeFileSync(path, 'algo');
  linkSync(path, join(w.root, 'otro'));
  await assert.rejects(service.checkWatchedSources({ deliverableId: deliverable.id }), /archivo regular único/);
});

test('P2 la simulación de revocación valida el proyecto propietario', async t => {
  const w = fixture(t);
  const policy = new PolicyBrokerService(w.data);
  const snap = await policy.grantPermission({ projectId: 'p1', agentId: 'codex', capability: 'network' });
  await assert.rejects(policy.simulatePolicyChange({ projectId: 'p2', operation: 'revoke', grantId: snap.grants[0].id }), /grant-not-found/);
  assert.equal((await policy.getSnapshot()).grants[0].status, 'active');
  const global = (await policy.grantPermission({ projectId: 'global', agentId: 'codex', capability: 'network' }))
    .grants.find(g => g.projectId === 'global');
  for (const projectId of ['p2', 'p3']) await policy.evaluateAccess({ projectId, agentId: 'codex', capability: 'network' });
  const sim = await policy.simulatePolicyChange({ projectId: 'p2', operation: 'revoke', grantId: global.id });
  assert.equal(sim.newlyDenied.length, 1);
  assert.equal(sim.evaluatedCount, 1);
  assert.equal((await policy.getSnapshot()).grants.find(g => g.id === global.id).status, 'active');
});

test('P2 los tres puentes lentos comparten plazo y permiten atender otros eventos', async t => {
  const w = fixture(t);
  const src = join(w.root, 'bridges'); mkdirSync(src);
  for (const name of ['codex', 'claude-code', 'antigravity']) writeFileSync(join(src, name + '-mcp-server.mjs'), 'setTimeout(() => {}, 30000);');
  const service = new CollaborationService(w.data, { ...w, mcpBridgesSrcDir: src });
  let responsive = false;
  const tick = setTimeout(() => { responsive = true; }, 200);
  const start = Date.now();
  const result = await service.inspectMcpBridges();
  clearTimeout(tick);
  assert.ok(responsive);
  assert.ok(Date.now() - start < 10000, 'un solo plazo para los tres procesos');
  assert.equal(result.servers.length, 3);
  assert.ok(result.servers.every(s => !s.pingOk && s.error));
  const healthy = new CollaborationService(w.data, { ...w, mcpBridgesSrcDir: join(process.cwd(), 'packages', 'mcp-bridges', 'src') });
  const verified = await healthy.inspectMcpBridges(w.root);
  assert.equal(verified.servers.length, 3);
  for (const server of verified.servers) {
    assert.ok(server.pingOk, server.error);
    assert.deepEqual(server.tools, ['bridge_ping']);
  }
  // Los clientes arrancan estos puentes con el Node.js del usuario: sin él no se dan por buenos.
  const withoutNode = new CollaborationService(w.data, { ...w, findNode: () => null, mcpBridgesSrcDir: join(process.cwd(), 'packages', 'mcp-bridges', 'src') });
  for (const server of (await withoutNode.inspectMcpBridges(w.root)).servers) {
    assert.equal(server.exists, true);
    assert.equal(server.pingOk, false);
    assert.match(server.error, /No se encontró Node\.js/);
  }
});
