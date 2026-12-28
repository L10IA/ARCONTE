import { createTestSymlink } from '../fixtures/symlink-helpers.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { deliverableMaxBytes } from '../../packages/contracts/src/deliverables.ts';
import { DeliverablesService } from '../../packages/core/src/deliverables-service.ts';
import { PolicyBrokerService } from '../../packages/core/src/policy-broker-service.ts';
import {
  WorkflowStudioService,
  assertNoSymlinkSegments,
  computeStructuredTextDiff,
} from '../../packages/core/src/workflow-studio-service.ts';

const sha256 = (value: string | Buffer): string =>
  createHash('sha256').update(value).digest('hex');

function createWorkspace(t: TestContext): {
  base: string;
  dataRoot: string;
  projectRoot: string;
  outsideDir: string;
  projectId: string;
} {
  const root = resolve(tmpdir());
  const base = mkdtempSync(join(root, 'arconte-e7-m4-test-'));
  t.after(() => {
    assert.equal(dirname(resolve(base)), root);
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const dataRoot = join(base, 'data');
  const projectRoot = join(base, 'project-alpha');
  const outsideDir = join(base, 'outside');
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(join(projectRoot, 'src'), { recursive: true });
  mkdirSync(join(projectRoot, 'docs'), { recursive: true });
  mkdirSync(join(projectRoot, 'node_modules', 'fake-pkg'), { recursive: true });
  mkdirSync(outsideDir, { recursive: true });

  writeFileSync(join(projectRoot, 'src', 'core.ts'), 'export const coreVersion = 1;\n', 'utf8');
  writeFileSync(join(projectRoot, 'src', 'utils.ts'), 'export const helper = () => "ok";\n', 'utf8');
  writeFileSync(
    join(projectRoot, 'src', 'entry.ts'),
    "import { coreVersion } from './core';\nimport { helper } from './utils.js';\nexport const out = coreVersion + helper().length;\n",
    'utf8',
  );
  writeFileSync(
    join(projectRoot, 'docs', 'architecture.md'),
    'Revisa [entrada](../src/entry.ts) y [web](https://example.com).\n',
    'utf8',
  );
  writeFileSync(
    join(projectRoot, 'src', 'config.json'),
    JSON.stringify({ $ref: './schema.json' }, null, 2),
    'utf8',
  );
  writeFileSync(join(projectRoot, 'src', 'schema.json'), '{"type":"object"}\n', 'utf8');
  writeFileSync(
    join(projectRoot, 'node_modules', 'fake-pkg', 'index.ts'),
    "import '../../src/core';\n",
    'utf8',
  );

  return { base, dataRoot, projectRoot, outsideDir, projectId: 'alpha' };
}

test('E7 flujos DAG configurables, compuertas, PolicyBroker, sellado SHA-256 e invalidación', async t => {
  const w = createWorkspace(t);
  const policyBroker = new PolicyBrokerService(w.dataRoot);
  const studio = new WorkflowStudioService(w.dataRoot, {
    policyBroker,
    getProjects: () => [{ id: w.projectId, name: 'Alpha', root: w.projectRoot }],
  });

  const initial = await studio.getSnapshot();
  assert.equal(initial.statePath, join(w.dataRoot, 'workflows', 'workflow-studio-v1.json'));
  assert.ok(initial.templates.some(tpl => tpl.id === 'builtin-plan-impl-review'));
  assert.ok(initial.templates.some(tpl => tpl.id === 'builtin-parallel-impl-review'));

  // Validación DAG: ciclos, auto-dependencias y referencias rotas se rechazan.
  await assert.rejects(
    () =>
      studio.createTemplate({
        name: 'Ciclo inválido',
        steps: [
          {
            id: 'a',
            title: 'Paso A',
            kind: 'plan',
            agentId: 'antigravity',
            dependsOn: ['b'],
            promptTemplate: 'A',
            requiredCapabilities: ['file-read'],
          },
          {
            id: 'b',
            title: 'Paso B',
            kind: 'review',
            agentId: 'codex',
            dependsOn: ['a'],
            promptTemplate: 'B',
            requiredCapabilities: ['file-read'],
          },
        ],
      }),
    /Dependencia cíclica/,
  );

  await assert.rejects(
    () =>
      studio.createTemplate({
        name: 'Dependencia faltante',
        steps: [
          {
            id: 'a',
            title: 'Paso A',
            kind: 'plan',
            agentId: 'antigravity',
            dependsOn: ['ghost'],
            promptTemplate: 'A',
            requiredCapabilities: ['file-read'],
          },
        ],
      }),
    /inexistente/,
  );

  // Plantilla configurable con compuerta de aprobación.
  await studio.createTemplate({
    id: 'gated-flow',
    name: 'Flujo con compuerta',
    steps: [
      {
        id: 'plan',
        title: 'Planificación',
        kind: 'plan',
        agentId: 'antigravity',
        dependsOn: [],
        promptTemplate: 'Planifica',
        requiredCapabilities: ['file-read'],
        gateRequiresApproval: true,
      },
      {
        id: 'impl',
        title: 'Implementación',
        kind: 'implementation',
        agentId: 'claude-code',
        dependsOn: ['plan'],
        promptTemplate: 'Implementa',
        requiredCapabilities: ['file-read', 'file-write'],
      },
      {
        id: 'rev',
        title: 'Revisión',
        kind: 'review',
        agentId: 'codex',
        dependsOn: ['impl'],
        promptTemplate: 'Revisa',
        requiredCapabilities: ['file-read'],
      },
    ],
  });

  const { run } = await studio.instantiateWorkflow({
    templateId: 'gated-flow',
    projectId: w.projectId,
    taskId: 'task-101',
    title: 'Refactor core E7',
  });
  assert.equal(run.steps[0]!.status, 'ready');
  assert.equal(run.steps[1]!.status, 'blocked');
  assert.equal(run.steps[2]!.status, 'blocked');

  // Fail-closed ante imported-untrusted y falta de permiso en PolicyBroker.
  await assert.rejects(
    () => studio.startStep({ runId: run.id, stepId: 'plan', authority: 'imported-untrusted' }),
    /imported-untrusted/,
  );
  await assert.rejects(
    () => studio.startStep({ runId: run.id, stepId: 'plan' }),
    /permission-denied/,
  );

  // Concedemos permisos requeridos dentro de projectRoot.
  await policyBroker.grantPermission({
    projectId: w.projectId,
    agentId: 'antigravity',
    capability: 'file-read',
    pathScope: w.projectRoot,
  });
  await policyBroker.grantPermission({
    projectId: w.projectId,
    agentId: 'claude-code',
    capability: 'file-read',
    pathScope: w.projectRoot,
  });
  await policyBroker.grantPermission({
    projectId: w.projectId,
    agentId: 'claude-code',
    capability: 'file-write',
    pathScope: w.projectRoot,
  });
  await policyBroker.grantPermission({
    projectId: w.projectId,
    agentId: 'codex',
    capability: 'file-read',
    pathScope: w.projectRoot,
  });

  await studio.startStep({ runId: run.id, stepId: 'plan' });
  for (const text of [undefined, '   ', 'x'.repeat(8001)]) {
    await assert.rejects(studio.completeStep({ runId: run.id, stepId: 'plan', outputExcerpt: text }),
      /workflow-studio:plan-(required|length)/);
  }
  const afterPlan = await studio.completeStep({
    runId: run.id,
    stepId: 'plan',
    outputExcerpt: 'Alcance definido sobre src/core.ts',
  });
  let currentRun = afterPlan.runs.find(r => r.id === run.id)!;
  assert.equal(currentRun.steps[0]!.status, 'completed');
  // Compuerta aún sin aprobar -> impl sigue blocked.
  assert.equal(currentRun.steps[1]!.status, 'blocked');

  const tag = currentRun.steps[0]!.reviewVersionTag!;
  assert.match(tag, /^[a-f0-9]{64}$/);
  assert.equal((await studio.getSnapshot()).runs.find(r => r.id === run.id)!.steps[0]!.reviewVersionTag, tag);
  assert.equal(readFileSync(afterPlan.statePath, 'utf8').includes('reviewVersionTag'), false);
  for (const invalid of [undefined, '', '0'.repeat(64)]) {
    await assert.rejects(studio.approveStepGate({
      runId: run.id, stepId: 'plan', expectedVersionTag: invalid as string,
    }), /decisions:stale-version/);
  }
  assert.equal((await studio.getSnapshot()).runs.find(r => r.id === run.id)!.steps[1]!.status, 'blocked');
  // Simular una restauración concurrente con los mismos identificadores y fecha.
  const originalBytes = readFileSync(afterPlan.statePath, 'utf8');
  const restoredState = JSON.parse(originalBytes);
  const altered = restoredState.runs.find((item: { id: string }) => item.id === run.id).steps[0];
  altered.outputExcerpt = 'Plan de otra revisión';
  altered.reviewVersionTag = tag;
  writeFileSync(afterPlan.statePath, JSON.stringify(restoredState));
  const restoredRun = (await studio.getSnapshot()).runs.find(r => r.id === run.id)!;
  assert.notEqual(restoredRun.steps[0]!.reviewVersionTag, tag);
  await assert.rejects(studio.approveStepGate({
    runId: run.id, stepId: 'plan', expectedVersionTag: tag,
  }), /decisions:stale-version/);
  assert.equal((await studio.getSnapshot()).runs.find(r => r.id === run.id)!.steps[1]!.status, 'blocked');
  for (const key of ['promptTemplate', 'gateRequiresApproval', 'gateApproved']) {
    const changedScope = JSON.parse(originalBytes);
    const next = changedScope.runs.find((item: { id: string }) => item.id === run.id).steps[1];
    next[key] = key === 'promptTemplate' ? 'Otra instrucción' : !next[key];
    writeFileSync(afterPlan.statePath, JSON.stringify(changedScope));
    await assert.rejects(studio.approveStepGate({
      runId: run.id, stepId: 'plan', expectedVersionTag: tag,
    }), /decisions:stale-version/);
    assert.equal((await studio.getSnapshot()).runs.find(r => r.id === run.id)!.steps[1]!.status, 'blocked');
  }
  writeFileSync(afterPlan.statePath, originalBytes);
  const afterGate = await studio.approveStepGate({
    expectedVersionTag: tag,
    runId: run.id,
    stepId: 'plan',
    approvedBy: 'usuario',
  });
  currentRun = afterGate.runs.find(r => r.id === run.id)!;
  assert.equal(currentRun.steps[0]!.reviewVersionTag, undefined);
  await assert.rejects(studio.approveStepGate({
    runId: run.id, stepId: 'plan', expectedVersionTag: tag,
  }), /no está pendiente/);
  assert.equal(currentRun.steps[1]!.status, 'ready');

  const corePath = join(w.projectRoot, 'src', 'core.ts');
  await studio.startStep({ runId: run.id, stepId: 'impl' });
  const afterImpl = await studio.completeStep({
    runId: run.id,
    stepId: 'impl',
    trackedFilePaths: ['src/core.ts'],
    outputExcerpt: 'Actualizado coreVersion',
  });
  currentRun = afterImpl.runs.find(r => r.id === run.id)!;
  assert.equal(currentRun.stage, 'review');
  assert.equal(currentRun.steps[1]!.trackedFiles[0]!.sha256AtImplementation, sha256(readFileSync(corePath)));
  assert.equal(currentRun.steps[2]!.status, 'ready');

  // Revisión sin cambios externos -> approved.
  const afterReview = await studio.completeStep({
    runId: run.id,
    stepId: 'rev',
    verdict: 'approved',
    outputExcerpt: 'Sin hallazgos.',
  });
  currentRun = afterReview.runs.find(r => r.id === run.id)!;
  assert.equal(currentRun.stage, 'approved');
  assert.equal(currentRun.steps[2]!.verdict, 'approved');

  // Segunda corrida: mutación externa entre impl y rev -> invalidación automática.
  const { run: run2 } = await studio.instantiateWorkflow({
    templateId: 'builtin-plan-impl-review',
    projectId: w.projectId,
    title: 'Corrida con cambio externo',
  });
  await studio.completeStep({ runId: run2.id, stepId: 'plan', outputExcerpt: 'Plan ok' });
  await studio.completeStep({
    runId: run2.id,
    stepId: 'implementation',
    trackedFilePaths: [corePath],
  });
  writeFileSync(corePath, 'export const coreVersion = 999;\n', 'utf8');
  const invalidatedSnap = await studio.completeStep({
    runId: run2.id,
    stepId: 'review',
    verdict: 'approved',
  });
  const invalidatedRun = invalidatedSnap.runs.find(r => r.id === run2.id)!;
  assert.equal(invalidatedRun.stage, 'invalidated');
  assert.equal(invalidatedRun.steps[2]!.status, 'invalidated');
  assert.equal(invalidatedRun.steps[2]!.verdict, 'invalidated-by-external-change');
});

test('E7 comparación en paralelo con diff estructurado y mapa determinista de impacto', async t => {
  const w = createWorkspace(t);
  const policyBroker = new PolicyBrokerService(w.dataRoot);
  await policyBroker.grantPermission({
    projectId: w.projectId,
    agentId: 'claude-code',
    capability: 'file-read',
    pathScope: w.projectRoot,
  });
  await policyBroker.grantPermission({
    projectId: w.projectId,
    agentId: 'codex',
    capability: 'file-read',
    pathScope: w.projectRoot,
  });

  // 1) Ejecutor paralelo inyectado con archivos propuestos A vs B.
  const studio = new WorkflowStudioService(w.dataRoot, {
    policyBroker,
    getProjects: () => [{ id: w.projectId, name: 'Alpha', root: w.projectRoot }],
    executor: async ({ slot, agentId }) => {
      if (slot === 'A') {
        return {
          model: 'claude-fable-5-2',
          outputText: 'Línea 1 común\nPropuesta A: usar caché en memoria\nLínea 3 común',
          proposedFiles: [
            { relativePath: 'src/core.ts', content: 'export const coreVersion = 2;\n' },
            { relativePath: 'src/only-a.ts', content: 'export const a = 1;\n' },
          ],
        };
      }
      return {
        model: 'gpt-6.1-sol',
        outputText: 'Línea 1 común\nPropuesta B: usar archivo indexado\nLínea 3 común\nLínea 4 extra B',
        proposedFiles: [
          { relativePath: 'src/core.ts', content: 'export const coreVersion = 3;\nexport const mode = "b";\n' },
          { relativePath: 'src/utils.ts', content: 'export const helper = () => "v2";\n' },
        ],
      };
    },
  });

  await assert.rejects(
    () =>
      studio.runParallelComparison({
        projectId: w.projectId,
        left: { slot: 'A', agentId: 'claude-code', prompt: 'Propuesta', targetFiles: ['../outside.ts'] },
        right: { slot: 'B', agentId: 'codex', prompt: 'Propuesta' },
      }),
    /no puede salir de la carpeta del proyecto/,
  );

  const { comparison } = await studio.runParallelComparison({
    projectId: w.projectId,
    taskId: 'task-cmp-1',
    left: { slot: 'A', agentId: 'claude-code', prompt: 'Optimiza lectura', targetFiles: ['src/core.ts'] },
    right: { slot: 'B', agentId: 'codex', prompt: 'Optimiza lectura', targetFiles: ['src/core.ts', 'src/utils.ts'] },
  });

  assert.equal(comparison.left.status, 'completed');
  assert.equal(comparison.right.status, 'completed');
  assert.equal(comparison.executorKind, 'external');
  assert.equal(comparison.responseDiff.identical, false);
  assert.equal(comparison.responseDiff.removedLines, 1);
  assert.equal(comparison.responseDiff.addedLines, 2);
  assert.equal(comparison.responseDiff.unchangedLines, 2);
  assert.ok(comparison.responseDiff.hunks.length >= 1);

  assert.deepEqual(
    comparison.fileDiffs.map(d => [d.relativePath, d.presence]),
    [
      ['src/core.ts', 'both'],
      ['src/only-a.ts', 'left-only'],
      ['src/utils.ts', 'right-only'],
    ],
  );
  const coreDiff = comparison.fileDiffs[0]!.diff!;
  assert.equal(coreDiff.removedLines, 1);
  assert.equal(coreDiff.addedLines, 2);

  const chosen = await studio.chooseComparisonBranch({
    comparisonId: comparison.id,
    chosenSlot: 'B',
    decisionNote: 'Incluye mejoras en utils.ts',
  });
  assert.equal(chosen.comparisons[0]!.chosenSlot, 'B');

  // Respaldo determinista sin executor externo y tolerancia ante fallo aislado de una rama.
  const fallbackStudio = new WorkflowStudioService(w.dataRoot);
  const { comparison: fallbackCmp } = await fallbackStudio.runParallelComparison({
    projectId: w.projectId,
    left: { slot: 'A', agentId: 'claude-code', prompt: 'Analiza src/core.ts', targetFiles: ['src/core.ts'] },
    right: { slot: 'B', agentId: 'codex', prompt: 'Analiza src/core.ts', targetFiles: ['src/core.ts'] },
  });
  assert.match(fallbackCmp.left.outputText, /Propuesta A/);
  assert.match(fallbackCmp.right.outputText, /Propuesta B/);
  assert.equal(fallbackCmp.executorKind, 'deterministic');
  assert.equal(fallbackCmp.left.status, 'simulated');
  assert.equal(fallbackCmp.right.status, 'simulated');
  const reloaded = await new WorkflowStudioService(w.dataRoot).getSnapshot();
  assert.equal(reloaded.comparisons.find(cmp => cmp.id === fallbackCmp.id)?.executorKind, 'deterministic');
  // Un registro anterior a la marca podría venir de cualquiera de los dos caminos.
  const persisted = JSON.parse(readFileSync(reloaded.statePath, 'utf8'));
  const oldRecord = persisted.comparisons[0];
  delete oldRecord.executorKind;
  oldRecord.left.status = oldRecord.right.status = 'completed';
  writeFileSync(reloaded.statePath, JSON.stringify(persisted));
  const legacy = (await fallbackStudio.getSnapshot()).comparisons[0]!;
  assert.equal(legacy.executorKind, 'unverified');

  const partialFailureStudio = new WorkflowStudioService(w.dataRoot, {
    executor: async ({ slot }) => {
      if (slot === 'A') throw new Error('Cuota agotada en rama A');
      return { outputText: 'Rama B completada sin errores.' };
    },
  });
  const { comparison: partialCmp } = await partialFailureStudio.runParallelComparison({
    projectId: w.projectId,
    left: { slot: 'A', agentId: 'claude-code', prompt: 'Analiza' },
    right: { slot: 'B', agentId: 'codex', prompt: 'Analiza' },
  });
  assert.equal(partialCmp.left.status, 'failed');
  assert.match(partialCmp.left.error ?? '', /Cuota agotada/);
  assert.equal(partialCmp.right.status, 'completed');

  // 2) Mapa determinista de impacto: dependencias directas, reversas, symlinks ignorados y solapamiento.
  const impactInput = {
    projectId: w.projectId,
    comparisonId: comparison.id,
    touches: [
      {
        relativePath: 'src/core.ts',
        sourceAgent: 'claude-code' as const,
        expectedSha256: '0000000000000000000000000000000000000000000000000000000000000000',
      },
      { relativePath: 'src/utils.ts', sourceAgent: 'codex' as const },
      { relativePath: 'docs/architecture.md', sourceAgent: 'user' as const },
      { relativePath: 'src/config.json', sourceAgent: 'antigravity' as const },
    ],
  };

  const { impactMap: map1 } = await studio.analyzeFileImpact(impactInput);
  const { impactMap: map2 } = await studio.analyzeFileImpact(impactInput);

  assert.deepEqual(
    { ...map1, generatedAt: 'fixed' },
    { ...map2, generatedAt: 'fixed' },
    'el mapa de impacto debe ser completamente determinista',
  );
  // node_modules y symlink/junction no deben aparecer en el mapa.
  assert.equal(
    map1.reverseDependents.some(e => e.from.includes('node_modules')),
    false,
  );
  assert.ok(
    map1.directDependencies.some(e => e.from === 'docs/architecture.md' && e.to === 'src/entry.ts' && e.kind === 'markdown-link'),
  );
  assert.ok(
    map1.directDependencies.some(e => e.from === 'src/config.json' && e.to === 'src/schema.json' && e.kind === 'json-ref'),
  );
  assert.ok(
    map1.reverseDependents.some(e => e.from === 'src/entry.ts' && e.to === 'src/core.ts' && e.kind === 'ts-import'),
  );
  assert.ok(
    map1.reverseDependents.some(e => e.from === 'src/entry.ts' && e.to === 'src/utils.ts' && e.kind === 'ts-import'),
  );

  // Riesgos detectados: deriva de hash sellado, solapamiento multi-agente en core.ts/utils.ts y consumidor compartido src/entry.ts.
  assert.ok(map1.overlapRisks.some(r => r.relativePath === 'src/core.ts' && r.reason === 'hash-drift-since-seal' && r.severity === 'high'));
  assert.ok(map1.overlapRisks.some(r => r.relativePath === 'src/core.ts' && r.reason === 'concurrent-multi-agent-touch' && r.severity === 'high'));
  assert.ok(map1.overlapRisks.some(r => r.relativePath === 'src/entry.ts' && r.reason === 'shared-direct-dependent' && r.severity === 'medium'));

  await t.test('el escaneo omite los archivos bajo una carpeta enlazada', async linkTest => {
    const linkedFile = join(w.projectRoot, 'src', 'linked-dir');
    writeFileSync(join(w.outsideDir, 'external.ts'), "import '../core';\n");
    if (!createTestSymlink(linkTest, w.outsideDir, linkedFile, 'junction')) return;
    const { impactMap } = await studio.analyzeFileImpact(impactInput);
    assert.equal(impactMap.scannedFilesCount, map1.scannedFilesCount);
    assert.deepEqual(impactMap.reverseDependents, map1.reverseDependents);
  });
});

test('M4 edición acotada de Markdown/texto, contención, deriva en disco, snapshots y rollback', async t => {
  const w = createWorkspace(t);
  const policyBroker = new PolicyBrokerService(w.dataRoot);
  const deliverables = new DeliverablesService(w.dataRoot, {
    policyBroker,
    getProjects: () => [{ id: w.projectId, name: 'Alpha', root: w.projectRoot }],
  });

  // Validaciones de seguridad de ruta, formato, autoridad, byte nulo y límite 256 KB.
  await assert.rejects(
    () =>
      deliverables.createDeliverable({
        projectId: w.projectId,
        title: 'Escape',
        relativePath: '../escape.md',
        content: '# Malo\n',
        provenance: {
          kind: 'user-authored',
          agentId: null,
          model: null,
          sourceRunId: null,
          sourceNote: 'prueba',
          authority: 'local-authored',
        },
      }),
    /unsafe-path/,
  );

  await assert.rejects(
    () =>
      deliverables.createDeliverable({
        projectId: w.projectId,
        title: 'Script',
        relativePath: 'src/hack.ts',
        content: 'console.log(1);',
        provenance: {
          kind: 'user-authored',
          agentId: null,
          model: null,
          sourceRunId: null,
          sourceNote: 'prueba',
          authority: 'local-authored',
        },
      }),
    /unsupported-format/,
  );

  await assert.rejects(
    () =>
      deliverables.createDeliverable({
        projectId: w.projectId,
        title: 'Importado no confiable',
        relativePath: 'docs/untrusted.md',
        content: '# No autorizado\n',
        provenance: {
          kind: 'agent-generated',
          agentId: 'claude-code',
          model: 'claude-fable-5-2',
          sourceRunId: 'run-1',
          sourceNote: 'desde memoria importada',
          authority: 'imported-untrusted',
        },
      }),
    /untrusted-authority/,
  );

  await assert.rejects(
    () =>
      deliverables.createDeliverable({
        projectId: w.projectId,
        title: 'Demasiado grande',
        relativePath: 'docs/huge.md',
        content: 'a'.repeat(deliverableMaxBytes + 1),
        provenance: {
          kind: 'user-authored',
          agentId: null,
          model: null,
          sourceRunId: null,
          sourceNote: 'prueba límite',
          authority: 'local-authored',
        },
      }),
    /size-limit/,
  );

  await assert.rejects(
    () =>
      deliverables.createDeliverable({
        projectId: w.projectId,
        title: 'Nulo',
        relativePath: 'docs/null.md',
        content: 'hola\0mundo',
        provenance: {
          kind: 'user-authored',
          agentId: null,
          model: null,
          sourceRunId: null,
          sourceNote: 'prueba nulo',
          authority: 'local-authored',
        },
      }),
    /invalid-content/,
  );

  // Creación legítima vinculada a tarea y workflowRun.
  const v1Text = ['# Reporte Alpha', '', 'Estado inicial.', 'Pendiente: revisar firma.'].join('\n');
  const created = await deliverables.createDeliverable({
    projectId: w.projectId,
    taskId: 'task-m4-1',
    workflowRunId: 'wfrun-1',
    title: 'Reporte de arquitectura',
    relativePath: 'docs/reports/final.md',
    content: v1Text,
    summary: 'Borrador v1',
    author: 'usuario',
    provenance: {
      kind: 'user-authored',
      agentId: null,
      model: null,
      sourceRunId: null,
      sourceNote: 'Redacción inicial en ARCONTE',
      authority: 'local-authored',
    },
  });

  const deliv = created.deliverable;
  assert.deepEqual(await deliverables.listProjectSummaries(w.projectId), [{
    id: deliv.id, projectId: w.projectId, title: deliv.title, currentVersion: 1, sourceStatus: null,
  }]);
  assert.deepEqual(await deliverables.listProjectSummaries('otro'), []);
  await assert.rejects(deliverables.listProjectSummaries(' '));
  const targetDiskPath = join(w.projectRoot, 'docs', 'reports', 'final.md');
  assert.equal(created.snapshot.statePath, join(w.dataRoot, 'deliverables', 'deliverables-v1.json'));
  assert.equal(deliv.taskId, 'task-m4-1');
  assert.equal(deliv.workflowRunId, 'wfrun-1');
  assert.equal(deliv.currentVersion, 1);
  assert.equal(deliv.currentSha256, sha256(v1Text));
  assert.equal(readFileSync(targetDiskPath, 'utf8'), v1Text);
  assert.equal(
    existsSync(join(w.dataRoot, 'deliverables', 'snapshots', deliv.id, 'v1.txt')),
    true,
  );

  // Lectura y edición acotada por rango de líneas (patch-range) + permiso para agente en PolicyBroker.
  const read1 = await deliverables.readDeliverableContent(deliv.id);
  assert.equal(read1.diskMatchesVersion, true);

  await assert.rejects(
    () =>
      deliverables.saveBoundedEdit({
        deliverableId: deliv.id,
        expectedVersion: 1,
        mode: 'patch-range',
        startLine: 4,
        endLine: 4,
        replacement: 'Firma verificada por agente.',
        summary: 'Intento sin permiso',
        provenance: {
          kind: 'agent-generated',
          agentId: 'codex',
          model: 'gpt-6.1-sol',
          sourceRunId: 'codex-9',
          sourceNote: 'Sin permiso file-write',
          authority: 'local-authored',
        },
      }),
    /permission-denied/,
  );

  await policyBroker.grantPermission({
    projectId: w.projectId,
    agentId: 'codex',
    capability: 'file-write',
    pathScope: join(w.projectRoot, 'docs'),
  });

  const edit2 = await deliverables.saveBoundedEdit({
    deliverableId: deliv.id,
    expectedVersion: 1,
    expectedDiskSha256: read1.currentDiskSha256!,
    mode: 'patch-range',
    startLine: 4,
    endLine: 4,
    replacement: 'Firma verificada por Codex.',
    summary: 'Actualiza estado de firma',
    provenance: {
      kind: 'agent-generated',
      agentId: 'codex',
      model: 'gpt-6.1-sol',
      sourceRunId: 'codex-9',
      sourceNote: 'Edición acotada línea 4',
      authority: 'local-authored',
    },
  });
  assert.equal(edit2.deliverable.currentVersion, 2);
  assert.equal(edit2.diff.removedLines, 1);
  assert.equal(edit2.diff.addedLines, 1);
  assert.equal(
    readFileSync(targetDiskPath, 'utf8'),
    ['# Reporte Alpha', '', 'Estado inicial.', 'Firma verificada por Codex.'].join('\n'),
  );

  // Versión obsoleta (optimistic concurrency) es rechazada.
  await assert.rejects(
    () =>
      deliverables.saveBoundedEdit({
        deliverableId: deliv.id,
        expectedVersion: 1,
        mode: 'replace-content',
        content: 'sobrescritura ciega',
        summary: 'Obsoleto',
        provenance: {
          kind: 'user-authored',
          agentId: null,
          model: null,
          sourceRunId: null,
          sourceNote: 'Prueba concurrencia',
          authority: 'local-authored',
        },
      }),
    /stale-version/,
  );

  // Deriva externa en disco se detecta y bloquea antes de sobrescribir.
  writeFileSync(targetDiskPath, 'MODIFICADO EXTERNAMENTE\n', 'utf8');
  const driftedRead = await deliverables.readDeliverableContent(deliv.id);
  assert.equal(driftedRead.diskMatchesVersion, false);

  await assert.rejects(
    () =>
      deliverables.saveBoundedEdit({
        deliverableId: deliv.id,
        expectedVersion: 2,
        expectedDiskSha256: edit2.deliverable.currentSha256,
        mode: 'replace-content',
        content: 'Nuevo contenido',
        summary: 'Debe abortar por deriva',
        provenance: {
          kind: 'hybrid-edited',
          agentId: 'codex',
          model: 'gpt-6.1-sol',
          sourceRunId: 'codex-9',
          sourceNote: 'Edición manual asistida',
          authority: 'local-authored',
        },
      }),
    /disk-drift/,
  );

  // Reconociendo explícitamente el hash externo actual, se puede restaurar v1 como v3 sin perder v1 ni v2.
  const restored = await deliverables.restoreVersion({
    deliverableId: deliv.id,
    targetVersion: 1,
    expectedVersion: 2,
    expectedDiskSha256: driftedRead.currentDiskSha256!,
    summary: 'Restauración segura a v1',
  });
  assert.equal(restored.deliverable.currentVersion, 3);
  assert.equal(restored.deliverable.versions.length, 3);
  assert.equal(readFileSync(targetDiskPath, 'utf8'), v1Text);

  const v1Snap = await deliverables.getVersionContent(deliv.id, 1);
  const v2Snap = await deliverables.getVersionContent(deliv.id, 2);
  assert.equal(v1Snap.content, v1Text);
  assert.match(v2Snap.content, /Firma verificada por Codex/);

  const diff12 = await deliverables.compareVersions(deliv.id, 1, 2);
  assert.deepEqual(
    computeStructuredTextDiff(v1Snap.content, v2Snap.content, 'docs/reports/final.md'),
    diff12,
  );

  // Registro desde archivo existente en disco (importFromDisk) preserva el archivo intacto.
  const archPath = join(w.projectRoot, 'docs', 'architecture.md');
  const archHash = sha256(readFileSync(archPath));
  const imported = await deliverables.createDeliverable({
    projectId: w.projectId,
    title: 'Arquitectura existente',
    relativePath: 'docs/architecture.md',
    importFromDisk: true,
    provenance: {
      kind: 'user-authored',
      agentId: null,
      model: null,
      sourceRunId: null,
      sourceNote: 'Importado desde disco',
      authority: 'local-authored',
    },
  });
  assert.equal(imported.deliverable.currentSha256, archHash);
  assert.equal(sha256(readFileSync(archPath)), archHash);

  // Protección contra symlink/junction de directorio y archivo dentro de projectRoot.
  const linkedFolder = join(w.projectRoot, 'docs', 'linked-sub');
  const outsideTarget = join(w.outsideDir, 'secret.md');
  writeFileSync(outsideTarget, 'secreto\n', 'utf8');
  await t.test('rechaza una carpeta enlazada', async linkTest => {
    if (!createTestSymlink(linkTest, w.outsideDir, linkedFolder, 'junction')) return;
    await assert.rejects(
      () =>
        deliverables.createDeliverable({
          projectId: w.projectId,
          title: 'Junction',
          relativePath: 'docs/linked-sub/secret.md',
          importFromDisk: true,
          provenance: {
            kind: 'user-authored',
            agentId: null,
            model: null,
            sourceRunId: null,
            sourceNote: 'junction',
            authority: 'local-authored',
          },
        }),
      /enlaces simbólicos/,
    );
    rmSync(linkedFolder, { recursive: false, force: true });
  });

  const linkedDoc = join(w.projectRoot, 'docs', 'linked.md');
  await t.test('rechaza un documento enlazado', async linkTest => {
    if (!createTestSymlink(linkTest, outsideTarget, linkedDoc, 'file')) return;
    await assert.rejects(
      () =>
        deliverables.createDeliverable({
          projectId: w.projectId,
          title: 'Symlink',
          relativePath: 'docs/linked.md',
          importFromDisk: true,
          provenance: {
            kind: 'user-authored',
            agentId: null,
            model: null,
            sourceRunId: null,
            sourceNote: 'symlink',
            authority: 'local-authored',
          },
        }),
      /enlaces simbólicos/,
    );
    rmSync(linkedDoc, { force: true });
  });
});

test('Regresiones P1-1, P1-2, P1-3, P1-4, P2-1 y P2-4 en E7 y M4', async t => {
  const w = createWorkspace(t);
  const policyBroker = new PolicyBrokerService(w.dataRoot);
  await policyBroker.grantPermission({
    projectId: w.projectId,
    agentId: 'antigravity',
    capability: 'file-read',
    pathScope: w.projectRoot,
  });
  await policyBroker.grantPermission({
    projectId: w.projectId,
    agentId: 'claude-code',
    capability: 'file-read',
    pathScope: w.projectRoot,
  });
  await policyBroker.grantPermission({
    projectId: w.projectId,
    agentId: 'claude-code',
    capability: 'file-write',
    pathScope: w.projectRoot,
  });
  await policyBroker.grantPermission({
    projectId: w.projectId,
    agentId: 'codex',
    capability: 'file-read',
    pathScope: w.projectRoot,
  });
  await policyBroker.grantPermission({
    projectId: w.projectId,
    agentId: 'codex',
    capability: 'file-write',
    pathScope: w.projectRoot,
  });

  // P1-1: pasos review/verification no pueden pasar trackedFilePaths ni re-sellar archivos tras cambios externos.
  const studio = new WorkflowStudioService(w.dataRoot, {
    policyBroker,
    getProjects: () => [{ id: w.projectId, name: 'Alpha', root: w.projectRoot }],
  });
  const corePath = join(w.projectRoot, 'src', 'core.ts');
  const { run } = await studio.instantiateWorkflow({
    templateId: 'builtin-plan-impl-review',
    projectId: w.projectId,
    title: 'Regresión P1-1',
  });
  await studio.completeStep({ runId: run.id, stepId: 'plan', outputExcerpt: 'Plan' });
  await studio.completeStep({ runId: run.id, stepId: 'implementation', trackedFilePaths: [corePath] });
  writeFileSync(corePath, 'export const coreVersion = 42;\n', 'utf8');

  await assert.rejects(
    () =>
      studio.completeStep({
        runId: run.id,
        stepId: 'review',
        trackedFilePaths: [corePath],
        verdict: 'approved',
      }),
    /review-cannot-seal/,
  );

  const afterReview = await studio.completeStep({
    runId: run.id,
    stepId: 'review',
    verdict: 'approved',
  });
  const reviewedRun = afterReview.runs.find(r => r.id === run.id)!;
  assert.equal(reviewedRun.stage, 'invalidated');
  assert.equal(reviewedRun.steps[2]!.verdict, 'invalidated-by-external-change');

  // P2-1: assertNoSymlinkSegments rechaza symlinks/junctions colgantes (destino inexistente).
  const missingOutside = join(w.outsideDir, 'missing-target');
  const danglingLink = join(w.projectRoot, 'docs', 'dangling-junction');
  await t.test('rechaza los enlaces colgantes', linkTest => {
    if (!createTestSymlink(linkTest, missingOutside, danglingLink, 'junction')) return;
    assert.throws(
      () => assertNoSymlinkSegments(join(danglingLink, 'nested.md')),
      /enlaces simbólicos/,
    );
    rmSync(danglingLink, { recursive: false, force: true });
  });

  // P1-3: resolveProjectRoot rechaza explicitRoot distinto al registrado para projectId.
  const deliverables = new DeliverablesService(w.dataRoot, {
    policyBroker,
    getProjects: () => [{ id: w.projectId, name: 'Alpha', root: w.projectRoot }],
  });
  await assert.rejects(
    () =>
      deliverables.createDeliverable({
        projectId: w.projectId,
        projectRoot: w.outsideDir,
        title: 'Mismatch root',
        relativePath: 'docs/mismatch.md',
        content: '# Malo\n',
        provenance: {
          kind: 'user-authored',
          agentId: null,
          model: null,
          sourceRunId: null,
          sourceNote: 'prueba P1-3',
          authority: 'local-authored',
        },
      }),
    /project-root-mismatch/,
  );

  // P1-4: fail-closed ante imported-untrusted (even con kind user-authored o importFromDisk) y PolicyBroker en hybrid/importFromDisk.
  const p14Path = join(w.projectRoot, 'docs', 'p14.md');
  writeFileSync(p14Path, '# P1-4\n', 'utf8');
  await assert.rejects(
    () =>
      deliverables.createDeliverable({
        projectId: w.projectId,
        title: 'Untrusted disfrazado',
        relativePath: 'docs/p14-disfraz.md',
        content: '# X\n',
        provenance: {
          kind: 'user-authored',
          agentId: null,
          model: null,
          sourceRunId: null,
          sourceNote: 'intento',
          authority: 'imported-untrusted',
        },
      }),
    /untrusted-authority/,
  );
  await assert.rejects(
    () =>
      deliverables.createDeliverable({
        projectId: w.projectId,
        title: 'Import untrusted',
        relativePath: 'docs/p14.md',
        importFromDisk: true,
        provenance: {
          kind: 'imported-untrusted',
          agentId: null,
          model: null,
          sourceRunId: null,
          sourceNote: 'import',
          authority: 'local-authored',
        },
      }),
    /untrusted-authority/,
  );
  await assert.rejects(
    () =>
      deliverables.createDeliverable({
        projectId: w.projectId,
        title: 'Import sin permiso file-read para kimi',
        relativePath: 'docs/p14.md',
        importFromDisk: true,
        provenance: {
          kind: 'agent-generated',
          agentId: 'kimi',
          model: null,
          sourceRunId: null,
          sourceNote: 'agente sin file-read',
          authority: 'local-authored',
        },
      }),
    /permission-denied/,
  );
  const p14Imported = await deliverables.createDeliverable({
    projectId: w.projectId,
    title: 'Import permitido file-read para antigravity',
    relativePath: 'docs/p14.md',
    importFromDisk: true,
    provenance: {
      kind: 'agent-generated',
      agentId: 'antigravity',
      model: null,
      sourceRunId: null,
      sourceNote: 'agente con file-read',
      authority: 'local-authored',
    },
  });
  assert.equal(p14Imported.deliverable.currentVersion, 1);
  await assert.rejects(
    () =>
      deliverables.createDeliverable({
        projectId: w.projectId,
        title: 'Hybrid sin agentId',
        relativePath: 'docs/p14-hybrid.md',
        content: '# H\n',
        provenance: {
          kind: 'hybrid-edited',
          agentId: null,
          model: null,
          sourceRunId: null,
          sourceNote: 'sin agentId',
          authority: 'local-authored',
        },
      }),
    /invalid-provenance/,
  );
  await assert.rejects(
    () =>
      deliverables.createDeliverable({
        projectId: w.projectId,
        title: 'Hybrid con antigravity sin file-write',
        relativePath: 'docs/p14-hybrid.md',
        content: '# H\n',
        provenance: {
          kind: 'hybrid-edited',
          agentId: 'antigravity',
          model: null,
          sourceRunId: null,
          sourceNote: 'sin file-write',
          authority: 'local-authored',
        },
      }),
    /permission-denied/,
  );

  // P2-4: Archivo UTF-8 con BOM preserva integridad SHA-256 en getVersionContent y restoreVersion.
  const bomBytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('# Con BOM\nLínea 2\n', 'utf8')]);
  const bomFile = join(w.projectRoot, 'docs', 'with-bom.md');
  writeFileSync(bomFile, bomBytes);
  const bomCreated = await deliverables.createDeliverable({
    projectId: w.projectId,
    title: 'Documento con BOM',
    relativePath: 'docs/with-bom.md',
    importFromDisk: true,
    provenance: {
      kind: 'user-authored',
      agentId: null,
      model: null,
      sourceRunId: null,
      sourceNote: 'import BOM',
      authority: 'local-authored',
    },
  });
  const bomV1 = await deliverables.getVersionContent(bomCreated.deliverable.id, 1);
  assert.equal(bomV1.content.startsWith('\uFEFF# Con BOM'), true);

  await deliverables.saveBoundedEdit({
    deliverableId: bomCreated.deliverable.id,
    expectedVersion: 1,
    mode: 'replace-content',
    content: '# Sin BOM temporal\n',
    summary: 'Edita v2',
    provenance: {
      kind: 'user-authored',
      agentId: null,
      model: null,
      sourceRunId: null,
      sourceNote: 'edición manual',
      authority: 'local-authored',
    },
  });
  await deliverables.restoreVersion({
    deliverableId: bomCreated.deliverable.id,
    targetVersion: 1,
    expectedVersion: 2,
    summary: 'Restaura BOM v1',
  });
  assert.deepEqual(readFileSync(bomFile), bomBytes);

  // P1-2: Limpieza compensatoria cuando falla writeTextAtomic(absPath) o saveState().
  let failOnTarget: 'disk' | 'state' | null = null;
  const faultDeliverables = new DeliverablesService(w.dataRoot, {
    policyBroker,
    getProjects: () => [{ id: w.projectId, name: 'Alpha', root: w.projectRoot }],
    replaceFile: ((from: string, to: string) => {
      if (failOnTarget === 'disk' && to.endsWith('p12.md')) {
        throw new Error('simulated-disk-failure');
      }
      if (failOnTarget === 'state' && to.endsWith('deliverables-v1.json')) {
        throw new Error('simulated-state-failure');
      }
      renameSync(from, to);
    }) as typeof renameSync,
  });

  // Caso A: createDeliverable falla en saveState() -> limpia archivo en disco y snapshot v1.txt.
  const p12Path = join(w.projectRoot, 'docs', 'p12.md');
  const snapshotsBeforeCreate = readdirSync(join(w.dataRoot, 'deliverables', 'snapshots'));
  failOnTarget = 'state';
  await assert.rejects(
    () =>
      faultDeliverables.createDeliverable({
        projectId: w.projectId,
        title: 'Prueba P1-2',
        relativePath: 'docs/p12.md',
        content: '# Inicial\n',
        provenance: {
          kind: 'user-authored',
          agentId: null,
          model: null,
          sourceRunId: null,
          sourceNote: 'p1-2 create',
          authority: 'local-authored',
        },
      }),
    /simulated-state-failure/,
  );
  assert.equal(existsSync(p12Path), false, 'el archivo en disco recién creado debe revertirse');
  assert.deepEqual(
    readdirSync(join(w.dataRoot, 'deliverables', 'snapshots')),
    snapshotsBeforeCreate,
    'no debe quedar carpeta/snapshot huérfano tras fallo en createDeliverable',
  );

  // Creación limpia tras fallo.
  failOnTarget = null;
  const p12Created = await faultDeliverables.createDeliverable({
    projectId: w.projectId,
    title: 'Prueba P1-2',
    relativePath: 'docs/p12.md',
    content: '# Inicial\n',
    provenance: {
      kind: 'user-authored',
      agentId: null,
      model: null,
      sourceRunId: null,
      sourceNote: 'p1-2 ok',
      authority: 'local-authored',
    },
  });
  const snapDir = join(w.dataRoot, 'deliverables', 'snapshots', p12Created.deliverable.id);

  // Caso B: saveBoundedEdit falla en writeTextAtomic(absPath) -> elimina snapshot v2.txt.
  failOnTarget = 'disk';
  await assert.rejects(
    () =>
      faultDeliverables.saveBoundedEdit({
        deliverableId: p12Created.deliverable.id,
        expectedVersion: 1,
        mode: 'replace-content',
        content: '# Fallo en disco\n',
        summary: 'Fallo disk',
        provenance: {
          kind: 'user-authored',
          agentId: null,
          model: null,
          sourceRunId: null,
          sourceNote: 'p1-2 disk fail',
          authority: 'local-authored',
        },
      }),
    /simulated-disk-failure/,
  );
  assert.equal(existsSync(join(snapDir, 'v2.txt')), false, 'v2.txt huérfano debe limpiarse');
  assert.equal(readFileSync(p12Path, 'utf8'), '# Inicial\n');

  // Caso C: saveBoundedEdit falla en saveState() -> restaura absPath a '# Inicial\n' y elimina v2.txt.
  failOnTarget = 'state';
  await assert.rejects(
    () =>
      faultDeliverables.saveBoundedEdit({
        deliverableId: p12Created.deliverable.id,
        expectedVersion: 1,
        mode: 'replace-content',
        content: '# Cambio no persistido\n',
        summary: 'Fallo state',
        provenance: {
          kind: 'user-authored',
          agentId: null,
          model: null,
          sourceRunId: null,
          sourceNote: 'p1-2 state fail',
          authority: 'local-authored',
        },
      }),
    /simulated-state-failure/,
  );
  assert.equal(existsSync(join(snapDir, 'v2.txt')), false, 'v2.txt huérfano debe limpiarse tras fallo en saveState');
  assert.equal(readFileSync(p12Path, 'utf8'), '# Inicial\n', 'el disco debe restaurarse al estado previo');

  // Edición posterior funciona normalmente como v2 sin choque con snapshots huérfanos.
  failOnTarget = null;
  const p12Edited = await faultDeliverables.saveBoundedEdit({
    deliverableId: p12Created.deliverable.id,
    expectedVersion: 1,
    mode: 'replace-content',
    content: '# Recuperado v2\n',
    summary: 'Edición limpia posterior',
    provenance: {
      kind: 'user-authored',
      agentId: null,
      model: null,
      sourceRunId: null,
      sourceNote: 'p1-2 ok edit',
      authority: 'local-authored',
    },
  });
  assert.equal(p12Edited.deliverable.currentVersion, 2);
  assert.equal(existsSync(join(snapDir, 'v2.txt')), true);
});

