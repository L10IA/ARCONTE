import { createTestSymlink } from '../fixtures/symlink-helpers.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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
import { qaOutcomes } from '../../packages/contracts/src/qa.ts';
import { restorePointLimits } from '../../packages/contracts/src/work-queue.ts';
import { QaFactoryService } from '../../packages/core/src/qa-factory-service.ts';
import { WorkQueueService } from '../../packages/core/src/work-queue-service.ts';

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
  const base = mkdtempSync(join(root, 'arconte-qa-queue-test-'));
  t.after(() => {
    assert.equal(dirname(resolve(base)), root);
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const dataRoot = join(base, 'data');
  const projectRoot = join(base, 'project-qa');
  const outsideDir = join(base, 'outside');
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(join(projectRoot, 'docs'), { recursive: true });
  mkdirSync(join(projectRoot, 'src'), { recursive: true });
  mkdirSync(outsideDir, { recursive: true });
  return { base, dataRoot, projectRoot, outsideDir, projectId: 'proj-qa' };
}

test('QA Factory A y E: criterios verificables (solo passed satisface) y desacuerdos resueltos con evidencia', async t => {
  const w = createWorkspace(t);
  const qa = new QaFactoryService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'QA Proj', root: w.projectRoot }],
  });

  const { plan } = await qa.createQaPlan({
    projectId: w.projectId,
    taskId: 'task-qa-1',
    objective: 'Calificar entregable 0.1.15',
    criteria: [
      {
        id: 'crit-types',
        title: 'TypeScript sin errores',
        verificationMethod: 'Ejecutar npm run check',
        requiredCommand: 'npm run check',
      },
      {
        id: 'crit-e2e',
        title: 'Prueba E2E en Electron',
        verificationMethod: 'Ejecutar playwright test',
        requiredCommand: 'npx playwright test',
      },
    ],
  });

  assert.equal(plan.overallStatus, 'pending');
  assert.equal(plan.satisfiedCount, 0);
  assert.equal(plan.totalCount, 2);

  // Regla estricta: skipped, inconclusive, blocked, flaky y failed NUNCA satisfacen un criterio.
  for (const nonPassing of qaOutcomes.filter(o => o !== 'passed')) {
    const res = await qa.recordQaEvidence({
      planId: plan.id,
      criterionId: 'crit-types',
      runId: `run-${nonPassing}`,
      snapshot: `Resultado ${nonPassing} durante la validación`,
      outcome: nonPassing,
      command: 'npm run check',
    });
    assert.equal(res.evidence.satisfiesCriterion, false, `${nonPassing} no debe satisfacer`);
    assert.equal(res.plan.criteria[0]!.satisfied, false, `${nonPassing} no debe aprobar criterio`);
    assert.notEqual(res.plan.overallStatus, 'satisfied');
  }

  // Solo 'passed' satisface cada criterio.
  const pass1 = await qa.recordQaEvidence({
    planId: plan.id,
    criterionId: 'crit-types',
    runId: 'run-pass-types',
    snapshot: 'tsc --noEmit exit 0',
    outcome: 'passed',
    command: 'npm run check',
    outputExcerpt: '0 errors',
  });
  assert.equal(pass1.evidence.satisfiesCriterion, true);
  assert.equal(pass1.plan.criteria[0]!.satisfied, true);
  assert.equal(pass1.plan.overallStatus, 'incomplete');

  const fakeDigest = sha256('artifact-bytes');
  const pass2 = await qa.recordQaEvidence({
    planId: plan.id,
    criterionId: 'crit-e2e',
    runId: 'run-pass-e2e',
    snapshot: 'Playwright 17/17 pass',
    outcome: 'passed',
    command: 'npx playwright test',
    artifactSha256s: { 'report.json': fakeDigest },
  });
  assert.equal(pass2.plan.satisfiedCount, 2);
  assert.equal(pass2.plan.overallStatus, 'satisfied');

  // Diferenciador E: desacuerdos resueltos únicamente con evidenceRunId registrado.
  const { disagreement } = await qa.openDisagreement({
    projectId: w.projectId,
    topic: 'Estado real de validación E2E',
    claimA: { agentId: 'claude-code', statement: 'La suite E2E pasa en verde.' },
    claimB: { agentId: 'codex', statement: 'Falla el selector de pestaña.' },
    verificationRule: 'Ejecutar playwright test y verificar reporte real.',
  });
  assert.equal(disagreement.status, 'open');

  await assert.rejects(
    () =>
      qa.resolveDisagreementWithEvidence({
        disagreementId: disagreement.id,
        evidenceRunId: 'run-inexistente',
        verifiedWinner: 'A',
        summary: 'No debe resolverse sin evidencia registrada.',
      }),
    /missing-evidence/,
  );

  const resolved = await qa.resolveDisagreementWithEvidence({
    disagreementId: disagreement.id,
    evidenceRunId: 'run-pass-e2e',
    verifiedWinner: 'A',
    summary: 'Confirmado por run-pass-e2e (17/17 pass).',
  });
  assert.equal(resolved.disagreement.status, 'resolved');
  assert.equal(resolved.disagreement.verifiedWinner, 'A');
  assert.equal(resolved.disagreement.evidenceRunId, 'run-pass-e2e');

  const snap = await qa.getSnapshot(w.projectId);
  assert.equal(snap.statePath, join(w.dataRoot, 'qa', 'qa-factory-v1.json'));
  assert.equal(snap.plans.length, 1);
  assert.equal(snap.disagreements[0]!.status, 'resolved');
});

