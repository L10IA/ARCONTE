import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { AcpWorkspaceStore } from '../../packages/storage/src/acp-workspace-store.ts';
import { TaskService } from '../../packages/core/src/task-service.ts';
import { WorkQueueService } from '../../packages/core/src/work-queue-service.ts';
import { DurableProjectDispatch } from '../../packages/core/src/durable-project-dispatch.ts';
import { ProjectAgentAdapter } from '../../packages/core/src/project-agent-adapter.ts';
import { CodexProjectService } from '../../packages/core/src/codex-project-service.ts';
import { CliAgentService } from '../../packages/core/src/cli-agent-service.ts';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'arconte-durable-dispatch-'));
  const databases = [];
  t.after(() => {
    for (const db of databases) db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const projects = new AcpWorkspaceStore(root);
  const folder = join(root, 'project');
  mkdirSync(folder);
  projects.state.projects.push({ id: 'alpha', name: 'Alpha', root: folder, createdAt: new Date().toISOString(),
    requestedModel: null, confirmedModel: null, executablePath: null, agentVersion: null, preferences: {} });
  projects.save();
  const tasks = new TaskService(join(root, 'arconte.sqlite'));
  const queue = new WorkQueueService(root);
  const dispatch = new DurableProjectDispatch(tasks, queue);
  databases.push(tasks);
  return { root, folder, tasks, queue, dispatch, databases };
}

for (const provider of ['codex', 'claude']) {
  test(provider + ': un clic reserva el turno antes del proveedor, vincula la sesión y admite reintentos idempotentes', async t => {
    const { root, folder, tasks, dispatch } = fixture(t);
    writeFileSync(join(folder, 'context.md'), 'Adjunto aprobado');
    const request = { projectId: 'alpha', file: 'context.md', prompt: 'Analiza el adjunto', dispatchId: randomUUID(),
      ...(provider === 'claude' && { model: 'claude-fable-5-2', provider: 'claude' }) };
    const runId = 'desktop:' + request.dispatchId;
    const sent = Promise.withResolvers();
    const finish = Promise.withResolvers();
    const statuses = [];
    tasks.subscribe(event => statuses.push(event.status));
    let sends = 0;
    const execute = async options => {
      ++sends;
      assert.equal(options.content, 'Adjunto aprobado');
      assert.equal(tasks.getRun(runId).status, 'running');
      const db = new DatabaseSync(join(root, 'harness-v1.sqlite'), { readOnly: true });
      try {
        assert.equal(db.prepare('select completed from run_operations where runId=? and operationKey=?')
          .get(runId, runId + ':0').completed, 0);
      } finally { db.close(); }
      const permit = await options.authorizeDispatch(null, options.signal);
      assert.equal(tasks.getRun(runId).status, 'running');
      permit();
      if (provider === 'codex') options.onIdentity('native-1', 'turn-1');
      else options.onStreamEvent({ sessionId: 'native-1', type: 'session' });
      sent.resolve();
      await finish.promise;
      return { status: 'completed', output: 'Resultado', message: null,
        ...(provider === 'codex' ? { threadId: 'native-1', turnId: 'turn-1' } : { sessionId: 'native-1' }) };
    };
    const authorizeDispatch = async () => {
      assert.equal(tasks.getRun(runId).status, 'waiting-approval');
      return () => {};
    };
    const service = provider === 'codex'
      ? new CodexProjectService({ dataRoot: root, executable: process.execPath, clientVersion: 'test', execute, authorizeDispatch })
      : new CliAgentService({ dataRoot: root, executableFor: () => process.execPath, execute, authorizeDispatch });
    const launch = value => provider === 'codex' ? dispatch.runCodex(service, value) : dispatch.runClaude(service, value);
    await assert.rejects(launch({ ...request, file: '../secret.md' }), /archivo/);
    assert.deepEqual(tasks.listTasks('alpha'), []);
    await Promise.all([launch(request), launch(request)]);
    await sent.promise;
    assert.equal(tasks.getRun(runId).nativeSessionId, 'native-1');
    await assert.rejects(launch({ ...request, prompt: 'otra orden' }), /otra instrucción/);
    await launch(request);
    finish.resolve();
    await service.close();
    const receipt = dispatch.receipts('alpha', 'desktop:' + provider)[0];
    assert.equal(receipt.runId, runId);
    assert.equal(receipt.status, 'succeeded');
    assert.equal(receipt.unconfirmed, false);
    assert.deepEqual(statuses, ['running', 'waiting-approval', 'running', 'succeeded']);
    await launch(request);
    assert.equal(sends, 1);
    assert.equal(tasks.listTasks('alpha').length, 1);
  });
}

for (const provider of ['codex', 'claude']) {
  test(provider + ': el despacho durable mide los cuatro minutos desde la concesión, incluida la revalidación', async t => {
    const { root, dispatch } = fixture(t);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    t.mock.method(AbortSignal, 'timeout', ms => {
      const deadline = new AbortController();
      setTimeout(() => deadline.abort(), ms);
      return deadline.signal;
    });
    const samples = [];
    const authorizeDispatch = async request => {
      t.mock.timers.tick(240_001);
      samples.push(request.signal.aborted);
      return () => {};
    };
    const execute = async options => {
      const permit = await options.authorizeDispatch(null, options.signal);
      t.mock.timers.tick(5_000);
      permit();
      t.mock.timers.tick(234_999);
      samples.push(options.signal.aborted);
      permit();
      t.mock.timers.tick(1);
      samples.push(options.signal.aborted);
      return { status: 'interrupted', output: '', message: 'Plazo agotado' };
    };
    const opts = { dataRoot: root, authorizeDispatch, execute };
    const service = provider === 'codex'
      ? new CodexProjectService({ ...opts, executable: process.execPath, clientVersion: 'fixture' })
      : new CliAgentService({ ...opts, executableFor: () => process.execPath });
    const request = { projectId: 'alpha', file: '', prompt: 'Sonda local' };
    if (provider === 'codex') await dispatch.runCodex(service, request);
    else await dispatch.runClaude(service, { ...request, provider, model: 'claude-fable-5-2' });
    await new Promise(setImmediate);
    await service.close();
    assert.deepEqual(samples, [false, false, true]);
  });
}

test('El checkpoint espera el catálogo de Codex y conserva la instrucción que aún no se envió', async t => {
  const { root } = fixture(t);
  const model = 'fixture-model';
  const catalog = Promise.withResolvers();
  let sends = 0;
  const options = {
    dataRoot: root, executable: process.execPath, clientVersion: 'fixture',
    probeModels: () => catalog.promise,
    execute: async () => { sends++; return { status: 'completed', message: null, output: 'ok' }; },
  };
  const service = new CodexProjectService(options);
  const input = { projectId: 'alpha', file: '', prompt: 'Borrador recuperable', model };
  const interrupted = assert.rejects(service.run(input), /cuota/);
  const [item] = service.collectQuotaWork();
  let stopped = false;
  const stopping = service.stopQuotaWork().then(result => { stopped = true; return result; });
  await new Promise(setImmediate);
  assert.equal(stopped, false);
  const [draft] = new CodexProjectService(options).snapshot('alpha').runs;
  assert.equal(draft.id, item.id);
  assert.equal(draft.prompt, input.prompt);
  assert.equal(draft.requestedModel, model);
  assert.equal(draft.status, 'interrupted');
  assert.equal(sends, 0);
  catalog.resolve({ models: [], effectiveDefaultModel: null, cliVersion: null });
  const [receipt] = await stopping;
  await interrupted;
  assert.equal(receipt.outcome, 'saved');
  await service.run(input);
  await service.close();
  assert.equal(sends, 1);
});

test('La parada durable espera el cierre nativo, recupera el cursor y el texto parcial y evita volver a enviar', async t => {
  const { root, tasks, queue, dispatch } = fixture(t);
  const request = { projectId: 'alpha', file: '', prompt: 'Instrucción', dispatchId: randomUUID() };
  const runId = 'desktop:' + request.dispatchId;
  const started = Promise.withResolvers();
  const stoppingNative = Promise.withResolvers();
  const stoppedNative = Promise.withResolvers();
  let sends = 0;
  const options = { dataRoot: root, executable: process.execPath, clientVersion: 'fixture', execute: async options => {
    sends++;
    options.onIdentity('native-1', 'turn-1');
    options.signal.addEventListener('abort', () => stoppingNative.resolve(), { once: true });
    started.resolve();
    await stoppedNative.promise;
    return { status: 'interrupted', output: 'Texto parcial ya recibido', message: 'Interrumpido', threadId: 'native-1', turnId: 'turn-1' };
  } };
  const service = new CodexProjectService(options);
  await dispatch.runCodex(service, request);
  await started.promise;
  assert.deepEqual(dispatch.activeQuotaProviders(), ['codex']);
  let finished = false;
  const stopping = Promise.all([dispatch.stopQuotaWork(), service.stopQuotaWork()]).then(rows => { finished = true; return rows; });
  await stoppingNative.promise;
  await new Promise(setImmediate);
  assert.equal(finished, false);
  stoppedNative.resolve();
  const [[broker], [native]] = await stopping;
  assert.equal(broker.id, runId);
  assert.equal(broker.cursor, 'turn-1');
  assert.equal(native.sessionId, 'native-1');
  assert.equal(broker.outcome, 'unconfirmed');
  const reopened = new CodexProjectService(options);
  const restored = new DurableProjectDispatch(tasks, queue);
  restored.reconcileCodex(reopened);
  await restored.runCodex(reopened, request);
  const [history] = reopened.snapshot('alpha').runs;
  assert.equal(history.status, 'interrupted');
  assert.equal(history.output, 'Texto parcial ya recibido');
  assert.equal(history.turnId, 'turn-1');
  assert.equal(sends, 1);
});

for (const missing of [true, false]) {
  test('Reabrir una operación reservada ' + (missing ? 'sin resultado' : 'con resultado durable') + ' nunca vuelve a enviarla', async t => {
    const { root, tasks, queue, dispatch, databases } = fixture(t);
    const request = { projectId: 'alpha', file: '', prompt: 'consulta', dispatchId: randomUUID() };
    const runId = 'desktop:' + request.dispatchId;
    const history = join(root, 'codex', 'project-runs-v1.json');
    const original = tasks.confirmRunOperation.bind(tasks);
    tasks.confirmRunOperation = () => { throw new Error('Corte tras persistir el proveedor'); };
    let sends = 0;
    const opts = { dataRoot: root, executable: process.execPath, clientVersion: 'test', execute: async () => {
      ++sends; return { status: 'completed', output: 'resultado durable', message: null };
    } };
    const service = new CodexProjectService(opts);
    await dispatch.runCodex(service, request);
    await service.close();
    assert.equal(tasks.getRun(runId).status, 'running');
    assert.equal(JSON.parse(readFileSync(history)).runs[0].harnessCheckpointPending, true);
    if (missing) writeFileSync(history, JSON.stringify({ version: 1, runs: [] }));
    tasks.confirmRunOperation = original;
    const other = new TaskService(join(root, 'arconte.sqlite'));
    databases.push(other);
    const reopened = new CodexProjectService(opts);
    const recovered = new DurableProjectDispatch(other, queue);
    const lease = queue.acquireLease({ workspaceId: 'alpha', projectRoot: join(root, 'project'), runId,
      agentId: 'desktop:codex', ttlMs: 60_000 });
    recovered.reconcileCodex(reopened);
    assert.equal(other.getRun(runId).status, 'running');
    const db = new DatabaseSync(join(root, 'harness-v1.sqlite'));
    try { db.prepare('UPDATE workspace_leases SET expiresAt=? WHERE fencingToken=?').run(Date.now() - 1, lease.fencingToken); }
    finally { db.close(); }
    if (missing) renameSync(join(root, 'project'), join(root, 'moved-project'));
    recovered.reconcileCodex(reopened);
    await recovered.runCodex(reopened, request);
    recovered.reconcileCodex(reopened);
    const [receipt] = recovered.receipts('alpha', 'desktop:codex');
    assert.equal(receipt.status, missing ? 'interrupted' : 'succeeded');
    assert.equal(receipt.unconfirmed, missing);
    assert.equal(sends, 1);
    if (!missing) assert.equal(JSON.parse(readFileSync(history)).runs[0].harnessCheckpointPending, undefined);
    await reopened.close();
  });
}

test('El adaptador del arnés puede continuar un hilo autorizado desde Desktop y comparte sus límites de perfil y entrega', async t => {
  const { root, dispatch } = fixture(t);
  const launches = [];
  const granted = { key: 'a'.repeat(64), label: 'fixture@example.org' };
  const service = new CodexProjectService({ dataRoot: root, executable: process.execPath, clientVersion: 'test',
    authorizeDispatch: async () => () => {}, execute: async options => {
      const permit = await options.authorizeDispatch(granted, options.signal);
      permit();
      launches.push([options.ephemeral, options.resumeThreadId]);
      const thread = options.resumeThreadId ?? (options.ephemeral === false ? 'persistent' : 'ephemeral');
      options.onIdentity(thread, 'turn-' + launches.length);
      return { status: 'completed', output: 'respuesta', message: null, threadId: thread };
    } });
  const click = { projectId: 'alpha', prompt: 'Desde Desktop', file: '' };
  await dispatch.runCodex(service, click);
  await new Promise(setImmediate);
  await dispatch.runCodex(service, { ...click, ephemeral: false });
  await new Promise(setImmediate);
  const outcomes = [];
  const profileId = 'desktop:codex';
  const host = { inspectProfile: async id => ({ profile: { id, provider: 'codex' } }),
    reserve: async req => ({ taskId: req.taskId, workspaceId: req.workspaceId, contextBundleId: req.contextBundleId,
      profileId, runId: 'contract-followup', operationKey: 'followup', turnIndex: 0, repairCycle: 0, mode: 'read-only',
      file: '', prompt: 'Desde el arnés', signal: new AbortController().signal, assertCurrent() {}, onIdentity() {},
      onFinished: row => outcomes.push(row) }) };
  const adapter = new ProjectAgentAdapter({ provider: 'codex', service }, profileId, 'alpha', host, {});
  const resume = { schemaVersion: 1, profileId, workspaceId: 'alpha', taskId: 'task', contextBundleId: 'context',
    permissions: [], criteria: [], limits: { timeoutMs: 5000 }, nativeSessionId: 'persistent' };
  await assert.rejects(adapter.resume({ ...resume, nativeSessionId: 'ephemeral' }), /persistente/);
  assert.equal((await adapter.resume(resume)).nativeSessionId, 'persistent');
  await new Promise(setImmediate);
  assert.deepEqual(launches, [[undefined, undefined], [false, undefined], [false, 'persistent']]);
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0].operationKey, 'followup');
  assert.equal(outcomes[0].dispatchAccountKey, granted.key);
  // A late completion from another operation must never be credited to this reservation, on either entry.
  const misrouted = { projectRoot: () => join(root, 'project'), run: (_request, turn) => {
    const actual = 'prepare' in turn ? turn.prepare(join(root, 'project'), '', '', null) : turn;
    actual.onFinished({ ...outcomes[0], operationKey: 'unrelated' });
  } };
  await assert.rejects(dispatch.runCodex(misrouted, click), /no pertenece al turno/);
  const otherAdapter = new ProjectAgentAdapter({ provider: 'codex', service: misrouted }, profileId, 'alpha', host, {});
  const { nativeSessionId, ...fresh } = resume;
  await assert.rejects(otherAdapter.start(fresh), /no pertenece al turno/);
  assert.equal(outcomes.length, 1);
  await service.close();
});

