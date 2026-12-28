import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { WorkQueueService } from '../../packages/core/src/work-queue-service.ts';

function workspace(t: TestContext) {
  const base = mkdtempSync(join(tmpdir(), 'arconte-rev-gov-queue-'));
  const unlock: string[] = [];
  t.after(() => {
    for (const path of unlock) { try { chmodSync(path, 0o666); } catch { /* ya no existe */ } }
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const dataRoot = join(base, 'data');
  mkdirSync(dataRoot, { recursive: true });
  return { base, dataRoot, unlock };
}

test('revisión 2026-12-08 · una restauración interrumpida deja listado el punto previo y revierte lo ya escrito',
  { skip: process.platform !== 'win32' && 'el bloqueo por atributo de solo lectura es específico de Windows' }, async t => {
    const w = workspace(t);
    const projectRoot = join(w.base, 'proyecto');
    mkdirSync(projectRoot);
    const queue = new WorkQueueService(w.dataRoot, { getProjects: () => [{ id: 'p', name: 'P', root: projectRoot }] });
    const files = ['a.txt', 'b.txt', 'c.txt'].map(name => join(projectRoot, name));
    for (const file of files) writeFileSync(file, 'original\n', 'utf8');
    await queue.enqueueTask({ id: 't1', projectId: 'p', title: 'Tarea', priority: 'normal', worktreeKey: 'wk', assignedAgent: 'codex' });
    const { restorePoint } = await queue.createTaskRestorePoint({ queueItemId: 't1', relativePaths: ['a.txt', 'b.txt', 'c.txt'] });

    for (const file of files) writeFileSync(file, 'editado\n', 'utf8');
    // El segundo archivo no se puede reemplazar: la restauración falla a la mitad.
    chmodSync(files[1]!, 0o444);
    w.unlock.push(files[1]!);

    await assert.rejects(
      () => queue.restoreTaskPoint({ restorePointId: restorePoint.restorePointId }),
      (error: unknown) => {
        const message = String((error as Error).message);
        assert.match(message, /\[work-queue:restore-incomplete\]/);
        assert.match(message, /"b\.txt"/);
        assert.match(message, /se devolvieron a su estado anterior/);
        assert.match(message, /pre-restore-/);
        return true;
      },
    );
    // Ningún archivo queda a medias: el ya restaurado volvió a su contenido previo.
    for (const file of files) assert.equal(readFileSync(file, 'utf8'), 'editado\n', file);

    // El punto previo quedó registrado y sus copias existen.
    const snapshot = await queue.getSnapshot('p');
    const pre = snapshot.restorePoints.find(point => point.restorePointId.startsWith('pre-restore-'));
    assert.ok(pre, 'el punto de pre-restauración debe estar listado');
    assert.equal(pre.files.length, 3);
    assert.equal(existsSync(join(w.dataRoot, 'work-queue', 'restore-points', pre.restorePointId, 'manifest.json')), true);

    // Liberado el archivo, la restauración se completa con normalidad.
    chmodSync(files[1]!, 0o666);
    const restored = await queue.restoreTaskPoint({ restorePointId: restorePoint.restorePointId });
    assert.equal(restored.result.restoredFiles, 3);
    for (const file of files) assert.equal(readFileSync(file, 'utf8'), 'original\n', file);
    assert.ok(restored.snapshot.restorePoints.some(point => point.restorePointId === restored.result.preRestorePointId));
  });

test('revisión 2026-12-08 · un elemento running sin lease cuya carpeta ya no existe no bloquea otros proyectos', async t => {
  const w = workspace(t);
  const gone = join(w.base, 'movido');
  const other = join(w.base, 'otro');
  mkdirSync(gone);
  mkdirSync(other);
  const projects = [{ id: 'p-gone', name: 'Movido', root: gone }, { id: 'p-other', name: 'Otro', root: other }];
  const queue = new WorkQueueService(w.dataRoot, { getProjects: () => projects });
  await queue.enqueueTask({ id: 't-legacy', projectId: 'p-gone', title: 'Heredada', priority: 'normal', worktreeKey: 'wk-gone', assignedAgent: 'codex' });
  await queue.updateTaskStatus({ queueItemId: 't-legacy', status: 'running' });

  // Mientras la carpeta existe, sigue protegiendo su carpeta real frente a otro escritor.
  assert.throws(() => queue.acquireLease({ workspaceId: 'ws-alias', agentId: 'codex', runId: 'r0', projectRoot: gone, ttlMs: 1000 }),
    /already in use/);

  rmSync(gone, { recursive: true, force: true });

  const lease = queue.acquireLease({ workspaceId: 'ws-other', agentId: 'codex', runId: 'r1', projectRoot: other, ttlMs: 60_000 });
  assert.ok(lease.fencingToken > 0);
  // El mismo worktreeKey del elemento heredado sigue reservado.
  assert.throws(() => queue.acquireLease({ workspaceId: 'wk-gone', agentId: 'codex', runId: 'r2', projectRoot: other, ttlMs: 1000 }),
    /already in use/);
  queue.releaseLease(lease);

  // Un proyecto que ya no tiene raíz registrada no se puede comparar: sigue fallando cerrado.
  projects.shift();
  assert.throws(() => queue.acquireLease({ workspaceId: 'ws-other', agentId: 'codex', runId: 'r3', projectRoot: other, ttlMs: 1000 }),
    /already in use/);
});
