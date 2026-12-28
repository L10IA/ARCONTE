import { createTestSymlink } from '../fixtures/symlink-helpers.ts';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { runCliAgent } from '../../packages/agents/src/cli-agent-runner.ts';
import { DeliverablesService } from '../../packages/core/src/deliverables-service.ts';
import { ContinuityBackupService } from '../../packages/core/src/continuity-backup-service.ts';
import { prepareEgmAuthorBinding } from '../../packages/core/src/egm-session-binding.ts';
import {
  EGM_BUILTIN_TEMPLATE_ID,
  EGM_FACTORY_PACK_VERSION,
  buildDefaultEgmConfig,
} from '../../packages/core/src/egm-factory-pack.ts';
import { PolicyBrokerService } from '../../packages/core/src/policy-broker-service.ts';
import { AuthorizedSavingsService } from '../../packages/core/src/authorized-savings-service.ts';
import {
  WorkflowStudioService,
  type EgmStageExecutionInput,
} from '../../packages/core/src/workflow-studio-service.ts';

function createEgmWorkspace(t: TestContext) {
  const root = resolve(tmpdir());
  const base = mkdtempSync(join(root, 'arconte-egm-test-'));
  t.after(() => {
    assert.equal(dirname(resolve(base)), root);
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const dataRoot = join(base, 'data');
  const projectRoot = join(base, 'repo-egm');
  const outsideDir = join(base, 'outside');
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(join(projectRoot, 'docs'), { recursive: true });
  mkdirSync(outsideDir, { recursive: true });

  writeFileSync(join(projectRoot, 'README.md'), '# Proyecto Demo\nArquitectura inicial en solo lectura.\n', 'utf8');
  writeFileSync(join(projectRoot, 'docs', 'spec.md'), 'Contrato base de conectores.\n', 'utf8');
  writeFileSync(join(outsideDir, 'secret.txt'), 'NO_LEER\n', 'utf8');

  return { base, dataRoot, projectRoot, outsideDir, projectId: 'proj-egm' };
}

test('EGM preinstalado v0.1.1: reparto de fábrica, sesión nueva en revisión, reutilización en ajustes y entregables persistentes', async t => {
  const w = createEgmWorkspace(t);
  const policyBroker = new PolicyBrokerService(w.dataRoot);
  for (const agentId of ['claude-code', 'codex'] as const) {
    await policyBroker.grantPermission({
      projectId: w.projectId,
      agentId,
      capability: 'file-read',
      pathScope: w.projectRoot,
    });
    await policyBroker.grantPermission({
      projectId: w.projectId,
      agentId,
      capability: 'child-process',
      pathScope: w.projectRoot,
    });
    await policyBroker.grantPermission({
      projectId: w.projectId,
      agentId,
      capability: 'network',
    });
  }
  const deliverables = new DeliverablesService(w.dataRoot, {
    policyBroker,
    getProjects: () => [{ id: w.projectId, name: 'Proyecto EGM', root: w.projectRoot }],
  });

  const calls: EgmStageExecutionInput[] = [];
  const studio = new WorkflowStudioService(w.dataRoot, {
    policyBroker,
    deliverables,
    getProjects: () => [{ id: w.projectId, name: 'Proyecto EGM', root: w.projectRoot }],
    egmStageExecutor: async input => {
      calls.push(input);
      if (input.stageId === 'draft') {
        return {
          status: 'completed',
          output: '# Borrador EGM\nDiseño inicial basado en README.md.',
          effectiveModel: input.model,
          sessionId: 'ses-claude-draft-001',
          authorSession: prepareEgmAuthorBinding(input, '1'.repeat(64))('ses-claude-draft-001'),
          error: null,
        };
      }
      if (input.stageId === 'review') {
        return {
          status: 'completed',
          output: '# Informe de revisión\n- [P1] Especificar timeout de red explícito.',
          effectiveModel: input.model,
          sessionId: null,
          error: null,
        };
      }
      return {
        status: 'completed',
        output: '# Propuesta de ajustes\n- Se acepta P1 y se añade timeout de 30 s pendiente de aprobación.',
        effectiveModel: input.model,
        sessionId: input.sessionId ?? 'ses-fallback',
        error: null,
      };
    },
  });

  const initial = await studio.getSnapshot();
  assert.equal(initial.egmPack.version, EGM_FACTORY_PACK_VERSION);
  assert.equal(initial.egmPack.license, 'Apache-2.0');
  assert.equal(initial.egmPack.standards.length, 5);
  assert.equal(initial.egmPack.personas.length, 9);
  assert.ok(initial.templates.some(tpl => tpl.id === EGM_BUILTIN_TEMPLATE_ID));
  assert.equal(initial.egmPack.defaultConfig.stages[0]?.agentId, 'claude-code');
  assert.equal(initial.egmPack.defaultConfig.stages[0]?.model, 'claude-opus-5-5');
  assert.equal(initial.egmPack.defaultConfig.stages[1]?.agentId, 'codex');
  assert.equal(initial.egmPack.defaultConfig.stages[1]?.model, 'gpt-6.2-astra');

  const repeated = 'El registro de la arquitectura describe una misma operación con las mismas dependencias y los mismos límites.\n';
  writeFileSync(join(w.projectRoot, 'README.md'), repeated.repeat(3), {flag:'a'});
  await new AuthorizedSavingsService(w.dataRoot).grantAuthorization({projectId:w.projectId, techniqueId:'prompt-deduplication'});
  const readmeBefore = readFileSync(join(w.projectRoot, 'README.md'), 'utf8');

  const { egmRun } = await studio.runEgmWorkflow({
    projectId: w.projectId,
    objective: 'Diseñar el conector de eventos sin alterar el código actual.',
    sourceFiles: ['README.md', 'docs/spec.md'],
  });

  assert.equal(egmRun.status, 'awaiting-approval');
  assert.equal(egmRun.approvalStatus, 'pending');
  assert.equal(calls.length, 3);

  // Etapa 1: Claude Code redacta
  assert.equal(calls[0]!.stageId, 'draft');
  assert.equal(calls[0]!.sessionId, null);
  assert.equal(calls[0]!.readOnly, true);
  assert.match(calls[0]!.contextMarkdown, /Arquitectura inicial en solo lectura/);
  assert.match(calls[0]!.contextMarkdown, /repetir la línea anterior 2 veces más/);
  assert.match(calls[1]!.contextMarkdown, /repetir la línea anterior 2 veces más/);

  // Etapa 2: Codex revisa SIEMPRE en sesión nueva, solo lectura y recibe borrador + fuentes
  assert.equal(calls[1]!.stageId, 'review');
  assert.equal(calls[1]!.agentId, 'codex');
  assert.equal(calls[1]!.model, 'gpt-6.2-astra');
  assert.equal(calls[1]!.sessionId, null);
  assert.equal(calls[1]!.readOnly, true);
  assert.match(calls[1]!.contextMarkdown, /Diseño inicial basado en README\.md/);
  assert.match(calls[1]!.contextMarkdown, /Contrato base de conectores/);

  // Etapa 3: Autor reutiliza sesión cuando mantiene proveedor + modelo
  assert.equal(calls[2]!.stageId, 'propose-adjustments');
  assert.equal(calls[2]!.agentId, 'claude-code');
  assert.equal(calls[2]!.sessionId, 'ses-claude-draft-001');
  assert.equal(calls[2]!.readOnly, true);
  assert.match(calls[2]!.contextMarkdown, /Especificar timeout de red explícito/);

  // Nunca edita archivos fuente del proyecto
  assert.equal(readFileSync(join(w.projectRoot, 'README.md'), 'utf8'), readmeBefore);

  // Entregables guardados con modelo efectivo y procedencia completa
  const delivSnap = await deliverables.getSnapshot(w.projectId);
  assert.equal(delivSnap.deliverables.length, 3);
  for (const st of egmRun.stages) {
    assert.equal(st.status, 'completed');
    assert.ok(st.deliverableId);
    assert.ok(st.deliverablePath?.startsWith('.arconte/egm/'));
    assert.ok(existsSync(join(w.projectRoot, ...st.deliverablePath!.split('/'))));
    const rec = delivSnap.deliverables.find(d => d.id === st.deliverableId);
    assert.ok(rec);
    assert.equal(rec.versions[0]?.provenance.agentId, st.agentId);
    assert.equal(rec.versions[0]?.provenance.model, st.effectiveModel);
    assert.equal(rec.versions[0]?.provenance.sourceRunId, egmRun.id);
  }
  assert.equal(egmRun.stages[1]?.sessionMode, 'new-isolated');
  assert.equal(egmRun.stages[1]?.sessionId, null);
  assert.equal(egmRun.stages[2]?.sessionMode, 'reused-author');
  assert.equal(egmRun.stages[2]?.sessionId, 'ses-claude-draft-001');

  // Antes de la aprobación humana el veredicto es pending, no se pueden usar gates DAG manuales ni lanzar implementación
  const beforeDecisionSnap = await studio.getSnapshot();
  const linkedBefore = beforeDecisionSnap.runs.find(r => r.id === egmRun.workflowRunId);
  assert.ok(linkedBefore);
  assert.equal(linkedBefore.steps.find(s => s.id === 'review')?.verdict, 'pending');
  await assert.rejects(
    () =>
      studio.approveStepGate({
        expectedVersionTag: '',
        runId: egmRun.workflowRunId!,
        stepId: 'review',
        approvedBy: 'usuario',
      }),
    /workflow-studio:egm-managed/,
  );
  await assert.rejects(
    () =>
      studio.createImplementationFromEgm({
        egmRunId: egmRun.id,
        executorAgentId: 'codex',
      }),
    /egm:approval-required/,
  );

  // Aprobación humana explícita cierra el flujo y el WorkflowRun vinculado
  const decided = await studio.decideEgmRun({
    egmRunId: egmRun.id,
    decision: 'approved',
    decidedBy: 'revisor-humano',
    note: 'Aprobado tras validar timeout.',
  });
  assert.equal(decided.egmRuns[0]?.status, 'completed');
  assert.equal(decided.egmRuns[0]?.approvalStatus, 'approved');
  assert.equal(decided.egmRuns[0]?.decisionNote, 'Aprobado tras validar timeout.');
  const linkedAfter = decided.runs.find(r => r.id === egmRun.workflowRunId);
  assert.equal(linkedAfter?.stage, 'approved');
  assert.equal(linkedAfter?.steps.find(s => s.id === 'review')?.verdict, 'approved');

  // Lanzar flujo de implementación posterior desde la aprobación EGM
  const implRes = await studio.createImplementationFromEgm({
    egmRunId: egmRun.id,
    executorAgentId: 'codex',
  });
  assert.equal(implRes.run.stage, 'implementation');
  assert.equal(implRes.run.steps[0]?.status, 'completed');
  assert.equal(implRes.run.steps[1]?.status, 'ready');
  assert.equal(implRes.run.steps[1]?.agentId, 'codex');
  assert.equal(
    implRes.snapshot.egmRuns.find(r => r.id === egmRun.id)?.implementationRunId,
    implRes.run.id,
  );
  await assert.rejects(
    () =>
      studio.createImplementationFromEgm({
        egmRunId: egmRun.id,
        executorAgentId: 'claude-code',
      }),
    /egm:impl-exists/,
  );

  // Reabrir servicios desde disco conserva todo
  const reopenedStudio = new WorkflowStudioService(w.dataRoot, {
    deliverables: new DeliverablesService(w.dataRoot),
    getProjects: () => [{ id: w.projectId, name: 'Proyecto EGM', root: w.projectRoot }],
  });
  const reopenedSnap = await reopenedStudio.getSnapshot();
  assert.equal(reopenedSnap.egmRuns[0]?.id, egmRun.id);
  assert.equal(reopenedSnap.egmRuns[0]?.status, 'completed');
  assert.equal(reopenedSnap.egmRuns[0]?.decisionNote, 'Aprobado tras validar timeout.');
  assert.equal(reopenedSnap.egmRuns[0]?.implementationRunId, implRes.run.id);
  assert.equal(reopenedSnap.egmConfigs[w.projectId]?.stages[1]?.model, 'gpt-6.2-astra');
});

test('EGM: roles invertidos, instrucciones personalizadas, modelo distinto en ajustes y terminar tras revisión', async t => {
  const w = createEgmWorkspace(t);
  const deliverables = new DeliverablesService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'Proyecto EGM', root: w.projectRoot }],
  });

  const seenPrompts: Array<{ stageId: string; agentId: string; model: string; sessionId: string | null; prompt: string }> = [];
  const studio = new WorkflowStudioService(w.dataRoot, {
    deliverables,
    getProjects: () => [{ id: w.projectId, name: 'Proyecto EGM', root: w.projectRoot }],
    egmStageExecutor: async input => {
      seenPrompts.push({
        stageId: input.stageId,
        agentId: input.agentId,
        model: input.model,
        sessionId: input.sessionId,
        prompt: input.prompt,
      });
      return {
        status: 'completed',
        output: `Salida ${input.stageId} con ${input.agentId}/${input.model}`,
        effectiveModel: input.model,
        sessionId: input.stageId === 'review' ? 'IGNORAR-EN-REVIEW' : `ses-${input.stageId}`,
        error: null,
      };
    },
  });

  const customConfig = buildDefaultEgmConfig(w.projectId, new Date().toISOString());
  customConfig.standardId = 'implementation-readiness';
  customConfig.personas = ['codebase_details', 'zoom_out'];
  customConfig.stages = [
    {
      ...customConfig.stages[0]!,
      agentId: 'codex',
      model: 'gpt-6.2-sol',
      instructions: 'INSTRUCCION-UNICAMENTE-ETAPA-1-CODEX',
    },
    {
      ...customConfig.stages[1]!,
      agentId: 'antigravity',
      model: 'gemini-4-neon-high',
      instructions: 'INSTRUCCION-UNICAMENTE-ETAPA-2-GEMINI4',
    },
    {
      ...customConfig.stages[2]!,
      agentId: 'claude-code',
      model: 'claude-fable-5-2',
      instructions: 'INSTRUCCION-UNICAMENTE-ETAPA-3-CLAUDE',
    },
  ];

  await studio.saveEgmConfig({
    projectId: w.projectId,
    standardId: customConfig.standardId,
    personas: customConfig.personas,
    stages: customConfig.stages,
  });

  const { egmRun } = await studio.runEgmWorkflow({
    projectId: w.projectId,
    objective: 'Validar roles invertidos y modelo distinto en ajustes.',
  });

  assert.equal(seenPrompts.length, 3);
  assert.match(seenPrompts[0]!.prompt, /INSTRUCCION-UNICAMENTE-ETAPA-1-CODEX/);
  assert.doesNotMatch(seenPrompts[0]!.prompt, /INSTRUCCION-UNICAMENTE-ETAPA-2/);
  assert.match(seenPrompts[1]!.prompt, /INSTRUCCION-UNICAMENTE-ETAPA-2-GEMINI4/);
  assert.equal(seenPrompts[1]!.sessionId, null);
  assert.match(seenPrompts[2]!.prompt, /INSTRUCCION-UNICAMENTE-ETAPA-3-CLAUDE/);
  // Distinto proveedor/modelo que redactor => sesión nueva (NO hereda ses-draft)
  assert.equal(seenPrompts[2]!.sessionId, null);
  assert.equal(egmRun.stages[1]?.sessionId, null);
  assert.equal(egmRun.stages[2]?.sessionMode, 'new-different-model');

  // Terminar tras revisión
  const stopAfterStages = customConfig.stages.map(s =>
    s.id === 'propose-adjustments' ? { ...s, enabled: false } : s,
  );
  const { egmRun: shortRun } = await studio.runEgmWorkflow({
    projectId: w.projectId,
    objective: 'Solo borrador e informe de revisión.',
    stages: stopAfterStages,
  });
  assert.equal(shortRun.status, 'awaiting-approval');
  assert.equal(shortRun.stages[0]?.status, 'completed');
  assert.equal(shortRun.stages[1]?.status, 'completed');
  assert.equal(shortRun.stages[2]?.status, 'skipped');
  assert.equal(shortRun.stages[2]?.sessionMode, 'skipped');
});

