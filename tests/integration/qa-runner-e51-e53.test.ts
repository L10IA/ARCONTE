import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { QaCheckExecutionContext, QaCheckExecutor } from '../../packages/contracts/src/qa.ts';
import { QaFactoryService } from '../../packages/core/src/qa-factory-service.ts';
import { validateAllowlistedCommand } from '../../packages/core/src/qa-plan-runner.ts';

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function createWorkspace(t: TestContext) {
  const sysTmp = realpathSync.native(resolve(tmpdir()));
  const base = mkdtempSync(join(sysTmp, 'arconte-e51-e53-'));
  t.after(() => {
    assert.equal(dirname(resolve(base)), sysTmp);
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const dataRoot = join(base, 'data');
  const projectRoot = join(base, 'project');
  const outsideRoot = join(base, 'outside');
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(join(projectRoot, 'scripts'), { recursive: true });
  mkdirSync(join(projectRoot, 'src'), { recursive: true });
  mkdirSync(outsideRoot, { recursive: true });
  return { base, dataRoot, projectRoot, outsideRoot, projectId: 'proj-e51-e53' };
}

test('E5-1: executeQaPlan con ejecutor inyectado conserva passed y failed con timestamps, targetRevision y hashes', async t => {
  const w = createWorkspace(t);
  writeFileSync(join(w.projectRoot, 'src', 'index.ts'), 'export const rev = 1;\n');
  const reportDigest = sha256('qa-report-rev-1');

  let tick = 0;
  const clock = () => new Date(Date.UTC(2026, 11, 8, 12, 0, tick++));
  const executedCalls: QaCheckExecutionContext[] = [];

  const checkExecutor: QaCheckExecutor = ctx => {
    executedCalls.push(ctx);
    if (ctx.criterion.id === 'crit-pass') {
      return {
        outcome: 'passed',
        exitCode: 0,
        durationMs: 12,
        outputExcerpt: 'unit-tests: 12/12 passed',
        artifactIds: ['unit-report.json'],
        artifactSha256s: { 'unit-report.json': reportDigest },
      };
    }
    return {
      outcome: 'failed',
      exitCode: 1,
      durationMs: 18,
      outputExcerpt: 'lint-check: 2 errors found',
    };
  };

  const qa = new QaFactoryService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'QA E51', root: w.projectRoot }],
    now: clock,
    checkExecutor,
  });

  const { plan } = await qa.createQaPlan({
    projectId: w.projectId,
    objective: 'Conservar resultados mixtos E5-1 con revisión y hashes',
    criteria: [
      {
        id: 'crit-pass',
        title: 'Pruebas unitarias',
        verificationMethod: 'Runner permitido node',
        mandatory: true,
        requiredCommand: 'node',
        commandArgs: ['scripts/unit.mjs'],
        watchedFiles: ['src/index.ts'],
        targetRevision: 'rev-1',
      },
      {
        id: 'crit-fail',
        title: 'Lint estricto',
        verificationMethod: 'Runner permitido node',
        mandatory: true,
        requiredCommand: 'node',
        commandArgs: ['scripts/lint.mjs'],
        watchedFiles: ['src/index.ts'],
        targetRevision: 'rev-1',
      },
    ],
  });

  const exec = await qa.executeQaPlan({
    planId: plan.id,
    runId: 'run-e51-mixed',
    snapshot: 'Corrida inicial rev-1',
    targetRevision: 'rev-1',
  });

  assert.equal(executedCalls.length, 2);
  assert.equal(exec.run.overallOutcome, 'failed');
  assert.equal(exec.run.targetRevision, 'rev-1');
  assert.ok(exec.run.startedAt);
  assert.ok(exec.run.finishedAt);

  const passRes = exec.run.cases.find(c => c.criterionId === 'crit-pass')!;
  const failRes = exec.run.cases.find(c => c.criterionId === 'crit-fail')!;

  assert.equal(passRes.outcome, 'passed');
  assert.equal(passRes.satisfiesCriterion, true);
  assert.equal(passRes.targetRevision, 'rev-1');
  assert.ok(passRes.evidence.recordedAt);
  assert.equal(passRes.evidence.targetRevision, 'rev-1');
  assert.equal(passRes.evidence.artifactSha256s['unit-report.json'], reportDigest);
  assert.ok(passRes.evidence.artifactSha256s['src/index.ts']);

  assert.equal(failRes.outcome, 'failed');
  assert.equal(failRes.satisfiesCriterion, false);
  assert.equal(failRes.targetRevision, 'rev-1');
  assert.ok(failRes.evidence.recordedAt);
  assert.equal(failRes.evidence.targetRevision, 'rev-1');
  assert.ok(failRes.evidence.artifactSha256s['src/index.ts']);

  // Ambas evidencias persisten en disco tras recargar el servicio.
  const reloaded = new QaFactoryService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'QA E51', root: w.projectRoot }],
  });
  const snap = await reloaded.getSnapshot(w.projectId);
  assert.equal(snap.evidence.length, 2);
  assert.equal(snap.runs?.length, 1);

  const { gate } = await reloaded.evaluateAcceptanceGate({ planId: plan.id });
  assert.equal(gate.accepted, false);
  assert.ok(gate.blockedReasons.some(reason => reason.includes('crit-fail')));
});