test('E7 implementación encadenada sobrescribe el sello SHA-256 previo sin invalidación falsa', async t => {
  const w = createWorkspace(t);
  const policyBroker = new PolicyBrokerService(w.dataRoot);
  const studio = new WorkflowStudioService(w.dataRoot, {
    policyBroker,
    getProjects: () => [{ id: w.projectId, name: 'Alpha', root: w.projectRoot }],
  });

  await studio.createTemplate({
    id: 'chained-impl-flow',
    name: 'Implementación encadenada',
    steps: [
      {
        id: 'impl-1',
        title: 'Implementación inicial',
        kind: 'implementation',
        agentId: 'claude-code',
        dependsOn: [],
        promptTemplate: 'Genera v1',
        requiredCapabilities: ['file-read', 'file-write'],
      },
      {
        id: 'impl-2',
        title: 'Refinamiento encadenado',
        kind: 'implementation',
        agentId: 'claude-code',
        dependsOn: ['impl-1'],
        promptTemplate: 'Genera v2 sobre el mismo archivo',
        requiredCapabilities: ['file-read', 'file-write'],
      },
      {
        id: 'rev',
        title: 'Revisión final',
        kind: 'review',
        agentId: 'codex',
        dependsOn: ['impl-2'],
        promptTemplate: 'Verifica último sello',
        requiredCapabilities: ['file-read'],
      },
    ],
  });

  await policyBroker.grantPermission({
    projectId: w.projectId,
    agentId: 'claude-code',
    capability: 'file-read',
    pathScope: w.projectRoot,
  });
  await policyBroker.grantPermission({
    projectId: w.projectId,
    agentId: 'claude-code',
    capability: 'file-write',
    pathScope: w.projectRoot,
  });
  await policyBroker.grantPermission({
    projectId: w.projectId,
    agentId: 'codex',
    capability: 'file-read',
    pathScope: w.projectRoot,
  });

  const { run } = await studio.instantiateWorkflow({
    templateId: 'chained-impl-flow',
    projectId: w.projectId,
    taskId: 'task-chained-1',
    title: 'Cadena impl-1 -> impl-2 -> rev',
  });

  await studio.startStep({ runId: run.id, stepId: 'impl-1' });
  await studio.completeStep({
    runId: run.id,
    stepId: 'impl-1',
    outputExcerpt: 'Sello v1 en src/core.ts',
    trackedFilePaths: ['src/core.ts'],
  });

  const corePath = join(w.projectRoot, 'src', 'core.ts');
  writeFileSync(corePath, 'export const coreVersion = 2;\n', 'utf8');

  await studio.startStep({ runId: run.id, stepId: 'impl-2' });
  await studio.completeStep({
    runId: run.id,
    stepId: 'impl-2',
    outputExcerpt: 'Re-sellado v2 en src/core.ts',
    trackedFilePaths: ['src/core.ts'],
  });

  await studio.startStep({ runId: run.id, stepId: 'rev' });
  const approvedSnap = await studio.completeStep({
    runId: run.id,
    stepId: 'rev',
    outputExcerpt: 'Revisión aprobada sobre último sello',
    verdict: 'approved',
  });
  const approvedRun = approvedSnap.runs.find(r => r.id === run.id)!;
  assert.equal(approvedRun.stage, 'approved');
  assert.equal(approvedRun.steps[2]!.status, 'completed');
  assert.equal(approvedRun.steps[2]!.verdict, 'approved');

  // Un cambio externo posterior a impl-2 sigue invalidando correctamente en otro run.
  const { run: run2 } = await studio.instantiateWorkflow({
    templateId: 'chained-impl-flow',
    projectId: w.projectId,
    taskId: 'task-chained-2',
    title: 'Cadena con cambio externo post impl-2',
  });
  await studio.startStep({ runId: run2.id, stepId: 'impl-1' });
  await studio.completeStep({
    runId: run2.id,
    stepId: 'impl-1',
    outputExcerpt: 'Sello v2',
    trackedFilePaths: ['src/core.ts'],
  });
  await studio.startStep({ runId: run2.id, stepId: 'impl-2' });
  await studio.completeStep({
    runId: run2.id,
    stepId: 'impl-2',
    outputExcerpt: 'Re-sello v2',
    trackedFilePaths: ['src/core.ts'],
  });

  writeFileSync(corePath, 'export const coreVersion = 999;\n', 'utf8');
  await studio.startStep({ runId: run2.id, stepId: 'rev' });
  const invalidatedSnap = await studio.completeStep({
    runId: run2.id,
    stepId: 'rev',
    outputExcerpt: 'Intento de aprobación tras cambio externo',
    verdict: 'approved',
  });
  const invalidatedRun = invalidatedSnap.runs.find(r => r.id === run2.id)!;
  assert.equal(invalidatedRun.stage, 'invalidated');
  assert.equal(invalidatedRun.steps[2]!.status, 'invalidated');
  assert.equal(invalidatedRun.steps[2]!.verdict, 'invalidated-by-external-change');
});

