import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readGitBaseline } from '../../packages/core/src/team-execution-git.ts';
import { execFileGit } from '../../packages/core/src/project-git.ts';

test('3.1: una consulta conserva la salida binaria y distingue el vencimiento de un error de Git', async () => {
  const options = { cwd: tmpdir(), env: {}, timeout: 5000, maxBuffer: 8192, shell: false as const };
  const output = await execFileGit(process.execPath, ['-e', 'process.stdout.write(Buffer.from([0, 255]))'], options);
  assert.deepEqual(output, Buffer.from([0, 255]));
  await assert.rejects(execFileGit(process.execPath, ['-e', 'process.stderr.write("fallo"); process.exitCode = 2'], options),
    (error: NodeJS.ErrnoException & { stderr?: Buffer }) => Number(error.code) === 2 && error.stderr?.toString() === 'fallo');
  await assert.rejects(execFileGit(process.execPath, ['-e', 'setTimeout(() => {}, 15000)'], { ...options, timeout: 150 }),
    { code: 'ETIMEDOUT' });
});

test('revisión 2026-12-08 · la línea base Git de un proyecto en subcarpeta cubre solo esa carpeta', async t => {
  const base = mkdtempSync(join(tmpdir(), 'arconte-rev-gov-git-'));
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const dataRoot = join(base, 'data');
  const repo = join(base, 'repo');
  const project = join(repo, 'packages', 'app');
  const elsewhere = join(repo, 'docs');
  for (const dir of [dataRoot, project, elsewhere]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(project, 'a.txt'), 'uno\n');
  writeFileSync(join(elsewhere, 'guia.md'), 'guía\n');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore', windowsHide: true });
  git('init');
  git('config', 'user.email', 'equipo@arconte.invalid');
  git('config', 'user.name', 'ARCONTE');
  git('config', 'core.autocrlf', 'false');
  git('add', '.');
  git('commit', '-m', 'base');

  const clean = await readGitBaseline(project, dataRoot, 60_000);
  assert.equal(clean.reason, null);
  assert.match(clean.gitCommit ?? '', /^[\da-f]{40,64}$/);
  assert.deepEqual(clean.gitStatus, []);
  assert.ok(clean.identity);

  // Cambios fuera de la carpeta del proyecto: modificado, sin rastrear y añadido al índice.
  writeFileSync(join(elsewhere, 'guia.md'), 'guía cambiada\n');
  writeFileSync(join(repo, 'suelto.txt'), 'sin rastrear\n');
  writeFileSync(join(elsewhere, 'nuevo.md'), 'nuevo\n');
  git('add', 'docs/nuevo.md');
  const outside = await readGitBaseline(project, dataRoot, 60_000);
  assert.equal(outside.reason, null, 'los cambios ajenos no deben anular la línea base');
  assert.equal(outside.gitCommit, clean.gitCommit);
  assert.deepEqual(outside.gitStatus, []);
  assert.equal(outside.identity, clean.identity, 'la identidad del proyecto no depende del resto del repositorio');

  // Cambios dentro del proyecto: se listan y cambian la identidad.
  writeFileSync(join(project, 'a.txt'), 'dos\n');
  writeFileSync(join(project, 'b.txt'), 'nuevo en el proyecto\n');
  const inside = await readGitBaseline(project, dataRoot, 60_000);
  assert.equal(inside.reason, null);
  assert.deepEqual([...(inside.gitStatus ?? [])].sort(), [' M packages/app/a.txt', '?? packages/app/b.txt']);
  assert.ok(inside.identity && inside.identity !== clean.identity);

  // Desde la raíz del repositorio se sigue viendo todo.
  const whole = await readGitBaseline(repo, dataRoot, 60_000);
  assert.equal(whole.reason, null);
  assert.equal(whole.gitStatus?.length, 5);
});