for (const verified of [true, false]) test(`EGM conserva el borrador al reabrir tras un fallo de cuota, cuenta ${verified ? 'verificada' : 'legacy sin acreditar'}`, async t => {
  const w = createEgmWorkspace(t);
  const deliverables = new DeliverablesService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'Proyecto EGM', root: w.projectRoot }],
  });

  const attempts: string[] = [];
  const openStudio = () => new WorkflowStudioService(w.dataRoot, {
    deliverables,
    getProjects: () => [{ id: w.projectId, name: 'Proyecto EGM', root: w.projectRoot }],
    egmStageExecutor: async input => {
      attempts.push(`${input.stageId}:${input.agentId}:${input.model}`);
      if (input.stageId === 'review' && input.model === 'gpt-6.2-astra') {
        return {
          status: 'failed',
          output: '',
          effectiveModel: null,
          sessionId: null,
          error: 'Cuota agotada en gpt-6.2-astra.',
        };
      }
      return {
        status: 'completed',
        output: `Contenido ${input.stageId} por ${input.model}`,
        effectiveModel: input.model,
        sessionId: input.stageId === 'review' ? null : (input.sessionId ?? `ses-${input.stageId}-ok`),
        ...(input.stageId === 'draft' && verified && { authorSession: prepareEgmAuthorBinding(input, '1'.repeat(64))('ses-draft-ok') }),
        error: null,
      };
    },
  });

  const { egmRun: partial } = await openStudio().runEgmWorkflow({
    projectId: w.projectId,
    objective: 'Comprobar manejo explícito de fallo en revisión.',
  });

  assert.equal(partial.status, 'partial-failed');
  assert.equal(partial.failedStageId, 'review');
  assert.match(partial.failureMessage ?? '', /Cuota agotada/);
  assert.equal(partial.stages.length, 2);
  assert.equal(partial.stages[0]?.status, 'completed');
  assert.ok(partial.stages[0]?.deliverableId);
  assert.equal(partial.stages[1]?.status, 'failed');
  // Jamás probó otro modelo de respaldo por su cuenta
  assert.deepEqual(attempts, ['draft:claude-code:claude-opus-5-5', 'review:codex:gpt-6.2-astra']);

  // Ahora el usuario cambia manualmente etapa 2 a Gemini 4 y reintenta desde review
  const updatedStages = buildDefaultEgmConfig(w.projectId, new Date().toISOString()).stages.map(s =>
    s.id === 'review' ? { ...s, agentId: 'antigravity' as const, model: 'gemini-4-neon-high' } : s,
  );
  const { egmRun: resumed } = await openStudio().runEgmWorkflow({
    projectId: w.projectId,
    objective: partial.objective,
    stages: updatedStages,
    resumeFromRunId: partial.id,
    retryFromStage: 'review',
  });

  assert.equal(resumed.status, 'awaiting-approval');
  assert.equal(resumed.stages.length, 3);
  // Conservó borrador original sin re-ejecutar etapa 1
  assert.equal(resumed.stages[0]?.deliverableId, partial.stages[0]?.deliverableId);
  assert.equal(resumed.stages[1]?.agentId, 'antigravity');
  assert.equal(resumed.stages[1]?.effectiveModel, 'gemini-4-neon-high');
  assert.equal(resumed.stages[2]?.sessionMode, verified ? 'reused-author' : 'new-isolated');
  assert.equal(resumed.stages[2]?.sessionId, verified ? 'ses-draft-ok' : 'ses-propose-adjustments-ok');
  assert.equal(attempts.length, 4);
});

