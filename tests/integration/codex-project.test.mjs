import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, readFileSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { quotaCheckpointPause } from '../../packages/core/src/quota-work.ts';
import { probeCodexModels, resolveCodexExecutable, runCodexAppServer } from '../../packages/agents/src/codex-app-server.ts';
import { CodexProjectService, readCodexDocument } from '../../packages/core/src/codex-project-service.ts';
import { AcpWorkspaceStore, writeProjectState } from '../../packages/storage/src/acp-workspace-store.ts';

function fakeServer(onTurn, {
  extraConfig = {},
  account = 'chatgpt',
  accountEmails = [],
  sandbox = 'readOnly',
  threadOverrides = {},
  userAgent = 'arconte/0.163.0 (Windows 10.0.26300; x86_64) unknown (arconte; 0.1.15)',
  models = null,
} = {}) {
  const requests = [];
  const cwd = tmpdir();
  let accountReads = 0;
  const start = args => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => child.emit('exit', 0);
    const send = message => child.stdout.write(JSON.stringify(message) + '\n');
    const event = (method, params) => send({ method, params: { threadId: 'thread', turnId: 'turn', ...params } });
    child.stdin = new Writable({
      write(line, _, callback) {
        const request = JSON.parse(line.toString());
        requests.push(request);
        queueMicrotask(() => {
          const respond = result => send({ id: request.id, result });
          switch (request.method) {
            case 'initialize': return respond({ userAgent });
            case 'config/read': return respond({ config: {
              features: Object.fromEntries(args.flatMap((arg, i) => arg === '--disable' || arg === '--enable'
                ? [[args[i + 1], arg === '--enable']] : [])),
              model_provider: 'openai', chatgpt_base_url: 'https://chatgpt.com/backend-api/',
              web_search: 'disabled', project_doc_max_bytes: 0, history: { persistence: 'none' }, notify: [],
              mcp_servers: { local: { enabled: !args.includes('mcp_servers.local.enabled=false') } }, ...extraConfig,
            } });
            case 'account/read': return respond({ account: { type: account, email: accountEmails[accountReads++] } });
            case 'model/list': {
              if (models === null) {
                return send({ id: request.id, error: { code: -32601, message: 'Method not found' } });
              }
              return respond(Array.isArray(models) ? { data: models } : models);
            }
            case 'thread/start': return respond({
              cwd,
              model: typeof request.params?.model === 'string' ? request.params.model : 'gpt-test',
              modelProvider: 'openai', approvalPolicy: 'never',
              sandbox: { type: sandbox, networkAccess: false }, instructionSources: [],
              thread: { id: 'thread', ephemeral: true },
              ...threadOverrides,
            });
            case 'turn/start': return onTurn({ respond, event, send, request });
            case 'turn/interrupt': {
              respond({});
              event('turn/completed', { turn: { id: 'turn', status: 'interrupted' } });
            }
          }
        });
        callback();
      },
    });
    return child;
  };
  return { start, cwd, requests };
}

function runFake(fake, signal = new AbortController().signal, extra = {}) {
  return runCodexAppServer({
    cwd: fake.cwd, start: fake.start, executable: 'unused', clientVersion: '0.1.14',
    file: 'lista.csv', content: 'Título\nRevisión', prompt: 'Cuenta las filas.', signal, onModel() {},
    ...extra,
  });
}

test('App Server verifies the read-only profile and accepts the selected turn even when events precede the RPC response', async () => {
  const fake = fakeServer(({ respond, event, request }) => {
    assert.deepEqual(request.params.environments, []);
    assert.deepEqual(request.params.sandboxPolicy, { type: 'readOnly', networkAccess: false });
    assert.deepEqual(JSON.parse(request.params.input[0].text), {
      request: 'Cuenta las filas.', document: { name: 'lista.csv', text: 'Título\nRevisión' },
    });
    event('item/completed', { turnId: 'other', item: { type: 'agentMessage', id: 'x', text: 'Otro turno' } });
    event('item/completed', { item: { type: 'agentMessage', id: '1', text: 'Una fila.' } });
    event('turn/completed', { turn: { id: 'turn', status: 'completed' } });
    respond({ turn: { id: 'turn' } });
  });
  assert.deepEqual(await runFake(fake), { status: 'completed', threadId: 'thread', turnId: 'turn', message: null, output: 'Una fila.' });
  assert.equal(fake.requests.filter(request => request.method === 'initialize').length, 2);
  assert.equal(fake.requests.filter(request => request.method === 'turn/start').length, 1);
});

test('El mensaje para Codex no arrastra la lista de skills instaladas en el equipo', async () => {
  const fake = fakeServer(({ respond, event }) => {
    event('item/completed', { item: { type: 'agentMessage', id: '1', text: 'Una fila.' } });
    event('turn/completed', { turn: { id: 'turn', status: 'completed' } });
    respond({ turn: { id: 'turn' } });
  });
  const starts = [];
  const result = await runFake({ ...fake, start: args => { starts.push(args); return fake.start(args); } });
  assert.equal(result.status, 'completed');
  // El último proceso es el que recibe el mensaje: el primero solo lee la configuración.
  const settings = starts.at(-1).filter((arg, i, args) => args[i - 1] === '-c' && arg.startsWith('skills.'));
  assert.deepEqual(settings, ['skills.include_instructions=false'],
    'Codex sumaría a cada mensaje la lista de todas las skills del equipo, estén o no activas en ARCONTE.');
});

