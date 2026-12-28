import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ResearchExperimentError } from '../../packages/contracts/src/research-experiment.ts';
import { ResearchExperimentService } from '../../packages/core/src/research-experiment-service.ts';
import { createResearchExperimentHandler } from '../../apps/desktop/src/main/governance/research-experiment-handler.ts';
import { registerResearchExperiment } from '../../apps/desktop/src/main/governance/research-experiment.ts';
import { desktopChannels } from '../../apps/desktop/src/desktop-api.ts';

async function withEnv(fn: (ctx: { service: ResearchExperimentService; projectRoot: string }) => Promise<void>) {
  const base = mkdtempSync(join(tmpdir(), 'research-ipc-'));
  try {
    const dataRoot = join(base, 'data');
    const projectRoot = join(base, 'project');
    mkdirSync(dataRoot, { recursive: true });
    mkdirSync(join(projectRoot, 'datasets'), { recursive: true });
    const service = new ResearchExperimentService(dataRoot, { resolveProjectRoot: () => projectRoot });
    await fn({ service, projectRoot });
  } finally { rmSync(base, { recursive: true, force: true }); }
}
const input = (projectId: string, title = 'Experimento') => ({ projectId, title, hypothesis: 'Hipótesis', method: 'Método', environment: { runtime: 'node', dependencies: {} } });
const sha = (value: string) => createHash('sha256').update(value).digest('hex');

test('ciclo completo por IPC registrado con archivos reales', async () => withEnv(async ({ service, projectRoot }) => {
  let listener: (...args: any[]) => Promise<any> = async () => { throw new Error('sin registrar'); };
  let channel = '';
  registerResearchExperiment(() => {}, service, () => ['p1'], { handle: ((name: string, fn: typeof listener) => { channel = name; listener = fn; }) as any });
  assert.equal(channel, desktopChannels.researchExperiment);
  const call = (method: string, payload?: unknown) => listener({}, method, payload);
  const a = await call('createExperiment', input('p1', 'A'));
  const b = await call('createExperiment', input('p1', 'B'));
  const csv = 'id,value\n1,2\n';
  writeFileSync(join(projectRoot, 'datasets', 'data.csv'), csv);
  const dataset = await call('registerDataset', { experimentId: a.experimentId, label: 'datos', version: '1', relativePath: 'datasets/data.csv' });
  assert.equal(dataset.datasets[0].sha256, sha(csv));
  const transformed = await call('recordTransformation', { experimentId: a.experimentId, name: 'Proceso', description: 'Transformación', inputSha256s: [sha(csv)], outputSha256: sha('salida') });
  assert.equal(transformed.transformations.length, 1);
  const result = await call('recordResult', { experimentId: a.experimentId, verdict: 'supported', metrics: { score: 1 }, outputArtifactSha256s: [sha('salida')], markCompleted: true });
  assert.equal(result.status, 'completed');
  assert.equal((await call('verifyDatasetsIntegrity', a.experimentId)).allIntact, true);
  const comparison = await call('compareExperiments', { experimentIdA: a.experimentId, experimentIdB: b.experimentId });
  assert.equal(comparison.identicalReproducibilityDigest, false);
  assert.match(await call('exportNotebookMarkdown', a.experimentId), /A/);
  const snapshot = await call('getSnapshot');
  assert.equal(snapshot.totalCount, 2);
  assert.equal(snapshot.statePath, 'research-experiments-v1.json');
  assert.equal((await call('getExperiment', a.experimentId)).experimentId, a.experimentId);
}));

test('assertSender impide acceder al servicio', async () => withEnv(async ({ service }) => {
  let listener: (...args: any[]) => Promise<any> = async () => {};
  let touched = false;
  const guarded = new Proxy(service, { get(target, prop, receiver) { touched = true; return Reflect.get(target, prop, receiver); } });
  registerResearchExperiment(() => { throw new Error('sender rechazado'); }, guarded, () => { touched = true; return ['p1']; }, { handle: ((_name: string, fn: typeof listener) => { listener = fn; }) as any });
  await assert.rejects(() => listener({}, 'getSnapshot'), /sender rechazado/);
  assert.equal(touched, false);
}));

