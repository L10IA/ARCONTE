import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { CollaborationService } from '../../packages/core/src/collaboration-service.ts';
import { DeliverablesService } from '../../packages/core/src/deliverables-service.ts';
import { PolicyBrokerService } from '../../packages/core/src/policy-broker-service.ts';
import { WorkflowStudioService } from '../../packages/core/src/workflow-studio-service.ts';

function makeWorkspace(t: TestContext, initGit = false) {
  const root = resolve(tmpdir());
  const base = mkdtempSync(join(root, 'arconte-v1-f1f5-'));
  t.after(() => {
    assert.equal(dirname(resolve(base)), root);
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const dataRoot = join(base, 'data');
  const projectA = join(base, 'repo-alpha');
  const projectB = join(base, 'repo-beta');
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(join(projectA, 'data'), { recursive: true });
  mkdirSync(projectB, { recursive: true });
  writeFileSync(join(projectA, 'README.md'), '# Alpha\nBase v1\n', 'utf8');
  writeFileSync(join(projectA, 'data', 'metrics.csv'), 'kpi,valor\nlatencia,120\n', 'utf8');
  writeFileSync(join(projectB, 'README.md'), '# Beta\nServicio core\n', 'utf8');

  if (initGit) {
    execFileSync('git', ['init'], { cwd: projectA, stdio: 'ignore', windowsHide: true });
    execFileSync('git', ['config', 'user.email', 'test@arconte.invalid'], { cwd: projectA, stdio: 'ignore', windowsHide: true });
    execFileSync('git', ['config', 'user.name', 'ARCONTE Test'], { cwd: projectA, stdio: 'ignore', windowsHide: true });
    execFileSync('git', ['add', '.'], { cwd: projectA, stdio: 'ignore', windowsHide: true });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: projectA, stdio: 'ignore', windowsHide: true });
    writeFileSync(join(projectA, 'README.md'), '# Alpha\nCambio local pendiente\n', 'utf8');
  }

  return {
    base,
    dataRoot,
    projectA,
    projectB,
    projects: [
      { id: 'proj-alpha', name: 'Proyecto Alpha', root: projectA },
      { id: 'proj-beta', name: 'Proyecto Beta', root: projectB },
    ],
  };
}

