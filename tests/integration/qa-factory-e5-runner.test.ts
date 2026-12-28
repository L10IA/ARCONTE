import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { QaFactoryService } from '../../packages/core/src/qa-factory-service.ts';
import { prepareQaNodeCheck, validateQaRoot } from '../../packages/core/src/qa-runner.ts';

function createWorkspace(t: TestContext) {
  const sysTmp = realpathSync.native(resolve(tmpdir()));
  const base = mkdtempSync(join(sysTmp, 'arconte-e5-runner-'));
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
  return { base, dataRoot, projectRoot, outsideRoot, projectId: 'proj-e5' };
}

test('E5-1: executeQaPlan ejecuta casos reales (passed y failed) conservando evidencia, exitCode y durationMs', async t => {
  const w = createWorkspace(t);
  writeFileSync(
    join(w.projectRoot, 'scripts', 'ok.mjs'),
    "console.log('caso-ok-verificado');\n",
  );
  writeFileSync(
    join(w.projectRoot, 'scripts', 'fail.mjs'),
    "console.error('fallo-esperado-e5');\nprocess.exitCode = 2;\n",
  );
  writeFileSync(join(w.projectRoot, 'src', 'app.ts'), 'export const version = 1;\n');

  const qa = new QaFactoryService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'Proyecto E5', root: w.projectRoot }],
  });

  const { plan } = await qa.createQaPlan({
    projectId: w.projectId,
    objective: 'Validar ejecución real de comprobaciones E5-1',
    criteria: [
      {
        id: 'crit-pass',
        title: 'Comprobación que aprueba',
        verificationMethod: 'Script Node local',
        mandatory: true,
        requiredCommand: 'node',
        commandArgs: ['scripts/ok.mjs'],
        watchedFiles: ['src/app.ts'],
        targetVersion: '1.0.0',
      },
      {
        id: 'crit-fail',
        title: 'Comprobación que falla',
        verificationMethod: 'Script Node local con exitCode 2',
        mandatory: true,
        requiredCommand: 'node',
        commandArgs: ['scripts/fail.mjs'],
        watchedFiles: ['src/app.ts'],
        targetVersion: '1.0.0',
      },
    ],
  });

  const exec = await qa.executeQaPlan({
    planId: plan.id,
    runId: 'e5-run-1',
    snapshot: 'Corrida inicial mixta',
  });

  assert.equal(exec.run.overallOutcome, 'failed');
  assert.equal(exec.run.cases.length, 2);

  const passCase = exec.run.cases.find(c => c.criterionId === 'crit-pass')!;
  const failCase = exec.run.cases.find(c => c.criterionId === 'crit-fail')!;

  assert.equal(passCase.outcome, 'passed');
  assert.equal(passCase.exitCode, 0);
  assert.ok(passCase.durationMs >= 0);
  assert.match(passCase.outputExcerpt ?? '', /caso-ok-verificado/);
  assert.equal(passCase.satisfiesCriterion, true);
  assert.ok(passCase.watchedFileSha256s['src/app.ts']);

  assert.equal(failCase.outcome, 'failed');
  assert.equal(failCase.exitCode, 2);
  assert.ok(failCase.durationMs >= 0);
  assert.match(failCase.outputExcerpt ?? '', /fallo-esperado-e5/);
  assert.equal(failCase.satisfiesCriterion, false);

  // Ambas evidencias se conservan tras recarga del servicio desde disco.
  const reloaded = new QaFactoryService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'Proyecto E5', root: w.projectRoot }],
  });
  const snap = await reloaded.getSnapshot(w.projectId);
  assert.equal(snap.evidence.length, 2);
  assert.equal(snap.runs?.length, 1);

  const { gate } = await reloaded.evaluateAcceptanceGate({ planId: plan.id });
  assert.equal(gate.accepted, false);
  assert.ok(gate.blockedReasons.some(reason => reason.includes('crit-fail')));
});