test('métodos, payloads y campos IPC prohibidos se rechazan recursivamente', async () => withEnv(async ({ service }) => {
  const handle = createResearchExperimentHandler(service, () => ['p1']);
  await assert.rejects(() => handle('desconocido'), /Operación desconocida/);
  for (const value of [null, [], 'texto', 42, {}]) await assert.rejects(() => handle('createExperiment', value), ResearchExperimentError);
  for (const key of ['projectRoot', 'rootDir', 'filePath', 'statePath', 'baseDir', '__proto__', 'constructor', 'prototype']) {
    const rootPayload = key === '__proto__' ? JSON.parse(`{"__proto__":{"polluted":true}}`) : { [key]: 'x' };
    const nestedArrayPayload = key === '__proto__' ? JSON.parse(`{"nested":[{"deeper":{"__proto__":{"polluted":true}}}]}`) : { nested: [{ deeper: { [key]: 'x' } }] };
    for (const payload of [rootPayload, nestedArrayPayload]) {
      await assert.rejects(() => handle('getSnapshot', payload), /Campo IPC prohibido/);
    }
  }
  const exp = await handle('createExperiment', input('p1', 'Validado')) as any;
  for (const [method, badPayload] of [
    ['getSnapshot', { extra: 1 }],
    ['getSnapshot', { projectId: 123 }],
    ['getSnapshot', []],
    ['createExperiment', { ...input('p1'), status: null }],
    ['createExperiment', { ...input('p1'), extra: 1 }],
    ['registerDataset', { experimentId: exp.experimentId, label: 'd', version: '1', relativePath: 123 }],
    ['recordResult', { experimentId: exp.experimentId, verdict: 'pending', metrics: { x: 1 }, markCompleted: 'false' }],
    ['recordResult', { experimentId: exp.experimentId, verdict: 'pending', metrics: { x: 1 }, outputArtifactSha256s: 'no-array' }],
    ['recordResult', { experimentId: exp.experimentId, verdict: 'pending', metrics: { x: 1 }, notes: 123 }],
  ] as [string, unknown][]) {
    await assert.rejects(() => handle(method, badPayload), (error: unknown) => error instanceof ResearchExperimentError && error.code === 'invalid-input');
  }
}));

test('autorización de proyectos filtra snapshots y revoca todas las operaciones', async () => withEnv(async ({ service }) => {
  let known = ['p1', 'p2'];
  const handle = createResearchExperimentHandler(service, () => known);
  await assert.rejects(() => handle('createExperiment', input('no-conocido')), /Proyecto no autorizado o desconocido/);
  const a = await service.createExperiment(input('p1', 'A'));
  const b = await service.createExperiment(input('p2', 'B'));
  known = ['p1'];
  const snapshot = await handle('getSnapshot') as any;
  assert.equal(snapshot.statePath, 'research-experiments-v1.json');
  assert.equal(snapshot.totalCount, 1);
  assert.deepEqual(snapshot.experiments.map((e: any) => e.experimentId), [a.experimentId]);
  for (const query of ['no-conocido', { projectId: 'no-conocido' }]) {
    const unknown = await handle('getSnapshot', query) as any;
    assert.equal(unknown.totalCount, 0);
    assert.deepEqual(unknown.experiments, []);
  }
  const calls: [string, unknown][] = [
    ['getExperiment', b.experimentId],
    ['registerDataset', { experimentId: b.experimentId, label: 'x', version: '1', sha256: sha('x') }],
    ['recordTransformation', { experimentId: b.experimentId, name: 'x', description: 'x', inputSha256s: [], outputSha256: sha('x') }],
    ['recordResult', { experimentId: b.experimentId, verdict: 'pending', metrics: {} }],
    ['verifyDatasetsIntegrity', b.experimentId],
    ['compareExperiments', { experimentIdA: b.experimentId, experimentIdB: a.experimentId }],
    ['compareExperiments', { experimentIdA: a.experimentId, experimentIdB: b.experimentId }],
    ['exportNotebookMarkdown', b.experimentId],
  ];
  for (const [method, payload] of calls) await assert.rejects(() => handle(method, payload), (error: unknown) => error instanceof ResearchExperimentError && error.code === 'not-found');
}));

test('redacta rutas absolutas y recupera la cola tras una excepción', async () => withEnv(async ({ service }) => {
  const order: string[] = [];
  const original = service.getSnapshot.bind(service);
  let mode: 'throw-research' | 'throw-generic' | 'ok' = 'throw-research';
  service.getSnapshot = async (...args) => {
    order.push(`start:${mode}`);
    if (mode === 'throw-research') {
      mode = 'throw-generic';
      throw new ResearchExperimentError('invalid-input', 'UTF-8/JSON inválido en C:\\Users\\Nombre Apellido\\a.csv, \\\\srv\\share\\b.csv, /var/data/c.csv');
    }
    if (mode === 'throw-generic') {
      mode = 'ok';
      throw new TypeError('C:\\Users\\secreto\\stack interno');
    }
    await new Promise(resolve => setTimeout(resolve, 15));
    const res = await original(...args);
    order.push('end:ok');
    return res;
  };
  const handle = createResearchExperimentHandler(service, () => ['p1']);
  const [first, second, third] = await Promise.allSettled([
    handle('getSnapshot'),
    handle('getSnapshot'),
    handle('getSnapshot'),
  ]);
  assert.equal(first.status, 'rejected');
  assert.ok(first.reason instanceof ResearchExperimentError);
  assert.equal(first.reason.code, 'invalid-input');
  assert.equal(first.reason.message, 'UTF-8/JSON inválido en [ruta oculta], [ruta oculta], [ruta oculta]');
  assert.equal(second.status, 'rejected');
  assert.ok(!(second.reason instanceof ResearchExperimentError) && second.reason instanceof Error && second.reason.message === 'No se pudo completar la operación de experimentos.');
  assert.equal(third.status, 'fulfilled');
  assert.equal((third.value as any).totalCount, 0);
  assert.deepEqual(order, ['start:throw-research', 'start:throw-generic', 'start:ok', 'end:ok']);
}));
