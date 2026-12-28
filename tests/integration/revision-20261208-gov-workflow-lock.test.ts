import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import { test } from 'node:test';
import type { PolicyBrokerService } from '../../packages/core/src/policy-broker-service.ts';
import { WorkflowStudioService } from '../../packages/core/src/workflow-studio-service.ts';

test('revisión 2026-12-08 · los cambios de flujos hechos mientras un paso espera no se pierden', async t => {
  const base = mkdtempSync(join(tmpdir(), 'arconte-rev-gov-workflow-'));
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const dataRoot = join(base, 'data');
  const projectRoot = join(base, 'proyecto');
  mkdirSync(dataRoot);
  mkdirSync(join(projectRoot, 'src'), { recursive: true });
  writeFileSync(join(projectRoot, 'src', 'core.ts'), 'export const core = 1;\n', 'utf8');

  // El permiso de red del paso queda pendiente: startStep mantiene el candado mientras espera.
  const gate = Promise.withResolvers<void>();
  const waiting = Promise.withResolvers<void>();
  const policyBroker = {
    evaluateAccess: async (input: { capability: string }) => {
      if (input.capability === 'network') { waiting.resolve(); await gate.promise; }
      return { allowed: true, grantId: 'grant-prueba', reason: 'Autorizado.' };
    },
  } as unknown as PolicyBrokerService;
  const studio = new WorkflowStudioService(dataRoot, {
    policyBroker,
    getProjects: () => [{ id: 'p', name: 'Proyecto', root: projectRoot }],
  });
  const step = (id: string) => ({
    id, title: 'Paso ' + id, kind: 'plan' as const, agentId: 'codex' as const, dependsOn: [], promptTemplate: 'Plan',
    requiredCapabilities: ['network' as const],
  });
  const comparisonInput = {
    projectId: 'p',
    left: { slot: 'A' as const, agentId: 'claude-code' as const, prompt: 'Analiza src/core.ts', targetFiles: ['src/core.ts'] },
    right: { slot: 'B' as const, agentId: 'codex' as const, prompt: 'Analiza src/core.ts', targetFiles: ['src/core.ts'] },
  };

  await studio.createTemplate({ id: 'flujo-uno', name: 'Flujo uno', steps: [step('a')] });
  const { run } = await studio.instantiateWorkflow({ projectId: 'p', templateId: 'flujo-uno', title: 'Primera ejecución' });
  const { comparison } = await studio.runParallelComparison(comparisonInput);

  const starting = studio.startStep({ runId: run.id, stepId: 'a' });
  await waiting.promise;
  await tick();

  // Estas operaciones llegan mientras el paso sigue esperando su permiso.
  const concurrent = Promise.all([
    studio.chooseComparisonBranch({ comparisonId: comparison.id, chosenSlot: 'A' }),
    studio.createTemplate({ id: 'flujo-dos', name: 'Flujo dos', steps: [step('b')] }),
    studio.instantiateWorkflow({ projectId: 'p', templateId: 'flujo-uno', title: 'Segunda ejecución' }),
    studio.runParallelComparison(comparisonInput),
    studio.analyzeFileImpact({ projectId: 'p', comparisonId: comparison.id }),
  ]);
  await tick();
  await tick();
  gate.resolve();
  await starting;
  await concurrent;

  const snapshot = await studio.getSnapshot();
  assert.equal(snapshot.runs.find(r => r.id === run.id)?.steps[0]?.status, 'running', 'el paso iniciado se conserva');
  assert.equal(snapshot.comparisons.find(c => c.id === comparison.id)?.chosenSlot, 'A', 'la rama elegida se conserva');
  assert.ok(snapshot.templates.some(tpl => tpl.id === 'flujo-dos'), 'la plantilla nueva se conserva');
  assert.ok(snapshot.runs.some(r => r.title === 'Segunda ejecución'), 'la segunda ejecución se conserva');
  assert.equal(snapshot.comparisons.length, 2, 'la segunda comparación se conserva');
  assert.ok(snapshot.lastImpactMap, 'el mapa de impacto se conserva');
});
