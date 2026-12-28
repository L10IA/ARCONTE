import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  AuthorizedSavingsError,
  type SavingsObservedRunSource,
  type SavingsParityEvaluationSource,
} from '../../packages/contracts/src/authorized-savings.ts';
import { AuthorizedSavingsService } from '../../packages/core/src/authorized-savings-service.ts';
import { QaEvaluationService } from '../../packages/core/src/qa-evaluation-service.ts';

const execFileAsync = promisify(execFile);

function withTempRoot(fn: (dataRoot: string) => Promise<void> | void) {
  const base = mkdtempSync(join(tmpdir(), 'arconte-savings-e104-'));
  const dataRoot = join(base, 'data');
  mkdirSync(dataRoot, { recursive: true });
  return Promise.resolve()
    .then(() => fn(dataRoot))
    .finally(() => rmSync(base, { recursive: true, force: true }));
}

function makeSources(
  observed: SavingsObservedRunSource[],
  evaluations: SavingsParityEvaluationSource[],
) {
  return {
    getObservedRuns: () => observed,
    getParityEvaluations: () => evaluations,
  };
}

test('E10-4: fail-closed por defecto y rechazo si técnica no está autorizada o fue revocada', async () => {
  await withTempRoot(async dataRoot => {
    const svc = new AuthorizedSavingsService(dataRoot, {
      now: () => new Date('2026-12-03T10:10:00.000Z'),
      ...makeSources(
        [
          { runId: 'r0', projectId: 'proj-1', inputTokens: 1000, outputTokens: 200, evidenceRef: 'cli-agents/project-runs-v1.json#r0' },
          { runId: 'r1', projectId: 'proj-1', inputTokens: 500, outputTokens: 150, evidenceRef: 'cli-agents/project-runs-v1.json#r1' },
        ],
        [
          { evaluationRef: 'qa:cmp:0', suiteId: 'suite-smoke', projectId: 'proj-1', runId: 'r0', outcome: 'passed' },
          { evaluationRef: 'qa:cmp:0', suiteId: 'suite-smoke', projectId: 'proj-1', runId: 'r1', outcome: 'passed' },
        ],
      ),
    });
    const techniques = await svc.listTechniques();
    assert.equal(techniques.length, 5);
    assert.equal(await svc.isAuthorized('proj-1', 'prompt-deduplication'), false);

    await assert.rejects(
      () => svc.recordComparison({
        projectId: 'proj-1',
        techniqueId: 'prompt-deduplication',
        evaluationSuiteId: 'suite-smoke',
        baseline: { runId: 'r0', inputTokens: 1000, outputTokens: 200, durationMs: 1200, functionalOutcome: 'passed', evidenceRef: 'cli-agents/project-runs-v1.json#r0' },
        optimized: { runId: 'r1', inputTokens: 500, outputTokens: 150, durationMs: 800, functionalOutcome: 'passed', evidenceRef: 'cli-agents/project-runs-v1.json#r1' },
      }),
      err => err instanceof AuthorizedSavingsError && err.code === 'not-authorized',
    );
  });
});

