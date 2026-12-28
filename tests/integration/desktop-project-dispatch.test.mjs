import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AcpWorkspaceStore } from '../../packages/storage/src/acp-workspace-store.ts';
import { TaskService } from '../../packages/core/src/task-service.ts';
import { WorkQueueService } from '../../packages/core/src/work-queue-service.ts';
import { DurableProjectDispatch } from '../../packages/core/src/durable-project-dispatch.ts';
import { PolicyBrokerService } from '../../packages/core/src/policy-broker-service.ts';

test('IPC de proyecto conserva la autorización, el único envío y su recibo después de reabrir Desktop', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-dispatch-ipc-'));
  const folder = join(root, 'proyecto');
  mkdirSync(folder);
  const store = new AcpWorkspaceStore(root);
  store.state.projects.push({ id: 'p', name: 'Proyecto', root: folder, createdAt: new Date().toISOString(),
    requestedModel: null, confirmedModel: null, preferences: {}, agentVersion: null, executablePath: null });
  store.save();
  const handlers = new Map();
  const dialogs = [];
  let sends = 0;
  let model = 'modelo-de-prueba';
  const fixture = {
    app: { getPath: () => root, getVersion: () => 'fixture' },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    dialog: { async showMessageBox(_window, options) {
      dialogs.push(options);
      assert.equal(options.buttons[options.defaultId], 'Denegar');
      assert.match(options.detail, /fixture@arconte.invalid/);
      if (!model) {
        assert.deepEqual(options.buttons, ['Denegar', 'Permitir una vez']);
        assert.match(options.detail, /modelo no (?:está |se ha )?confirmado/i);
        assert.doesNotMatch(options.detail, /hasta revocar|hasta cerrar/i);
      }
      return { response: options.buttons.indexOf(model ? 'Permitir siempre con este alcance' : 'Permitir una vez') };
    } },
    async execute(options) {
      const permit = await options.authorizeDispatch({ key: 'a'.repeat(64), label: 'fixture@arconte.invalid' }, options.signal, undefined, model);
      assert.ok(permit);
      permit();
      ++sends;
      options.onIdentity('native-' + sends, 'turn-' + sends);
      return { status: 'completed', output: 'respuesta local', message: null, threadId: 'native-' + sends, turnId: 'turn-' + sends };
    },
  };
  globalThis.projectDispatchIpcFixture = fixture;
  const mock = source => ({ url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true });
  const hooks = registerHooks({ resolve(id, ctx, next) {
    if (id === 'electron') return mock('export const {app,ipcMain,dialog}=globalThis.projectDispatchIpcFixture');
    if (id.endsWith('/codex-app-server.ts')) return mock('export const resolveCodexExecutable=()=>process.execPath, runCodexAppServer=o=>globalThis.projectDispatchIpcFixture.execute(o), probeCodexModels=()=>{throw Error("catálogo inesperado")}');
    return next(id, ctx);
  } });
  const tasks = new TaskService(join(root, 'arconte.sqlite'));
  t.after(() => { tasks.close(); hooks.deregister(); delete globalThis.projectDispatchIpcFixture; rmSync(root, { recursive: true, force: true }); });
  const { registerCodexProjects } = await import('../../apps/desktop/src/main/codex-project.ts');
  const { createProjectDispatchApproval } = await import('../../apps/desktop/src/main/governance/project-dispatch.ts');
  const { desktopChannels } = await import('../../apps/desktop/src/desktop-api.ts');
  const window = () => ({ isDestroyed: () => false });
  const start = () => registerCodexProjects(root,
    event => { if (!event.trusted) throw new Error('Origen desconocido'); }, window,
    createProjectDispatchApproval(new PolicyBrokerService(root), window), new DurableProjectDispatch(tasks, new WorkQueueService(root)));
  const ipc = (method, ...args) => handlers.get(desktopChannels.codex)({ trusted: true }, method, ...args);
  async function deliver(request) {
    const finished = Promise.withResolvers();
    const unsubscribe = tasks.subscribe(event => {
      if (event.runId === 'desktop:' + request.dispatchId && ['succeeded', 'interrupted', 'failed', 'cancelled'].includes(event.status)) finished.resolve();
    });
    try { await ipc('run', request); await finished.promise; }
    finally { unsubscribe(); }
    await new Promise(setImmediate);
    const snapshot = await ipc('snapshot', 'p', 12);
    assert.equal(snapshot.runs[0].status, 'completed', snapshot.runs[0].message ?? undefined);
  }
  const request = { projectId: 'p', dispatchId: randomUUID(), file: '', prompt: 'Prueba sin red.' };
  let desktop = start();
  await assert.rejects(handlers.get(desktopChannels.codex)({}, 'run', request), /Origen/);
  await deliver(request);
  await desktop.close();
  desktop = start();
  desktop.reconcile();
  await ipc('run', request);
  const afterRestart = await ipc('snapshot', 'p', 12);
  assert.equal(afterRestart.dispatches[0].status, 'succeeded');
  assert.equal(afterRestart.runs[0].harnessRunId, afterRestart.dispatches[0].runId);
  assert.equal(sends, 1);
  await deliver({ ...request, dispatchId: randomUUID(), prompt: 'Otro envío autorizado.' });
  assert.equal(dialogs.length, 1);
  assert.equal(sends, 2);
  model = undefined;
  await deliver({ ...request, dispatchId: randomUUID() });
  await deliver({ ...request, dispatchId: randomUUID() });
  assert.equal(dialogs.length, 3);
  assert.equal(sends, 4);
  await desktop.close();
});