test('E5-1: un caso mandatory marcado como skipped bloquea la aceptación del plan', async t => {
  const w = createWorkspace(t);
  writeFileSync(join(w.projectRoot, 'scripts', 'ok.mjs'), "console.log('ok');\n");

  const qa = new QaFactoryService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'Proyecto E5', root: w.projectRoot }],
  });

  const { plan } = await qa.createQaPlan({
    projectId: w.projectId,
    objective: 'Skipped obligatorio bloquea aceptación',
    criteria: [
      {
        id: 'crit-req-1',
        title: 'Caso obligatorio ejecutado',
        verificationMethod: 'Node script',
        mandatory: true,
        requiredCommand: 'node',
        commandArgs: ['scripts/ok.mjs'],
      },
      {
        id: 'crit-req-2',
        title: 'Caso obligatorio omitido',
        verificationMethod: 'Node script',
        mandatory: true,
        requiredCommand: 'node',
        commandArgs: ['scripts/ok.mjs'],
      },
    ],
  });

  await qa.executeQaPlan({
    planId: plan.id,
    runId: 'e5-skip-run',
    cases: [
      { criterionId: 'crit-req-1' },
      { criterionId: 'crit-req-2', forceOutcome: 'skipped', skipReason: 'Dependencia ausente en runner' },
    ],
  });

  const { gate, plan: updatedPlan } = await qa.evaluateAcceptanceGate({ planId: plan.id });
  assert.equal(gate.accepted, false);
  assert.equal(updatedPlan.overallStatus, 'incomplete');
  assert.ok(gate.blockedReasons.some(r => r.includes('crit-req-2')));
  const skippedCrit = gate.criteria.find(c => c.criterionId === 'crit-req-2')!;
  assert.equal(skippedCrit.latestOutcome, 'skipped');
  assert.equal(skippedCrit.satisfied, false);
});

test('E5-1: mutar watchedFiles o cambiar targetVersion invalida la evidencia previa como stale', async t => {
  const w = createWorkspace(t);
  writeFileSync(join(w.projectRoot, 'scripts', 'check-target.mjs'), "console.log('ok');\n");
  writeFileSync(join(w.projectRoot, 'src', 'watched.ts'), 'export const x = 1;\n');

  const qa = new QaFactoryService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'Proyecto E5', root: w.projectRoot }],
  });

  const { plan } = await qa.createQaPlan({
    projectId: w.projectId,
    objective: 'Caducidad stale automática',
    criteria: [
      {
        id: 'crit-watch',
        title: 'Vigilar src/watched.ts',
        verificationMethod: 'Node script',
        mandatory: true,
        requiredCommand: 'node',
        commandArgs: ['scripts/check-target.mjs'],
        watchedFiles: ['src/watched.ts'],
        targetVersion: '0.1.0',
      },
    ],
  });

  await qa.executeQaPlan({ planId: plan.id, runId: 'e5-stale-run-1', targetVersion: '0.1.0' });
  const initialGate = await qa.evaluateAcceptanceGate({ planId: plan.id });
  assert.equal(initialGate.gate.accepted, true);
  assert.equal(initialGate.gate.staleEvidenceIds.length, 0);

  // 1) Mutación del archivo vigilado -> evidencia stale automática.
  writeFileSync(join(w.projectRoot, 'src', 'watched.ts'), 'export const x = 2;\n');
  const drifted = await qa.evaluateAcceptanceGate({ planId: plan.id });
  assert.equal(drifted.gate.accepted, false);
  assert.ok(drifted.gate.staleEvidenceIds.length >= 1);
  assert.deepEqual(drifted.gate.invalidatedCriterionIds, ['crit-watch']);
  assert.match(drifted.gate.criteria[0]!.staleReason ?? '', /SHA-256|watched\.ts/i);

  // 2) Re-ejecución en la versión actual vuelve a aprobar y cambiar targetVersion vuelve a invalidar.
  await qa.executeQaPlan({ planId: plan.id, runId: 'e5-stale-run-2', targetVersion: '0.1.0' });
  const revalidated = await qa.evaluateAcceptanceGate({ planId: plan.id });
  assert.equal(revalidated.gate.accepted, true);

  const bumpedVersion = await qa.evaluateAcceptanceGate({ planId: plan.id, targetVersion: '0.2.0' });
  assert.equal(bumpedVersion.gate.accepted, false);
  assert.match(bumpedVersion.gate.criteria[0]!.staleReason ?? '', /targetVersion/i);
});