test('E5-1 (C10): un check obligatorio en skipped bloquea aceptación; un opcional en skipped no bloquea', async t => {
  const w = createWorkspace(t);
  const checkExecutor: QaCheckExecutor = () => ({
    outcome: 'passed',
    exitCode: 0,
    durationMs: 5,
    outputExcerpt: 'ok',
  });

  const qa = new QaFactoryService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'QA C10', root: w.projectRoot }],
    checkExecutor,
  });

  const { plan } = await qa.createQaPlan({
    projectId: w.projectId,
    objective: 'Regla C10 skipped obligatorio vs opcional',
    criteria: [
      { id: 'crit-mandatory-ok', title: 'Obligatorio OK', verificationMethod: 'Inyectado', mandatory: true },
      { id: 'crit-mandatory-skip', title: 'Obligatorio omitido', verificationMethod: 'Inyectado', mandatory: true },
      { id: 'crit-optional-skip', title: 'Opcional omitido', verificationMethod: 'Inyectado', mandatory: false },
    ],
  });

  await qa.executeQaPlan({
    planId: plan.id,
    runId: 'run-c10-blocked',
    targetRevision: 'rev-10',
    cases: [
      { criterionId: 'crit-mandatory-ok' },
      { criterionId: 'crit-mandatory-skip', forceOutcome: 'skipped', skipReason: 'Entorno pendiente' },
      { criterionId: 'crit-optional-skip', forceOutcome: 'skipped', skipReason: 'No aplica en esta corrida' },
    ],
  });

  const blockedGate = await qa.evaluateAcceptanceGate({ planId: plan.id });
  assert.equal(blockedGate.gate.accepted, false);
  assert.equal(blockedGate.plan.overallStatus, 'incomplete');
  assert.ok(blockedGate.gate.blockedReasons.some(r => r.includes('crit-mandatory-skip')));
  assert.equal(blockedGate.gate.blockedReasons.some(r => r.includes('crit-optional-skip')), false);

  // Al ejecutar el check obligatorio omitido, el opcional en skipped no impide la aceptación.
  await qa.executeQaPlan({
    planId: plan.id,
    runId: 'run-c10-complete',
    targetRevision: 'rev-10',
    cases: [{ criterionId: 'crit-mandatory-skip' }],
  });

  const acceptedGate = await qa.evaluateAcceptanceGate({ planId: plan.id });
  assert.equal(acceptedGate.gate.accepted, true);
  assert.equal(acceptedGate.plan.overallStatus, 'satisfied');
  assert.deepEqual(acceptedGate.gate.blockedReasons, []);
});

