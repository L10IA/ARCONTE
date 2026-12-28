import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readGlobalQuotaEvidence, readPersistedQuotaProviders, readQuotaCoverage, setQuotaCoverage } from '../../apps/desktop/src/main/global-quota-source.ts';
import { TaskService } from '../../packages/core/src/task-service.ts';
import { WorkQueueService } from '../../packages/core/src/work-queue-service.ts';

const codexAccount = '3569cabf28d0961958b12d220e1ebc2ae0ecaaaa29459202e0aa2f215e38ed5e';
const claudeAccount = 'a6a3b2ff69253659e70da32ed840a83f4562ae783e80a9144f2216475b0581d5';
function sample(remainingPercent: number, account = codexAccount) {
  // Same wire values as the synthetic ArconteBar core-self-test.
  return { account, remainingPercent, observedAt: 1000, expiresAt: 1180, resetsAt: 2000 };
}

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'arconte-quota-source-'));
  const bar = join(root, 'bar');
  mkdirSync(bar);
  const previous = process.env.ARCONTE_DATA_DIR;
  process.env.ARCONTE_DATA_DIR = root;
  t.mock.method(Date, 'now', () => 1001_000);
  t.after(() => {
    if (previous === undefined) delete process.env.ARCONTE_DATA_DIR;
    else process.env.ARCONTE_DATA_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  });
  return { root, write: (pools: unknown) => writeFileSync(join(bar, 'global-quota-pools-v1.json'), JSON.stringify({ version: 1, pools })) };
}

test('La cuota total requiere una declaración explícita, una lectura reciente y la cuenta correcta', t => {
  const { root, write } = fixture(t);
  write({codex: sample(2)});
  assert.deepEqual(readQuotaCoverage(root), { complete: false, providers: [] });
  assert.equal(readGlobalQuotaEvidence(root), null);
  const choice = { complete: true, providers: ['codex'] };
  assert.deepEqual(setQuotaCoverage(root, choice), choice);
  assert.deepEqual(readQuotaCoverage(root), choice);
  const first = readGlobalQuotaEvidence(root)!;
  assert.equal(first.remainingPercent, 2);
  assert.match(first.cycleId, /^[0-9a-f]{64}$/);
  write({codex: sample(1.1)});
  assert.deepEqual(readGlobalQuotaEvidence(root), { ...first, remainingPercent: 1.1 });
  write({codex: { ...sample(0), resetsAt: 3100 }});
  assert.notEqual(readGlobalQuotaEvidence(root)?.cycleId, first.cycleId);
  write({codex: sample(0, 'c'.repeat(64))});
  assert.equal(readGlobalQuotaEvidence(root), null);
  assert.deepEqual(setQuotaCoverage(root, {complete:false, providers:[]}), { complete:false, providers:[] });
  assert.equal(readGlobalQuotaEvidence(root), null);
});

test('Solo hay evidencia general si todas las cuentas corresponden al mismo lado del umbral sin redondeo', t => {
  const { root, write } = fixture(t);
  const selection = {complete:true, providers:['claude-code','codex']};
  const both = (codex: number, claude: number) => write({ codex:sample(codex), 'claude-code':sample(claude,claudeAccount) });
  both(0,2);
  setQuotaCoverage(root, selection);
  assert.equal(readGlobalQuotaEvidence(root)?.remainingPercent, 2);
  both(0.1,1.7);
  assert.equal(readGlobalQuotaEvidence(root)?.remainingPercent, 1.7);
  both(2,2.000001);
  assert.equal(readGlobalQuotaEvidence(root), null);
  both(2.000001,91);
  assert.equal(readGlobalQuotaEvidence(root)?.remainingPercent, 91);
  write({ codex: sample(0) });
  assert.equal(readGlobalQuotaEvidence(root), null);
  write({ codex: sample(0), 'claude-code': null });
  assert.equal(readGlobalQuotaEvidence(root), null);
});

test('Una cuenta sin consentimiento o proveedor adicional sin cobertura verificable no produce una alerta', t => {
  const { root, write } = fixture(t);
  write({codex: sample(0)});
  setQuotaCoverage(root,{complete:true,providers:['codex']});
  assert.equal(readGlobalQuotaEvidence(root, ['codex'])?.remainingPercent, 0);
  assert.equal(readGlobalQuotaEvidence(root, ['claude-code']), null);
  assert.equal(readGlobalQuotaEvidence(root, ['other']), null);
  assert.throws(() => setQuotaCoverage(root,{complete:true,providers:['codex','claude-code']}), /Barra ARCONTE/);
  assert.deepEqual(readQuotaCoverage(root), {complete:false,providers:['codex','claude-code']});
  assert.equal(readGlobalQuotaEvidence(root), null);
  setQuotaCoverage(root,{complete:true,providers:['codex']});
  write({codex: sample(0),'claude-code': null});
  assert.equal(readGlobalQuotaEvidence(root), null);
  write({codex: sample(0), gemini: sample(0)});
  assert.equal(readGlobalQuotaEvidence(root), null);
  for (const provider of ['antigravity','other']) {
    setQuotaCoverage(root,{complete:true,providers:['codex',provider]});
    assert.equal(readGlobalQuotaEvidence(root), null);
  }
});