test('E5-3: ciclo de reparación conserva evidencia original, reejecuta caso afectado y bloquea tras 2 intentos', async t => {
  const w = createWorkspace(t);
  const flagFile = join(w.projectRoot, 'src', 'fix-state.txt');
  writeFileSync(flagFile, 'broken');
  writeFileSync(
    join(w.projectRoot, 'scripts', 'repair-target.mjs'),
    `import { readFileSync } from 'node:fs';
const state = readFileSync('./src/fix-state.txt', 'utf8').trim();
if (state !== 'fixed') { console.error('still-broken-' + state); process.exit(1); }
console.log('repaired-pass');
`,
  );

  const qa = new QaFactoryService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'Proyecto E5', root: w.projectRoot }],
  });

  const { plan } = await qa.createQaPlan({
    projectId: w.projectId,
    objective: 'Ciclo de reparación acotado a 2 intentos',
    criteria: [
      {
        id: 'crit-rep',
        title: 'Caso reparable',
        verificationMethod: 'Script condicional',
        mandatory: true,
        requiredCommand: 'node',
        commandArgs: ['scripts/repair-target.mjs'],
        watchedFiles: ['src/fix-state.txt'],
      },
    ],
  });

  const firstRun = await qa.executeQaPlan({ planId: plan.id, runId: 'e5-rep-orig' });
  const origEvidenceId = firstRun.run.cases[0]!.evidence.id;
  assert.equal(firstRun.run.cases[0]!.outcome, 'failed');

  const { cycle } = await qa.openRepairCycle({ planId: plan.id, criterionId: 'crit-rep' });
  assert.equal(cycle.originalFailureEvidenceId, origEvidenceId);
  assert.equal(cycle.maxAutomaticAttempts, 2);
  assert.equal(cycle.status, 'open');

  // Intento 1 sigue fallando -> conserva evidencia original y sigue abierto (1/2).
  const try1 = await qa.recordRepairAttempt({
    cycleId: cycle.id,
    repairRunId: 'e5-rep-try-1',
    summary: 'Primer ajuste parcial todavía insuficiente',
  });
  assert.equal(try1.cycle.attemptCount, 1);
  assert.equal(try1.cycle.status, 'open');
  assert.equal(try1.cycle.attempts[0]!.outcome, 'failed');

  // Intento 2 sigue fallando -> agota el límite de 2 y escala a humano.
  const try2 = await qa.recordRepairAttempt({
    cycleId: cycle.id,
    repairRunId: 'e5-rep-try-2',
    summary: 'Segundo ajuste todavía fallido',
  });
  assert.equal(try2.cycle.attemptCount, 2);
  assert.equal(try2.cycle.status, 'escalated-to-human');

  // Un tercer intento queda bloqueado sin ejecutarse.
  await assert.rejects(
    () =>
      qa.recordRepairAttempt({
        cycleId: cycle.id,
        repairRunId: 'e5-rep-try-3',
        summary: 'Tercer intento prohibido',
      }),
    /repair-limit/i,
  );
  const existingEscalated = await qa.openRepairCycle({ planId: plan.id, criterionId: 'crit-rep' });
  assert.equal(existingEscalated.cycle.id, cycle.id);
  assert.equal(existingEscalated.cycle.status, 'escalated-to-human');
  assert.equal(existingEscalated.cycle.attemptCount, 2);

  // La evidencia original permanece intacta en el historial junto con los intentos 1 y 2.
  const snap = await qa.getSnapshot(w.projectId);
  assert.ok(snap.evidence.some(ev => ev.id === origEvidenceId && ev.outcome === 'failed'));
  assert.equal(snap.evidence.filter(ev => ev.criterionId === 'crit-rep').length, 3);
  assert.equal(snap.repairTasks?.length, 2);

  // Comprobar también ruta exitosa dentro del límite de 2 ciclos en un segundo plan.
  const { plan: planOk } = await qa.createQaPlan({
    projectId: w.projectId,
    objective: 'Reparación exitosa en intento 1',
    criteria: [
      {
        id: 'crit-rep-ok',
        title: 'Reparación rápida',
        verificationMethod: 'Node script',
        requiredCommand: 'node',
        commandArgs: ['scripts/repair-target.mjs'],
      },
    ],
  });
  await qa.executeQaPlan({ planId: planOk.id, runId: 'e5-ok-orig' });
  const openedOk = await qa.openRepairCycle({ planId: planOk.id, criterionId: 'crit-rep-ok' });
  writeFileSync(flagFile, 'fixed');
  const resolved = await qa.recordRepairAttempt({
    cycleId: openedOk.cycle.id,
    repairRunId: 'e5-ok-try-1',
    summary: 'Corregido fix-state.txt',
  });
  assert.equal(resolved.cycle.status, 'resolved');
  assert.equal(resolved.plan.overallStatus, 'satisfied');

  writeFileSync(join(w.projectRoot, 'scripts', 'current-runner.mjs'), 'process.exitCode = 7;\n');
  await qa.executeQaPlan({
    planId: planOk.id,
    cases: [{ criterionId: 'crit-rep-ok', commandArgs: ['scripts/current-runner.mjs'] }],
  });
  const reopened = await qa.openRepairCycle({ planId: planOk.id, criterionId: 'crit-rep-ok' });
  const verified = await qa.recordRepairAttempt({ cycleId: reopened.cycle.id, summary: 'Verificar la segunda incidencia' });
  assert.equal(verified.cycle.attemptCount, 2);
  assert.equal(verified.cycle.status, 'escalated-to-human');
  assert.equal(verified.cycle.originalFailureEvidenceId, openedOk.cycle.originalFailureEvidenceId);
  const verification = verified.snapshot.evidence.find(item => item.id === verified.cycle.attempts[1]?.verificationEvidenceId);
  assert.equal(verification?.exitCode, 7);
});