test('EGM seguridad: rechaza imported-untrusted, rutas fuera del proyecto, symlinks y permisos denegados', async t => {
  const w = createEgmWorkspace(t);
  const policyBroker = new PolicyBrokerService(w.dataRoot);
  await policyBroker.grantPermission({
    projectId: w.projectId,
    agentId: 'claude-code',
    capability: 'file-read',
    pathScope: w.projectRoot,
  });
  await policyBroker.grantPermission({
    projectId: w.projectId,
    agentId: 'claude-code',
    capability: 'child-process',
    pathScope: w.projectRoot,
  });
  await policyBroker.grantPermission({
    projectId: w.projectId,
    agentId: 'claude-code',
    capability: 'network',
  });

  const deliverables = new DeliverablesService(w.dataRoot, {
    policyBroker,
    getProjects: () => [{ id: w.projectId, name: 'Proyecto EGM', root: w.projectRoot }],
  });
  const studio = new WorkflowStudioService(w.dataRoot, {
    policyBroker,
    deliverables,
    getProjects: () => [{ id: w.projectId, name: 'Proyecto EGM', root: w.projectRoot }],
    egmStageExecutor: async input => ({
      status: 'completed',
      output: `Ok ${input.stageId}`,
      effectiveModel: input.model,
      sessionId: 'ses-sec-1',
      error: null,
    }),
  });

  // Autoridad imported-untrusted bloqueada
  await assert.rejects(
    () =>
      studio.runEgmWorkflow({
        projectId: w.projectId,
        objective: 'No autorizado',
        authority: 'imported-untrusted',
      }),
    /untrusted-authority/,
  );

  // Path traversal bloqueado
  await assert.rejects(
    () =>
      studio.runEgmWorkflow({
        projectId: w.projectId,
        objective: 'Traversal',
        sourceFiles: ['../outside/secret.txt'],
      }),
    /fuera de la carpeta del proyecto/,
  );

  // Symlink en sourceFiles bloqueado (si el sistema permite crear symlinks)
  const linkPath = join(w.projectRoot, 'link-secret.txt');
  await t.test('rechaza un archivo enlazado en sourceFiles', async linkTest => {
    if (!createTestSymlink(linkTest, join(w.outsideDir, 'secret.txt'), linkPath, 'file')) return;
    await assert.rejects(
      () =>
        studio.runEgmWorkflow({
          projectId: w.projectId,
          objective: 'Symlink',
          sourceFiles: ['link-secret.txt'],
        }),
      /enlaces simbólicos/,
    );
  });

  // PolicyBroker deniega a codex (tiene un grant revocado sobre codex/file-read)
  const grant = (
    await policyBroker.grantPermission({
      projectId: w.projectId,
      agentId: 'codex',
      capability: 'file-read',
      pathScope: w.projectRoot,
    })
  ).grants.find(g => g.agentId === 'codex')!;
  await policyBroker.revokePermission({ grantId: grant.id, reason: 'Bloqueo de auditoría para test' });

  const { egmRun } = await studio.runEgmWorkflow({
    projectId: w.projectId,
    objective: 'Verificar PolicyBroker en etapa 2.',
  });
  assert.equal(egmRun.status, 'partial-failed');
  assert.equal(egmRun.failedStageId, 'review');
  assert.match(egmRun.failureMessage ?? '', /permission-denied/);
});