test('E5-1: deriva de targetRevision marca evidencia previa como stale=true y bloquea aceptación', async t => {
  const w = createWorkspace(t);
  writeFileSync(join(w.projectRoot, 'src', 'module.ts'), 'export const a = 1;\n');

  const qa = new QaFactoryService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'QA Stale', root: w.projectRoot }],
    checkExecutor: () => ({ outcome: 'passed', exitCode: 0, outputExcerpt: 'all green' }),
  });

  const { plan } = await qa.createQaPlan({
    projectId: w.projectId,
    objective: 'Invalidación automática por deriva de targetRevision',
    criteria: [
      {
        id: 'crit-build',
        title: 'Build limpio',
        verificationMethod: 'Ejecutor determinista',
        mandatory: true,
        watchedFiles: ['src/module.ts'],
        targetRevision: 'rev-100',
      },
    ],
  });

  const initialRun = await qa.executeQaPlan({
    planId: plan.id,
    runId: 'run-rev-100',
    targetRevision: 'rev-100',
  });
  const firstEvidenceId = initialRun.run.cases[0]!.evidence.id;

  const gateRev100 = await qa.evaluateAcceptanceGate({ planId: plan.id });
  assert.equal(gateRev100.gate.accepted, true);
  assert.equal(gateRev100.gate.targetRevision, 'rev-100');
  assert.deepEqual(gateRev100.gate.staleEvidenceIds, []);

  // Cambia targetRevision -> evidencia previa queda stale: true y bloquea el gate.
  const gateRev101 = await qa.evaluateAcceptanceGate({
    planId: plan.id,
    targetRevision: 'rev-101',
  });
  assert.equal(gateRev101.gate.accepted, false);
  assert.equal(gateRev101.gate.criteria[0]!.stale, true);
  assert.equal(gateRev101.gate.criteria[0]!.satisfied, false);
  assert.match(gateRev101.gate.criteria[0]!.staleReason ?? '', /targetRevision/i);
  assert.ok(gateRev101.gate.staleEvidenceIds.includes(firstEvidenceId));
  assert.deepEqual(gateRev101.gate.invalidatedCriterionIds, ['crit-build']);

  // En snapshot también se refleja stale: true sin destruir la evidencia histórica.
  const snap = await qa.getSnapshot(w.projectId);
  const flagged = snap.evidence.find(ev => ev.id === firstEvidenceId)!;
  assert.equal(flagged.stale, true);
  assert.equal(flagged.satisfiesCriterion, false);
  assert.equal(flagged.targetRevision, 'rev-100');
});