test('E10-4: ciclo completo con lecturas reales en disco (runs observados + QaEvaluationService) y sincronización multi-instancia', async () => {
  await withTempRoot(async dataRoot => {
    mkdirSync(join(dataRoot, 'cli-agents'), { recursive: true });
    writeFileSync(
      join(dataRoot, 'cli-agents', 'project-runs-v1.json'),
      JSON.stringify({
        version: 1,
        runs: [
          {
            id: 'base-1',
            projectId: 'proj-1',
            provider: 'claude',
            model: 'claude-fable-5-2',
            file: '',
            prompt: 'Baseline completo',
            startedAt: '2026-12-03T10:00:00.000Z',
            status: 'completed',
            output: 'ok',
            message: null,
            sessionId: null,
            tokenUsage: { inputTokens: 4000, outputTokens: 500, cachedInputTokens: 0, totalTokens: 4500, usageKey: 'k-base-1' },
          },
          {
            id: 'opt-1',
            projectId: 'proj-1',
            provider: 'claude',
            model: 'claude-fable-5-2',
            file: '',
            prompt: 'Resume verificado',
            startedAt: '2026-12-03T10:05:00.000Z',
            status: 'completed',
            output: 'ok',
            message: null,
            sessionId: null,
            tokenUsage: { inputTokens: 1200, outputTokens: 450, cachedInputTokens: 600, totalTokens: 1650, usageKey: 'k-opt-1' },
          },
        ],
      }),
      'utf8',
    );

    const qa = new QaEvaluationService(dataRoot, { now: () => new Date('2026-12-03T10:08:00.000Z') });
    await qa.compareVariants({
      baseline: {
        variantId: 'baseline',
        label: 'Base',
        taskKey: 'suite-continuity-v1',
        modelId: 'claude-fable-5-2',
        tools: ['read_file'],
        inputTokens: 4000,
        outputTokens: 500,
        totalTokens: 4500,
        durationMs: 3200,
        confirmationsCount: 0,
        functionalTestPassed: true,
        functionalPassCount: 3,
        functionalTotalCount: 3,
        evidenceRunId: 'base-1',
      },
      candidate: {
        variantId: 'resume',
        label: 'Resumen verificado',
        taskKey: 'suite-continuity-v1',
        modelId: 'claude-fable-5-2',
        tools: ['read_file'],
        inputTokens: 1200,
        outputTokens: 450,
        totalTokens: 1650,
        durationMs: 1500,
        confirmationsCount: 0,
        functionalTestPassed: true,
        functionalPassCount: 3,
        functionalTotalCount: 3,
        evidenceRunId: 'opt-1',
      },
    });

    const svc = new AuthorizedSavingsService(dataRoot, { now: () => new Date('2026-12-03T10:12:00.000Z') });
    const auth = await svc.grantAuthorization({
      projectId: 'proj-1',
      techniqueId: 'verified-resume-summary',
      grantedBy: 'usuario-local',
      maxContextTrimRatio: 0.5,
    });
    assert.equal(auth.status, 'authorized');
    assert.equal(await svc.isAuthorized('proj-1', 'verified-resume-summary'), true);

    const cmp = await svc.recordComparison({
      projectId: 'proj-1',
      techniqueId: 'verified-resume-summary',
      evaluationSuiteId: 'suite-continuity-v1',
      baseline: { runId: 'base-1', inputTokens: 4000, outputTokens: 500, durationMs: 3200, functionalOutcome: 'passed', evidenceRef: 'cli-agents/project-runs-v1.json#base-1' },
      optimized: { runId: 'opt-1', inputTokens: 1200, outputTokens: 450, cachedTokens: 600, durationMs: 1500, functionalOutcome: 'passed', evidenceRef: 'cli-agents/project-runs-v1.json#opt-1' },
      notes: 'Reanudación con resumen verificado contra Git',
    });
    assert.equal(cmp.totalTokensBaseline, 4500);
    assert.equal(cmp.totalTokensOptimized, 1650);
    assert.equal(cmp.tokensSaved, 2850);
    assert.equal(cmp.durationDeltaMs, -1700);
    assert.equal(cmp.functionalParityPreserved, true);
    assert.equal(cmp.authorizationId, auth.authorizationId);
    assert.equal(cmp.evaluationSuiteId, 'suite-continuity-v1');

    const reloaded = new AuthorizedSavingsService(dataRoot);
    assert.equal(await reloaded.isAuthorized('proj-1', 'verified-resume-summary'), true);
    assert.equal((await reloaded.getSnapshot('proj-1')).comparisons.length, 1);

    // Revocar desde segunda instancia detiene nuevas comparaciones también en la primera instancia
    const revoked = await reloaded.revokeAuthorization({
      projectId: 'proj-1',
      techniqueId: 'verified-resume-summary',
      reason: 'Pausa manual',
    });
    assert.equal(revoked.status, 'revoked');
    assert.equal(await svc.isAuthorized('proj-1', 'verified-resume-summary'), false);
    assert.equal(await reloaded.isAuthorized('proj-1', 'verified-resume-summary'), false);

    await assert.rejects(
      () => svc.recordComparison({
        projectId: 'proj-1',
        techniqueId: 'verified-resume-summary',
        evaluationSuiteId: 'suite-continuity-v1',
        baseline: { runId: 'base-1', inputTokens: 4000, outputTokens: 500, durationMs: 3200, functionalOutcome: 'passed', evidenceRef: 'cli-agents/project-runs-v1.json#base-1' },
        optimized: { runId: 'opt-1', inputTokens: 1200, outputTokens: 450, durationMs: 1500, functionalOutcome: 'passed', evidenceRef: 'cli-agents/project-runs-v1.json#opt-1' },
      }),
      err => err instanceof AuthorizedSavingsError && err.code === 'not-authorized',
    );
  });
});