test('E5-1 seguridad: rechaza rutas fuera de raíz y comandos con shell o metacaracteres', async t => {
  const w = createWorkspace(t);
  assert.throws(() => validateQaRoot(`${w.projectRoot}/../outside`), /unsafe-root/);
  assert.throws(() => validateQaRoot('ruta-relativa'), /unsafe-root/);
  assert.throws(() => prepareQaNodeCheck('powershell.exe', ['scripts/ok.mjs']), /unsafe-command/);
  assert.throws(() => prepareQaNodeCheck('node', ['../outside/evil.mjs']), /unsafe-path/);
  assert.throws(() => prepareQaNodeCheck('node', ['scripts/ok.mjs; whoami']), /unsafe-argument/);
  assert.throws(() => prepareQaNodeCheck('node', ['-e', 'process.exit(0)']), /unsafe-argument/);

  writeFileSync(join(w.projectRoot, 'scripts', 'ok.mjs'), "console.log('ok');\n");
  const qa = new QaFactoryService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'Proyecto E5', root: w.projectRoot }],
  });
  const { plan } = await qa.createQaPlan({
    projectId: w.projectId,
    objective: 'Rechazo de raíz ajena',
    criteria: [{ id: 'crit-sec', title: 'Seguridad raíz', verificationMethod: 'Node', requiredCommand: 'node', commandArgs: ['scripts/ok.mjs'] }],
  });
  await assert.rejects(
    () => qa.executeQaPlan({ planId: plan.id, projectRoot: w.outsideRoot }),
    /unsafe-root/,
  );
});

test('X-5: ci.yml fija acciones externas por SHA-1 de 40 hex, usa permisos mínimos y separa firma/publicación', () => {
  const ciSrc = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const usesMatches = [...ciSrc.matchAll(/uses:\s*([^\s#]+)/g)].map(m => m[1]!);
  assert.ok(usesMatches.length >= 10, `Se esperaban >= 10 referencias uses: en ci.yml, encontradas ${usesMatches.length}`);
  for (const ref of usesMatches) {
    assert.match(ref, /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+@[0-9a-f]{40}$/i, `Acción sin SHA-1 completo: ${ref}`);
  }
  assert.match(ciSrc, /^permissions:\s*\{\}/m);
  assert.match(ciSrc, /--publish never/);
  assert.match(ciSrc, /Get-AuthenticodeSignature[\s\S]*NotSigned/);
  assert.match(ciSrc, /^\s*sign-and-publish:/m);
});

test('E5-1 P1 cerrado: evidencia manual sin huella en criterio con watchedFiles se marca stale en evaluateAcceptanceGate', async t => {
  const w = createWorkspace(t);
  writeFileSync(join(w.projectRoot, 'src', 'a.ts'), 'export const a = 1;\n');

  const qa = new QaFactoryService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'Proyecto E5', root: w.projectRoot }],
  });

  const { plan } = await qa.createQaPlan({
    projectId: w.projectId,
    objective: 'No aceptar evidencia manual sin huella cuando hay watchedFiles',
    criteria: [
      {
        id: 'crit-manual-scope',
        title: 'Archivo vigilado',
        verificationMethod: 'Node script',
        mandatory: true,
        watchedFiles: ['src/a.ts'],
      },
    ],
  });

  await qa.recordQaEvidence({
    planId: plan.id,
    criterionId: 'crit-manual-scope',
    runId: 'manual-sin-huella',
    snapshot: 'Registrado sin ejecutar runner',
    outcome: 'passed',
  });

  writeFileSync(join(w.projectRoot, 'src', 'a.ts'), 'export const a = 2;\n');

  const { gate } = await qa.evaluateAcceptanceGate({ planId: plan.id });
  assert.equal(gate.accepted, false);
  assert.equal(gate.criteria[0]!.stale, true);
  assert.equal(gate.criteria[0]!.satisfied, false);
  assert.ok(gate.staleEvidenceIds.length >= 1);
});