test('El adaptador real de Equipo solo conserva mensajes visibles del turno verificado al aceptar la pausa por cuota', async t => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'arconte-quota-team-native-'));
  const module = source => ({ url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true });
  const hooks = registerHooks({ resolve(id, ctx, next) {
    if (id === 'electron') return module('export const app={isPackaged:true,getPath:()=>""}');
    if (ctx.parentURL?.includes('/governance/') && id.endsWith('/cli-agent-project.ts')) return module('export const resolveCliExecutable=()=>null');
    if (ctx.parentURL?.includes('/governance/') && id.endsWith('/codex-app-server.ts')) {
      return module('export const resolveCodexExecutable=()=>process.execPath;export const runCodexAppServer=o=>globalThis.quotaTeamNative(o)');
    }
    return next(id, ctx);
  } });
  t.after(() => { hooks.deregister(); delete globalThis.quotaTeamNative; rmSync(dataRoot, { recursive: true, force: true }); });
  const { createDesktopTeamExecutor } = await import('../../apps/desktop/src/main/governance/team-executor.ts');
  const executor = createDesktopTeamExecutor(dataRoot, 'test', async () => () => {});
  for (const [reason, visible, expected] of [
    [quotaCheckpointPause, 'Respuesta comprobada.', 'Respuesta comprobada.\n\nFragmento visible'],
    [new Error(quotaCheckpointPause.message), 'Respuesta comprobada.', ''],
    [quotaCheckpointPause, 'Informe listo para fixture@arconte.invalid.', 'Informe listo para [REDACTED:EMAIL].\n\nFragmento visible'],
    [quotaCheckpointPause, 'password' + '=prueba-interna', ''],
  ]) {
    const controller = new AbortController();
    const fake = fakeServer(({ respond, event }) => {
      respond({ turn: { id: 'turn' } });
      event('item/completed', { turnId: 'ajeno', item: { type: 'agentMessage', id: 'foreign', text: 'Otro turno' } });
      event('item/completed', { item: { type: 'reasoning', id: 'r', text: 'Razonamiento privado' } });
      event('item/completed', { item: { type: 'agentMessage', id: '1', text: visible } });
      event('item/started', { item: { type: 'agentMessage', id: '2' } });
      event('item/agentMessage/delta', { itemId: '2', delta: 'Fragmento visible' });
      setImmediate(() => controller.abort(reason));
    }, { accountEmails: ['fixture@arconte.invalid', 'fixture@arconte.invalid'], models: [{ id: 'gpt-test', isDefault: true }] });
    globalThis.quotaTeamNative = options => runCodexAppServer({ ...options, start: fake.start, cwd: fake.cwd });
    const result = await executor({ agentId: 'codex', model: 'gpt-test', role: 'verifier', readOnly: true, runId: 'r',
      workstreamId: null, projectId: 'p', projectRoot: dataRoot, prompt: 'Verifica', contextMarkdown: 'Fuente', signal: controller.signal });
    assert.equal(result.status, 'cancelled', result.error);
    assert.equal(result.output, expected);
    assert.equal(result.sessionId, 'thread');
    assert.equal(result.effectiveModel, 'gpt-test');
    assert.equal(result.criteriaVerdicts, undefined);
  }
});

test('App Server never receives the document under a billed account, inherited tool, or incompatible sandbox', async () => {
  for (const options of [
    { account: 'apiKey' },
    { extraConfig: { mcp_servers: { local: { enabled: true } } } },
    { sandbox: 'workspaceWrite' },
    { userAgent: 'arconte/0.162.0 (Windows 10.0.26300; x86_64) unknown (arconte; 0.1.15)' },
  ]) {
    const fake = fakeServer(() => assert.fail('A turn should not have been sent'), options);
    const result = await runFake(fake);
    assert.equal(result.status, 'failed');
    assert.equal(result.threadId, null, 'No se puede reanudar un hilo cuyo aislamiento no fue verificado');
    assert.equal(fake.requests.some(request => JSON.stringify(request).includes('Título')), false);
  }
});

test('Codex distingue instrucciones externas de una comprobación incompleta sin enviar ni exponer contenido', async () => {
  const prompt = 'Explica el objetivo de este proyecto ficticio.';
  const file = 'recordatorio.md';
  const content = 'Texto reservado de la muestra';
  const privateSource = join(tmpdir(), 'nombre-privado', 'AGENTS.md');
  for (const [threadOverrides, expected] of [
    [{ instructionSources: [privateSource] }, /Codex cargó instrucciones externas.*Emparejar Codex/],
    [{ instructionSources: undefined }, /no confirmó.*instrucciones/i],
    [{ instructionSources: 'desconocido' }, /no confirmó.*instrucciones/i],
    [{ instructionSources: [null] }, /no confirmó.*instrucciones/i],
    [{ instructionSources: [''] }, /no confirmó.*instrucciones/i],
    [{ sandbox: { type: 'readOnly', networkAccess: true } }, /sin acceso a la red/],
    [{ approvalPolicy: 'on-request' }, /solo lectura/],
    [{ cwd: join(tmpdir(), 'nombre-privado') }, /carpeta/],
    [{ thread: { id: 'thread', ephemeral: false } }, /sesión/],
    [{ modelProvider: 'otro' }, /proveedor/],
  ]) {
    for (const attached of [false, true]) {
      const unexpected = () => assert.fail('No debe iniciar ni registrar un turno');
      const fake = fakeServer(unexpected, {
        threadOverrides, userAgent: 'arconte/0.178.0-alpha.5 (Windows)',
        models: [{ id: 'fixture-default', isDefault: true }],
        accountEmails: ['prueba@arconte.invalid'],
      });
      const result = await runFake(fake, undefined, {
        prompt, file: attached ? file : '', content: attached ? content : '',
        authorizeDispatch: async () => () => {}, onIdentity: unexpected,
        onModel: unexpected, beforeSend: unexpected,
      });
      assert.equal(result.status, 'failed');
      assert.match(result.message, expected);
      assert.match(result.message, /No se envió tu mensaje/);
      assert.doesNotMatch(result.message, /nombre-privado|documento|recordatorio|AGENTS\.md/i);
      assert.equal(result.threadId, null);
      assert.equal(result.turnId, null);
      assert.equal(fake.requests.at(-1).method, 'thread/start');
      assert.ok([prompt, file, content].every(value => !JSON.stringify(fake.requests).includes(value)));
    }
  }
});