test('E10-4: Windows tolera un bloqueo transitorio de apertura y falla cerrado si persiste', {
  skip: process.platform !== 'win32',
}, async () => {
  await withTempRoot(async dataRoot => {
    const svc = new AuthorizedSavingsService(dataRoot);
    const original = fs.openSync;
    let denials = 1, attempts = 0;
    try {
      fs.openSync = (path, flags, mode) => {
        if (path === svc.statePath + '.lock' && flags === 'wx' && ++attempts <= denials) {
          throw Object.assign(new Error('Archivo en retirada'), { code: 'EPERM' });
        }
        return original(path, flags, mode);
      };
      syncBuiltinESMExports();
      await svc.grantAuthorization({projectId:'proyecto', techniqueId:'prompt-deduplication'});
      assert.equal(attempts, 2);
      const before = readFileSync(svc.statePath);
      denials = Infinity;
      attempts = 0;
      await assert.rejects(svc.grantAuthorization({projectId:'otro',techniqueId:'prompt-deduplication'}),
        e => e instanceof AuthorizedSavingsError && e.code === 'unsafe-state');
      assert.equal(attempts, 5);
      assert.deepEqual(readFileSync(svc.statePath), before);
    } finally {
      fs.openSync = original;
      syncBuiltinESMExports();
    }
  });
});