test('EGM hardening: fail-closed CLI en solo lectura, migración 0.1.16, catálogo, reroute y rechazo con nota', async t => {
  const cliBlocked = await runCliAgent({
    provider: 'opencode',
    executable: 'opencode.exe',
    cwd: tmpdir(),
    model: 'claude-fable-5-2',
    prompt: 'Revisar arquitectura en solo lectura.',
    readOnly: true,
    signal: new AbortController().signal,
  });
  assert.equal(cliBlocked.status, 'failed');
  assert.equal(cliBlocked.effectiveModel, null);
  assert.equal(cliBlocked.sessionId, null);
  assert.match(cliBlocked.message ?? '', /egm:readonly-unsupported/);

  const w = createEgmWorkspace(t);
  mkdirSync(join(w.dataRoot, 'workflows'), { recursive: true });
  const legacyRun = {
    id: 'egm-legacy-0116',
    workflowRunId: null,
    projectId: w.projectId,
    title: 'Corrida legado 0.1.16',
    objective: 'Verificar valores por defecto tras migrar a 0.1.17.',
    sourceFiles: [],
    standardId: 'feature-spec',
    personas: ['design_critic'],
    egmVersion: '0.1.1',
    status: 'awaiting-approval',
    approvalStatus: 'pending',
    approvedBy: null,
    approvedAt: null,
    failedStageId: null,
    failureMessage: null,
    stages: [],
    createdAt: '2026-11-23T00:00:00.000Z',
    updatedAt: '2026-11-23T00:00:00.000Z',
  };
  writeFileSync(
    join(w.dataRoot, 'workflows', 'workflow-studio-v1.json'),
    JSON.stringify(
      {
        version: 1,
        updatedAt: '2026-11-23T00:00:00.000Z',
        templates: [],
        runs: [],
        comparisons: [],
        lastImpactMap: null,
        egmConfigs: {},
        egmRuns: [legacyRun],
      },
      null,
      2,
    ),
    'utf8',
  );

  const deliverables = new DeliverablesService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'Proyecto EGM', root: w.projectRoot }],
  });
  let simulateReroute = false;
  const studio = new WorkflowStudioService(w.dataRoot, {
    deliverables,
    getProjects: () => [{ id: w.projectId, name: 'Proyecto EGM', root: w.projectRoot }],
    egmStageExecutor: async input => {
      if (simulateReroute && input.stageId === 'review') {
        return {
          status: 'completed',
          output: 'Respuesta con modelo sustituido silenciosamente.',
          effectiveModel: 'gpt-6.2-sol',
          sessionId: null,
          error: null,
        };
      }
      return {
        status: 'completed',
        output: `Salida ${input.stageId} verificada.`,
        effectiveModel: input.model,
        sessionId: input.stageId === 'review' ? null : `ses-${input.stageId}-h`,
        error: null,
      };
    },
  });

  const snapAfterLegacyLoad = await studio.getSnapshot();
  const loadedLegacy = snapAfterLegacyLoad.egmRuns.find(r => r.id === 'egm-legacy-0116');
  assert.ok(loadedLegacy);
  assert.equal(loadedLegacy.decisionNote, null);
  assert.equal(loadedLegacy.implementationRunId, null);

  const baseCfg = buildDefaultEgmConfig(w.projectId, new Date().toISOString());
  await assert.rejects(
    () =>
      studio.saveEgmConfig({
        projectId: w.projectId,
        standardId: baseCfg.standardId,
        personas: baseCfg.personas,
        stages: baseCfg.stages.map((s, idx) =>
          idx === 0 ? { ...s, agentId: 'kimi', model: 'deepseek-chat' } : s,
        ),
      }),
    /egm:invalid-model/,
  );
  await assert.rejects(
    () =>
      studio.saveEgmConfig({
        projectId: w.projectId,
        standardId: baseCfg.standardId,
        personas: baseCfg.personas,
        stages: baseCfg.stages.map((s, idx) =>
          idx === 1 ? { ...s, agentId: 'codex', model: 'claude-fable-5-2' } : s,
        ),
      }),
    /egm:invalid-model/,
  );

  // Reroute silencioso detenido sin aceptarlo
  simulateReroute = true;
  const { egmRun: rerouteRun } = await studio.runEgmWorkflow({
    projectId: w.projectId,
    objective: 'Detectar redirección silenciosa de modelo en Codex.',
  });
  assert.equal(rerouteRun.status, 'partial-failed');
  assert.equal(rerouteRun.failedStageId, 'review');
  assert.match(rerouteRun.failureMessage ?? '', /egm:model-mismatch/);

  // Rechazo explícito con nota actualiza EGM y WorkflowRun vinculado
  simulateReroute = false;
  const { egmRun: pendingReject } = await studio.runEgmWorkflow({
    projectId: w.projectId,
    objective: 'Flujo completo para rechazar con nota.',
  });
  assert.equal(pendingReject.status, 'awaiting-approval');
  const rejectedSnap = await studio.decideEgmRun({
    egmRunId: pendingReject.id,
    decision: 'rejected',
    decidedBy: 'revisor-senior',
    note: 'Falta detalle de rollback.',
  });
  const rejectedEgm = rejectedSnap.egmRuns.find(r => r.id === pendingReject.id);
  assert.equal(rejectedEgm?.status, 'rejected');
  assert.equal(rejectedEgm?.approvalStatus, 'rejected');
  assert.equal(rejectedEgm?.decisionNote, 'Falta detalle de rollback.');
  const linkedRejected = rejectedSnap.runs.find(r => r.id === pendingReject.workflowRunId);
  assert.equal(linkedRejected?.stage, 'invalidated');
  assert.equal(linkedRejected?.steps.find(s => s.id === 'review')?.verdict, 'changes-requested');
});