test('Codex envía la consulta sin documento exactamente una vez con el perfil de lectura verificado', async () => {
  const prompt = '¿De qué trata el proyecto?';
  const fake = fakeServer(({ respond, event, request }) => {
    assert.deepEqual(JSON.parse(request.params.input[0].text), { request: prompt });
    assert.deepEqual(request.params.sandboxPolicy, { type: 'readOnly', networkAccess: false });
    respond({ turn: { id: 'turn' } });
    event('item/completed', { item: { type: 'agentMessage', id: '1', text: '¿Puedes compartir el README?' } });
    event('turn/completed', { turn: { id: 'turn', status: 'completed' } });
  }, {
    userAgent: 'arconte/0.178.0-alpha.5 (Windows)', models: [{ id: 'fixture-default', isDefault: true }],
    accountEmails: ['prueba@arconte.invalid', 'prueba@arconte.invalid'],
  });
  const result = await runFake(fake, undefined, { prompt, file: '', content: '', authorizeDispatch: async () => () => {} });
  assert.equal(result.status, 'completed');
  assert.equal(fake.requests.filter(r => r.method === 'turn/start').length, 1);
  assert.equal(fake.requests.filter(r => r.method === 'account/read').length, 2);
});

test('El turno compartido de Codex requiere autorización y un perfil efímero de lectura sin red', async () => {
  const authorizeDispatch = async () => () => {};
  for (const extra of [{}, { authorizeDispatch, allowNetwork: true }, { authorizeDispatch, ephemeral: false },
    { authorizeDispatch, sandboxMode: 'workspace-write' }]) {
    const fake = fakeServer(() => assert.fail('No se autorizó un turno'));
    const result = await runFake(fake, new AbortController().signal, {
      waitForDispatch: async () => assert.fail('No se habilita el grupo'), ...extra,
    });
    assert.equal(result.status, 'failed');
    assert.match(result.message, /grupo/);
    assert.deepEqual(fake.requests, []);
  }
});

test('Codex consulta el broker para la cuenta activa y verifica la misma cuenta antes de enviar', async () => {
  const email = 'cuenta@arconte.invalid';
  for (const { allow, secondEmail, status, revoked, wait } of [
    { allow: false, secondEmail: email, status: 'cancelled' },
    { allow: true, secondEmail: 'otra@arconte.invalid', status: 'failed' },
    { allow: true, secondEmail: email, status: 'failed', revoked: true },
    { allow: true, secondEmail: email, status: 'failed', wait: 'deny' },
    { allow: true, secondEmail: email, status: 'failed', wait: 'change' },
    { allow: true, secondEmail: email, status: 'completed', wait: 'release' },
    { allow: true, secondEmail: email, status: 'completed' },
  ]) {
    const fake = fakeServer(({ event, respond }) => {
      event('item/completed', { item: { type: 'agentMessage', id: '1', text: 'Resultado autorizado.' } });
      event('turn/completed', { turn: { id: 'turn', status: 'completed' } });
      respond({ turn: { id: 'turn' } });
    }, { accountEmails: [email, secondEmail, wait === 'change' ? 'otra@arconte.invalid' : email],
      models: [{ id: 'fixture-default', isDefault: true }] });
    let asks = 0;
    let checks = 0;
    let waiting = 0;
    const result = await runFake(fake, new AbortController().signal, {
      waitForDispatch: wait ? async signal => {
        waiting++;
        assert.equal(signal.aborted, false);
        assert.equal(fake.requests.filter(request => request.method === 'account/read').length, 2);
        assert.equal(fake.requests.some(request => request.method === 'turn/start'), false);
        if (wait === 'deny') throw new Error('No se pudo preparar el grupo.');
      } : undefined,
      async authorizeDispatch(account, _signal, _destination, model) {
        asks++;
        assert.equal(account.label, email);
        assert.equal(model, 'fixture-default');
        assert.match(account.key, /^[a-f0-9]{64}$/);
        return allow ? () => {
          if (++checks === 2 && revoked) throw new Error('Permiso revocado.');
        } : null;
      },
    });
    assert.equal(result.status, status, result.message ?? undefined);
    assert.equal(asks, 1);
    assert.equal(waiting, wait ? 1 : 0);
    assert.equal(fake.requests.some(request => request.method === 'turn/start'), status === 'completed');
    if (!allow) assert.equal(fake.requests.some(request => request.method === 'thread/start'), false);
  }
});

test('the broker-authorized default model cannot be rerouted during a turn', async () => {
  const fake = fakeServer(({ respond, event }) => {
    respond({ turn: { id: 'turn' } });
    event('model/rerouted', { toModel: 'other-model' });
    event('item/completed', { item: { type: 'agentMessage', id: 'a', text: 'Respuesta de otro modelo' } });
    event('turn/completed', { turn: { id: 'turn', status: 'completed' } });
  }, { models: [{ id: 'approved-model', isDefault: true }] });
  const result = await runFake(fake, undefined, {
    authorizeDispatch: async (_account, _signal, _target, model) => {
      assert.equal(model, 'approved-model');
      return () => {};
    },
  });
  assert.equal(result.status, 'interrupted');
  assert.match(result.message, /approved-model.*other-model/);
  assert.equal(result.output, '');
});