test('Un fallo de guardado conserva el resultado para reconciliar y limpia el acuse también después del commit terminal', async t => {
  const { root, tasks, dispatch } = fixture(t);
  const request = { projectId: 'alpha', file: '', prompt: 'hola', dispatchId: randomUUID() };
  const service = new CodexProjectService({ dataRoot: root, executable: process.execPath, clientVersion: 'test',
    execute: async () => ({ status: 'completed', output: 'respuesta íntegra', message: null }) });
  const put = service.put.bind(service);
  let fail = true;
  service.put = row => {
    if (row.status === 'completed' && fail) throw new Error('disco temporalmente lleno');
    return put(row);
  };
  await dispatch.runCodex(service, request);
  await new Promise(setImmediate);
  assert.equal(tasks.getRun('desktop:' + request.dispatchId).status, 'running');
  fail = false;
  dispatch.reconcileCodex(service);
  assert.equal(tasks.getRun('desktop:' + request.dispatchId).status, 'succeeded');
  const history = join(root, 'codex', 'project-runs-v1.json');
  const state = JSON.parse(readFileSync(history));
  assert.equal(state.runs[0].output, 'respuesta íntegra');
  assert.equal(state.runs[0].harnessCheckpointPending, undefined);
  await service.close();
  state.runs[0].harnessCheckpointPending = true;
  writeFileSync(history, JSON.stringify(state));
  const reopened = new CodexProjectService({ dataRoot: root, executable: process.execPath, clientVersion: 'test' });
  dispatch.reconcileCodex(reopened);
  assert.equal(JSON.parse(readFileSync(history)).runs[0].harnessCheckpointPending, undefined);
  await reopened.close();
});