test('F5 Simulador PolicyBroker: evalúa grant y revoke sin mutar permisos ni ejecutar operaciones', async t => {
  const w = makeWorkspace(t);
  const broker = new PolicyBrokerService(w.dataRoot);

  const granted = await broker.grantPermission({
    projectId: 'proj-alpha',
    agentId: 'codex',
    capability: 'file-read',
    pathScope: w.projectA,
  });
  assert.deepEqual(await broker.getSnapshot(), granted);

  const readEval = await broker.evaluateAccess({
    projectId: 'proj-alpha',
    agentId: 'codex',
    capability: 'file-read',
    targetPath: join(w.projectA, 'README.md'),
  });
  assert.equal(readEval.allowed, true);

  const writeEval = await broker.evaluateAccess({
    projectId: 'proj-alpha',
    agentId: 'codex',
    capability: 'file-write',
    targetPath: join(w.projectA, 'README.md'),
  });
  assert.equal(writeEval.allowed, false);

  const snapBefore = await broker.getSnapshot();
  assert.equal(snapBefore.grants.length, 1);
  assert.equal(snapBefore.requestHistory.length, 2);

  // Simular grant de file-write -> 1 solicitud pasaría a permitida, sin activar la regla real
  const simGrant = await broker.simulatePolicyChange({
    projectId: 'proj-alpha',
    operation: 'grant',
    agentId: 'codex',
    capability: 'file-write',
    pathScope: w.projectA,
  });
  assert.equal(simGrant.dryRun, true);
  assert.equal(simGrant.ruleApplied, false);
  assert.equal(simGrant.evaluatedCount, 2);
  assert.equal(simGrant.newlyAllowed.length, 1);
  assert.equal(simGrant.newlyDenied.length, 0);
  assert.equal(simGrant.newlyAllowed[0]?.capability, 'file-write');
  assert.equal(simGrant.newlyAllowed[0]?.previousAllowed, false);
  assert.equal(simGrant.newlyAllowed[0]?.simulatedAllowed, true);
  assert.equal(simGrant.newlyAllowed[0]?.change, 'newly-allowed');
  assert.equal(simGrant.unchangedCount, 1);

  // Simular revoke del grant existente -> 1 solicitud quedaría bloqueada, permiso sigue active
  const readGrant = snapBefore.grants[0]!;
  const simRevoke = await broker.simulatePolicyChange({
    projectId: 'proj-alpha',
    operation: 'revoke',
    grantId: readGrant.id,
  });
  assert.equal(simRevoke.dryRun, true);
  assert.equal(simRevoke.ruleApplied, false);
  assert.equal(simRevoke.newlyDenied.length, 1);
  assert.equal(simRevoke.newlyAllowed.length, 0);
  assert.equal(simRevoke.newlyDenied[0]?.capability, 'file-read');
  assert.equal(simRevoke.newlyDenied[0]?.previousAllowed, true);
  assert.equal(simRevoke.newlyDenied[0]?.simulatedAllowed, false);
  assert.equal(simRevoke.newlyDenied[0]?.change, 'newly-denied');
  assert.equal(simRevoke.unchangedCount, 1);

  const snapAfter = await broker.getSnapshot();
  assert.deepEqual(snapAfter, snapBefore);
  assert.equal(snapAfter.grants.length, 1);
  assert.equal(snapAfter.grants[0]?.status, 'active');

  await assert.rejects(
    () => broker.simulatePolicyChange({ projectId: 'proj-alpha', operation: 'revoke', grantId: 'inexistente' }),
    /policy:grant-not-found/,
  );
});