test('QA exige la evidencia exacta ante ejecuciones repetidas y rechaza registros huérfanos o de otro proyecto', async t => {
  const w = createWorkspace(t);
  const qa = new QaFactoryService(w.dataRoot, {
    getProjects: () => [w.projectId, 'otro'].map(id => ({ id, name: 'Atlas', root: w.projectRoot })),
  });
  const record = async (projectId: string) => {
    const { plan } = await qa.createQaPlan({
      projectId, objective: 'Revisar estado',
      criteria: [{ id: 'estado', title: 'Informe', verificationMethod: 'Verificar informe' }],
    });
    return (await qa.recordQaEvidence({
      planId: plan.id, criterionId: 'estado', runId: 'repetida', snapshot: 'v1', outcome: 'passed',
    })).evidence;
  };
  const selected = await record(w.projectId);
  const foreign = await record('otro');
  const orphan = await record(w.projectId);
  await record(w.projectId);
  const { disagreement } = await qa.openDisagreement({
    projectId: w.projectId, topic: 'Informe', verificationRule: 'Revisar informe',
    claimA: { agentId: 'codex', statement: 'A' }, claimB: { agentId: 'claude-code', statement: 'B' },
  });
  const state = JSON.parse(readFileSync(qa.statePath, 'utf8'));
  state.plans = state.plans.filter((p: { id: string }) => p.id !== orphan.planId);
  writeFileSync(qa.statePath, JSON.stringify(state));
  const input = { disagreementId: disagreement.id, verifiedWinner: 'A' as const, summary: 'Informe verificado', evidenceRunId: 'repetida' };
  await assert.rejects(qa.resolveDisagreementWithEvidence(input), /ambiguous-evidence/);
  for (const evidenceId of [orphan.id, foreign.id, 'inexistente']) {
    await assert.rejects(qa.resolveDisagreementWithEvidence({ ...input, evidenceId }), /missing-evidence/);
  }
  await assert.rejects(qa.resolveDisagreementWithEvidence({ ...input, evidenceId: selected.id, evidenceRunId: 'otra' }), /missing-evidence/);
  await qa.resolveDisagreementWithEvidence({ ...input, evidenceId: selected.id });
  const [saved] = (await qa.getSnapshot(w.projectId)).disagreements;
  assert.equal(saved?.evidenceId, selected.id);
  assert.equal(saved?.evidenceRunId, 'repetida');
});