test('E5-3: ciclo 1 de reparación reejecuta SOLO los checks afectados, aprueba en nueva revisión y conserva evidencia original', async t => {
  const w = createWorkspace(t);
  const invocations: Array<{ criterionId: string; revision: string | null; isRepair: boolean }> = [];
  let fixed = false;

  const checkExecutor: QaCheckExecutor = ctx => {
    invocations.push({
      criterionId: ctx.criterion.id,
      revision: ctx.targetRevision,
      isRepair: ctx.isRepairAttempt,
    });
    if (ctx.criterion.id === 'crit-unaffected') {
      return { outcome: 'passed', exitCode: 0, outputExcerpt: 'unaffected-ok' };
    }
    return fixed
      ? { outcome: 'passed', exitCode: 0, outputExcerpt: 'fixed-on-rev-2' }
      : { outcome: 'failed', exitCode: 1, outputExcerpt: 'bug-on-rev-1' };
  };

  const qa = new QaFactoryService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'QA Repair 1', root: w.projectRoot }],
    checkExecutor,
  });

  const { plan } = await qa.createQaPlan({
    projectId: w.projectId,
    objective: 'Reparación selectiva en ciclo 1',
    criteria: [
      { id: 'crit-unaffected', title: 'Check sano', verificationMethod: 'Inyectado', mandatory: true },
      { id: 'crit-affected', title: 'Check fallido', verificationMethod: 'Inyectado', mandatory: true },
    ],
  });

  const initial = await qa.executeQaPlan({
    planId: plan.id,
    runId: 'run-orig-rev-1',
    targetRevision: 'rev-1',
  });
  assert.equal(initial.run.overallOutcome, 'failed');
  assert.equal(invocations.length, 2);

  const origFailEvidence = initial.run.cases.find(c => c.criterionId === 'crit-affected')!.evidence;
  assert.equal(origFailEvidence.outcome, 'failed');
  assert.equal(origFailEvidence.targetRevision, 'rev-1');

  invocations.length = 0;

  const repair1 = await qa.runRepairCycle({
    planId: plan.id,
    summary: 'Aplicar corrección puntual en crit-affected',
    repairRunId: 'run-repair-1',
    targetRevision: 'rev-2',
    applyRepair: () => {
      fixed = true;
    },
  });

  // Solo se reejecutó el criterio afectado, jamás crit-unaffected.
  assert.deepEqual(repair1.reExecutedCriterionIds, ['crit-affected']);
  assert.equal(invocations.length, 1);
  assert.equal(invocations[0]!.criterionId, 'crit-affected');
  assert.equal(invocations[0]!.revision, 'rev-2');
  assert.equal(invocations[0]!.isRepair, true);

  assert.equal(repair1.cycle.attemptCount, 1);
  assert.equal(repair1.cycle.status, 'resolved');
  assert.equal(repair1.cycle.originalFailureEvidenceId, origFailEvidence.id);
  assert.equal(repair1.cycle.originalFailureRunId, 'run-orig-rev-1');
  assert.equal(repair1.repairTask.status, 'verified');
  assert.equal(repair1.repairTask.targetRevision, 'rev-2');
  assert.equal(repair1.plan.overallStatus, 'satisfied');

  const gate = await qa.evaluateAcceptanceGate({ planId: plan.id });
  assert.equal(gate.gate.accepted, true);

  // La evidencia original de fallo permanece inmutable en el historial junto a la nueva.
  const snap = await qa.getSnapshot(w.projectId);
  const storedOriginal = snap.evidence.find(ev => ev.id === origFailEvidence.id)!;
  assert.equal(storedOriginal.outcome, 'failed');
  assert.equal(storedOriginal.runId, 'run-orig-rev-1');
  assert.equal(storedOriginal.targetRevision, 'rev-1');
  assert.equal(storedOriginal.outputExcerpt, 'bug-on-rev-1');
  assert.equal(snap.evidence.filter(ev => ev.criterionId === 'crit-affected').length, 2);
});

test('E5-3: permite ciclo 2 de reparación y rechaza estrictamente el ciclo 3 (maxCycles = 2)', async t => {
  const w = createWorkspace(t);
  let executorCalls = 0;

  const qa = new QaFactoryService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'QA Repair Cap', root: w.projectRoot }],
    checkExecutor: () => {
      executorCalls += 1;
      return { outcome: 'failed', exitCode: 3, outputExcerpt: `fail-call-${executorCalls}` };
    },
  });

  const { plan } = await qa.createQaPlan({
    projectId: w.projectId,
    objective: 'Límite estricto de 2 ciclos automáticos de reparación',
    criteria: [{ id: 'crit-cap', title: 'Check persistente', verificationMethod: 'Inyectado', mandatory: true }],
  });

  const initial = await qa.executeQaPlan({
    planId: plan.id,
    runId: 'cap-orig',
    targetRevision: 'rev-1',
  });
  const origId = initial.run.cases[0]!.evidence.id;

  const attempt1 = await qa.runRepairCycle({
    planId: plan.id,
    criterionId: 'crit-cap',
    repairRunId: 'cap-repair-1',
    targetRevision: 'rev-2',
    summary: 'Primer intento de reparación',
  });
  assert.equal(attempt1.cycle.attemptCount, 1);
  assert.equal(attempt1.cycle.maxAutomaticAttempts, 2);
  assert.equal(attempt1.cycle.status, 'open');

  const attempt2 = await qa.runRepairCycle({
    planId: plan.id,
    criterionId: 'crit-cap',
    repairRunId: 'cap-repair-2',
    targetRevision: 'rev-3',
    summary: 'Segundo intento de reparación',
  });
  assert.equal(attempt2.cycle.attemptCount, 2);
  assert.equal(attempt2.cycle.status, 'escalated-to-human');
  assert.equal(attempt2.cycle.attempts.length, 2);

  const callsBeforeThird = executorCalls;
  await assert.rejects(
    () =>
      qa.runRepairCycle({
        planId: plan.id,
        criterionId: 'crit-cap',
        repairRunId: 'cap-repair-3',
        targetRevision: 'rev-4',
        summary: 'Tercer intento prohibido',
      }),
    /repair-limit/i,
  );
  assert.equal(executorCalls, callsBeforeThird, 'El 3er intento no debe ejecutar comprobaciones');

  // Reapertura tras recarga mantiene tope = 2 y evidencia original intacta.
  const reloaded = new QaFactoryService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'QA Repair Cap', root: w.projectRoot }],
  });
  const snap = await reloaded.getSnapshot(w.projectId);
  assert.equal(snap.repairCycles?.[0]?.attemptCount, 2);
  assert.equal(snap.repairCycles?.[0]?.status, 'escalated-to-human');
  assert.equal(snap.repairTasks?.length, 2);
  assert.ok(snap.evidence.some(ev => ev.id === origId && ev.outcome === 'failed' && ev.runId === 'cap-orig'));
});