test('F3 Vigilancia de fuentes CSV y F4 Seguimiento de resultado: migración 0.1.17, tarea única por cambio y persistencia', async t => {
  const w = makeWorkspace(t);
  const createdDrafts: Array<{ projectId: string; title: string }> = [];

  // Sembrar estado legado 0.1.17 sin watchedSources ni outcomes
  mkdirSync(join(w.dataRoot, 'deliverables'), { recursive: true });
  writeFileSync(
    join(w.dataRoot, 'deliverables', 'deliverables-v1.json'),
    JSON.stringify(
      {
        version: 1,
        updatedAt: '2026-11-24T00:00:00.000Z',
        deliverables: [
          {
            id: 'del-legacy-0117',
            projectId: 'proj-alpha',
            taskId: null,
            workflowRunId: null,
            title: 'Resumen legado 0.1.17',
            relativePath: 'README.md',
            format: 'markdown',
            currentVersion: 1,
            currentSha256: '0'.repeat(64),
            versions: [],
            createdAt: '2026-11-24T00:00:00.000Z',
            updatedAt: '2026-11-24T00:00:00.000Z',
          },
        ],
      },
      null,
      2,
    ),
    'utf8',
  );

  const policyBroker = new PolicyBrokerService(w.dataRoot);
  const deliverables = new DeliverablesService(w.dataRoot, {
    policyBroker,
    getProjects: () => w.projects,
    createDraftTask: input => {
      createdDrafts.push(input);
      return { id: `task-draft-${createdDrafts.length}`, title: input.title };
    },
  });

  const legacySnap = await deliverables.getSnapshot('proj-alpha');
  assert.deepEqual(legacySnap.deliverables[0]?.watchedSources, []);
  assert.deepEqual(legacySnap.deliverables[0]?.outcomes, []);

  // Crear entregable real y vincular CSV local
  const { deliverable } = await deliverables.createDeliverable({
    projectId: 'proj-alpha',
    title: 'Informe semanal de latencia',
    relativePath: 'docs/informe-kpi.md',
    content: '# Informe KPI\nLatencia inicial 120 ms.\n',
    provenance: {
      kind: 'user-authored',
      agentId: null,
      model: null,
      sourceRunId: null,
      sourceNote: 'Informe inicial de métricas',
      authority: 'local-authored',
    },
  });

  await assert.rejects(
    () =>
      deliverables.linkWatchedSource({
        deliverableId: deliverable.id,
        relativePath: '../outside.csv',
      }),
    /deliverables:unsafe-source-path/,
  );

  await assert.rejects(
    () =>
      deliverables.linkWatchedSource({
        deliverableId: deliverable.id,
        relativePath: 'data/metrics.csv',
        authority: 'imported-untrusted',
      }),
    /deliverables:untrusted-rejected/,
  );

  const linked = await deliverables.linkWatchedSource({
    deliverableId: deliverable.id,
    relativePath: 'data/metrics.csv',
  });
  assert.equal(linked.deliverable.watchedSources.length, 1);
  assert.equal(linked.deliverable.watchedSources[0]?.status, 'in-sync');

  await assert.rejects(
    () =>
      deliverables.linkWatchedSource({
        deliverableId: deliverable.id,
        relativePath: 'data/metrics.csv',
      }),
    /deliverables:source-already-linked/,
  );

  // Sin cambios: 0 tareas creadas
  const noDrift = await deliverables.checkWatchedSources({ deliverableId: deliverable.id });
  assert.equal(noDrift.changedCount, 0);
  assert.equal(noDrift.createdTasks.length, 0);

  // Cambiar el CSV en disco -> crea UN único borrador de tarea con ambos hashes
  writeFileSync(join(w.projectA, 'data', 'metrics.csv'), 'kpi,valor\nlatencia,88\n', 'utf8');
  const firstCheck = await deliverables.checkWatchedSources({ deliverableId: deliverable.id });
  assert.equal(firstCheck.changedCount, 1);
  assert.equal(firstCheck.createdTasks.length, 1);
  assert.equal(createdDrafts.length, 1);
  const watchAfterChange = firstCheck.deliverable.watchedSources[0]!;
  assert.equal(watchAfterChange.status, 'changed');
  assert.ok(watchAfterChange.previousSha256);
  assert.notEqual(watchAfterChange.previousSha256, watchAfterChange.lastObservedSha256);
  assert.match(createdDrafts[0]!.title, /data\/metrics\.csv/);
  assert.ok(createdDrafts[0]!.title.includes(watchAfterChange.previousSha256.slice(0, 8)));
  assert.ok(createdDrafts[0]!.title.includes(watchAfterChange.lastObservedSha256.slice(0, 8)));

  // Repetir revisión sin volver a editar CSV -> NO crea tareas duplicadas
  const repeatCheck = await deliverables.checkWatchedSources({ deliverableId: deliverable.id });
  assert.equal(repeatCheck.changedCount, 0);
  assert.equal(repeatCheck.createdTasks.length, 0);
  assert.equal(createdDrafts.length, 1);

  // Eliminar CSV -> estado missing
  rmSync(join(w.projectA, 'data', 'metrics.csv'));
  const missingCheck = await deliverables.checkWatchedSources({ deliverableId: deliverable.id });
  assert.equal(missingCheck.missingCount, 1);
  assert.equal(missingCheck.deliverable.watchedSources[0]?.status, 'missing');

  // F4 Resultado de entrega: registrar y actualizar métrica
  const recorded = await deliverables.recordOutcome({
    deliverableId: deliverable.id,
    metricName: 'Latencia p95 API',
    unit: 'ms',
    baselineValue: '120',
    targetValue: '90',
    checkDate: '2026-12-01',
    notes: 'Medición pendiente en producción.',
  });
  assert.equal(recorded.outcome.status, 'pending');
  assert.equal(recorded.outcome.measuredValue, null);

  const updated = await deliverables.recordOutcome({
    deliverableId: deliverable.id,
    outcomeId: recorded.outcome.id,
    metricName: 'Latencia p95 API',
    unit: 'ms',
    baselineValue: '120',
    targetValue: '90',
    checkDate: '2026-12-01',
    measuredValue: '88',
    status: 'met',
    notes: 'Objetivo cumplido tras optimizar consultas.',
  });
  assert.equal(updated.outcome.status, 'met');
  assert.equal(updated.outcome.measuredValue, '88');

  const reopened = new DeliverablesService(w.dataRoot, { getProjects: () => w.projects });
  const reopenedSnap = await reopened.getSnapshot('proj-alpha');
  const reloadedDeliv = reopenedSnap.deliverables.find(d => d.id === deliverable.id)!;
  assert.equal(reloadedDeliv.watchedSources[0]?.status, 'missing');
  assert.equal(reloadedDeliv.outcomes[0]?.measuredValue, '88');
  assert.equal(reloadedDeliv.outcomes[0]?.status, 'met');
});