test('QA Factory B: coherencia entre entregables detecta faltantes, deriva SHA-256, enlaces rotos y divergencia de versión', async t => {
  const w = createWorkspace(t);
  const qa = new QaFactoryService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'QA Proj', root: w.projectRoot }],
  });

  const pkgPath = join(w.projectRoot, 'package.json');
  const readmePath = join(w.projectRoot, 'README.md');
  const guidePath = join(w.projectRoot, 'docs', 'guide.md');

  writeFileSync(pkgPath, JSON.stringify({ name: 'demo', version: '0.1.15' }, null, 2), 'utf8');
  writeFileSync(
    readmePath,
    ['# Demo', '**Versión:** 0.1.15', 'Consulta [guía](./docs/guide.md) y [web](https://example.org).'].join('\n'),
    'utf8',
  );
  writeFileSync(guidePath, '---\nversion: 0.1.15\n---\n# Guía\nVolver a [inicio](../README.md).\n', 'utf8');

  const pkgHash = sha256(readFileSync(pkgPath));

  // Caso coherente al 100%.
  const clean = await qa.checkDeliverableCoherence({
    projectId: w.projectId,
    expectedFiles: [
      { relativePath: 'package.json', expectedSha256: pkgHash, expectedVersion: '0.1.15' },
      { relativePath: 'README.md', expectedVersion: '0.1.15' },
      { relativePath: 'docs/guide.md', expectedVersion: '0.1.15' },
    ],
  });
  assert.equal(clean.report.coherent, true);
  assert.deepEqual(clean.report.issues, []);

  // Caso con faltante, deriva SHA-256, enlace roto y divergencia de versión.
  writeFileSync(
    readmePath,
    ['# Demo', '**Versión:** 0.1.14', 'Enlace roto: [ausente](./docs/no-existe.md).'].join('\n'),
    'utf8',
  );
  writeFileSync(pkgPath, JSON.stringify({ name: 'demo', version: '0.1.15', changed: true }), 'utf8');

  const broken = await qa.checkDeliverableCoherence({
    projectId: w.projectId,
    expectedFiles: [
      { relativePath: 'package.json', expectedSha256: pkgHash },
      { relativePath: 'README.md' },
      { relativePath: 'docs/guide.md' },
      { relativePath: 'docs/missing.md' },
    ],
  });
  assert.equal(broken.report.coherent, false);
  assert.ok(broken.report.issues.some(i => i.kind === 'hash-drift' && i.relativePath === 'package.json'));
  assert.ok(broken.report.issues.some(i => i.kind === 'missing-file' && i.relativePath === 'docs/missing.md'));
  assert.ok(
    broken.report.issues.some(
      i => i.kind === 'broken-markdown-link' && i.relativePath === 'README.md' && i.targetRef === './docs/no-existe.md',
    ),
  );
  assert.ok(
    broken.report.issues.some(
      i => i.kind === 'version-divergence' && i.relativePath === 'README.md' && i.declaredVersion === '0.1.14',
    ),
  );

  // Rechaza path traversal y symlinks/junctions.
  await assert.rejects(
    () =>
      qa.checkDeliverableCoherence({
        projectId: w.projectId,
        expectedFiles: [{ relativePath: '../outside/secret.md' }],
      }),
    /unsafe-path/,
  );

  const junctionDir = join(w.projectRoot, 'docs', 'linked');
  writeFileSync(join(w.outsideDir, 'ext.md'), '# ext\n', 'utf8');
  await t.test('rechaza una carpeta enlazada', async linkTest => {
    if (!createTestSymlink(linkTest, w.outsideDir, junctionDir, 'junction')) return;
    await assert.rejects(
      () =>
        qa.checkDeliverableCoherence({
          projectId: w.projectId,
          expectedFiles: [{ relativePath: 'docs/linked/ext.md' }],
        }),
      /enlaces simbólicos/,
    );
    rmSync(junctionDir, { recursive: false, force: true });
  });

  // Verifica SHA-256 en entregables > 1 MiB (binarios y textuales grandes) sin abortar el informe.
  const largePdfPath = join(w.projectRoot, 'docs', 'manual.pdf');
  const largePdfBytes = Buffer.alloc(1024 * 1024 + 64 * 1024, 0x25);
  writeFileSync(largePdfPath, largePdfBytes);
  const largePdfHash = createHash('sha256').update(largePdfBytes).digest('hex');

  const largeMdPath = join(w.projectRoot, 'docs', 'large-notes.md');
  const largeMdBytes = Buffer.from('# Notas v9.9.9\n' + 'a'.repeat(1024 * 1024 + 1024), 'utf8');
  writeFileSync(largeMdPath, largeMdBytes);
  const largeMdHash = createHash('sha256').update(largeMdBytes).digest('hex');

  const largeOk = await qa.checkDeliverableCoherence({
    projectId: w.projectId,
    expectedFiles: [
      { relativePath: 'docs/manual.pdf', expectedSha256: largePdfHash },
      { relativePath: 'docs/large-notes.md', expectedSha256: largeMdHash },
    ],
  });
  assert.equal(largeOk.report.coherent, true);
  assert.equal(largeOk.report.issues.length, 0);

  const largeDrift = await qa.checkDeliverableCoherence({
    projectId: w.projectId,
    expectedFiles: [
      { relativePath: 'docs/manual.pdf', expectedSha256: '0'.repeat(64) },
      { relativePath: 'docs/large-notes.md', expectedSha256: 'f'.repeat(64) },
    ],
  });
  assert.equal(largeDrift.report.coherent, false);
  assert.equal(largeDrift.report.issues.filter(i => i.kind === 'hash-drift').length, 2);
});

