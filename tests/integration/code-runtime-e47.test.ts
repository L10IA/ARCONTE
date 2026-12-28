import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CodeRuntimeError } from '../../packages/contracts/src/code-runtime.ts';
import { CodeRuntimeService } from '../../packages/core/src/code-runtime-service.ts';

test('E4-7: detecta runtime real de Node, edita con respaldo, ejecuta registrando efectos y secretos, y revierte', async () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'arconte-e47-'));
  try {
    const dataRoot = join(sandbox, 'data');
    const projectRoot = join(sandbox, 'project');
    mkdirSync(dataRoot, { recursive: true });
    mkdirSync(join(projectRoot, 'scripts'), { recursive: true });
    writeFileSync(join(projectRoot, 'scripts', 'build-artifact.mjs'), 'console.log("inicial");\n');

    const svc = new CodeRuntimeService(dataRoot);
    const runtimes = await svc.detectRuntimes({ runtimes: ['node'] });
    assert.equal(runtimes[0]?.runtime, 'node');
    assert.equal(runtimes[0]?.available, true);
    assert.ok(runtimes[0]?.version?.startsWith('v'));

    const syntheticSecret = ['sk', 'proj', 'supersecreto9876543210abcd'].join('-');
    const initialOpen = svc.editCodeFile({
      projectId: 'proj-e47',
      projectRoot,
      relativePath: 'scripts/build-artifact.mjs',
      content: [
        "import { writeFileSync } from 'node:fs';",
        "writeFileSync('artifact-out.txt', 'ok-' + process.argv.slice(2).join(','));",
        `console.log('LOG_KEY ' + '${['sk', 'proj'].join('-')}' + '-supersecreto9876543210abcd');`,
      ].join('\n'),
      reason: 'Generar artefacto y verificar salida redactada',
    });
    assert.ok(initialOpen.beforeSha256);
    assert.ok(initialOpen.backupName);

    const execRes = await svc.executeCodeFile({
      projectId: 'proj-e47',
      projectRoot,
      relativePath: 'scripts/build-artifact.mjs',
      args: ['uno', 'dos'],
    });
    assert.equal(execRes.status, 'completed');
    assert.equal(execRes.exitCode, 0);
    assert.ok(!execRes.stdout.includes(syntheticSecret));
    assert.ok(execRes.stdout.includes('[REDACTED:API_KEY]'));
    assert.equal(execRes.fileEffects.length, 1);
    assert.equal(execRes.fileEffects[0]?.relativePath, 'artifact-out.txt');
    assert.equal(execRes.fileEffects[0]?.change, 'created');
    assert.equal(readFileSync(join(projectRoot, 'artifact-out.txt'), 'utf8'), 'ok-uno,dos');

    // Persistencia tras reapertura
    const reopened = new CodeRuntimeService(dataRoot);
    assert.equal(reopened.listEdits('proj-e47').length, 1);
    assert.equal(reopened.listExecutions('proj-e47').length, 1);

    // Reversión restaura contenido previo y rechaza segundo intento
    const reverted = reopened.revertEdit({ editId: initialOpen.editId, projectRoot });
    assert.ok(reverted.revertedAt);
    assert.equal(readFileSync(join(projectRoot, 'scripts', 'build-artifact.mjs'), 'utf8'), 'console.log("inicial");\n');
    assert.throws(
      () => reopened.revertEdit({ editId: initialOpen.editId, projectRoot }),
      (err: unknown) => err instanceof CodeRuntimeError && err.code === 'invalid-state',
    );
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('E4-7: detiene por timeout al ejecutar codigo bloqueante y rechaza rutas/extensiones inseguras', async () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'arconte-e47-timeout-'));
  try {
    const dataRoot = join(sandbox, 'data');
    const projectRoot = join(sandbox, 'project');
    mkdirSync(dataRoot, { recursive: true });
    mkdirSync(projectRoot, { recursive: true });

    const svc = new CodeRuntimeService(dataRoot);
    svc.editCodeFile({
      projectId: 'proj-e47',
      projectRoot,
      relativePath: 'hang.mjs',
      content: 'setTimeout(() => { console.log("nunca"); }, 10000);\n',
    });

    const timed = await svc.executeCodeFile({
      projectId: 'proj-e47',
      projectRoot,
      relativePath: 'hang.mjs',
      timeoutMs: 250,
      captureEffects: false,
    });
    assert.equal(timed.status, 'timed-out');

    assert.throws(
      () =>
        svc.editCodeFile({
          projectId: 'proj-e47',
          projectRoot,
          relativePath: '.env.js',
          content: 'console.log(1);',
        }),
      (err: unknown) => err instanceof CodeRuntimeError && err.code === 'path-rejected',
    );
    assert.throws(
      () =>
        svc.editCodeFile({
          projectId: 'proj-e47',
          projectRoot,
          relativePath: '../escape.js',
          content: 'console.log(1);',
        }),
      (err: unknown) => err instanceof CodeRuntimeError && err.code === 'path-rejected',
    );
    assert.throws(
      () =>
        svc.editCodeFile({
          projectId: 'proj-e47',
          projectRoot,
          relativePath: 'hang.mjs',
          content: 'console.log(2);',
          expectedSha256: '0'.repeat(64),
        }),
      (err: unknown) => err instanceof CodeRuntimeError && err.code === 'stale-file',
    );
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});