test('E7 ramas paralelas con dependsOn [reciente, anterior] respetan el sello SHA-256 más reciente', async t => {
  const w = createWorkspace(t);
  const policyBroker = new PolicyBrokerService(w.dataRoot);
  let tick = 0;
  const studio = new WorkflowStudioService(w.dataRoot, {
    policyBroker,
    getProjects: () => [{ id: w.projectId, name: 'Alpha', root: w.projectRoot }],
    now: () => new Date(Date.UTC(2026, 10, 23, 18, 0, tick++)),
  });

  await studio.createTemplate({
    id: 'parallel-merge-order-flow',
    name: 'Paralelo orden reciente primero',
    steps: [
      {
        id: 'impl-early',
        title: 'Rama temprana',
        kind: 'implementation',
        agentId: 'claude-code',
        dependsOn: [],
        promptTemplate: 'Genera v1',
        requiredCapabilities: ['file-read', 'file-write'],
      },
      {
        id: 'impl-recent',
        title: 'Rama reciente',
        kind: 'implementation',
        agentId: 'codex',
        dependsOn: [],
        promptTemplate: 'Genera v2',
        requiredCapabilities: ['file-read', 'file-write'],
      },
      {
        id: 'review',
        title: 'Revisión final',
        kind: 'review',
        agentId: 'antigravity',
        dependsOn: ['impl-recent', 'impl-early'],
        promptTemplate: 'Valida último sello por finishedAt',
        requiredCapabilities: ['file-read'],
      },
    ],
  });

  for (const agentId of ['claude-code', 'codex', 'antigravity'] as const) {
    await policyBroker.grantPermission({
      projectId: w.projectId,
      agentId,
      capability: 'file-read',
      pathScope: w.projectRoot,
    });
    if (agentId !== 'antigravity') {
      await policyBroker.grantPermission({
        projectId: w.projectId,
        agentId,
        capability: 'file-write',
        pathScope: w.projectRoot,
      });
    }
  }

  const { run } = await studio.instantiateWorkflow({
    templateId: 'parallel-merge-order-flow',
    projectId: w.projectId,
    taskId: 'task-parallel-order',
    title: 'Orden paralelo reciente primero',
  });

  const corePath = join(w.projectRoot, 'src', 'core.ts');
  await studio.startStep({ runId: run.id, stepId: 'impl-early' });
  await studio.completeStep({
    runId: run.id,
    stepId: 'impl-early',
    outputExcerpt: 'Rama temprana sella v1',
    trackedFilePaths: ['src/core.ts'],
  });

  writeFileSync(corePath, 'export const coreVersion = 2;\n', 'utf8');
  await studio.startStep({ runId: run.id, stepId: 'impl-recent' });
  await studio.completeStep({
    runId: run.id,
    stepId: 'impl-recent',
    outputExcerpt: 'Rama reciente sella v2',
    trackedFilePaths: ['src/core.ts'],
  });

  await studio.startStep({ runId: run.id, stepId: 'review' });
  const snap = await studio.completeStep({
    runId: run.id,
    stepId: 'review',
    outputExcerpt: 'Revisión sobre último sello de impl-recent',
    verdict: 'approved',
  });

  const finishedRun = snap.runs.find(r => r.id === run.id)!;
  assert.equal(finishedRun.stage, 'approved');
  assert.equal(finishedRun.steps[2]!.status, 'completed');
  assert.equal(finishedRun.steps[2]!.verdict, 'approved');
});
