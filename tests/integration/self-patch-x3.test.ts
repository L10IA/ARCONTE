import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { SelfPatchError } from '../../packages/contracts/src/self-patch.ts';
import { SelfPatchService } from '../../packages/core/src/self-patch-service.ts';

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function makeSandbox(t: test.TestContext): { dataRoot: string; projectRoot: string } {
  const root = mkdtempSync(join(tmpdir(), 'arconte-self-patch-x3-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataRoot = join(root, 'data');
  const projectRoot = join(root, 'project');
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(join(projectRoot, 'src'), { recursive: true });
  writeFileSync(join(projectRoot, 'src', 'app.ts'), 'export const version = 1;\n', 'utf8');
  return { dataRoot, projectRoot };
}

test('X-3: ciclo completo propuesta -> diff -> aprobación -> aplicación verificada -> reversión por SHA-256', async t => {
  const { dataRoot, projectRoot } = makeSandbox(t);
  const service = new SelfPatchService(dataRoot, { now: () => new Date('2026-12-09T12:05:00.000Z') });

  const proposal = service.proposePatch({
    projectRoot,
    title: 'Actualizar versión y agregar nota',
    rationale: 'Prueba X-3 completa',
    changes: [
      { relativePath: 'src/app.ts', action: 'update', content: 'export const version = 2;\n' },
      { relativePath: 'src/added.txt', action: 'create', content: 'nuevo\n' },
    ],
  });

  assert.equal(proposal.status, 'proposed');
  assert.equal(proposal.changes[0]?.beforeSha256, sha256('export const version = 1;\n'));
  assert.equal(proposal.changes[0]?.afterSha256, sha256('export const version = 2;\n'));
  assert.match(proposal.changes[0]?.diffPreview ?? '', /-export const version = 1;/);
  assert.match(proposal.changes[0]?.diffPreview ?? '', /\+export const version = 2;/);

  assert.throws(
    () =>
      service.approvePatch({
        proposalId: proposal.proposalId,
        expectedProposalSha256: proposal.proposalSha256,
        approvedBy: 'usuario-local',
        explicitUserApproval: false,
      }),
    SelfPatchError,
  );

  assert.throws(
    () =>
      service.approvePatch({
        proposalId: proposal.proposalId,
        expectedProposalSha256: '0'.repeat(64),
        approvedBy: 'usuario-local',
        explicitUserApproval: true,
      }),
    (err: unknown) => err instanceof SelfPatchError && err.code === 'hash-mismatch',
  );

  const approved = service.approvePatch({
    proposalId: proposal.proposalId,
    expectedProposalSha256: proposal.proposalSha256,
    approvedBy: 'usuario-local',
    explicitUserApproval: true,
  });
  assert.equal(approved.status, 'approved');

  const applied = await service.applyPatch({
    proposalId: proposal.proposalId,
    expectedProposalSha256: proposal.proposalSha256,
    verify: () => ({ ok: true, detail: 'Compilación OK' }),
  });
  assert.equal(applied.applied, true);
  assert.equal(applied.rolledBack, false);
  assert.equal(applied.proposal.status, 'applied');
  assert.equal(readFileSync(join(projectRoot, 'src', 'app.ts'), 'utf8'), 'export const version = 2;\n');
  assert.equal(readFileSync(join(projectRoot, 'src', 'added.txt'), 'utf8'), 'nuevo\n');

  const rolledBack = service.rollbackPatch({
    proposalId: proposal.proposalId,
    expectedProposalSha256: proposal.proposalSha256,
    reason: 'Reversión solicitada tras validación',
  });
  assert.equal(rolledBack.restoredFiles, 2);
  assert.equal(rolledBack.proposal.status, 'rolled-back');
  assert.equal(rolledBack.proposal.rollback?.restoredAllMatchingBeforeSha256, true);
  assert.equal(readFileSync(join(projectRoot, 'src', 'app.ts'), 'utf8'), 'export const version = 1;\n');
  assert.equal(existsSync(join(projectRoot, 'src', 'added.txt')), false);
});

test('X-3: fallo de verificación revierte automáticamente al SHA-256 original y deriva previa bloquea aplicación', async t => {
  const { dataRoot, projectRoot } = makeSandbox(t);
  const service = new SelfPatchService(dataRoot);

  const p1 = service.proposePatch({
    projectRoot,
    title: 'Parche que falla verificación',
    rationale: 'Validar rollback automático',
    changes: [
      { relativePath: 'src/app.ts', action: 'update', content: 'export const version = 99;\n' },
      { relativePath: 'src/temp.txt', action: 'create', content: 'temporal\n' },
    ],
  });
  service.approvePatch({
    proposalId: p1.proposalId,
    expectedProposalSha256: p1.proposalSha256,
    approvedBy: 'usuario-local',
    explicitUserApproval: true,
  });

  const failedApply = await service.applyPatch({
    proposalId: p1.proposalId,
    expectedProposalSha256: p1.proposalSha256,
    verify: () => ({ ok: false, detail: 'Fallo en pruebas unitarias' }),
  });
  assert.equal(failedApply.applied, false);
  assert.equal(failedApply.rolledBack, true);
  assert.equal(failedApply.proposal.status, 'rolled-back');
  assert.equal(failedApply.proposal.rollback?.triggeredBy, 'automatic-verification-failure');
  assert.equal(failedApply.proposal.rollback?.restoredAllMatchingBeforeSha256, true);
  assert.equal(readFileSync(join(projectRoot, 'src', 'app.ts'), 'utf8'), 'export const version = 1;\n');
  assert.equal(existsSync(join(projectRoot, 'src', 'temp.txt')), false);

  // Deriva externa antes de aplicar bloquea sin tocar disco.
  const p2 = service.proposePatch({
    projectRoot,
    title: 'Parche con deriva externa',
    rationale: 'Verificar fail-closed ante cambios concurrentes',
    changes: [{ relativePath: 'src/app.ts', action: 'update', content: 'export const version = 3;\n' }],
  });
  service.approvePatch({
    proposalId: p2.proposalId,
    expectedProposalSha256: p2.proposalSha256,
    approvedBy: 'usuario-local',
    explicitUserApproval: true,
  });
  writeFileSync(join(projectRoot, 'src', 'app.ts'), 'export const version = 42;\n', 'utf8');

  await assert.rejects(
    service.applyPatch({
      proposalId: p2.proposalId,
      expectedProposalSha256: p2.proposalSha256,
      verify: () => ({ ok: true, detail: 'OK' }),
    }),
    (err: unknown) => err instanceof SelfPatchError && err.code === 'drift-detected',
  );
  assert.equal(readFileSync(join(projectRoot, 'src', 'app.ts'), 'utf8'), 'export const version = 42;\n');
});

test('X-3: rechaza rutas sensibles y traversal', t => {
  const { dataRoot, projectRoot } = makeSandbox(t);
  const service = new SelfPatchService(dataRoot);
  writeFileSync(join(projectRoot, '.env'), 'K=V\n', 'utf8');

  assert.throws(
    () =>
      service.proposePatch({
        projectRoot,
        title: 'Intentar leer secreto',
        rationale: 'Debe bloquearse',
        changes: [{ relativePath: '.env', action: 'update', content: 'K=X\n' }],
      }),
    (err: unknown) => err instanceof SelfPatchError && err.code === 'unsafe-path',
  );

  assert.throws(
    () =>
      service.proposePatch({
        projectRoot,
        title: 'Intentar escapar',
        rationale: 'Debe bloquearse',
        changes: [{ relativePath: '../fuera.txt', action: 'create', content: 'x' }],
      }),
    (err: unknown) => err instanceof SelfPatchError && err.code === 'unsafe-path',
  );
});