test('a missing or empty catalog reports the verified account and no confirmed model to the broker', async () => {
  const email = 'cuenta@arconte.invalid';
  for (const models of [null, []]) {
    const fake = fakeServer(() => assert.fail('No se autorizó ningún envío'), { models, accountEmails: [email] });
    const result = await runFake(fake, undefined, { authorizeDispatch: async (account, _signal, _target, model) => {
      assert.equal(account.label, email);
      assert.equal(model, undefined);
      return null;
    } });
    assert.equal(result.status, 'cancelled');
    assert.equal(fake.requests.some(request => request.method === 'thread/start'), false);
  }
});

test('App Server accepts both real arconte/0.163.x and legacy Codex Desktop/0.163.x userAgents', async () => {
  for (const userAgent of [
    'arconte/0.163.0 (Windows 10.0.26300; x86_64) unknown (arconte; 0.1.15)',
    'Codex Desktop/0.163.0 (Windows)',
  ]) {
    const fake = fakeServer(
      ({ event, respond }) => {
        event('item/completed', { item: { type: 'agentMessage', id: '1', text: 'OK handshake.' } });
        event('turn/completed', { turn: { id: 'turn', status: 'completed' } });
        respond({ turn: { id: 'turn' } });
      },
      { userAgent },
    );
    assert.deepEqual(await runFake(fake), { status: 'completed', threadId: 'thread', turnId: 'turn', message: null, output: 'OK handshake.' });
  }
});

test('App Server resolves incompatible configured model via model/list default and formats model_not_found clearly', async () => {
  const observedModels = [];
  const fallbackFake = fakeServer(
    ({ event, respond }) => {
      event('item/completed', { item: { type: 'agentMessage', id: '1', text: 'Completado con modelo compatible.' } });
      event('turn/completed', { turn: { id: 'turn', status: 'completed' } });
      respond({ turn: { id: 'turn' } });
    },
    {
      extraConfig: { model: 'gpt-6.2-sol' },
      models: [
        { id: 'gpt-6.1-sol', model: 'gpt-6.1-sol', isDefault: false },
        { id: 'gpt-6.1-terra', model: 'gpt-6.1-terra', isDefault: true },
      ],
    },
  );
  const fallbackResult = await runCodexAppServer({
    cwd: fallbackFake.cwd,
    start: fallbackFake.start,
    executable: 'unused',
    clientVersion: '0.1.15',
    file: 'lista.csv',
    content: 'Título\nRevisión',
    prompt: 'Cuenta las filas.',
    signal: new AbortController().signal,
    onModel(model) { observedModels.push(model); },
  });
  assert.deepEqual(fallbackResult, {
    threadId: 'thread',
    turnId: 'turn',
    status: 'completed',
    message: null,
    output: 'Completado con modelo compatible.',
  });
  const threadStartReq = fallbackFake.requests.find(r => r.method === 'thread/start');
  assert.equal(threadStartReq.params.model, 'gpt-6.1-terra');
  assert.deepEqual(observedModels, ['gpt-6.1-terra']);

  // Tambien soporta formato { models: [...] } cuando no trae isDefault (toma el primero)
  const modelsObjectFake = fakeServer(
    ({ event, respond }) => {
      event('item/completed', { item: { type: 'agentMessage', id: '1', text: 'OK models.' } });
      event('turn/completed', { turn: { id: 'turn', status: 'completed' } });
      respond({ turn: { id: 'turn' } });
    },
    {
      extraConfig: { model: 'gpt-6.2-sol' },
      models: { models: [{ id: 'gpt-6.1-sol' }] },
    },
  );
  assert.equal((await runFake(modelsObjectFake)).output, 'OK models.');
  assert.equal(modelsObjectFake.requests.find(r => r.method === 'thread/start').params.model, 'gpt-6.1-sol');

  // Captura ProtocolError si model/list no existe y formatea model_not_found en turn/completed
  const errorFake = fakeServer(
    ({ event, respond }) => {
      respond({ turn: { id: 'turn' } });
      event('turn/completed', {
        turn: {
          id: 'turn',
          status: 'failed',
          error: { message: "The 'gpt-6.2-sol' model is not supported when using Codex with a ChatGPT account." },
        },
      });
    },
    { extraConfig: { model: 'gpt-6.2-sol' }, models: null },
  );
  const errorResult = await runFake(errorFake);
  assert.equal(errorResult.status, 'failed');
  assert.equal(
    errorResult.message,
    'El modelo configurado en Codex no es compatible con tu cuenta ChatGPT. Selecciona un modelo compatible en Codex.',
  );
});

test('an incomplete or unknown terminal status never confirms the durable operation', async () => {
  for (const status of [undefined, 'inProgress', 'unknown']) {
    const fake = fakeServer(({ respond, event }) => {
      respond({ turn: { id: 'turn' } });
      event('turn/completed', { turn: { id: 'turn', status } });
    });
    assert.equal((await runFake(fake)).status, 'interrupted');
  }
});

test('a turn/start RPC error confirms rejection only for invalid requests, methods or parameters', async () => {
  for (const [code, expected] of [[-32603, 'interrupted'], [-32000, 'interrupted'], [-32602, 'failed'], [-32601, 'failed'], [-32600, 'failed']]) {
    const fake = fakeServer(({ request, send }) => send({ id: request.id, error: { code, message: 'Error de prueba' } }));
    assert.equal((await runFake(fake)).status, expected);
    assert.equal(fake.requests.filter(r => r.method === 'turn/start').length, 1);
  }
});