test('E5-1 seguridad: lista blanca de comandos y rutas rechaza shells, metacaracteres, traversal y artefactos alterados', async t => {
  const w = createWorkspace(t);

  assert.throws(() => validateAllowlistedCommand('powershell.exe', ['-Command', 'whoami']), /unsafe-command/);
  assert.throws(() => validateAllowlistedCommand('cmd.exe', ['/c', 'dir']), /unsafe-command/);
  assert.throws(() => validateAllowlistedCommand('bash', ['-c', 'id']), /unsafe-command/);
  assert.throws(() => validateAllowlistedCommand('node', ['scripts/ok.mjs;calc']), /unsafe-argument/);
  assert.throws(() => validateAllowlistedCommand('node', ['../outside/evil.mjs']), /unsafe-path/);
  assert.throws(() => validateAllowlistedCommand('node', [join(w.outsideRoot, 'evil.mjs')]), /unsafe-path/);
  assert.doesNotThrow(() => validateAllowlistedCommand('vitest', ['run', 'tests/unit.test.ts'], ['vitest']));

  // Incluso con checkExecutor inyectado, un comando fuera de lista blanca falla cerrado antes de ejecutarse.
  let invoked = false;
  const qa = new QaFactoryService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'QA Sec', root: w.projectRoot }],
    checkExecutor: () => {
      invoked = true;
      return { outcome: 'passed', exitCode: 0 };
    },
  });

  const { plan: badCmdPlan } = await qa.createQaPlan({
    projectId: w.projectId,
    objective: 'Rechazo de comando no permitido',
    criteria: [
      {
        id: 'crit-shell',
        title: 'Shell prohibida',
        verificationMethod: 'Inyectado',
        requiredCommand: 'powershell.exe',
        commandArgs: ['scripts/ok.ps1'],
      },
    ],
  });

  await assert.rejects(
    () => qa.executeQaPlan({ planId: badCmdPlan.id, runId: 'run-bad-cmd' }),
    /unsafe-command/,
  );
  assert.equal(invoked, false);

  // Un ejecutor inyectado que devuelve hash inválido o resultado desconocido falla cerrado.
  const badArtifactQa = new QaFactoryService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'QA Sec', root: w.projectRoot }],
    checkExecutor: () => ({
      outcome: 'passed',
      artifactSha256s: { 'report.json': 'not-a-sha256' },
    }),
  });
  const { plan: cleanPlan } = await badArtifactQa.createQaPlan({
    projectId: w.projectId,
    objective: 'Validación de hashes devueltos por el ejecutor',
    criteria: [{ id: 'crit-hash', title: 'Artefacto válido', verificationMethod: 'Inyectado' }],
  });
  await assert.rejects(
    () => badArtifactQa.executeQaPlan({ planId: cleanPlan.id, runId: 'run-bad-hash' }),
    /Hash SHA-256 inválido/,
  );
});