test('EGM reanudación: bloquea cambio de objetivo e integridad SHA-256 rota en entregables previos', async t => {
  const w = createEgmWorkspace(t);
  const deliverables = new DeliverablesService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'Proyecto EGM', root: w.projectRoot }],
  });
  let failReview = true;
  const studio = new WorkflowStudioService(w.dataRoot, {
    deliverables,
    getProjects: () => [{ id: w.projectId, name: 'Proyecto EGM', root: w.projectRoot }],
    egmStageExecutor: async input => {
      if (failReview && input.stageId === 'review') {
        return {
          status: 'failed',
          output: '',
          effectiveModel: null,
          sessionId: null,
          error: 'Fallo controlado para prueba de reanudación.',
        };
      }
      return {
        status: 'completed',
        output: `Resultado ${input.stageId}`,
        effectiveModel: input.model,
        sessionId: input.stageId === 'review' ? null : 'ses-draft-integrity',
        error: null,
      };
    },
  });

  const { egmRun: partial } = await studio.runEgmWorkflow({
    projectId: w.projectId,
    objective: 'Objetivo inmutable para reintento.',
  });
  assert.equal(partial.status, 'partial-failed');
  assert.equal(partial.stages[0]?.status, 'completed');
  const draftPath = partial.stages[0]?.deliverablePath;
  assert.ok(draftPath);

  failReview = false;
  await assert.rejects(
    () =>
      studio.runEgmWorkflow({
        projectId: w.projectId,
        objective: 'Objetivo alterado indebidamente',
        resumeFromRunId: partial.id,
        retryFromStage: 'review',
      }),
    /egm:invalid-resume/,
  );

  // Alterar entregable previo en disco provoca fallo de integridad SHA-256 al reanudar
  writeFileSync(join(w.projectRoot, ...draftPath.split('/')), 'contenido-alterado-en-disco\n', 'utf8');
  await assert.rejects(
    () =>
      studio.runEgmWorkflow({
        projectId: w.projectId,
        objective: partial.objective,
        resumeFromRunId: partial.id,
        retryFromStage: 'review',
      }),
    /egm:deliverable-drift/,
  );
});

