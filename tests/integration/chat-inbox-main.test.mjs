import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { WorkQueueService } from '../../packages/core/src/work-queue-service.ts';
import { PolicyBrokerService } from '../../packages/core/src/policy-broker-service.ts';

test('Chat sin proyecto · Main protege el destino, pide un permiso por mensaje y limita el error de Codex', async t => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'arconte-inbox-main-'));
  const module = source => ({ url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true });
  const hooks = registerHooks({ resolve(id, ctx, next) {
    if (id === 'electron') return module('export const ipcMain={}, app={isPackaged:true,getVersion:()=>"1.0",getPath:()=>""}');
    if (ctx.parentURL?.includes('/governance/')) {
      if (id.endsWith('/desktop-api.ts')) return module('export const desktopChannels={chatInbox:"inbox"}');
      if (id.endsWith('/quota-checkpoint-admission.ts')) return module(
        'export const desktopCheckpointAdmission={run(){throw Error("Unexpected panel invocation")}};export const handleDesktopIpc=(ipc,id,guard,run)=>{globalThis.inboxFixture.invoke=(...args)=>{guard(id);return run({},...args)}}');
      if (id.endsWith('/chat-work-review.ts')) return module('export const reviewChatWork=(_,scope)=>globalThis.inboxFixture.review(scope)');
      if (id.endsWith('/api-workers.ts')) return module(
        'export const electronSecretCipher={isAvailable:()=>true,encrypt:s=>Buffer.from(s),decrypt:b=>b.toString()}');
      if (id.endsWith('/cli-agent-project.ts')) return module('export const resolveCliExecutable=()=>process.execPath');
      if (id.endsWith('/cli-agent-runner.ts')) return module('export const runCliAgent=o=>globalThis.inboxFixture.run(o)');
      if (id.endsWith('/codex-app-server.ts')) return module(
        'export const resolveCodexExecutable=()=>process.execPath;export const runCodexAppServer=o=>globalThis.inboxFixture.run(o)');
    }
    return next(id, ctx);
  } });
  t.after(() => {
    hooks.deregister();
    delete globalThis.inboxFixture;
    rmSync(dataRoot, { recursive: true, force: true, maxRetries: 3 });
  });
  const reviews = [], decisions = [], sent = [], dirs = [];
  let allow = true, reject, revoke = false, always = false, beforeWrite;
  let account = '1'.repeat(64);
  const parent = { isDestroyed: () => false, webContents: { mainFrame: {}, isDestroyed: () => false } };
  globalThis.inboxFixture = {
    review(scope) {
      reviews.push(scope);
      if (always && allow) scope.remember?.chosen();
      if (revoke) parent.webContents.mainFrame = {};
      return allow;
    },
    async run(o) {
      const codex = o.requestedModel !== undefined;
      dirs.push(o.cwd);
      assert.deepEqual(readdirSync(o.cwd), []);
      if (!codex) {
        assert.deepEqual(o.allowedTools, []);
        assert.equal(o.sessionId, null);
        assert.equal(o.readOnly, true);
      }
      if (reject) return { status: 'failed', message: reject, output: '' };
      const model = o.requestedModel ?? o.model;
      const permit = await o.authorizeDispatch({ key: account, label: 'test@example.org' }, o.signal, undefined, model);
      if (!permit) return { status: 'cancelled', message: 'Denegado', output: '' };
      await o.waitForDispatch(o.signal);
      await beforeWrite?.();
      permit();
      o.beforeSend();
      sent.push(codex ? JSON.stringify({ request: o.prompt, ...(o.file && {document: { name: o.file, text: o.content }}) }) : o.prompt);
      o.onModel?.(model);
      return { status: 'completed', output: 'Texto de prueba.', effectiveModel: model,
        tokenUsage: { inputTokens: codex ? 120 : 80, outputTokens: 14, cachedInputTokens: 40, totalTokens: 134, usageKey: 'private' } };
    },
  };
  const { registerChatInbox } = await import('../../apps/desktop/src/main/governance/chat-inbox.ts');
  registerChatInbox({
    dataRoot, queue: new WorkQueueService(dataRoot), parent: () => parent,
    assertSender: value => assert.equal(value, 'inbox'), admission: () => () => {},
    project() { throw new Error('No debe entrar a un proyecto.'); },
    policy: { recordDelegationDecision(scope, decision) { decisions.push({ scope, decision }); } },
  });
  const { invoke } = globalThis.inboxFixture;
  const request = { id: randomUUID(), projectId: null, dispatchId: randomUUID(), text: 'Dame una idea.', client: 'codex' };
  for (const invalid of [{ projectRoot: dataRoot }, { sessionId: 'x' }, { file: 'nota.md' }, { command: 'x' }]) {
    await assert.rejects(invoke('send', { ...request, ...invalid }));
  }
  assert.deepEqual(await invoke('list'), []);
  assert.equal(dirs.length, 0);
  const first = await invoke('send', request);
  assert.equal(first.turns[0].status, 'completed', first.turns[0].error);
  assert.equal(first.turns[0].efficiency.inputTokens, 120);
  assert.equal(first.turns[0].efficiency.totalTokens, 134);
  assert.ok(!('usageKey' in first.turns[0].efficiency));
  assert.deepEqual(await invoke('send', request), first);
  const send = (override = {}) => invoke('send', { ...request, dispatchId: randomUUID(), ...override }).then(r => r.turns.at(-1));
  const second = await send({ client: 'claude', model: '', text: 'Ahora explícala.' });
  assert.equal(second.status, 'completed');
  assert.equal(second.efficiency.inputTokens, 120);
  assert.equal(second.efficiency.totalTokens, 134);
  assert.equal(second.efficiency.cachedTokens, 40);
  assert.doesNotMatch(sent[1], /usageKey|efficiency|inputTokens/);
  assert.deepEqual(reviews.map(r => r.content), sent);
  assert.match(sent[1], /Texto de prueba/);
  assert.ok(reviews.every(r => r.root === 'Sin acceso a archivos' && r.model && r.account.includes('test@example.org')));
  assert.ok(decisions.every(d => d.decision === 'allow-once' && !d.scope.targetPath));
  allow = false;
  const denied = await send();
  assert.match(denied.error, /No se autorizó/);
  assert.equal(decisions.at(-1).decision, 'deny');
  allow = true;
  revoke = true;
  assert.equal((await send()).status, 'failed');
  assert.equal(reviews.length, 4);
  reject = 'Codex cargó instrucciones externas. No se envió tu mensaje. ' +
    'Abre «Emparejar Codex» en el menú «Más» del chat para elegir las instrucciones y conectar tu cuenta.';
  assert.match((await send()).error, /Codex cargó instrucciones externas.*Emparejar Codex/);
  reject += ' Otra información';
  assert.doesNotMatch((await send()).error, /instrucciones externas|Otra información/);
  // Sin sesión se dice qué pasa y que no salió nada; el detalle del cliente no aparece.
  reject = 'Claude Code requiere una sesión activa de suscripción claude.ai antes de ejecutar. C:/privado';
  assert.equal((await send({ client: 'claude', model: '' })).error, 'Inicia sesión en Claude Code y vuelve a intentarlo. Tu mensaje no se envió.');
  assert.equal(sent.length, 2);
  assert.equal(dirs.length, 7);
  assert.equal(new Set(dirs).size, 7);
  assert.ok(dirs.every(dir => !existsSync(dir)));

  await t.test('recuerda el permiso por cuenta tras reiniciar, la revocación durante la espera bloquea el envío', async () => {
    const launch = () => {
      const policy = new PolicyBrokerService(dataRoot);
      registerChatInbox({
        dataRoot, queue: new WorkQueueService(dataRoot), parent: () => parent, policy,
        assertSender: () => {}, admission: () => () => {}, project() { throw new Error('Sin proyecto'); },
      });
      return policy;
    };
    const chat = randomUUID();
    const next = (text, optional = {}) => globalThis.inboxFixture.invoke('send', {
      ...request, dispatchId: randomUUID(), id: chat, text, ...optional,
    }).then(r => r.turns.at(-1));
    reject = undefined;
    revoke = false;
    allow = true;
    always = true;
    const policy = launch();
    assert.equal((await next('Dime un color')).status, 'completed');
    const {chatGrants, grants} = await policy.getSnapshot();
    assert.equal(chatGrants.length, 1);
    assert.equal(chatGrants[0].projectId, null);
    assert.deepEqual(grants, []);
    assert.doesNotMatch(JSON.stringify(chatGrants), /test@example|Dime un color|binding/);
    assert.equal(reviews.length, 5);
    always = false;
    allow = false;
    const reopened = launch();
    assert.equal((await next('Ahora una flor')).status, 'completed');
    assert.equal(reviews.length, 5);
    assert.match(sent.at(-1), /Dime un color/);
    account = '2'.repeat(64);
    assert.equal((await next('Otra cuenta')).status, 'failed');
    account = '1'.repeat(64);
    assert.equal((await next('Otro modelo', {model: 'otro'})).status, 'completed');
    assert.equal((await next('Otro proveedor', {client:'claude'})).status, 'failed');
    assert.equal(reviews.length, 7);
    const other = {id:randomUUID()};
    beforeWrite = async () => { await reopened.revokePermission({grantId:chatGrants[0].id}); };
    assert.equal((await next('Revisa de nuevo', other)).status, 'failed');
    assert.equal(reviews.length, 7);
    beforeWrite = undefined;
    assert.equal((await next('Tras retirar', other)).status, 'failed');
    assert.equal(reviews.length, 8);
    assert.equal(sent.length, 5);
    assert.deepEqual((await policy.getSnapshot()).chatGrants, []);
  });
});