test('E10-4: contención real entre procesos SO y atomicidad intacta en disco ante fallo de escritura', async () => {
  await withTempRoot(async dataRoot => {
    const svc = new AuthorizedSavingsService(dataRoot, { lockTimeoutMs: 150 });

    // Tres procesos Node independientes compitiendo en paralelo sobre el mismo dataRoot (sin actualizaciones perdidas)
    const workerScript = [
      "import { AuthorizedSavingsService } from './packages/core/src/authorized-savings-service.ts';",
      'const svc = new AuthorizedSavingsService(process.argv[1]);',
      'await svc.grantAuthorization({ projectId: process.argv[2], techniqueId: process.argv[3] });',
    ].join(' ');
    const concurrentJobs: Array<[string, string]> = [
      ['proj-race-1', 'prompt-deduplication'],
      ['proj-race-2', 'verified-resume-summary'],
      ['proj-race-3', 'context-window-trim'],
    ];
    await Promise.all(
      concurrentJobs.map(([pid, tid]) =>
        execFileAsync(process.execPath, ['--input-type=module', '-e', workerScript, dataRoot, pid, tid], { cwd: process.cwd() }),
      ),
    );
    const afterRace = await svc.getSnapshot();
    for (const [pid, tid] of concurrentJobs) {
      assert.equal(
        afterRace.authorizations.some(a => a.projectId === pid && a.techniqueId === tid && a.status === 'authorized'),
        true,
      );
    }

    // Proceso Node independiente revoca respetando el lock entre procesos
    const revokeScript = [
      "import { AuthorizedSavingsService } from './packages/core/src/authorized-savings-service.ts';",
      'const svc = new AuthorizedSavingsService(process.argv[1]);',
      "await svc.revokeAuthorization({ projectId: 'proj-race-1', techniqueId: 'prompt-deduplication', reason: 'otro proceso' });",
    ].join(' ');
    await execFileAsync(process.execPath, ['--input-type=module', '-e', revokeScript, dataRoot], { cwd: process.cwd() });
    assert.equal(await svc.isAuthorized('proj-race-1', 'prompt-deduplication'), false);

    // Lock activo sostenido por proceso/instancia bloquea con unsafe-state al agotar lockTimeoutMs
    const lockPath = `${svc.statePath}.lock`;
    writeFileSync(lockPath, '99999:locked', 'utf8');
    try {
      await assert.rejects(
        () => svc.grantAuthorization({ projectId: 'proj-race-1', techniqueId: 'prompt-deduplication' }),
        err => err instanceof AuthorizedSavingsError && err.code === 'unsafe-state',
      );
    } finally {
      rmSync(lockPath, { force: true });
    }

    // Fallo al reemplazar archivo en escritura deja intacto byte-a-byte el archivo original en disco y sin .tmp residuales
    const obsForFail: SavingsObservedRunSource[] = [
      { runId: 'f-b1', projectId: 'proj-fail', inputTokens: 1000, outputTokens: 200, evidenceRef: 'ev:f-b1' },
      { runId: 'f-o1', projectId: 'proj-fail', inputTokens: 500, outputTokens: 100, evidenceRef: 'ev:f-o1' },
    ];
    const evalsForFail: SavingsParityEvaluationSource[] = [
      { evaluationRef: 'qa:f1', suiteId: 'suite-fail', projectId: 'proj-fail', runId: 'f-b1', outcome: 'passed' },
      { evaluationRef: 'qa:f1', suiteId: 'suite-fail', projectId: 'proj-fail', runId: 'f-o1', outcome: 'passed' },
    ];
    await svc.grantAuthorization({ projectId: 'proj-fail', techniqueId: 'prompt-deduplication' });
    const beforeRaw = readFileSync(svc.statePath, 'utf8');

    const svcFail = new AuthorizedSavingsService(dataRoot, {
      getObservedRuns: () => obsForFail,
      getParityEvaluations: () => evalsForFail,
      replaceFile: () => {
        throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      },
    });
    await assert.rejects(
      () => svcFail.recordComparison({
        projectId: 'proj-fail',
        techniqueId: 'prompt-deduplication',
        evaluationSuiteId: 'suite-fail',
        baseline: { runId: 'f-b1', inputTokens: 1000, outputTokens: 200, durationMs: 500, functionalOutcome: 'passed', evidenceRef: 'ev:f-b1' },
        optimized: { runId: 'f-o1', inputTokens: 500, outputTokens: 100, durationMs: 300, functionalOutcome: 'passed', evidenceRef: 'ev:f-o1' },
      }),
      err => (err as NodeJS.ErrnoException)?.code === 'ENOSPC',
    );
    assert.equal(readFileSync(svcFail.statePath, 'utf8'), beforeRaw);
    assert.equal(readdirSync(dataRoot).some(name => name.endsWith('.tmp')), false);
    assert.equal((await svcFail.getSnapshot('proj-fail')).comparisons.length, 0);
  });
});

