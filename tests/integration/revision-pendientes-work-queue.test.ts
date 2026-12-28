import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { WorkQueueService } from '../../packages/core/src/work-queue-service.ts';

function workspace(t: TestContext) {
  const base = mkdtempSync(join(tmpdir(), 'arconte-pend-queue-'));
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const dataRoot = join(base, 'data');
  const projectRoot = join(base, 'proyecto');
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(join(projectRoot, '.git'), { recursive: true });
  mkdirSync(join(projectRoot, '.claude'), { recursive: true });
  mkdirSync(join(projectRoot, 'src'), { recursive: true });
  // Contenido ficticio: solo importa que la ruta es sensible.
  writeFileSync(join(projectRoot, '.env'), 'VARIABLE=valor-ficticio\n');
  writeFileSync(join(projectRoot, '.git', 'config'), '[core]\n');
  writeFileSync(join(projectRoot, '.claude', 'settings.json'), '{}\n');
  writeFileSync(join(projectRoot, 'deploy.pem'), 'ficticio\n');
  writeFileSync(join(projectRoot, 'src', 'a.ts'), 'export const a = 1;\n');
  const queue = new WorkQueueService(dataRoot, { getProjects: () => [{ id: 'p', name: 'P', root: projectRoot }] });
  return { dataRoot, projectRoot, queue };
}

test('B2: un punto de restauración no copia rutas sensibles del proyecto', async t => {
  const w = workspace(t);
  await w.queue.enqueueTask({ id: 't1', projectId: 'p', title: 'Tarea', priority: 'normal', worktreeKey: 'wk', assignedAgent: 'codex' });
  for (const sensitive of ['.env', '.git/config', '.GIT/config', '.claude/settings.json', 'deploy.pem', 'src/../.env']) {
    await assert.rejects(
      () => w.queue.createTaskRestorePoint({ queueItemId: 't1', relativePaths: ['src/a.ts', sensitive] }),
      /work-queue:(?:unsafe-path|sensitive-path)/,
      sensitive,
    );
  }
  const points = join(w.dataRoot, 'work-queue', 'restore-points');
  const copied = existsSync(points) ? readdirSync(points) : [];
  assert.deepEqual(copied, [], 'no queda ningún punto a medias con copias de archivos sensibles');

  const ok = await w.queue.createTaskRestorePoint({ queueItemId: 't1', relativePaths: ['src/a.ts'] });
  assert.equal(ok.restorePoint.files.length, 1);
});

test('B2: un nombre corto 8.3 no elude la lista de rutas sensibles', { skip: process.platform !== 'win32' && 'los nombres 8.3 son de Windows' }, async t => {
  const w = workspace(t);
  await w.queue.enqueueTask({ id: 't1', projectId: 'p', title: 'Tarea', priority: 'normal', worktreeKey: 'wk', assignedAgent: 'codex' });
  // Si el volumen no genera nombres cortos, la ruta no existe y también se rechaza.
  const hasShortName = existsSync(join(w.projectRoot, 'GIT~1'));
  await assert.rejects(
    () => w.queue.createTaskRestorePoint({ queueItemId: 't1', relativePaths: ['GIT~1/config'] }),
    hasShortName ? /work-queue:(?:unsafe-path|sensitive-path)|alias/ : /work-queue:missing-file/,
  );
});
