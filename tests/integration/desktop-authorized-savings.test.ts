import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuthorizedSavingsError } from '../../packages/contracts/src/authorized-savings.ts';
import { AuthorizedSavingsService } from '../../packages/core/src/authorized-savings-service.ts';
import { QaEvaluationService } from '../../packages/core/src/qa-evaluation-service.ts';
import { createAuthorizedSavingsHandler } from '../../apps/desktop/src/main/governance/authorized-savings-handler.ts';
import { registerAuthorizedSavings } from '../../apps/desktop/src/main/governance/authorized-savings.ts';
import { desktopChannels } from '../../apps/desktop/src/desktop-api.ts';

async function withEnv(fn: (ctx: { dataRoot: string; service: AuthorizedSavingsService }) => Promise<void>) {
  const base = mkdtempSync(join(tmpdir(), 'savings-ipc-'));
  try {
    const dataRoot = join(base, 'data');
    mkdirSync(dataRoot, { recursive: true });
    const service = new AuthorizedSavingsService(dataRoot);
    await fn({ dataRoot, service });
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

test('ciclo completo por IPC registrado con runs reales en disco y QaEvaluationService', async () => withEnv(async ({ dataRoot, service }) => {
  mkdirSync(join(dataRoot, 'cli-agents'), { recursive: true });
  writeFileSync(
    join(dataRoot, 'cli-agents', 'project-runs-v1.json'),
    JSON.stringify({
      version: 1,
      runs: [
        {
          id: 'run-base-ipc',
          projectId: 'p1',
          provider: 'claude',
          model: 'claude-fable-5-2',
          file: '',
          prompt: 'Base IPC',
          startedAt: '2026-12-03T11:00:00.000Z',
          status: 'completed',
          output: 'ok',
          message: null,
          sessionId: null,
          tokenUsage: { inputTokens: 3000, outputTokens: 500, cachedInputTokens: 0, totalTokens: 3500, usageKey: 'k-b' },
        },
        {
          id: 'run-opt-ipc',
          projectId: 'p1',
          provider: 'claude',
          model: 'claude-fable-5-2',
          file: '',
          prompt: 'Opt IPC',
          startedAt: '2026-12-03T11:02:00.000Z',
          status: 'completed',
          output: 'ok',
          message: null,
          sessionId: null,
          tokenUsage: { inputTokens: 1000, outputTokens: 300, cachedInputTokens: 200, totalTokens: 1300, usageKey: 'k-o' },
        },
      ],
    }),
    'utf8',
  );
  const qa = new QaEvaluationService(dataRoot, { now: () => new Date('2026-12-03T11:04:00.000Z') });
  await qa.compareVariants({
    baseline: {
      variantId: 'base', label: 'Base', taskKey: 'suite-ipc-1', modelId: 'claude-fable-5-2', tools: ['read_file'],
      inputTokens: 3000, outputTokens: 500, totalTokens: 3500, durationMs: 2000, confirmationsCount: 0,
      functionalTestPassed: true, functionalPassCount: 2, functionalTotalCount: 2, evidenceRunId: 'run-base-ipc',
    },
    candidate: {
      variantId: 'opt', label: 'Opt', taskKey: 'suite-ipc-1', modelId: 'claude-fable-5-2', tools: ['read_file'],
      inputTokens: 1000, outputTokens: 300, totalTokens: 1300, durationMs: 900, confirmationsCount: 0,
      functionalTestPassed: true, functionalPassCount: 2, functionalTotalCount: 2, evidenceRunId: 'run-opt-ipc',
    },
  });

  let listener: (...args: any[]) => Promise<any> = async () => { throw new Error('sin registrar'); };
  let channel = '';
  registerAuthorizedSavings(() => {}, service, () => ['p1'], { handle: ((name: string, fn: typeof listener) => { channel = name; listener = fn; }) as any });
  assert.equal(channel, desktopChannels.authorizedSavings);
  const call = (method: string, payload?: unknown) => listener({}, method, payload);

  const techniques = await call('listTechniques');
  assert.equal(techniques.length, 5);
  assert.equal(await call('isAuthorized', { projectId: 'p1', techniqueId: 'verified-resume-summary' }), false);

  const auth = await call('grantAuthorization', { projectId: 'p1', techniqueId: 'verified-resume-summary', grantedBy: 'usuario-local', maxContextTrimRatio: 0.5 });
  assert.equal(auth.status, 'authorized');
  assert.equal(await call('isAuthorized', { projectId: 'p1', techniqueId: 'verified-resume-summary' }), true);

  const cmp = await call('recordComparison', {
    projectId: 'p1',
    techniqueId: 'verified-resume-summary',
    evaluationSuiteId: 'suite-ipc-1',
    baseline: { runId: 'run-base-ipc', inputTokens: 3000, outputTokens: 500, durationMs: 2000, functionalOutcome: 'passed', evidenceRef: 'cli-agents/project-runs-v1.json#run-base-ipc' },
    optimized: { runId: 'run-opt-ipc', inputTokens: 1000, outputTokens: 300, cachedTokens: 200, durationMs: 900, functionalOutcome: 'passed', evidenceRef: 'cli-agents/project-runs-v1.json#run-opt-ipc' },
  });
  assert.equal(cmp.tokensSaved, 2200);
  assert.equal(cmp.functionalParityPreserved, true);

  const summary = await call('getProjectSummary', 'p1');
  assert.equal(summary.tokensSavedWithParity, 2200);
  const snap = await call('getSnapshot');
  assert.equal(snap.statePath, 'authorized-savings-v1.json');
  assert.equal(snap.comparisons.length, 1);

  const revoked = await call('revokeAuthorization', { projectId: 'p1', techniqueId: 'verified-resume-summary', reason: 'Cierre' });
  assert.equal(revoked.status, 'revoked');
}));

test('assertSender impide acceder al servicio y a getKnownProjectIds', async () => withEnv(async ({ service }) => {
  let listener: (...args: any[]) => Promise<any> = async () => {};
  let touched = false;
  const guarded = new Proxy(service, { get(target, prop, receiver) { touched = true; return Reflect.get(target, prop, receiver); } });
  registerAuthorizedSavings(() => { throw new Error('sender rechazado'); }, guarded, () => { touched = true; return ['p1']; }, { handle: ((_n: string, fn: typeof listener) => { listener = fn; }) as any });
  await assert.rejects(() => listener({}, 'listTechniques'), /sender rechazado/);
  assert.equal(touched, false);
}));

test('rechaza métodos, campos prohibidos (__proto__/constructor/prototype) y payloads inválidos', async () => withEnv(async ({ service }) => {
  const handle = createAuthorizedSavingsHandler(service, () => ['p1']);
  await assert.rejects(() => handle('desconocida'), /Operación desconocida/);
  for (const key of ['projectRoot', 'rootDir', 'filePath', 'statePath', 'baseDir', '__proto__', 'constructor', 'prototype']) {
    const rootPayload = key === '__proto__' ? JSON.parse('{"__proto__":{"polluted":true}}') : { [key]: 'x' };
    const nestedArray = key === '__proto__' ? JSON.parse('{"nested":[{"__proto__":{"polluted":true}}]}') : { nested: [{ [key]: 'x' }] };
    for (const payload of [rootPayload, nestedArray]) {
      await assert.rejects(() => handle('getSnapshot', payload), /Campo IPC prohibido/);
    }
  }
  class NonPlainPayload { projectId = 'p1'; }
  for (const payload of [new NonPlainPayload(), { nested: [new Map([['projectId', 'p1']])] }]) {
    await assert.rejects(() => handle('getSnapshot', payload), /Campo IPC prohibido/);
  }
  for (const [method, payload] of [
    ['listTechniques', { extra: 1 }],
    ['getSnapshot', { extra: 1 }],
    ['getSnapshot', { projectId: 123 }],
    ['getSnapshot', []],
    ['isAuthorized', { projectId: 'p1', techniqueId: 'otra', extra: 1 }],
    ['grantAuthorization', { projectId: 'p1', techniqueId: 'prompt-deduplication', maxContextTrimRatio: 1.5 }],
    ['revokeAuthorization', { projectId: 'p1', techniqueId: 'prompt-deduplication', reason: 42 }],
    ['recordComparison', { projectId: 'p1', techniqueId: 'prompt-deduplication', evaluationSuiteId: 's', baseline: {}, optimized: {}, extra: true }],
    ['getProjectSummary', { projectId: '' }],
  ] as [string, unknown][]) {
    await assert.rejects(() => handle(method, payload), err => err instanceof AuthorizedSavingsError && err.code === 'invalid-input');
  }
}));

test('autorización por proyecto filtra snapshots y bloquea proyectos no conocidos', async () => withEnv(async ({ dataRoot, service }) => {
  mkdirSync(join(dataRoot, 'cli-agents'), { recursive: true });
  writeFileSync(
    join(dataRoot, 'cli-agents', 'project-runs-v1.json'),
    JSON.stringify({
      version: 1,
      runs: ['p1', 'p2'].flatMap(pid => [
        {
          id: `rb-${pid}`, projectId: pid, provider: 'claude', model: 'claude-fable-5-2', file: '', prompt: `Base ${pid}`,
          startedAt: '2026-12-03T11:00:00.000Z', status: 'completed', output: 'ok', message: null, sessionId: null,
          tokenUsage: { inputTokens: 1000, outputTokens: 200, cachedInputTokens: 0, totalTokens: 1200, usageKey: `kb-${pid}` },
        },
        {
          id: `ro-${pid}`, projectId: pid, provider: 'claude', model: 'claude-fable-5-2', file: '', prompt: `Opt ${pid}`,
          startedAt: '2026-12-03T11:01:00.000Z', status: 'completed', output: 'ok', message: null, sessionId: null,
          tokenUsage: { inputTokens: 400, outputTokens: 100, cachedInputTokens: 0, totalTokens: 500, usageKey: `ko-${pid}` },
        },
      ]),
    }),
    'utf8',
  );
  const qa = new QaEvaluationService(dataRoot, { now: () => new Date('2026-12-03T11:02:00.000Z') });
  for (const pid of ['p1', 'p2']) {
    await qa.compareVariants({
      baseline: {
        variantId: 'base', label: 'Base', taskKey: `suite-${pid}`, modelId: 'claude-fable-5-2', tools: ['read_file'],
        inputTokens: 1000, outputTokens: 200, totalTokens: 1200, durationMs: 100, confirmationsCount: 0,
        functionalTestPassed: true, functionalPassCount: 1, functionalTotalCount: 1, evidenceRunId: `rb-${pid}`,
      },
      candidate: {
        variantId: 'opt', label: 'Opt', taskKey: `suite-${pid}`, modelId: 'claude-fable-5-2', tools: ['read_file'],
        inputTokens: 400, outputTokens: 100, totalTokens: 500, durationMs: 50, confirmationsCount: 0,
        functionalTestPassed: true, functionalPassCount: 1, functionalTotalCount: 1, evidenceRunId: `ro-${pid}`,
      },
    });
  }
  let known = ['p1', 'p2'];
  const handle = createAuthorizedSavingsHandler(service, () => known);
  const makeComparison = (projectId: string, suffix: string) => ({
    projectId,
    techniqueId: 'prompt-deduplication' as const,
    evaluationSuiteId: `suite-${suffix}`,
    baseline: { runId: `rb-${suffix}`, inputTokens: 1000, outputTokens: 200, durationMs: 100, functionalOutcome: 'passed' as const, evidenceRef: `cli-agents/project-runs-v1.json#rb-${suffix}` },
    optimized: { runId: `ro-${suffix}`, inputTokens: 400, outputTokens: 100, durationMs: 50, functionalOutcome: 'passed' as const, evidenceRef: `cli-agents/project-runs-v1.json#ro-${suffix}` },
  });
  await service.grantAuthorization({ projectId: 'p1', techniqueId: 'prompt-deduplication' });
  await service.grantAuthorization({ projectId: 'p2', techniqueId: 'prompt-deduplication' });
  await service.recordComparison(makeComparison('p1', 'p1'));
  await service.recordComparison(makeComparison('p2', 'p2'));
  known = ['p1'];

  const snap = await handle('getSnapshot') as any;
  assert.equal(snap.statePath, 'authorized-savings-v1.json');
  assert.deepEqual(snap.authorizations.map((a: any) => a.projectId), ['p1']);
  assert.deepEqual(snap.comparisons.map((c: any) => c.projectId), ['p1']);

  for (const query of ['p2', { projectId: 'p2' }]) {
    const emptySnap = await handle('getSnapshot', query) as any;
    assert.deepEqual(emptySnap.authorizations, []);
    assert.deepEqual(emptySnap.comparisons, []);
  }
  for (const [method, payload] of [
    ['isAuthorized', { projectId: 'p2', techniqueId: 'prompt-deduplication' }],
    ['grantAuthorization', { projectId: 'p2', techniqueId: 'prompt-deduplication' }],
    ['revokeAuthorization', { projectId: 'p2', techniqueId: 'prompt-deduplication' }],
    ['recordComparison', makeComparison('p2', 'blocked')],
    ['getProjectSummary', 'p2'],
  ] as [string, unknown][]) {
    await assert.rejects(() => handle(method, payload), err => err instanceof AuthorizedSavingsError && err.code === 'invalid-input');
  }
}));

test('redacta rutas absolutas y recupera la cola tras excepciones', async () => withEnv(async ({ service }) => {
  const order: string[] = [];
  const orig = service.getSnapshot.bind(service);
  let step = 0;
  let releaseFirstGate!: () => void;
  const firstGate = new Promise<void>(resolve => { releaseFirstGate = resolve; });
  service.getSnapshot = async (...args) => {
    order.push(`start:${step}`);
    if (step === 0) {
      step = 1;
      await firstGate;
      throw new AuthorizedSavingsError('unsafe-state', 'UTF-8/JSON inválido en C:\\Users\\Secreto\\a.json, /var/log/b.json');
    }
    if (step === 1) {
      step = 2;
      throw new TypeError('C:\\Users\\interno\\crash');
    }
    const res = await orig(...args);
    order.push('end:ok');
    return res;
  };
  const handle = createAuthorizedSavingsHandler(service, () => ['p1']);
  const p1 = handle('getSnapshot');
  const p2 = handle('getSnapshot');
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.deepEqual(order, ['start:0']);
  releaseFirstGate();
  const p3 = handle('getSnapshot');
  const [r1, r2, r3] = await Promise.allSettled([p1, p2, p3]);
  assert.equal(r1.status, 'rejected');
  assert.ok(r1.reason instanceof AuthorizedSavingsError);
  assert.equal(r1.reason.message, 'UTF-8/JSON inválido en [ruta oculta], [ruta oculta]');
  assert.equal(r2.status, 'rejected');
  assert.ok(!(r2.reason instanceof AuthorizedSavingsError) && r2.reason.message === 'No se pudo completar la operación de ahorro autorizado.');
  assert.equal(r3.status, 'fulfilled');
  assert.deepEqual(order, ['start:0', 'start:1', 'start:2', 'end:ok']);
}));