test('E10-4: procedencia real, paridad comparable verificada, degradación y corrupción por espacios en disco', async () => {
  await withTempRoot(async dataRoot => {
    const contractsSrc = readFileSync(join(process.cwd(), 'packages/contracts/src/authorized-savings.ts'), 'utf8');
    const coreSrc = readFileSync(join(process.cwd(), 'packages/core/src/authorized-savings-service.ts'), 'utf8');
    for (const tok of [['child', 'process'].join('_'), ['forge', 'extensions'].join('-'), 'http:', 'https:', ['fet', 'ch('].join('')]) {
      assert.equal(contractsSrc.includes(tok), false);
      assert.equal(coreSrc.includes(tok), false);
    }

    const svc = new AuthorizedSavingsService(
      dataRoot,
      makeSources(
        [
          { runId: 'b1', projectId: 'proj-q', inputTokens: 2000, outputTokens: 500, evidenceRef: 'ev:b1' },
          { runId: 'o1', projectId: 'proj-q', inputTokens: 900, outputTokens: 400, evidenceRef: 'ev:o1' },
          { runId: 'b2', projectId: 'proj-q', inputTokens: 2000, outputTokens: 500, evidenceRef: 'ev:b2' },
          { runId: 'o2', projectId: 'proj-q', inputTokens: 400, outputTokens: 100, evidenceRef: 'ev:o2' },
          { runId: 'o-contam', projectId: 'proj-q', inputTokens: 400, outputTokens: 100, evidenceRef: 'ev:o-contam' },
          { runId: 'o-conflict', projectId: 'proj-q', inputTokens: 400, outputTokens: 100, evidenceRef: 'ev:o-conflict' },
        ],
        [
          { evaluationRef: 'qa:c1', suiteId: 'suite-citations-v1', projectId: 'proj-q', runId: 'b1', outcome: 'passed' },
          { evaluationRef: 'qa:c1', suiteId: 'suite-citations-v1', projectId: 'proj-q', runId: 'o1', outcome: 'passed' },
          { evaluationRef: 'qa:c2', suiteId: 'suite-citations-v1', projectId: 'proj-q', runId: 'b2', outcome: 'passed' },
          { evaluationRef: 'qa:c2', suiteId: 'suite-citations-v1', projectId: 'proj-q', runId: 'o2', outcome: 'degraded' },
          { evaluationRef: 'qa:contam', suiteId: 'suite-citations-v1', projectId: 'proj-q', runId: 'o-contam', outcome: 'passed', contaminated: true },
          { evaluationRef: 'qa:conflict-1', suiteId: 'suite-citations-v1', projectId: 'proj-q', runId: 'o-conflict', outcome: 'passed' },
          { evaluationRef: 'qa:conflict-2', suiteId: 'suite-citations-v1', projectId: 'proj-q', runId: 'o-conflict', outcome: 'failed' },
        ],
      ),
    );
    await svc.grantAuthorization({ projectId: 'proj-q', techniqueId: 'context-window-trim', maxContextTrimRatio: 0.4 });
    await svc.recordComparison({
      projectId: 'proj-q',
      techniqueId: 'context-window-trim',
      evaluationSuiteId: 'suite-citations-v1',
      baseline: { runId: 'b1', inputTokens: 2000, outputTokens: 500, durationMs: 2000, functionalOutcome: 'passed', evidenceRef: 'ev:b1' },
      optimized: { runId: 'o1', inputTokens: 900, outputTokens: 400, durationMs: 1100, functionalOutcome: 'passed', evidenceRef: 'ev:o1' },
    });
    await svc.recordComparison({
      projectId: 'proj-q',
      techniqueId: 'context-window-trim',
      evaluationSuiteId: 'suite-citations-v1',
      baseline: { runId: 'b2', inputTokens: 2000, outputTokens: 500, durationMs: 2000, functionalOutcome: 'passed', evidenceRef: 'ev:b2' },
      optimized: { runId: 'o2', inputTokens: 400, outputTokens: 100, durationMs: 700, functionalOutcome: 'degraded', evidenceRef: 'ev:o2' },
      notes: 'Perdió cita de verificación',
    });

    const summary = await svc.getProjectSummary('proj-q');
    assert.equal(summary.totalComparisons, 2);
    assert.equal(summary.verifiedParityCount, 1);
    assert.equal(summary.degradedOrFailedCount, 1);
    assert.equal(summary.tokensSavedTotal, 3200);
    assert.equal(summary.tokensSavedWithParity, 1200);

    // Rechazos de procedencia y paridad
    const rejections = [
      // Tokens distintos a la medición observada real
      () => svc.recordComparison({
        projectId: 'proj-q',
        techniqueId: 'context-window-trim',
        evaluationSuiteId: 'suite-citations-v1',
        baseline: { runId: 'b1', inputTokens: 9999, outputTokens: 500, durationMs: 2000, functionalOutcome: 'passed', evidenceRef: 'ev:b1' },
        optimized: { runId: 'o1', inputTokens: 900, outputTokens: 400, durationMs: 1100, functionalOutcome: 'passed', evidenceRef: 'ev:o1' },
      }),
      // Ejecución inexistente en el proyecto
      () => svc.recordComparison({
        projectId: 'proj-q',
        techniqueId: 'context-window-trim',
        evaluationSuiteId: 'suite-citations-v1',
        baseline: { runId: 'desconocida', inputTokens: 2000, outputTokens: 500, durationMs: 2000, functionalOutcome: 'passed', evidenceRef: 'ev:b1' },
        optimized: { runId: 'o1', inputTokens: 900, outputTokens: 400, durationMs: 1100, functionalOutcome: 'passed', evidenceRef: 'ev:o1' },
      }),
      // Suite sin evaluación comparable verificada
      () => svc.recordComparison({
        projectId: 'proj-q',
        techniqueId: 'context-window-trim',
        evaluationSuiteId: 'otra-suite',
        baseline: { runId: 'b1', inputTokens: 2000, outputTokens: 500, durationMs: 2000, functionalOutcome: 'passed', evidenceRef: 'ev:b1' },
        optimized: { runId: 'o1', inputTokens: 900, outputTokens: 400, durationMs: 1100, functionalOutcome: 'passed', evidenceRef: 'ev:o1' },
      }),
      // Evaluación contaminada
      () => svc.recordComparison({
        projectId: 'proj-q',
        techniqueId: 'context-window-trim',
        evaluationSuiteId: 'suite-citations-v1',
        baseline: { runId: 'b1', inputTokens: 2000, outputTokens: 500, durationMs: 2000, functionalOutcome: 'passed', evidenceRef: 'ev:b1' },
        optimized: { runId: 'o-contam', inputTokens: 400, outputTokens: 100, durationMs: 700, functionalOutcome: 'passed', evidenceRef: 'ev:o-contam' },
      }),
      // Contradicción con resultado de QA ('degraded' declarado como 'passed')
      () => svc.recordComparison({
        projectId: 'proj-q',
        techniqueId: 'context-window-trim',
        evaluationSuiteId: 'suite-citations-v1',
        baseline: { runId: 'b2', inputTokens: 2000, outputTokens: 500, durationMs: 2000, functionalOutcome: 'passed', evidenceRef: 'ev:b2' },
        optimized: { runId: 'o2', inputTokens: 400, outputTokens: 100, durationMs: 700, functionalOutcome: 'passed', evidenceRef: 'ev:o2' },
      }),
      // Dos evaluaciones no contaminadas contradictorias (primera 'passed', segunda 'failed')
      () => svc.recordComparison({
        projectId: 'proj-q',
        techniqueId: 'context-window-trim',
        evaluationSuiteId: 'suite-citations-v1',
        baseline: { runId: 'b1', inputTokens: 2000, outputTokens: 500, durationMs: 2000, functionalOutcome: 'passed', evidenceRef: 'ev:b1' },
        optimized: { runId: 'o-conflict', inputTokens: 400, outputTokens: 100, durationMs: 700, functionalOutcome: 'passed', evidenceRef: 'ev:o-conflict' },
      }),
    ];
    for (const attempt of rejections) {
      await assert.rejects(attempt, err => err instanceof AuthorizedSavingsError && err.code === 'invalid-input');
    }

    // Corrupción en disco (pct, authorizationId inexistente, espacios en runId/evidenceRef, JSON inválido)
    const statePath = join(dataRoot, 'authorized-savings-v1.json');
    const baselineJson = readFileSync(statePath, 'utf8');

    for (const mutate of [
      (doc: any) => { doc.comparisons[0].tokenSavingsPct = 99.9; },
      (doc: any) => { doc.comparisons[0].authorizationId = 'sauth-inexistente'; },
      (doc: any) => { doc.comparisons[0].baseline.runId = ' b1 '; },
      (doc: any) => { doc.comparisons[0].baseline.evidenceRef = ' ev:b1 '; },
    ]) {
      const parsed = JSON.parse(baselineJson);
      mutate(parsed);
      writeFileSync(statePath, JSON.stringify(parsed), 'utf8');
      assert.throws(
        () => new AuthorizedSavingsService(dataRoot),
        err => err instanceof AuthorizedSavingsError && err.code === 'incompatible-store',
      );
    }

    writeFileSync(statePath, '{not json', 'utf8');
    assert.throws(
      () => new AuthorizedSavingsService(dataRoot),
      err => err instanceof AuthorizedSavingsError && err.code === 'incompatible-store',
    );
  });
});