test('Cola inteligente (#10) y Puntos de restauración por tarea (#11)', async t => {
  const w = createWorkspace(t);
  const queue = new WorkQueueService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'QA Proj', root: w.projectRoot }],
  });

  const fileA = join(w.projectRoot, 'src', 'a.ts');
  const fileB = join(w.projectRoot, 'docs', 'notes.md');
  writeFileSync(fileA, 'export const a = 1;\n', 'utf8');
  writeFileSync(fileB, '# Notas v1\n', 'utf8');

  const tLow = await queue.enqueueTask({
    id: 't-low',
    projectId: w.projectId,
    title: 'Limpieza menor',
    priority: 'low',
    worktreeKey: 'app-v8',
    assignedAgent: 'codex',
  });
  assert.equal(tLow.item.status, 'ready');

  const tUrgent = await queue.enqueueTask({
    id: 't-urgent',
    projectId: w.projectId,
    title: 'Parche crítico',
    priority: 'urgent',
    worktreeKey: 'app-v8',
    assignedAgent: 'claude-code',
  });
  assert.equal(tUrgent.item.status, 'ready');

  const tBlocked = await queue.enqueueTask({
    id: 't-dependent',
    projectId: w.projectId,
    title: 'Revisión tras parche',
    priority: 'urgent',
    dependsOn: ['t-urgent'],
    worktreeKey: 'app-v8-review',
    assignedAgent: 'codex',
  });
  assert.equal(tBlocked.item.status, 'queued', 'no está ready hasta completar t-urgent');

  // claimNextReady elige urgent antes que low.
  const claim1 = await queue.claimNextReady();
  assert.equal(claim1.claimed?.id, 't-urgent');
  assert.equal(claim1.claimed?.status, 'running');

  // Impide dos tareas running simultáneas en el mismo worktreeKey ('app-v8').
  const claimBlockedSameWt = await queue.claimNextReady({ worktreeKey: 'app-v8' });
  assert.equal(claimBlockedSameWt.claimed, null);
  assert.equal(claimBlockedSameWt.blockedByRunningWorktree, true);

  // No permite completar t-dependent antes de completar t-urgent.
  await assert.rejects(
    () => queue.updateTaskStatus({ queueItemId: 't-dependent', status: 'completed' }),
    /unmet-dependencies/,
  );

  // Estado waiting-* reportado explícitamente como incompleteWork: true.
  const waitingRes = await queue.updateTaskStatus({
    queueItemId: 't-urgent',
    status: 'waiting-permission',
    waitReason: 'Requiere aprobación de escritura',
  });
  assert.equal(waitingRes.item.incompleteWork, true);
  assert.equal(waitingRes.snapshot.incompleteWork, true);
  assert.equal(waitingRes.snapshot.incompleteCount, 1);
  assert.equal(waitingRes.snapshot.waitingItems[0]!.id, 't-urgent');

  // Reanudación a running y completado desbloquea t-dependent (de queued -> ready).
  await queue.updateTaskStatus({ queueItemId: 't-urgent', status: 'running' });
  const completedRes = await queue.updateTaskStatus({
    queueItemId: 't-urgent',
    status: 'completed',
    resultNote: 'Parche aplicado',
  });
  assert.equal(completedRes.item.incompleteWork, false);
  assert.equal(completedRes.snapshot.incompleteWork, false);
  const unlocked = completedRes.snapshot.items.find(i => i.id === 't-dependent')!;
  assert.equal(unlocked.status, 'ready');

  // Punto de restauración por tarea (#11): límites, contención, verificación SHA-256 y pre-restore-*.
  const hugeFile = join(w.projectRoot, 'src', 'huge.bin');
  writeFileSync(hugeFile, Buffer.alloc(restorePointLimits.maxFileBytes + 1, 0x61));
  await assert.rejects(
    () =>
      queue.createTaskRestorePoint({
        queueItemId: 't-low',
        relativePaths: ['src/huge.bin'],
      }),
    /size-limit/,
  );
  rmSync(hugeFile, { force: true });

  await assert.rejects(
    () =>
      queue.createTaskRestorePoint({
        queueItemId: 't-low',
        relativePaths: ['../outside.txt'],
      }),
    /unsafe-path/,
  );

  const rpCreated = await queue.createTaskRestorePoint({
    queueItemId: 't-low',
    relativePaths: ['src/a.ts', 'docs/notes.md'],
    label: 'Antes de editar a.ts y notes.md',
  });
  const rp = rpCreated.restorePoint;
  assert.equal(rp.files.length, 2);
  assert.equal(
    existsSync(join(w.dataRoot, 'work-queue', 'restore-points', rp.restorePointId, 'manifest.json')),
    true,
  );

  // Simulamos cambios y borrado en disco antes de restaurar.
  writeFileSync(fileA, 'export const a = 999;\n', 'utf8');
  rmSync(fileB, { force: true });

  const restored = await queue.restoreTaskPoint({ restorePointId: rp.restorePointId });
  assert.match(restored.result.preRestorePointId, /^pre-restore-/);
  assert.equal(restored.result.restoredFiles, 2);
  assert.equal(readFileSync(fileA, 'utf8'), 'export const a = 1;\n');
  assert.equal(readFileSync(fileB, 'utf8'), '# Notas v1\n');

  // Detección de corrupción en punto de restauración antes de tocar disco.
  const storedBlob = join(w.dataRoot, 'work-queue', 'restore-points', rp.restorePointId, 'files', 'src', 'a.ts');
  writeFileSync(storedBlob, 'CORRUPTO', 'utf8');
  writeFileSync(fileA, 'export const a = 777;\n', 'utf8');
  await assert.rejects(
    () => queue.restoreTaskPoint({ restorePointId: rp.restorePointId }),
    /tampered-restore-point/,
  );
  assert.equal(readFileSync(fileA, 'utf8'), 'export const a = 777;\n', 'no debe tocar disco si el checkpoint está corrupto');

  const finalSnap = await queue.getSnapshot(w.projectId);
  assert.equal(finalSnap.statePath, join(w.dataRoot, 'work-queue', 'work-queue-v1.json'));
});