test('El historial anterior a la migración de Claude sigue ligado a la cuenta y solo a su proyecto', async t => {
  const { root, dispatch } = fixture(t);
  let accountKey = '1'.repeat(64);
  const received = [];
  const options = { dataRoot: root, executableFor: () => process.execPath, authorizeDispatch: async () => () => {},
    execute: async input => {
      const permit = await input.authorizeDispatch({ key: accountKey, label: 'a@example.org' }, input.signal);
      permit();
      received.push(input.sessionId);
      input.onStreamEvent({ sessionId: 'sesion-antigua', type: 'session' });
      return { status: 'completed', output: 'respuesta', message: null, sessionId: 'sesion-antigua' };
    } };
  const request = { projectId: 'alpha', provider: 'claude', model: 'claude-fable-5-2', prompt: 'consulta', file: '' };
  const initial = new CliAgentService(options);
  initial.run(request);
  await new Promise(setImmediate);
  await initial.close();
  const service = new CliAgentService(options);
  await dispatch.runClaude(service, { ...request, dispatchId: randomUUID() });
  await new Promise(setImmediate);
  assert.deepEqual(received, [null, 'sesion-antigua']);
  accountKey = '2'.repeat(64);
  await dispatch.runClaude(service, { ...request, dispatchId: randomUUID() });
  await service.close();
  assert.deepEqual(received, [null, 'sesion-antigua']);
  assert.equal(service.snapshot('alpha', 'claude').runs[0].status, 'interrupted');
});