test('E5-1: un runner declarado requiere evidencia verificable y un criterio manual se registra como omitido', async t => {
  const w = createWorkspace(t);
  writeFileSync(join(w.projectRoot, 'scripts', 'check.mjs'), 'process.exitCode = 0;\n');
  const qa = new QaFactoryService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'Proyecto E5', root: w.projectRoot }],
  });
  const { plan } = await qa.createQaPlan({
    projectId: w.projectId,
    objective: 'Plan con verificación automática y manual',
    criteria: [
      { id: 'automatic', title: 'Automático', verificationMethod: 'Node', requiredCommand: 'node', commandArgs: ['scripts/check.mjs'] },
      { id: 'manual', title: 'Manual', verificationMethod: 'Inspección', requiredCommand: 'Revisar en la aplicación' },
    ],
  });
  for (const criterionId of ['automatic', 'manual']) {
    await qa.recordQaEvidence({
      planId: plan.id, criterionId, runId: `manual-${criterionId}`, snapshot: 'Registro manual', outcome: 'passed',
    });
  }
  const { gate } = await qa.evaluateAcceptanceGate({ planId: plan.id });
  assert.equal(gate.accepted, false);
  assert.deepEqual(gate.criteria.map(({ satisfied, stale }) => ({ satisfied, stale })), [
    { satisfied: false, stale: true },
    { satisfied: true, stale: false },
  ]);

  const { run } = await qa.executeQaPlan({ planId: plan.id });
  assert.deepEqual(run.cases.map(item => item.outcome), ['passed', 'skipped']);
  assert.equal(run.overallOutcome, 'incomplete');
});

test('E5-1: si cambia el objetivo durante la corrida, el caso y su evidencia se devuelven como obsoletos', async t => {
  const w = createWorkspace(t);
  writeFileSync(join(w.projectRoot, 'src', 'watched.txt'), 'Inicial');
  writeFileSync(join(w.projectRoot, 'scripts', 'updates-target.mjs'),
    "import { writeFileSync } from 'node:fs';\nwriteFileSync('./src/watched.txt', 'Actualizado');\n");
  const qa = new QaFactoryService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'Proyecto E5', root: w.projectRoot }],
  });
  const { plan } = await qa.createQaPlan({
    projectId: w.projectId,
    objective: 'Detectar un cambio durante la comprobación',
    criteria: [{
      id: 'target', title: 'Objetivo vigilado', verificationMethod: 'Node', requiredCommand: 'node',
      commandArgs: ['scripts/updates-target.mjs'], watchedFiles: ['src/watched.txt'],
    }],
  });
  const { run } = await qa.executeQaPlan({ planId: plan.id });
  const [result] = run.cases;
  assert.ok(result);
  assert.equal(result.outcome, 'passed');
  assert.equal(result.stale, true);
  assert.equal(result.satisfiesCriterion, false);
  assert.equal(result.evidence.staleReason, result.staleReason);
  assert.equal(result.evidence.satisfiesCriterion, false);
});