test('Lectura caducada, reiniciada, futura, inconsistente o sin identidad queda desconocida', t => {
  const { root, write } = fixture(t);
  write({codex: sample(0)});
  const choice = {complete:true,providers:['codex']};
  setQuotaCoverage(root,choice);
  for (const override of [{observedAt:1002},{expiresAt:1001},{resetsAt:1001},{expiresAt:1430},{remainingPercent:-1},{remainingPercent:105},{account:''}]) {
    write({codex:{...sample(0), ...override}});
    assert.equal(readGlobalQuotaEvidence(root), null);
  }
  assert.throws(() => setQuotaCoverage(root,choice), /Barra ARCONTE/);
  assert.equal(readGlobalQuotaEvidence(root), null);
  assert.throws(() => setQuotaCoverage(root, {complete:true,providers:[]}), /inválido/);
  assert.throws(() => setQuotaCoverage(root, {complete:true,providers:['codex','codex']}), /inválido/);
});

test('Un modelo API activado después de declarar la cobertura deja el saldo general desconocido', t => {
  const { root, write } = fixture(t);
  write({ codex: sample(0) });
  setQuotaCoverage(root,{complete:true, providers:['codex']});
  assert.equal(readGlobalQuotaEvidence(root)?.remainingPercent, 0);
  const directory = join(root, 'api-workers');
  mkdirSync(directory);
  const file = join(directory, 'connections-v1.json');
  writeFileSync(file,JSON.stringify({version:1,connections:[{id:'conn-aabbccddeeff',enabledModels:['un-modelo']}]}));
  assert.equal(readGlobalQuotaEvidence(root), null);
  writeFileSync(file,'{');
  assert.equal(readGlobalQuotaEvidence(root), null);
  writeFileSync(file,JSON.stringify({version:1,connections:[{id:'conn-aabbccddeeff',enabledModels:[]}]}));
  assert.equal(readGlobalQuotaEvidence(root)?.remainingPercent, 0);
  const consent = readFileSync(join(root,'global-quota-coverage-v1.json'),'utf8');
  assert.ok(!consent.includes('@'));
});

test('Los propietarios de reservas de otros procesos cuentan hasta su vencimiento o liberación', t => {
  const { root, write } = fixture(t);
  const projectRoot = join(root, 'proyecto');
  mkdirSync(projectRoot);
  const clock = t.mock.method(Date, 'now', () => 1001_000);
  const queue = new WorkQueueService(root, { now: () => new Date(Date.now()) });
  const tasks = new TaskService(join(root, 'arconte.sqlite'));
  const read = () => readGlobalQuotaEvidence(root, () => readPersistedQuotaProviders(tasks, queue));
  try {
    write({ codex: sample(1) });
    setQuotaCoverage(root, { complete: true, providers: ['codex'] });
    assert.equal(read()?.remainingPercent, 1);
    const request = { runId: 'ejecucion', workspaceId: 'proyecto', projectRoot, ttlMs: 1000 };
    const otherAccount = queue.acquireLease({ ...request, agentId: 'desktop:claude' });
    assert.deepEqual(readPersistedQuotaProviders(tasks, queue), ['claude-code']);
    assert.equal(read(), null);
    queue.releaseLease(otherAccount);
    assert.equal(read()?.remainingPercent, 1);
    queue.acquireLease({ ...request, agentId: 'titular-desconocido' });
    assert.deepEqual(readPersistedQuotaProviders(tasks, queue), ['other']);
    assert.equal(read(), null);
    clock.mock.mockImplementation(() => 1001_000 + request.ttlMs);
    assert.equal(read()?.remainingPercent, 1);
  } finally { tasks.close(); }
});

test('Una ejecución persistida o una tarea antigua en marcha sin titular impiden certificar cobertura', async t => {
  const { root, write } = fixture(t);
  const tasks = new TaskService(join(root, 'arconte.sqlite'));
  const queue = new WorkQueueService(root);
  const read = () => readGlobalQuotaEvidence(root, () => readPersistedQuotaProviders(tasks, queue));
  try {
    write({ codex: sample(2) });
    let inspected = false;
    assert.equal(readGlobalQuotaEvidence(root, () => { inspected = true; return []; }), null);
    assert.equal(inspected, false);
    setQuotaCoverage(root, { complete: true, providers: ['codex'] });
    const task = tasks.createTask({ workspaceId: 'proyecto', title: 'Prueba de perfil' });
    const run = tasks.createRun(task.id, 'otro-perfil', null);
    const event = { schemaVersion: 1, payloadVersion: 1, type: 'run.status', correlationId: 'c',
      taskId: task.id, runId: run.id, actor: 'fixture', timestamp: new Date().toISOString() } as const;
    tasks.appendEvent({ ...event, eventId: 'e1', expectedRevision: 0, status: 'running' });
    assert.equal(read(), null);
    tasks.appendEvent({ ...event, eventId: 'e2', expectedRevision: 1, status: 'succeeded' });
    assert.equal(read()?.remainingPercent, 2);
    await queue.enqueueTask({ id: 'legado', projectId: 'p', worktreeKey: 'ws', title: 'Prueba de cola', assignedAgent: 'codex' });
    const { claimed } = await queue.claimNextReady();
    assert.equal(claimed?.id, 'legado');
    assert.equal(read(), null);
    await queue.updateTaskStatus({ queueItemId: 'legado', status: 'completed' });
    assert.equal(read()?.remainingPercent, 2);
    assert.deepEqual(readPersistedQuotaProviders(tasks), ['other']);
    assert.deepEqual(readPersistedQuotaProviders(tasks, { listActiveQuotaActors() { throw Error('ilegible'); } }), ['other']);
  } finally { tasks.close(); }
});
