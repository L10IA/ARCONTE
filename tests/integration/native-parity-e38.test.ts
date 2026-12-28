import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { NativeParityError } from '../../packages/contracts/src/native-parity.ts';
import { NativeParityService } from '../../packages/core/src/native-parity-service.ts';

test('E3-8: compara ARCONTE vs cliente nativo en clones aislados y detecta paridad equivalente y divergente', async () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'arconte-e38-'));
  try {
    const dataRoot = join(sandbox, 'data');
    const baseWorkspace = join(sandbox, 'base-ws');
    mkdirSync(dataRoot, { recursive: true });
    mkdirSync(baseWorkspace, { recursive: true });
    writeFileSync(join(baseWorkspace, 'input.txt'), 'entrada\n');

    const svc = new NativeParityService(dataRoot);
    const eq = await svc.runParityComparison({
      projectId: 'proj-e38',
      accountId: 'acct-demo',
      modelId: 'gpt-6.2',
      taskPrompt: 'Generar out.txt con contenido esperado',
      baseWorkspaceRoot: baseWorkspace,
      executionMode: 'synthetic-double',
      checks: [
        {
          checkId: 'out-exists',
          verify: ws => {
            const content = readFileSync(join(ws, 'out.txt'), 'utf8');
            return { passed: content === 'listo\n', detail: `bytes=${content.length}` };
          },
        },
      ],
      arconteRunner: async ws => {
        writeFileSync(join(ws, 'out.txt'), 'listo\n');
        return { exitCode: 0, durationMs: 42, inputTokens: 120, outputTokens: 30, summary: 'ok arconte' };
      },
      nativeRunner: async ws => {
        writeFileSync(join(ws, 'out.txt'), 'listo\n');
        return { exitCode: 0, durationMs: 39, inputTokens: 100, outputTokens: 25, summary: 'ok nativo' };
      },
    });

    assert.equal(eq.verdict, 'equivalent');
    assert.equal(eq.fileOverlapRatio, 1);
    assert.deepEqual(eq.onlyInArconte, []);
    assert.deepEqual(eq.onlyInNative, []);
    assert.equal(eq.tokenComparison.arconteTotalTokens, 150);
    assert.equal(eq.tokenComparison.nativeTotalTokens, 125);
    assert.equal(eq.tokenComparison.deltaTokens, 25);

    // Base original intacto
    assert.equal(readFileSync(join(baseWorkspace, 'input.txt'), 'utf8'), 'entrada\n');

    // Caso con tokens no medidos (null preservado) y native-better
    const div = await svc.runParityComparison({
      projectId: 'proj-e38',
      accountId: 'acct-demo',
      modelId: 'claude-opus-5-5',
      taskPrompt: 'Actualizar archivo objetivo',
      baseWorkspaceRoot: baseWorkspace,
      executionMode: 'synthetic-double',
      checks: [
        {
          checkId: 'target-check',
          verify: ws => {
            try {
              return { passed: readFileSync(join(ws, 'target.txt'), 'utf8') === 'ok', detail: 'ok' };
            } catch {
              return { passed: false, detail: 'falta target.txt' };
            }
          },
        },
      ],
      arconteRunner: async ws => {
        writeFileSync(join(ws, 'other.txt'), 'mal');
        return { exitCode: 1, durationMs: 20, inputTokens: null, outputTokens: null, summary: 'fallo' };
      },
      nativeRunner: async ws => {
        writeFileSync(join(ws, 'target.txt'), 'ok');
        return { exitCode: 0, durationMs: 25, inputTokens: 80, outputTokens: 20, summary: 'completo' };
      },
    });
    assert.equal(div.verdict, 'native-better');
    assert.equal(div.tokenComparison.arconteTotalTokens, null);
    assert.equal(div.tokenComparison.deltaTokens, null);

    const reopened = new NativeParityService(dataRoot);
    assert.equal(reopened.listComparisons('proj-e38').length, 2);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('E3-8: rechaza entradas invalidas y rutas inexistentes de workspace base', async () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'arconte-e38-err-'));
  try {
    const dataRoot = join(sandbox, 'data');
    mkdirSync(dataRoot, { recursive: true });
    const svc = new NativeParityService(dataRoot);

    await assert.rejects(
      () =>
        svc.runParityComparison({
          projectId: 'proj-e38',
          accountId: 'acct-demo',
          modelId: 'gpt-6.2',
          taskPrompt: 'hola',
          baseWorkspaceRoot: join(sandbox, 'missing-dir'),
          executionMode: 'synthetic-double',
          checks: [{ checkId: 'c1', verify: () => ({ passed: true, detail: 'ok' }) }],
          arconteRunner: async () => ({ exitCode: 0, durationMs: 1, inputTokens: null, outputTokens: null, summary: 'ok' }),
          nativeRunner: async () => ({ exitCode: 0, durationMs: 1, inputTokens: null, outputTokens: null, summary: 'ok' }),
        }),
      (err: unknown) => err instanceof NativeParityError && err.code === 'path-rejected',
    );
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});