test('conflicting turn ids never attribute another completion to the selected turn', async () => {
  for (const [top, nested] of [['turn', 'other'], ['other', 'turn']]) {
    const fake = fakeServer(({ respond, event }) => {
      respond({ turn: { id: 'turn' } });
      event('item/completed', { item: { type: 'agentMessage', id: 'm', text: 'Partial' } });
      event('turn/completed', { turnId: top, turn: { id: nested, status: 'completed' } });
    });
    const result = await runFake(fake);
    assert.equal(result.status, 'interrupted');
    assert.equal(result.output, '');
  }
});

test('App Server confirms cancellation for the selected turn and refuses unexpected tool requests', async () => {
  const stop = new AbortController();
  const cancelled = fakeServer(({ respond }) => { stop.abort(); respond({ turn: { id: 'turn' } }); });
  const stopped = await runFake(cancelled, stop.signal);
  assert.equal(stopped.status, 'cancelled');
  assert.equal(stopped.threadId, 'thread');
  assert.equal(cancelled.requests.filter(request => request.method === 'turn/interrupt').length, 1);
  const blocked = fakeServer(({ respond, send }) => {
    respond({ turn: { id: 'turn' } });
    send({ id: 'tool-request', method: 'item/commandExecution/requestApproval', params: {} });
  });
  const interrupted = await runFake(blocked);
  assert.equal(interrupted.status, 'interrupted');
  assert.equal(interrupted.threadId, 'thread');
  assert.equal(blocked.requests.find(request => request.id === 'tool-request').error.code, -32601);
});