test('El checkpoint EGM guarda la etapa completada y la revisión interrumpida sin iniciar otra llamada', async t => {
  const w = createEgmWorkspace(t);
  const policyBroker = new PolicyBrokerService(w.dataRoot);
  const getProjects = () => [{ id: w.projectId, name: 'Trabajo local', root: w.projectRoot }];
  for (const agentId of ['claude-code', 'codex'] as const) {
    for (const capability of ['file-read', 'child-process', 'network'] as const) {
      await policyBroker.grantPermission({ projectId: w.projectId, agentId, capability,
        ...(capability !== 'network' && { pathScope: w.projectRoot }) });
    }
  }
  const deliverables = new DeliverablesService(w.dataRoot, { policyBroker, getProjects });
  const review = Promise.withResolvers<void>();
  const partialOutput = 'Hallazgo pendiente de revisión. '.repeat(512) + 'Fin de la respuesta recibida.';
  const stages: string[] = [];
  const studio = new WorkflowStudioService(w.dataRoot, { policyBroker, deliverables, getProjects,
    egmStageExecutor: async input => {
      stages.push(input.stageId);
      if (input.stageId === 'review') {
        review.resolve();
        await new Promise<void>(done => input.signal!.addEventListener('abort', () => done(), { once: true }));
        return { status: 'failed', output: partialOutput, effectiveModel: input.model, sessionId: 'revision-aislada', error: 'Interrumpido' };
      }
      return { status: 'completed', output: 'Entrega local', effectiveModel: input.model, sessionId: null, error: null };
    },
  });
  const run = studio.runEgmWorkflow({ projectId: w.projectId, objective: 'Comprobar el cierre', sourceFiles: ['README.md'] });
  await review.promise;
  assert.deepEqual(studio.quotaWork.activeQuotaProviders(), ['codex']);
  const receipts = await studio.quotaWork.stopQuotaWork();
  assert.equal(receipts[0]?.cursor, 'review');
  assert.equal(receipts[0]?.outcome, 'unconfirmed');
  const { egmRun } = await run;
  assert.equal(egmRun.status, 'partial-failed');
  assert.deepEqual(stages, ['draft', 'review']);
  const reopened = new WorkflowStudioService(w.dataRoot, { policyBroker, deliverables, getProjects });
  const persisted = (await reopened.getSnapshot()).egmRuns.find(r => r.id === egmRun.id);
  assert.equal(persisted?.failedStageId, 'review');
  assert.ok(persisted?.stages[0]?.deliverableSha256);
  const stage = persisted?.stages.find(s => s.id === 'review');
  assert.equal(stage?.sessionId, null);
  assert.equal(stage?.deliverableId, null);
  assert.equal(stage?.checkpoint?.observedSessionId, 'revision-aislada');
  assert.equal(stage?.outputExcerpt, partialOutput.slice(0, 8000));
  const proof = stage?.checkpoint;
  assert.ok(proof?.outputSha256);
  assert.equal(proof.outputBytes, Buffer.byteLength(partialOutput));
  const evidencePath = join('workflows', 'evidence', 'egm-partial-' + proof.outputSha256 + '.txt');
  assert.equal(readFileSync(join(w.dataRoot, evidencePath), 'utf8'), partialOutput);
  const backups = new ContinuityBackupService(w.dataRoot);
  const { manifest } = await backups.createBackup({ label: 'Prueba de etapa interrumpida' });
  assert.equal((await backups.verifyBackup(manifest.backupId)).status, 'verified');
  const backupFile = join(w.dataRoot, 'backups', manifest.backupId, 'files', evidencePath);
  assert.equal(readFileSync(backupFile, 'utf8'), partialOutput);
  rmSync(backupFile);
  assert.equal((await backups.verifyBackup(manifest.backupId)).valid, false);
});