test('E5-3 P2-1 cerrado: error missing-root en recordRepairAttempt no consume el límite de intentos', async t => {
  const w = createWorkspace(t);
  const qa = new QaFactoryService(w.dataRoot);

  const { plan } = await qa.createQaPlan({
    projectId: 'proj-sin-raiz',
    objective: 'Error previo de raíz no consume intentos',
    criteria: [
      {
        id: 'crit-sin-raiz',
        title: 'Validar antes de reservar',
        verificationMethod: 'Script local',
        requiredCommand: 'node',
        commandArgs: ['scripts/ok.mjs'],
      },
    ],
  });

  await qa.recordQaEvidence({
    planId: plan.id,
    criterionId: 'crit-sin-raiz',
    runId: 'fail-sin-raiz',
    snapshot: 'Fallo inicial',
    outcome: 'failed',
    command: 'node',
  });

  const { cycle } = await qa.openRepairCycle({ planId: plan.id, criterionId: 'crit-sin-raiz' });
  await assert.rejects(
    () =>
      qa.recordRepairAttempt({
        cycleId: cycle.id,
        summary: 'Debe rechazar sin gastar intento',
      }),
    /missing-root/i,
  );

  const snap = await qa.getSnapshot('proj-sin-raiz');
  assert.equal(snap.repairCycles?.[0]?.attemptCount, 0);
  assert.equal(snap.repairTasks?.length, 0);
});

test('E5-1 P2-b cerrado: evidencia manual sin huella con watchedFiles queda stale incluso cuando executionTarget ya existe', async t => {
  const w = createWorkspace(t);
  writeFileSync(join(w.projectRoot, 'scripts', 'ok.mjs'), "console.log('ok');\n");
  writeFileSync(join(w.projectRoot, 'src', 'b.ts'), 'export const b = 1;\n');

  const qa = new QaFactoryService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'Proyecto E5', root: w.projectRoot }],
  });

  const { plan } = await qa.createQaPlan({
    projectId: w.projectId,
    objective: 'Invalidar evidencia manual sin huella tras existencia de executionTarget',
    criteria: [
      {
        id: 'crit-auto',
        title: 'Caso ejecutable previo',
        verificationMethod: 'Node script',
        mandatory: true,
        requiredCommand: 'node',
        commandArgs: ['scripts/ok.mjs'],
        watchedFiles: ['src/b.ts'],
      },
      {
        id: 'crit-manual-after',
        title: 'Evidencia manual con watchedFiles',
        verificationMethod: 'Revisión posterior',
        mandatory: true,
        watchedFiles: ['src/b.ts'],
      },
    ],
  });

  // Ejecutar solo crit-auto crea executionTargets[plan.id].
  await qa.executeQaPlan({
    planId: plan.id,
    runId: 'e5-seed-target',
    cases: [{ criterionId: 'crit-auto' }],
  });

  // Evidencia manual sin targetFingerprintSha256 en crit-manual-after.
  await qa.recordQaEvidence({
    planId: plan.id,
    criterionId: 'crit-manual-after',
    runId: 'manual-after-target',
    snapshot: 'Evidencia manual sin huella',
    outcome: 'passed',
  });

  const { gate } = await qa.evaluateAcceptanceGate({ planId: plan.id });
  const manualCrit = gate.criteria.find(c => c.criterionId === 'crit-manual-after')!;
  assert.equal(gate.accepted, false);
  assert.equal(manualCrit.stale, true);
  assert.equal(manualCrit.satisfied, false);
});

test('E5-1 timeout: subproceso que excede timeoutMs se corta y devuelve blocked', async t => {
  const w = createWorkspace(t);
  writeFileSync(
    join(w.projectRoot, 'scripts', 'slow.mjs'),
    'setInterval(() => {}, 1000);\n',
  );

  const qa = new QaFactoryService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'Proyecto E5', root: w.projectRoot }],
  });

  const { plan } = await qa.createQaPlan({
    projectId: w.projectId,
    objective: 'Timeout acotado en runner QA',
    criteria: [
      {
        id: 'crit-timeout',
        title: 'Comprobación lenta',
        verificationMethod: 'Node script lento',
        mandatory: true,
        requiredCommand: 'node',
        commandArgs: ['scripts/slow.mjs'],
      },
    ],
  });

  const exec = await qa.executeQaPlan({
    planId: plan.id,
    runId: 'e5-timeout-run',
    timeoutMs: 120,
  });

  assert.equal(exec.run.cases[0]!.outcome, 'blocked');
  assert.match(exec.run.cases[0]!.outputExcerpt ?? '', /Tiempo límite excedido/i);
});