test('Project task preserves Unicode and its result after reopen, rejects invalid documents, and never replays an interrupted run', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-codex-test-'));
  try {
    const project = join(root, 'Proyección');
    mkdirSync(project);
    writeFileSync(join(project, 'Órdenes.csv'), 'estado\nRevisión');
    writeFileSync(join(project, 'grande.txt'), Buffer.alloc(65537, 'X'));
    writeFileSync(join(project, 'binario.txt'), Buffer.from([0xff, 0xff]));
    writeFileSync(join(root, 'privado.txt'), 'No compartir');
    const workspace = new AcpWorkspaceStore(root);
    workspace.state.projects.push({ id: 'p', name: 'Proyección', root: project, createdAt: new Date().toISOString(),
      requestedModel: null, confirmedModel: null, agentVersion: null, executablePath: null, preferences: {} });
    workspace.save();
    assert.throws(() => readCodexDocument(project, '../privado.txt'), /dentro del proyecto/);
    assert.throws(() => readCodexDocument(project, 'grande.txt'), /64 KB/);
    assert.throws(() => readCodexDocument(project, 'binario.txt'), /UTF-8/);
    const before = readFileSync(workspace.path);
    let invocations = 0;
    const options = { dataRoot: root, executable: process.execPath, clientVersion: '0.1.14',
      async execute(input) {
        invocations++;
        assert.equal(input.content, 'estado\nRevisión');
        assert.notEqual(input.cwd, project);
        input.onModel('gpt-test', '0.163.0');
        return { status: 'completed', output: 'Revisión aprobada.', message: null };
      },
    };
    const service = new CodexProjectService(options);
    service.run({ projectId: 'p', file: 'Órdenes.csv', prompt: '¿Cuál es el estado?' });
    assert.throws(() => service.run({ projectId: 'p', file: 'Órdenes.csv', prompt: 'Otra' }), /en curso/);
    await new Promise(setImmediate);
    await service.close();
    const reopened = new CodexProjectService(options);
    const saved = reopened.snapshot('p').runs[0];
    assert.equal(saved.status, 'completed');
    assert.equal(saved.output, 'Revisión aprobada.');
    assert.equal(saved.model, 'gpt-test');
    assert.deepEqual(readFileSync(workspace.path), before);
    writeProjectState(join(root, 'codex', 'project-runs-v1.json'), { version: 1, runs: [{ ...saved, status: 'running', output: '' }] });
    assert.equal(new CodexProjectService(options).snapshot('p').runs[0].status, 'interrupted');
    assert.equal(invocations, 1);

    const directService = new CodexProjectService({
      dataRoot: root, executable: process.execPath, clientVersion: '0.1.14',
      async execute(input) {
        assert.equal(input.file, '');
        assert.equal(input.content, '');
        assert.equal(input.prompt, 'Consulta general sin archivo');
        input.onModel('gpt-test', '0.163.0');
        return { status: 'completed', output: 'Respuesta directa.', message: null };
      },
    });
    directService.run({ projectId: 'p', file: '', prompt: 'Consulta general sin archivo' });
    await new Promise(setImmediate);
    await directService.close();
    assert.equal(directService.snapshot('p').runs[0].output, 'Respuesta directa.');
    assert.equal(directService.snapshot('p').runs[0].file, '');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('App Server accepts Codex 0.169.1, sends requestedModel, rejects unknown models fail-closed, and separates requestedModel on reroute', async () => {
  for (const userAgent of [
    'arconte/0.169.1 (Windows 10.0.26300; x86_64) unknown (arconte; 0.1.16)',
    'Codex Desktop/0.169.1 (Windows)',
    'arconte/0.170.0 (Windows)',
  ]) {
    const fake = fakeServer(
      ({ event, respond }) => {
        event('item/completed', { item: { type: 'agentMessage', id: '1', text: 'OK 0.169+.' } });
        event('turn/completed', { turn: { id: 'turn', status: 'completed' } });
        respond({ turn: { id: 'turn' } });
      },
      { userAgent },
    );
    assert.deepEqual(await runFake(fake), { status: 'completed', threadId: 'thread', turnId: 'turn', message: null, output: 'OK 0.169+.' });
  }

  for (const userAgent of [
    'arconte/0.162.0 (Windows 10.0.26300; x86_64)',
    'Codex Desktop/0.162.9 (Windows)',
  ]) {
    const fake = fakeServer(() => assert.fail('Should reject < 0.163 before turn'), { userAgent });
    const rejected = await runFake(fake);
    assert.equal(rejected.status, 'failed');
    assert.match(rejected.message ?? '', /0\.163 o superior/);
  }

  // requestedModel: 'gpt-6.2-astra' se envía explícitamente en thread/start y conserva modelo observado si hay model/rerouted
  const observed = [];
  const selectedFake = fakeServer(
    ({ event, respond }) => {
      event('model/rerouted', { toModel: 'gpt-6.1-terra' });
      event('item/completed', { item: { type: 'agentMessage', id: '1', text: 'Astra rerouted cleanly.' } });
      event('turn/completed', { turn: { id: 'turn', status: 'completed' } });
      respond({ turn: { id: 'turn' } });
    },
    {
      userAgent: 'arconte/0.169.1 (Windows)',
      extraConfig: { model: 'gpt-6.1-terra' },
      models: [
        { id: 'gpt-6.2-astra', model: 'gpt-6.2-astra', displayName: 'GPT 6.2 Astra', isDefault: false },
        { id: 'gpt-6.1-terra', model: 'gpt-6.1-terra', displayName: 'GPT 6.1 Terra', isDefault: true },
        { id: 'gpt-hidden', model: 'gpt-hidden', hidden: true },
      ],
    },
  );
  const astraResult = await runFake(selectedFake, new AbortController().signal, {
    requestedModel: 'gpt-6.2-astra',
    onModel(model) { observed.push(model); },
  });
  assert.equal(astraResult.status, 'completed');
  assert.equal(selectedFake.requests.find(r => r.method === 'thread/start').params.model, 'gpt-6.2-astra');
  assert.deepEqual(observed, ['gpt-6.2-astra', 'gpt-6.1-terra']);

  // requestedModel inexistente, oculto, sin model/list o con formato inseguro falla cerrado sin thread/start ni turn/start
  for (const [requestedModel, models] of [
    ['gpt-inexistente', [{ id: 'gpt-6.2-astra', model: 'gpt-6.2-astra', isDefault: true }]],
    ['gpt-hidden', [{ id: 'gpt-hidden', model: 'gpt-hidden', hidden: true }, { id: 'gpt-6.2-astra', isDefault: true }]],
    ['gpt-6.2-astra', null],
    ['-c evil', [{ id: 'gpt-6.2-astra', isDefault: true }]],
    ['modelo con espacio', [{ id: 'gpt-6.2-astra', isDefault: true }]],
  ]) {
    const blocked = fakeServer(() => assert.fail('A turn should never start when requestedModel is rejected'), {
      userAgent: 'arconte/0.169.1 (Windows)',
      models,
    });
    const failed = await runFake(blocked, new AbortController().signal, { requestedModel });
    assert.equal(failed.status, 'failed');
    assert.equal(blocked.requests.some(r => r.method === 'thread/start' || r.method === 'turn/start'), false);
    assert.equal(blocked.requests.some(r => JSON.stringify(r).includes('Título')), false);
  }
});

test('probeCodexModels reads visible models and effectiveDefaultModel without opening threads or turns', async () => {
  const probeFake = fakeServer(
    () => assert.fail('probeCodexModels must not invoke turn/start'),
    {
      userAgent: 'arconte/0.169.1 (Windows 10.0.26300; x86_64)',
      extraConfig: { model: 'gpt-obsoleto' },
      models: [
        { id: 'gpt-6.2-astra', model: 'gpt-6.2-astra', displayName: 'GPT 6.2 Astra', isDefault: true },
        { id: 'gpt-6.1-terra', model: 'gpt-6.1-terra', isDefault: false },
        { id: 'internal-only', model: 'internal-only', hidden: true },
      ],
    },
  );
  const catalog = await probeCodexModels({
    executable: 'unused',
    cwd: probeFake.cwd,
    clientVersion: '0.1.16',
    start: probeFake.start,
  });
  assert.equal(catalog.cliVersion, '0.169.1');
  assert.equal(catalog.effectiveDefaultModel, 'gpt-6.2-astra');
  assert.deepEqual(catalog.models, [
    { id: 'gpt-6.2-astra', model: 'gpt-6.2-astra', displayName: 'GPT 6.2 Astra', isDefault: true },
    { id: 'gpt-6.1-terra', model: 'gpt-6.1-terra', isDefault: false },
  ]);
  assert.deepEqual(
    probeFake.requests.map(r => r.method),
    ['initialize', 'initialized', 'account/read', 'config/read', 'model/list'],
  );

  // Acepta sufijos prerelease (>=0.163) y versiones mayores >=1.0.0
  const prereleaseFake = fakeServer(() => assert.fail('No turn'), { userAgent: 'arconte/0.171.0-alpha.13 (Windows 10.0.26300; x86_64)' });
  const prereleaseCatalog = await probeCodexModels({
    executable: 'unused',
    cwd: prereleaseFake.cwd,
    clientVersion: '0.1.16',
    start: prereleaseFake.start,
  });
  assert.equal(prereleaseCatalog.cliVersion, '0.171.0-alpha.13');

  const majorFake = fakeServer(() => assert.fail('No turn'), { userAgent: 'Codex Desktop/1.0.0 (Windows)' });
  const majorCatalog = await probeCodexModels({
    executable: 'unused',
    cwd: majorFake.cwd,
    clientVersion: '0.1.16',
    start: majorFake.start,
  });
  assert.equal(majorCatalog.cliVersion, '1.0.0');

  // Rechaza cuenta apiKey y versión 0.162.9
  const apiKeyFake = fakeServer(() => assert.fail('No turn'), { account: 'apiKey', userAgent: 'arconte/0.169.1 (Windows)' });
  await assert.rejects(
    () => probeCodexModels({ executable: 'unused', cwd: apiKeyFake.cwd, clientVersion: '0.1.16', start: apiKeyFake.start }),
    /ChatGPT/,
  );
  const oldCliFake = fakeServer(() => assert.fail('No turn'), { userAgent: 'arconte/0.162.9 (Windows)' });
  await assert.rejects(
    () => probeCodexModels({ executable: 'unused', cwd: oldCliFake.cwd, clientVersion: '0.1.16', start: oldCliFake.start }),
    /0\.163 o superior/,
  );
});

test('CodexProjectService caches listModels, rejects unknown model fail-closed, and persists requestedModel separately from rerouted model', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-codex-models-'));
  try {
    const project = join(root, 'Proyecto Modelos');
    mkdirSync(project);
    const workspace = new AcpWorkspaceStore(root);
    workspace.state.projects.push({
      id: 'p1', name: 'Proyecto Modelos', root: project, createdAt: new Date().toISOString(),
      requestedModel: null, confirmedModel: null, agentVersion: null, executablePath: null, preferences: {},
    });
    workspace.save();

    // Sin ejecutable disponible devuelve catálogo vacío
    const unavailable = new CodexProjectService({
      dataRoot: root,
      executable: join(root, 'missing-codex.exe'),
      clientVersion: '0.1.16',
    });
    assert.deepEqual(await unavailable.listModels(), { models: [], effectiveDefaultModel: null, cliVersion: null });

    let probeCalls = 0;
    let execCalls = 0;
    const serviceOptions = {
      dataRoot: root,
      executable: process.execPath,
      clientVersion: '0.1.16',
      async probeModels() {
        probeCalls++;
        return {
          models: [
            { id: 'gpt-6.2-astra', model: 'gpt-6.2-astra', displayName: 'GPT 6.2 Astra', isDefault: false },
            { id: 'gpt-6.1-terra', model: 'gpt-6.1-terra', displayName: 'GPT 6.1 Terra', isDefault: true },
          ],
          effectiveDefaultModel: 'gpt-6.1-terra',
          cliVersion: '0.169.1',
        };
      },
      async execute(input) {
        execCalls++;
        assert.equal(input.requestedModel, 'gpt-6.2-astra');
        input.onModel('gpt-6.1-terra', '0.169.1');
        return { status: 'completed', output: 'Rerouted answer.', message: null };
      },
    };
    const service = new CodexProjectService(serviceOptions);

    // Rechaza modelo inexistente antes de invocar execute
    await assert.rejects(
      () => service.run({ projectId: 'p1', file: '', prompt: 'Prueba', model: 'gpt-inexistente' }),
      /no está disponible/,
    );
    assert.equal(execCalls, 0);
    assert.equal(probeCalls, 1);

    // La segunda consulta de catálogo reutiliza caché de 30 s
    const cachedCatalog = await service.listModels();
    assert.equal(cachedCatalog.cliVersion, '0.169.1');
    assert.equal(probeCalls, 1);

    // Ejecuta con modelo válido y registra requestedModel distinto de model observado tras reroute
    await service.run({ projectId: 'p1', file: '', prompt: 'Usa Astra', model: 'gpt-6.2-astra' });
    await new Promise(setImmediate);
    await service.close();
    assert.equal(execCalls, 1);

    const reopened = new CodexProjectService(serviceOptions);
    const saved = reopened.snapshot('p1').runs[0];
    assert.equal(saved.requestedModel, 'gpt-6.2-astra');
    assert.equal(saved.model, 'gpt-6.1-terra');
    assert.equal(saved.serverVersion, '0.169.1');
    assert.equal(saved.output, 'Rerouted answer.');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('resolveCodexExecutable enforces priority CODEX_BIN -> config.toml -> LOCALAPPDATA and rejects comments, UNC, and junctions', () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-codex-resolve-'));
  const junctions = [];
  try {
    const fakeHome = join(root, 'home');
    const codexDir = join(fakeHome, '.codex');
    const configPath = join(codexDir, 'config.toml');
    const overrideDir = join(root, 'override-bin');
    const resourcesDir = join(root, 'OpenAI.Codex', 'app', 'resources');
    const cuaDir = join(resourcesDir, 'cua_node', 'bin');
    const localAppData = join(root, 'local-app-data');
    const localBinDir = join(localAppData, 'Programs', 'OpenAI', 'Codex', 'bin');

    mkdirSync(codexDir, { recursive: true });
    mkdirSync(overrideDir, { recursive: true });
    mkdirSync(cuaDir, { recursive: true });
    mkdirSync(localBinDir, { recursive: true });

    const binCodex = join(overrideDir, 'codex.exe');
    const configCodex = join(resourcesDir, 'codex.exe');
    const otherExe = join(resourcesDir, 'other.exe');
    const notifyExe = join(cuaDir, 'codex-computer-use.exe');
    const localCodex = join(localBinDir, 'codex.exe');
    for (const file of [binCodex, configCodex, otherExe, notifyExe, localCodex]) {
      writeFileSync(file, 'stub', 'utf8');
    }

    // 1. CODEX_BIN tiene prioridad sobre config.toml y LOCALAPPDATA
    writeFileSync(configPath, `CODEX_CLI_PATH = '${configCodex}'\n`, 'utf8');
    assert.equal(
      resolveCodexExecutable({ env: { CODEX_BIN: binCodex, LOCALAPPDATA: localAppData }, homeDir: fakeHome }),
      binCodex,
    );

    // 2. CODEX_CLI_PATH en config.toml tiene prioridad sobre notify y LOCALAPPDATA
    assert.equal(
      resolveCodexExecutable({ env: { LOCALAPPDATA: localAppData }, homeDir: fakeHome }),
      configCodex,
    );

    // 3. Fallback a notify -> app\resources\codex.exe
    const escapedNotify = notifyExe.replace(/\\/g, '\\\\');
    writeFileSync(configPath, `notify = [\n  "${escapedNotify}", "turn-ended"\n]\n`, 'utf8');
    assert.equal(
      resolveCodexExecutable({ env: { LOCALAPPDATA: localAppData }, homeDir: fakeHome }),
      configCodex,
    );

    // 4. Ignora comentarios #, rechaza UNC y archivos distintos de codex.exe -> cae a LOCALAPPDATA
    writeFileSync(
      configPath,
      [
        `# CODEX_CLI_PATH = '${binCodex}'`,
        `other = 'ignorado' # CODEX_CLI_PATH = '${binCodex}'`,
        `CODEX_CLI_PATH = "\\\\\\\\evil\\\\share\\\\codex.exe"`,
        `[mcp_servers.a.env]`,
        `CODEX_CLI_PATH = '${otherExe}'`,
      ].join('\n'),
      'utf8',
    );
    assert.equal(
      resolveCodexExecutable({ env: { CODEX_BIN: '\\\\evil\\share\\codex.exe', LOCALAPPDATA: localAppData }, homeDir: fakeHome }),
      localCodex,
    );

    // 5. Rechaza junctions/symlinks en CODEX_BIN, config.toml y LOCALAPPDATA
    const linkedResources = join(root, 'linked-resources');
    symlinkSync(resourcesDir, linkedResources, process.platform === 'win32' ? 'junction' : 'dir');
    junctions.push(linkedResources);
    writeFileSync(configPath, `CODEX_CLI_PATH = '${join(linkedResources, 'codex.exe')}'\n`, 'utf8');
    assert.equal(
      resolveCodexExecutable({
        env: { CODEX_BIN: join(linkedResources, 'codex.exe'), LOCALAPPDATA: join(root, 'clean-local') },
        homeDir: fakeHome,
      }),
      join(root, 'clean-local', 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe'),
    );

    const linkedLocal = join(root, 'linked-local');
    symlinkSync(localAppData, linkedLocal, process.platform === 'win32' ? 'junction' : 'dir');
    junctions.push(linkedLocal);
    assert.equal(
      resolveCodexExecutable({ env: { LOCALAPPDATA: linkedLocal }, homeDir: fakeHome }),
      '',
    );
  } finally {
    for (const j of junctions) {
      try {
        rmdirSync(j);
      } catch {
        /* ignore */
      }
    }
    rmSync(root, { recursive: true, force: true });
  }
});

test('Codex · emparejamiento verifica la cuenta del catálogo y la selección antes de entregar',async()=>{
  const {providerAccount}=await import('../../packages/agents/src/provider-account.ts');
  const email='prueba@arconte.invalid';
  const account=providerAccount('codex',email).key;
  const other=providerAccount('codex','otra@arconte.invalid').key;
  const models=[{id:'fixture-default',isDefault:true}];
  const mismatch=fakeServer(()=>assert.fail(),{models,accountEmails:[email]});
  await assert.rejects(probeCodexModels({...mismatch,pairedAccount:other,clientVersion:'1.0.0',executable:'unused'}),/cuenta cambió/);
  assert.equal(mismatch.requests.some(r=>r.method==='model/list'),false);
  for(const mode of ['account','changed','allowed']) {
    let verified=true;
    const fake=fakeServer(({respond,event})=>{
      respond({turn:{id:'turn'}});
      event('item/completed',{item:{type:'agentMessage',id:'1',text:'Entendido.'}});
      event('turn/completed',{turn:{id:'turn',status:'completed'}});
    },{models,accountEmails:[email,email,email]});
    const result=await runFake(fake,undefined,{
      pairing:{home:tmpdir(),account:mode==='account'?other:account,verify(){if(!verified)throw Error('Cambió la selección');}},
      authorizeDispatch:async()=>()=>{},
      waitForDispatch:async()=>{if(mode==='changed')verified=false;},
    });
    assert.equal(fake.requests.filter(r=>r.method==='turn/start').length,mode==='allowed'?1:0);
    assert.equal(result.status==='completed',mode==='allowed');
  }
});

test('Codex · un encargo emparejado sin permiso aparte también comprueba la cuenta al empezar y justo antes de enviar', async () => {
  const { providerAccount } = await import('../../packages/agents/src/provider-account.ts');
  const own = 'prueba@arconte.invalid', other = 'otra@arconte.invalid';
  for (const [accountEmails, sends] of [[[own, own], 1], [[other, other], 0], [[own, other], 0]]) {
    const fake = fakeServer(({ respond, event }) => {
      respond({ turn: { id: 'turn' } });
      event('item/completed', { item: { type: 'agentMessage', id: '1', text: 'Entendido.' } });
      event('turn/completed', { turn: { id: 'turn', status: 'completed' } });
    }, { accountEmails });
    const result = await runFake(fake, undefined, { pairing: { home: tmpdir(), account: providerAccount('codex', own).key, verify() {} } });
    assert.equal(fake.requests.filter(r => r.method === 'turn/start').length, sends, accountEmails.join(' → '));
    assert.equal(result.status === 'completed', sends === 1);
  }
});
