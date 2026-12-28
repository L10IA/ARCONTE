import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { TaskContextBundleError } from '../../packages/contracts/src/task-context-bundle.ts';
import { TaskContextBundleService } from '../../packages/core/src/task-context-bundle-service.ts';

const SYNTH_SECRET = ['Ctx', 'Bundle', 'Secret', '8842'].join('_');

test('E2-4: empaqueta contexto por tarea/nivel, redacta secretos, filtra por ejecución y detecta alteración', t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-task-bundle-e24-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataRoot = join(root, 'data');
  mkdirSync(dataRoot, { recursive: true });

  const service = new TaskContextBundleService(dataRoot, { now: () => new Date('2026-12-09T12:12:00.000Z') });

  const b1 = service.buildAndRecordBundle({
    projectId: 'proj-alpha',
    taskId: 'task-101',
    executionId: 'exec-a',
    targetAgent: 'codex',
    level: 'evidence',
    items: [
      {
        kind: 'decision',
        sourceRef: 'decisions/adr-10',
        sourceContent: 'Usar cierre acotado a 30s sin relanzar will-quit.',
      },
      {
        kind: 'file-snippet',
        sourceRef: 'logs/sample.txt',
        sourceContent: `Salida de prueba api_key="${SYNTH_SECRET}" completada`,
      },
    ],
  });

  const b2 = service.buildAndRecordBundle({
    projectId: 'proj-alpha',
    taskId: 'task-101',
    executionId: 'exec-b',
    targetAgent: 'opencode',
    level: 'summary',
    items: [{ kind: 'handoff', sourceRef: 'buzon/nota', sourceContent: 'Resumen de relevo limpio' }],
  });

  assert.equal(b1.totalRedactions > 0, true);
  assert.equal(b1.items[1]?.wasRedacted, true);
  assert.equal(b1.items[1]?.dispatchedContent.includes(SYNTH_SECRET), false);
  assert.equal(readFileSync(service.statePath, 'utf8').includes(SYNTH_SECRET), false);
  assert.match(b1.bundleSha256, /^[a-f0-9]{64}$/);

  const reopened = new TaskContextBundleService(dataRoot);
  assert.equal(reopened.listBundles({ taskId: 'task-101' }).length, 2);
  assert.equal(reopened.listBundles({ executionId: 'exec-b' })[0]?.bundleId, b2.bundleId);
  assert.equal(reopened.listBundles({ targetAgent: 'codex', level: 'evidence' }).length, 1);
  assert.equal(reopened.verifyBundleIntegrity(b1.bundleId).valid, true);

  assert.throws(
    () =>
      service.buildAndRecordBundle({
        projectId: 'proj-alpha',
        taskId: 'task-big',
        executionId: 'exec-c',
        targetAgent: 'codex',
        level: 'evidence',
        items: [{ kind: 'note', sourceRef: 'huge', sourceContent: 'x'.repeat(1_200_000) }],
      }),
    (err: unknown) => err instanceof TaskContextBundleError && err.code === 'size-limit-exceeded',
  );

  // Simular alteración manual en disco y verificar detección.
  const tampered = JSON.parse(readFileSync(service.statePath, 'utf8'));
  tampered.bundles[0].items[0].dispatchedContent = 'contenido alterado';
  writeFileSync(service.statePath, JSON.stringify(tampered, null, 2), 'utf8');
  const check = reopened.verifyBundleIntegrity(b1.bundleId);
  assert.equal(check.valid, false);
  assert.match(check.reason ?? '', /alterado/i);
});