test('F1 Relevo entre proveedores, bloqueo por escritura incierta, F2 Bandeja entre proyectos e inspector MCP 1.0', async t => {
  const w = makeWorkspace(t, true);
  const policyBroker = new PolicyBrokerService(w.dataRoot);
  const deliverables = new DeliverablesService(w.dataRoot, { policyBroker, getProjects: () => w.projects });

  const studio = new WorkflowStudioService(w.dataRoot, {
    policyBroker,
    deliverables,
    getProjects: () => w.projects,
    egmStageExecutor: async input => ({
      status: 'completed',
      output: `Salida ${input.stageId}`,
      effectiveModel: input.model,
      sessionId: input.stageId === 'review' ? null : `ses-${input.stageId}`,
      error: null,
    }),
  });

  // Autorizar EGM para proj-alpha y ejecutar EGM + comparación en paralelo en proj-alpha, más DAG gate en proj-beta
  for (const agentId of ['claude-code', 'codex'] as const) {
    await policyBroker.grantPermission({ projectId: 'proj-alpha', agentId, capability: 'file-read', pathScope: w.projectA });
    await policyBroker.grantPermission({ projectId: 'proj-alpha', agentId, capability: 'child-process', pathScope: w.projectA });
    await policyBroker.grantPermission({ projectId: 'proj-alpha', agentId, capability: 'network' });
  }
  await policyBroker.grantPermission({ projectId: 'proj-beta', agentId: 'claude-code', capability: 'file-read', pathScope: w.projectB });
  await policyBroker.grantPermission({ projectId: 'proj-beta', agentId: 'codex', capability: 'file-read', pathScope: w.projectB });

  const { egmRun } = await studio.runEgmWorkflow({
    projectId: 'proj-alpha',
    objective: 'Diseñar migración sin downtime.',
    sourceFiles: ['README.md'],
  });
  const { comparison } = await studio.runParallelComparison({
    projectId: 'proj-alpha',
    left: { slot: 'A', agentId: 'claude-code', prompt: 'Opción A' },
    right: { slot: 'B', agentId: 'codex', prompt: 'Opción B' },
  });

  await studio.createTemplate({
    id: 'tpl-gate-f2-beta',
    name: 'Gate F2 Beta',
    steps: [
      {
        id: 'design',
        title: 'Diseño Beta',
        kind: 'plan',
        agentId: 'claude-code',
        dependsOn: [],
        promptTemplate: 'Plan',
        requiredCapabilities: ['file-read'],
        gateRequiresApproval: true,
      },
      {
        id: 'build',
        title: 'Construcción Beta',
        kind: 'implementation',
        agentId: 'codex',
        dependsOn: ['design'],
        promptTemplate: 'Impl',
        requiredCapabilities: ['file-read'],
      },
    ],
  });
  const { run: betaRun } = await studio.instantiateWorkflow({
    templateId: 'tpl-gate-f2-beta',
    projectId: 'proj-beta',
    title: 'Beta Release Gate',
  });
  await studio.startStep({ runId: betaRun.id, stepId: 'design' });
  await studio.completeStep({ runId: betaRun.id, stepId: 'design', outputExcerpt: 'Diseño listo para compuerta.' });

  let uncertainActive = true;
  const getTaskSessionObservedAt = (projectId: string, taskId: string, agentId: string, sessionId: string) =>
    projectId === 'proj-alpha' && taskId === 'task-uncertain' &&
    ((agentId === 'antigravity' && sessionId === 'ses-agy-001') ||
     (agentId === 'claude-code' && sessionId === 'ses-claude-cont-02')) ? '2026-11-25T00:00:00Z' : null;
  const collab = new CollaborationService(w.dataRoot, {
    getTaskSessionObservedAt,
    now: () => new Date('2026-11-24T00:00:00Z'),
    getProjects: () => w.projects,
    workflowStudio: studio,
    hasUncertainWrite: async (_projectId, taskId) =>
      taskId === 'task-uncertain'
        ? { uncertain: uncertainActive, detail: 'Escritura sin confirmar tras corte de cuota.' }
        : { uncertain: false, detail: null },
    mcpBridgesSrcDir: resolve('packages', 'mcp-bridges', 'src'),
  });

  // F1 bloqueado por escritura incierta hasta reconciliación explícita
  await assert.rejects(
    () =>
      collab.prepareHandoff({
        projectId: 'proj-alpha',
        taskId: 'task-uncertain',
        fromAgentId: 'antigravity',
        toAgentId: 'claude-code',
        fromSessionId: 'ses-agy-001',
        reason: 'Cuota agotada en Antigravity.',
        objective: 'Terminar pruebas unitarias.',
        acceptanceCriteria: ['check sin errores'],
        nextStep: 'Validar archivo modificado y correr test:integration.',
        authority: 'imported-untrusted',
      }),
    /collaboration:untrusted-authority/,
  );

  const blockedPrep = await collab.prepareHandoff({
    projectId: 'proj-alpha',
    taskId: 'task-uncertain',
    fromAgentId: 'antigravity',
    toAgentId: 'claude-code',
    fromSessionId: 'ses-agy-001',
    reason: 'Cuota agotada en Antigravity.',
    objective: 'Terminar pruebas unitarias.',
    acceptanceCriteria: ['check sin errores'],
    testsSummary: 'tsc passed; pending integration',
    pendingOperations: ['verificar write pending'],
    nextStep: 'Confirmar estado de README.md antes de continuar.',
  });
  assert.equal(blockedPrep.handoff.status, 'blocked-uncertain-write');
  assert.ok(blockedPrep.handoff.gitCommit);
  assert.ok(blockedPrep.handoff.localChanges.some(line => line.includes('README.md')));

  await assert.rejects(
    () => collab.confirmHandoff({ handoffId: blockedPrep.handoff.id }),
    /handoff:uncertain-write/,
  );

  uncertainActive = false;
  const reconciled = await collab.reconcileHandoffWrite({
    handoffId: blockedPrep.handoff.id,
    resolvedBy: 'usuario-local',
    resolutionNote: 'Cambio en README.md inspeccionado y limpio.',
  });
  assert.equal(reconciled.handoff.status, 'draft');

  // F2 Bandeja entre proyectos reúne los 4 pendientes (EGM alpha, Comparación alpha, Gate beta, Relevo draft alpha)
  const inboxSnap = await collab.getSnapshot();
  assert.equal(inboxSnap.pendingDecisions.length, 4);
  const egmItem = inboxSnap.pendingDecisions.find(i => i.kind === 'egm-approval' && i.id === egmRun.id)!;
  const gateItem = inboxSnap.pendingDecisions.find(i => i.kind === 'workflow-gate' && i.id === betaRun.id)!;
  const cmpItem = inboxSnap.pendingDecisions.find(i => i.kind === 'parallel-comparison' && i.id === comparison.id)!;
  const handoffItem = inboxSnap.pendingDecisions.find(i => i.kind === 'handoff-confirm' && i.id === blockedPrep.handoff.id)!;
  assert.ok(egmItem && gateItem && cmpItem && handoffItem);
  assert.equal(cmpItem.summary, comparison.promptSummary);
  for (const [index, ref] of cmpItem.evidenceRefs.entries()) {
    assert.ok(!('content' in ref) && 'versionId' in ref && typeof ref.versionId === 'string');
    assert.equal((await collab.readEvidenceVersion(ref.versionId)).content,
      (index === 0 ? comparison.left : comparison.right).outputText);
  }
  assert.deepEqual(gateItem.dependentSteps, ['Construcción Beta']);

  // Guarda anti-drift de versión en bandeja
  await assert.rejects(
    () =>
      collab.resolveDecision({
        itemId: egmItem.id,
        kind: 'egm-approval',
        action: 'approve',
        expectedVersionTag: 'stale-version-hash',
      }),
    /decisions:stale-version/,
  );

  await collab.resolveDecision({
    itemId: egmItem.id,
    kind: 'egm-approval',
    action: 'approve',
    expectedVersionTag: egmItem.reviewedVersionTag,
    decidedBy: 'usuario-local',
    note: 'Aprobado desde bandeja.',
  });
  await collab.resolveDecision({
    itemId: gateItem.id,
    kind: 'workflow-gate',
    action: 'approve',
    expectedVersionTag: gateItem.reviewedVersionTag,
    decidedBy: 'usuario-local',
  });
  await collab.resolveDecision({
    itemId: cmpItem.id,
    kind: 'parallel-comparison',
    action: 'choose-B',
    expectedVersionTag: cmpItem.reviewedVersionTag,
    decidedBy: 'usuario-local',
  });

  // Confirmar handoff directamente y comprobar dos sesiones vinculadas a la misma tarea
  const dispatched = await collab.confirmHandoff({
    handoffId: blockedPrep.handoff.id,
    toSessionId: 'ses-claude-cont-02',
  });
  assert.equal(dispatched.handoff.status, 'dispatched');
  assert.equal(dispatched.handoff.linkedSessions.length, 2);
  assert.equal(dispatched.handoff.linkedSessions[0]?.sessionId, 'ses-agy-001');
  assert.equal(dispatched.handoff.linkedSessions[1]?.sessionId, 'ses-claude-cont-02');

  const reopenedCollab = new CollaborationService(w.dataRoot, {
    getTaskSessionObservedAt,
    getProjects: () => w.projects,
    workflowStudio: studio,
    mcpBridgesSrcDir: resolve('packages', 'mcp-bridges', 'src'),
  });
  const afterSnap = await reopenedCollab.getSnapshot();
  assert.equal(afterSnap.pendingDecisions.length, 0);
  assert.equal(afterSnap.decisionHistory.length, 3);
  assert.equal(afterSnap.handoffs[0]?.status, 'dispatched');

  // Inspector MCP 1.0 Desktop: verifica 5 módulos y bridge_ping v1.0.0 en los 3 servidores
  const mcpInfo = await reopenedCollab.inspectMcpBridges(w.projectA);
  assert.equal(mcpInfo.policyModulePresent, true);
  assert.equal(mcpInfo.requiredModulesPresent, true);
  assert.deepEqual(mcpInfo.missingFiles, []);
  assert.equal(mcpInfo.servers.length, 3);
  for (const srv of mcpInfo.servers) {
    assert.equal(srv.exists, true);
    assert.equal(srv.pingOk, true, `Ping fallido para ${srv.serverId}: ${srv.error}`);
    assert.equal(srv.version, '1.0.0');
    assert.deepEqual(srv.tools, ['bridge_ping']);
  }
  assert.match(mcpInfo.snippets.readOnlyProjectJson, /--allow-project-data/);
  assert.match(mcpInfo.snippets.readWriteMailboxJson, /--mailbox-as/);
});
