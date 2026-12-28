import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { test } from 'node:test';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { parseClaudeOutput, parseGeminiAgyOutput, parseOpenCodeOutput, runCliAgent } from '../../packages/agents/src/cli-agent-runner.ts';
import { providerAccount } from '../../packages/agents/src/provider-account.ts';
import { quotaCheckpointPause } from '../../packages/core/src/quota-work.ts';
import { cliAgentModels, cliAgentProviderLabels, cliAgentProviders } from '../../packages/contracts/src/cli-agent-project.ts';
import { CliAgentService } from '../../packages/core/src/cli-agent-service.ts';
import { AcpWorkspaceStore, writeProjectState } from '../../packages/storage/src/acp-workspace-store.ts';

function fakeProcess(stdoutLines: string[], exitCode = 0) {
  const captured: { command: string; args: string[]; env: NodeJS.ProcessEnv; stdin: string }[] = [];
  const spawnProcess = (command: string, args: string[], _cwd: string, env: NodeJS.ProcessEnv) => {
    const child = new EventEmitter() as ChildProcessWithoutNullStreams;
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const agy = command === 'agy.exe';
    const stream = args[args.indexOf('--input-format') + 1] === 'stream-json';
    let stdinData = '';
    const stdin = new Writable({
      write(chunk, _enc, cb) {
        if (!agy || stream) stdinData += chunk.toString('utf8');
        cb();
      },
    });
    const record = { command, args, env, stdin: '' };
    captured.push(record);
    child.stdout = stdout;
    child.stderr = stderr;
    child.stdin = stdin as unknown as ChildProcessWithoutNullStreams['stdin'];
    child.kill = () => {
      child.emit('close', null);
      return true;
    };
    const respond = () => {
      record.stdin = stdinData;
      const print = args.find(arg => arg.startsWith('--print='));
      let error = '';
      if (agy && print === undefined) error = 'flag needs an argument: -print';
      else if (agy && !stream && print === '--print=') error = 'Error: empty prompt';
      else if (agy && stream) {
        try {
          const event = JSON.parse(stdinData);
          if (event.event !== 'user' || event.message?.role !== 'user' || !event.message.content) error = 'empty prompt';
        } catch { error = 'invalid stream-json'; }
      }
      if (error) stderr.write(error);
      else {
        for (const line of stdoutLines) stdout.write(line + '\n');
      }
      stdout.end();
      stderr.end();
      child.emit('close', error ? 2 : exitCode);
    };
    if (agy && !stream) queueMicrotask(respond);
    else stdin.on('finish', respond);
    return child;
  };
  return { spawnProcess, captured };
}

test('Claude parser and runner strip API key, preserve session_id and report quota clearly', async () => {
  const quota = parseClaudeOutput(JSON.stringify({ is_error: true, result: "You're out of extra usage · resets 5pm" }), '', 1);
  assert.equal(quota.status, 'failed');
  assert.match(quota.message ?? '', /límite de uso o cuota/i);

  const prevKey = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'sk-' + 'should-be-stripped';
  try {
    const fake = fakeProcess([JSON.stringify({ type: 'result', result: 'Plan completado.', session_id: 'claude-sess-1', is_error: false })]);
    const res = await runCliAgent({
      provider: 'claude',
      executable: 'claude.exe',
      cwd: tmpdir(),
      model: 'claude-fable-5-2',
      prompt: 'Revisa el proyecto',
      sessionId: 'claude-sess-1',
      signal: new AbortController().signal,
      spawnProcess: fake.spawnProcess,
    });
    assert.equal(res.status, 'completed');
    assert.equal(res.output, 'Plan completado.');
    assert.equal(res.sessionId, 'claude-sess-1');
    assert.equal(fake.captured[0]!.env.ANTHROPIC_API_KEY, undefined);
    assert.ok(fake.captured[0]!.args.includes('--resume'));
    assert.equal(fake.captured[0]!.stdin, 'Revisa el proyecto');
  } finally {
    if (prevKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = prevKey;
  }
});

test('OpenCode parser handles Kimi and DeepSeek NDJSON events and session continuity', () => {
  const kimi = parseOpenCodeOutput('kimi', [
    JSON.stringify({ type: 'step_start', sessionID: 'ses_kimi_1' }),
    JSON.stringify({ type: 'text', sessionID: 'ses_kimi_1', part: { text: 'Hola desde ' } }),
    JSON.stringify({ type: 'text', sessionID: 'ses_kimi_1', part: { text: 'Kimi K2.7 Code.' } }),
  ].join('\n'), '', 0);
  assert.equal(kimi.status, 'completed');
  assert.equal(kimi.sessionId, 'ses_kimi_1');
  assert.equal(kimi.output, 'Hola desde Kimi K2.7 Code.');

  const deepseekErr = parseOpenCodeOutput('deepseek', JSON.stringify({ type: 'error', error: { message: 'Rate limit exceeded' } }), '', 1);
  assert.equal(deepseekErr.status, 'failed');
  assert.match(deepseekErr.message ?? '', /DeepSeek.*límite/i);
});

test('El turno compartido de Claude rechaza permisos incompletos y herramientas antes de consultar la cuenta', async () => {
  for (const extra of [{}, { authorizeDispatch: async () => () => {}, allowedTools: ['Read'] },
    { authorizeDispatch: async () => () => {}, readOnly: false }]) {
    const result = await runCliAgent({
      provider: 'claude', executable: 'claude.exe', cwd: tmpdir(), model: 'claude-fable-5-2',
      prompt: 'Revisión', signal: new AbortController().signal, readOnly: true, allowedTools: [],
      verifyClaudeAuth: async () => assert.fail('No se consulta la cuenta'),
      waitForDispatch: async () => assert.fail('No se habilita el grupo'),
      spawnProcess: () => assert.fail('No se inicia el cliente'), ...extra,
    });
    assert.equal(result.status, 'failed');
    assert.match(result.message ?? '', /grupo/);
  }
});

test('Claude comprueba el permiso y la cuenta desde una carpeta neutra antes de crear el proceso que recibe datos', async t => {
  const project = mkdtempSync(join(tmpdir(), 'arconte-claude-project-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  writeFileSync(join(project, 'CLAUDE.md'), 'Instrucción local de prueba');
  const account = providerAccount('claude-code', 'cuenta@arconte.invalid', 'org1')!;
  for (const { allowed, organization, expected, wait } of [
    { allowed: false, organization: 'org1', expected: 'cancelled' },
    { allowed: true, organization: 'org2', expected: 'failed' },
    { allowed: true, organization: 'org1', expected: 'failed', wait: 'deny' },
    { allowed: true, organization: 'org1', expected: 'failed', wait: 'change' },
    { allowed: true, organization: 'org1', expected: 'completed', wait: 'release' },
    { allowed: true, organization: 'org1', expected: 'completed' },
  ]) {
    let reads = 0;
    let waiting = 0;
    const fake = fakeProcess([JSON.stringify({ type: 'result', result: 'Listo', session_id: 'sid' })]);
    const result = await runCliAgent({
      provider: 'claude', executable: 'claude.exe', cwd: project, model: 'claude-fable-5-2',
      prompt: 'Instrucción de prueba', signal: new AbortController().signal, spawnProcess: fake.spawnProcess,
      readOnly: true, allowedTools: [],
      verifyClaudeAuth: async (_exe, cwd) => {
        assert.notEqual(cwd, project);
        return ++reads === 1 ? account : providerAccount('claude-code', account.label, reads === 3 && wait === 'change' ? 'org2' : organization);
      },
      waitForDispatch: wait ? async signal => {
        ++waiting;
        assert.equal(reads, 2);
        assert.equal(fake.captured.length, 0);
        assert.equal(signal.aborted, false);
        if (wait === 'deny') throw new Error('No se pudo preparar el grupo.');
      } : undefined,
      authorizeDispatch: async observed => {
        assert.equal(observed?.key, account.key);
        return allowed ? () => {} : null;
      },
    });
    assert.equal(result.status, expected);
    assert.equal(fake.captured.length, expected === 'completed' ? 1 : 0);
    assert.equal(reads, !allowed ? 1 : wait === 'change' || wait === 'release' ? 3 : 2);
    assert.equal(waiting, wait ? 1 : 0);
  }
});

test('La pausa de cuota espera el cierre CLI y conserva solo respuestas visibles de la sesión y el modelo acreditados', async () => {
  for (const mode of ['partial', 'terminal', 'other-session', 'ordinary', 'gemini-json', 'gemini-stream']) {
    const ready = Promise.withResolvers<void>();
    const stop = new AbortController();
    const child = new EventEmitter() as ChildProcessWithoutNullStreams;
    child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.kill = () => true;
    const gemini = mode.startsWith('gemini');
    const model = gemini ? 'gemini-fixture' : 'claude-fixture';
    let settled = false;
    const running = runCliAgent({ provider: gemini ? 'gemini' : 'claude', model, executable: gemini ? 'agy.exe' : 'claude.exe',
      cwd: tmpdir(), prompt: mode === 'gemini-stream' ? 'x'.repeat(25_000) : 'Consulta',
      captureQuotaOutput: true, signal: stop.signal, spawnProcess: () => { ready.resolve(); return child; },
    }).then(result => { settled = true; return result; });
    await ready.promise;
    const emit = (event: unknown) => (child.stdout as PassThrough).write(JSON.stringify(event) + '\n');
    if (gemini) {
      const result = { status: 'SUCCESS', response: 'Respuesta terminal', model, conversation_id: 'ses-1' };
      emit(mode === 'gemini-stream' ? { event: 'result', result } : result);
    } else {
      emit({ type: 'system', subtype: 'init', session_id: 'ses-1', model, private: 'Entorno privado' });
      emit({ type: 'assistant', session_id: 'ses-1', message: { role: 'assistant', id: 'msg-1', model, content: [
        { type: 'thinking', thinking: 'Razonamiento privado' }, { type: 'tool_use', input: { value: 'Dato privado' } },
        { type: 'text', text: 'Hallazgo de fixture@arconte.invalid' },
      ] } });
      if (mode === 'other-session') emit({ type: 'assistant', session_id: 'ajena', message: { role: 'assistant', id: 'msg-2', model, content: [{ type: 'text', text: 'Ajeno' }] } });
      if (mode === 'terminal') emit({ type: 'result', session_id: 'ses-1', result: 'Respuesta terminal', model, is_error: false });
    }
    child.stderr.emit('data', 'Diagnóstico privado');
    stop.abort(mode === 'ordinary' ? new Error(quotaCheckpointPause.message) : quotaCheckpointPause);
    await new Promise(resolve => setImmediate(resolve));
    if (mode !== 'ordinary') assert.equal(settled, false);
    child.emit('close', null);
    const result = await running;
    assert.equal(result.status, 'interrupted', mode);
    const expected = mode === 'partial' ? 'Hallazgo de [REDACTED:EMAIL]' : mode === 'terminal' || gemini ? 'Respuesta terminal' : '';
    assert.equal(result.output, expected, mode);
    if (expected) {
      assert.equal(result.sessionId, 'ses-1', mode);
      assert.equal(result.effectiveModel, model, mode);
    }
  }
});

test('Claude conserva el resultado pendiente si hay cancelación, timeout o pérdida de transporte después del envío', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const failure of ['cancel', 'timeout', 'error', 'close']) {
    const received = Promise.withResolvers<void>();
    const child = new EventEmitter() as ChildProcessWithoutNullStreams;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.stdin.once('data', () => received.resolve());
    child.kill = () => { child.emit('close', null); return true; };
    const stop = new AbortController();
    const result = runCliAgent({ provider: 'claude', executable: 'claude.exe', cwd: tmpdir(),
      model: 'claude-fable-5-2', prompt: 'Texto sintético', signal: stop.signal,
      authorizeDispatch: async () => () => {}, verifyClaudeAuth: async () => null, spawnProcess: () => child });
    await received.promise;
    if (failure === 'cancel') stop.abort();
    if (failure === 'timeout') t.mock.timers.tick(240_000);
    if (failure === 'error') child.emit('error', new Error('Transporte cerrado'));
    if (failure === 'close') child.emit('close', 1);
    assert.equal((await result).status, 'interrupted', failure);
  }
});

test('el panel exige una consulta nueva y permiso propio para OpenCode, Kimi y DeepSeek y deriva Gemini al cliente supervisado', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-cli-scope-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'proyecto');
  mkdirSync(project);
  writeFileSync(join(project, 'entrada.txt'), 'adjunto local');
  const store = new AcpWorkspaceStore(root);
  store.state.projects.push({ id: 'p', name: 'P', root: project, createdAt: new Date().toISOString(),
    requestedModel: null, confirmedModel: null, agentVersion: null, executablePath: null, preferences: {} });
  store.save();
  const seen: string[] = [];
  const service = new CliAgentService({ dataRoot: root, executableFor: () => process.execPath,
    authorizeDispatch: async request => {
      assert.equal(request.account, null);
      assert.equal(request.operation, 'cli-prompt');
      assert.equal(request.projectRoot, project);
      assert.equal(request.file, 'entrada.txt');
      assert.equal(request.expectedContent, 'adjunto local');
      seen.push(request.agentId);
      return () => {};
    },
    execute: async options => {
      if (options.provider === 'gemini') return runCliAgent({ ...options, spawnProcess: () => assert.fail('Gemini no debe arrancar') });
      assert.notEqual(options.cwd, project);
      assert.equal(options.sessionId, null);
      assert.equal(options.fileAbsolutePath, undefined);
      assert.equal(options.content, 'adjunto local');
      const check = await options.authorizeDispatch!(providerAccount('claude-code', 'fixture@example.invalid'), options.signal);
      check!();
      return { status: 'completed', output: 'bien', message: null, sessionId: 'session-' + options.provider };
    } });
  for (const provider of ['opencode', 'kimi', 'deepseek'] as const) {
    const input = { provider, model: cliAgentModels[provider][0]!.id, file: 'entrada.txt', projectId: 'p', prompt: 'Hola' };
    for (let i = 0; i < 2; i++) {
      service.run({ ...input, continueSession: true });
      await new Promise(setImmediate);
      assert.equal(service.snapshot('p', provider).runs[0]?.status, 'completed');
      assert.equal(service.snapshot('p', provider).activeSessionId, null);
    }
    assert.throws(() => service.run({ ...input, sessionId: 'session-' + provider }), /cuenta/i);
    assert.throws(() => service.run({ ...input, readOnly: false }), /escritura/i);
  }
  service.run({ provider: 'gemini', model: cliAgentModels.gemini[0]!.id, file: 'entrada.txt', projectId: 'p', prompt: 'Hola' });
  await new Promise(setImmediate);
  assert.equal(service.snapshot('p', 'gemini').runs[0]?.status, 'failed');
  assert.match(service.snapshot('p', 'gemini').runs[0]?.message ?? '', /cliente oficial.*supervisión/);
  assert.deepEqual(seen, ['opencode', 'opencode', 'kimi', 'kimi', 'deepseek', 'deepseek']);
  await service.close();
});

test('Gemini gobernado deriva al cliente oficial antes de solicitar permiso o iniciar el proceso', async () => {
  const fake = fakeProcess([]);
  const ask = async () => assert.fail('No se debe pedir un permiso que no se puede hacer cumplir');
  for (const input of [{ prompt: 'Hola' }, { prompt: 'L'.repeat(25_000) }, { prompt: 'Analiza', file: 'entrada.txt', content: 'adjunto' }]) {
    const result = await runCliAgent({ provider: 'gemini', executable: 'agy.exe', model: cliAgentModels.gemini[0]!.id,
      cwd: tmpdir(), signal: new AbortController().signal, spawnProcess: fake.spawnProcess, authorizeDispatch: ask, ...input });
    assert.equal(result.status, 'failed');
    assert.match(result.message ?? '', /cliente oficial.*supervisión/);
    assert.equal(result.output, '');
    assert.equal(result.sessionId, null);
  }
  assert.equal(fake.captured.length, 0);
});

test('OpenCode consulta el endpoint local sin sesión ni herramientas y revalida antes de enviar el adjunto completo', async t => {
  const calls: { url: string; authorization: string; body: string }[] = [];
  let configDir = '';
  const builtin = { id: 'opencode.config.policy', source: { type: 'builtin' }, state: { status: 'active' } };
  const custom = { id: 'custom', source: { type: 'local' }, state: { status: 'active' } };
  let plugins: unknown = [builtin];
  let ready = true;
  let wrongLocation = false;
  let closed = 0;
  let stallClose = false;
  const closing = Promise.withResolvers<void>();
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push({ url: req.url!, authorization: req.headers.authorization!, body: Buffer.concat(chunks).toString('utf8') });
    const request = new URL(req.url!, 'http://localhost');
    if (request.pathname === '/api/experimental/voice/models') {
      res.writeHead(ready ? 200 : 503).end(JSON.stringify({ data: { models: [] } }));
    } else if (request.pathname === '/api/plugin') {
      assert.equal(request.searchParams.get('location[directory]'), configDir);
      res.writeHead(200).end(JSON.stringify({ location: { directory: wrongLocation ? join(configDir, 'otro') : configDir }, data: plugins }));
    } else if (request.pathname === '/api/experimental/generate/text') {
      res.writeHead(200).end(JSON.stringify({ data: { text: 'Salida comprobada' } }));
    } else res.writeHead(404).end();
  });
  await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
  t.after(() => new Promise<void>(ok => server.close(() => ok())));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = 'http://127.0.0.1:' + address.port;
  const content = 'a'.repeat(65536);
  const base = { provider: 'kimi' as const, model: 'omniroute/cfp/moonshotai/kimi-k2.7-code',
    file: 'entrada.txt', content, cwd: tmpdir(), prompt: 'Analiza', signal: new AbortController().signal, executable: 'opencode.exe' };
  let password = '';
  let observedUrl = url;
  const spawnProcess = (_command: string, args: string[], _cwd: string, env: NodeJS.ProcessEnv) => {
    assert.deepEqual(args, ['serve', '--stdio', '--hostname', '127.0.0.1', '--port', '0']);
    password = env.OPENCODE_PASSWORD!;
    configDir = env.OPENCODE_CONFIG_DIR!;
    assert.deepEqual(JSON.parse(env.OPENCODE_CONFIG_CONTENT!), { policies: [{ action: 'plugin.use', resource: '*', effect: 'deny' }] });
    const child = new EventEmitter() as ChildProcessWithoutNullStreams;
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
    child.kill = () => true;
    child.stdin.on('finish', () => { closed++; if (stallClose) closing.resolve(); else child.emit('close', 0); });
    queueMicrotask(() => (child.stdout as PassThrough).write(JSON.stringify({ url: observedUrl }) + '\n'));
    return child;
  };
  const checks = ['/api/experimental/voice/models', '/api/plugin'];
  const routes = () => calls.map(call => call.url.split('?')[0]);
  const success = await runCliAgent({ ...base, spawnProcess, authorizeDispatch: async (account, signal, destination) => {
    assert.equal(account, null);
    assert.equal(signal.aborted, false);
    assert.equal(destination, base.model);
    assert.deepEqual(routes(), []);
    let validated = false;
    return () => {
      assert.deepEqual(routes(), validated ? checks : []);
      validated = true;
    };
  } });
  assert.equal(success.output, 'Salida comprobada');
  assert.equal(success.sessionId, null);
  assert.deepEqual(routes(), [...checks, '/api/experimental/generate/text']);
  const sent = calls.at(-1)!;
  assert.equal(sent.url, '/api/experimental/generate/text');
  assert.ok(password && calls.every(call => call.authorization === 'Basic ' + Buffer.from('opencode:' + password).toString('base64')));
  assert.ok(calls.slice(0, -1).every(call => !call.body && !call.url.includes('entrada.txt')));
  assert.deepEqual(JSON.parse(sent.body), { model: { providerID: 'omniroute', id: 'cfp/moonshotai/kimi-k2.7-code' },
    prompt: `Archivo adjunto del proyecto (entrada.txt):\n\n${content}\n\nInstrucción:\nAnaliza` });
  const noChild = () => assert.fail('Un permiso denegado o revocado no puede abrir OpenCode.');
  const revoked = await runCliAgent({ ...base, spawnProcess: noChild, authorizeDispatch: async () => () => { throw new Error('Revocado'); } });
  assert.match(revoked.message!, /Revocado/);
  for (const provider of ['opencode', 'kimi', 'deepseek'] as const) {
    const model = cliAgentModels[provider][0]!.id;
    const rejected = await runCliAgent({ ...base, provider, model, spawnProcess: noChild, authorizeDispatch: async (account, _signal, destination) => {
      assert.equal(account, null); assert.equal(destination, model); return null;
    } });
    assert.equal(rejected.status, 'cancelled');
  }
  let validation = 0;
  const revokedWhileStarting = await runCliAgent({ ...base, spawnProcess, authorizeDispatch: async () => () => {
    if (++validation === 2) throw new Error('Revocado tras el arranque');
  } });
  assert.match(revokedWhileStarting.message!, /Revocado tras el arranque/);
  const changed = await runCliAgent({ ...base, spawnProcess, authorizeDispatch: async () => {
    plugins = [builtin, custom];
    let validated = false;
    return () => {
      assert.equal(validated, false, 'No se puede enviar la instrucción si aparece un plugin externo.');
      validated = true;
    };
  } });
  assert.match(changed.message!, /supervisión/);
  const approve = async () => () => {};
  for (const inventory of [[builtin, custom], [builtin, { ...custom, source: { type: 'sdk' } }], [{ ...builtin, state: { status: 'failed' } }], [], {}]) {
    plugins = inventory;
    const rejected = await runCliAgent({ ...base, spawnProcess, authorizeDispatch: approve });
    assert.match(rejected.message!, /supervisión/);
  }
  plugins = [builtin]; wrongLocation = true;
  assert.match((await runCliAgent({ ...base, spawnProcess, authorizeDispatch: approve })).message!, /supervisión/);
  wrongLocation = false; ready = false;
  assert.match((await runCliAgent({ ...base, spawnProcess, authorizeDispatch: approve })).message!, /supervisión/);
  observedUrl = 'http://example.invalid';
  const foreign = await runCliAgent({ ...base, spawnProcess, authorizeDispatch: async () => () => {} });
  assert.match(foreign.message!, /local/);
  assert.equal(calls.filter(call => call.body).length, 1);
  assert.equal(closed, 11);

  plugins = [builtin]; ready = true; observedUrl = url;
  await t.test('el diálogo puede tardar más que el plazo del turno', async sub => {
    sub.mock.timers.enable({ apis: ['setTimeout'] });
    sub.mock.method(AbortSignal, 'timeout', (ms: number) => {
      const deadline = new AbortController();
      setTimeout(() => deadline.abort(), ms);
      return deadline.signal;
    });
    const result = await runCliAgent({ ...base, spawnProcess, authorizeDispatch: async (_account, signal) => {
      sub.mock.timers.tick(240_001);
      assert.equal(signal.aborted, false, 'El diálogo aún no consume el plazo del turno');
      return () => {};
    } });
    assert.equal(result.status, 'completed', result.message ?? '');
  });
  await t.test('un cierre de más de cinco segundos conserva la respuesta recibida', async sub => {
    sub.mock.timers.enable({ apis: ['setTimeout'] });
    stallClose = true;
    const result = runCliAgent({ ...base, spawnProcess, authorizeDispatch: approve });
    await Promise.race([closing.promise, result]);
    sub.mock.timers.tick(5001);
    const completed = await result;
    assert.equal(completed.status, 'completed', completed.message ?? '');
    assert.equal(completed.output, 'Salida comprobada');
  });
});

test('OpenCode limita la espera de cierre si el proceso no confirma su salida', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const shutdown = Promise.withResolvers<void>();
  const signals: (NodeJS.Signals | number | undefined)[] = [];
  const child = new EventEmitter() as ChildProcessWithoutNullStreams;
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  child.stdin.on('finish', () => shutdown.resolve());
  child.kill = signal => { signals.push(signal); return true; };
  const run = runCliAgent({ provider: 'opencode', executable: 'opencode.exe', cwd: tmpdir(), model: 'p/m', prompt: 'Hola',
    signal: new AbortController().signal, authorizeDispatch: async () => () => {},
    spawnProcess: () => {
      queueMicrotask(() => (child.stdout as PassThrough).write('{}\n'));
      return child;
    } });
  await shutdown.promise;
  t.mock.timers.tick(5000);
  const result = await run;
  assert.equal(result.status, 'failed');
  assert.match(result.message!, /cierre.*sin confirmar/);
  assert.deepEqual(signals, [undefined, 'SIGKILL']);
});

test('CliAgentService supports Claude Code, OpenCode, Kimi and DeepSeek with optional files and persists history', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-cli-agents-'));
  try {
    const projectDir = join(root, 'Mi Proyecto');
    mkdirSync(projectDir);
    writeFileSync(join(projectDir, 'notas.md'), '# Resumen\nListo');
    const store = new AcpWorkspaceStore(root);
    store.state.projects.push({
      id: 'p1', name: 'Mi Proyecto', root: projectDir, createdAt: new Date().toISOString(),
      requestedModel: null, confirmedModel: null, agentVersion: null, executablePath: null, preferences: {},
    });
    store.save();

    const calls: { provider: string; model: string; file?: string; sessionId?: string | null }[] = [];
    const service = new CliAgentService({
      dataRoot: root,
      executableFor: () => process.execPath,
      async execute(options) {
        calls.push({ provider: options.provider, model: options.model, file: options.file, sessionId: options.sessionId });
        return { status: 'completed', output: `OK:${options.provider}`, message: null, sessionId: `sid-${options.provider}-1` };
      },
    });

    service.run({ projectId: 'p1', provider: 'claude', model: 'claude-fable-5-2', file: '', prompt: 'Primer turno sin archivo' });
    await new Promise(setImmediate);
    await new Promise(setImmediate);

    service.run({ projectId: 'p1', provider: 'kimi', model: 'omniroute/cfp/moonshotai/kimi-k2.7-code', file: 'notas.md', prompt: 'Analiza notas' });
    await new Promise(setImmediate);
    await new Promise(setImmediate);

    service.run({ projectId: 'p1', provider: 'deepseek', model: 'omniroute/cfp/deepseek-ai/deepseek-v4-pro-0813', file: '', prompt: 'Resume avances' });
    await new Promise(setImmediate);
    await new Promise(setImmediate);

    service.run({ projectId: 'p1', provider: 'claude', model: 'claude-opus-4-6', file: '', prompt: 'Segundo turno', continueSession: true });
    await new Promise(setImmediate);
    await service.close();

    assert.equal(calls.length, 4);
    assert.equal(calls[3]!.sessionId, 'sid-claude-1');
    assert.equal(calls[1]!.file, 'notas.md');
    assert.equal(calls[2]!.file, '');

    assert.throws(() => service.run({
      projectId: 'p1', provider: 'deepseek', model: 'modelo-no-autorizado', file: '', prompt: 'Hola',
    }), /catálogo autorizado/);

    const reopened = new CliAgentService({ dataRoot: root, executableFor: () => process.execPath });
    assert.equal(reopened.snapshot('p1', 'claude').activeSessionId, 'sid-claude-1');
    assert.equal(reopened.snapshot('p1', 'kimi').runs[0]!.output, 'OK:kimi');
    assert.equal(reopened.snapshot('p1', 'deepseek').runs[0]!.output, 'OK:deepseek');

    const interruptedPath = join(root, 'cli-agents', 'project-runs-v1.json');
    const currentRuns = reopened.snapshot('p1', 'claude').runs;
    writeProjectState(interruptedPath, { version: 1, runs: [{ ...currentRuns[0]!, status: 'running', output: '' }] });
    assert.equal(new CliAgentService({ dataRoot: root, executableFor: () => process.execPath }).snapshot('p1', 'claude').runs[0]!.status, 'interrupted');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('agy aplica el tope escapado de Windows y exige un result válido en stream-json', async () => {
  const prompt = '"\\'.repeat(4000); // 8 000 caracteres, 24 000 con el margen del puente MCP.
  const options = { provider: 'gemini' as const, model: '', sessionId: 'continuacion', executable: 'agy.exe',
    cwd: tmpdir(), signal: new AbortController().signal, prompt };
  const short = fakeProcess(['{"status":"SUCCESS","response":"breve"}']);
  assert.equal((await runCliAgent({ ...options, spawnProcess: short.spawnProcess })).output, 'breve');
  assert.deepEqual(short.captured[0]!.args, ['--print=' + prompt, '--output-format', 'json', '--mode', 'plan', '--conversation', 'continuacion']);
  for (const lines of [[], ['{"event":"init","response":"parcial"}'], ['{"status":"SUCCESS","response":"formato ajeno"}'],
    ['{"event":"result","result":[] }'], ['{"event":"result","result":{"response":"sin estado"}}'],
    ['{"event":"result","result":{"status":"SUCCESS","response":"  "}}'], ['{"event":"result",']]) {
    const fake = fakeProcess(lines);
    const result = await runCliAgent({ ...options, prompt: prompt + 'x', spawnProcess: fake.spawnProcess });
    assert.equal(result.status, 'failed');
    assert.equal(result.output, '');
    assert.match(result.message ?? '', /result válido/);
    assert.equal(JSON.parse(fake.captured[0]!.stdin).message.content, prompt + 'x');
    assert.ok(fake.captured[0]!.args.includes('continuacion'));
  }
  const quota = fakeProcess(['{"event":"result","result":{"status":"ERROR","error":"RESOURCE_EXHAUSTED","conversation_id":"s-cuota"}}'], 1);
  const failed = await runCliAgent({ ...options, prompt: prompt + 'x', spawnProcess: quota.spawnProcess });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.sessionId, 's-cuota');
  assert.match(failed.message ?? '', /cuota/);
});

test('Gemini 4 (Antigravity CLI) parser, runner security, long stdin prompts, and OpenAI 6.2 / Gemini 4 catalogs work end-to-end', async () => {
  assert.ok(cliAgentProviders.includes('gemini'));
  assert.equal(cliAgentProviderLabels.gemini, 'Gemini 4 (Antigravity CLI)');
  assert.ok(cliAgentModels.gemini.some(m => m.id === 'gemini-4-neon-xhigh'));
  assert.ok(cliAgentModels.gemini.some(m => m.id === 'gemini-pro-orchestrator-neon'));
  assert.ok(cliAgentModels.opencode.some(m => m.id === 'omniroute/codex/gpt-6.2-astra'));
  assert.ok(cliAgentModels.opencode.some(m => m.id === 'omniroute/codex/gpt-6.2-sol'));
  assert.ok(cliAgentModels.opencode.some(m => m.id === 'omniroute/gemini/gemini-4-neon'));

  // parseGeminiAgyOutput: SUCCESS, status vacío/ausente con exit 0, rechazo de status inválido y cuota/auth
  const okSuccess = parseGeminiAgyOutput(
    JSON.stringify({ status: 'SUCCESS', result: 'Plan listo.', conversation_id: 'conv-gemini-1' }),
    '',
    0,
  );
  assert.equal(okSuccess.status, 'completed');
  assert.equal(okSuccess.output, 'Plan listo.');
  assert.equal(okSuccess.sessionId, 'conv-gemini-1');

  const okAbsentStatus = parseGeminiAgyOutput(
    JSON.stringify({ response: 'Desde response.', conversationId: 'conv-gemini-2' }),
    '',
    0,
  );
  assert.equal(okAbsentStatus.status, 'completed');
  assert.equal(okAbsentStatus.output, 'Desde response.');
  assert.equal(okAbsentStatus.sessionId, 'conv-gemini-2');

  const okTextStatus = parseGeminiAgyOutput(
    JSON.stringify({ status: '', text: 'Desde text.' }),
    '',
    0,
  );
  assert.equal(okTextStatus.status, 'completed');
  assert.equal(okTextStatus.output, 'Desde text.');

  const invalidStatus = parseGeminiAgyOutput(
    JSON.stringify({ status: 'ERROR', response: 'Ignorar', conversation_id: 'conv-err' }),
    '',
    0,
  );
  assert.equal(invalidStatus.status, 'failed');
  assert.equal(invalidStatus.sessionId, 'conv-err');

  const quotaErr = parseGeminiAgyOutput(
    JSON.stringify({ status: 'FAILED', error: 'RESOURCE_EXHAUSTED: quota reached. Resets in 2h15m' }),
    '',
    1,
  );
  assert.equal(quotaErr.status, 'failed');
  assert.match(quotaErr.message ?? '', /Gemini 4 \(Antigravity CLI\).*límite de uso o cuota/i);

  const authErr = parseGeminiAgyOutput('', 'Authentication required: please login first', 1);
  assert.equal(authErr.status, 'failed');
  assert.match(authErr.message ?? '', /Gemini 4 \(Antigravity CLI\).*iniciar sesión/i);

  // El modo de texto obtiene todo el contexto de --print=<texto>.
  const prevGeminiKey = process.env.GEMINI_API_KEY;
  const prevGoogleKey = process.env.GOOGLE_API_KEY;
  process.env.GEMINI_API_KEY = 'dummy-gemini-key';
  process.env.GOOGLE_API_KEY = 'dummy-google-key';
  try {
    const fake = fakeProcess([
      JSON.stringify({ status: 'SUCCESS', response: 'Auditoría Neon completa.', conversation_id: 'conv-gemini-next' }),
    ]);
    const res = await runCliAgent({
      provider: 'gemini',
      executable: 'agy.exe',
      cwd: tmpdir(),
      model: 'gemini-4-neon-xhigh',
      prompt: 'Analiza arquitectura',
      file: 'notas.md',
      content: 'Contenido breve',
      sessionId: 'prev-gemini-conv',
      signal: new AbortController().signal,
      spawnProcess: fake.spawnProcess,
    });
    assert.equal(res.status, 'completed');
    assert.equal(res.output, 'Auditoría Neon completa.');
    assert.equal(res.sessionId, 'conv-gemini-next');
    assert.equal(fake.captured.length, 1);
    assert.equal(fake.captured[0]!.env.GEMINI_API_KEY, undefined);
    assert.equal(fake.captured[0]!.env.GOOGLE_API_KEY, undefined);
    assert.equal(fake.captured[0]!.stdin, '');
    assert.deepEqual(fake.captured[0]!.args, [
      '--print=Archivo adjunto del proyecto (notas.md):\n\nContenido breve\n\nInstrucción:\nAnaliza arquitectura',
      '--output-format', 'json', '--mode', 'plan', '--model', 'gemini-4-neon-xhigh', '--conversation', 'prev-gemini-conv',
    ]);

    const large = fakeProcess([
      '{"event":"init"}',
      JSON.stringify({ event: 'step_update', text: 'x'.repeat(4 * 1024 * 1024) }),
      JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Revisado', conversation_id: 's-larga' } }),
    ]);
    const content = ['Fuente', 'á'.repeat(16_000), 'Informe A', 'A'.repeat(5_000), 'Informe B', 'B'.repeat(5_000)].join('\n');
    const result = await runCliAgent({
      provider: 'gemini', executable: 'agy.exe', cwd: tmpdir(), model: 'gemini-4-neon-high',
      prompt: 'Contrasta ambos informes.', file: 'team-context.md', content, readOnly: true,
      signal: new AbortController().signal, spawnProcess: large.spawnProcess,
    });
    assert.equal(result.status, 'completed');
    assert.equal(result.output, 'Revisado');
    assert.equal(result.sessionId, 's-larga');
    assert.equal(large.captured.length, 1);
    assert.deepEqual(JSON.parse(large.captured[0]!.stdin), { event: 'user', message: { role: 'user',
      content: `Archivo adjunto del proyecto (team-context.md):\n\n${content}\n\nInstrucción:\nContrasta ambos informes.` } });
    assert.ok(large.captured[0]!.stdin.endsWith('\n'));
    assert.deepEqual(large.captured[0]!.args, [
      '--input-format', 'stream-json', '--output-format', 'stream-json', '--print=', '--mode', 'plan', '--model', 'gemini-4-neon-high',
    ]);
  } finally {
    if (prevGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGeminiKey;
    if (prevGoogleKey === undefined) delete process.env.GOOGLE_API_KEY;
    else process.env.GOOGLE_API_KEY = prevGoogleKey;
  }

  // CliAgentService acepta gemini-4-neon-xhigh y omniroute/codex/gpt-6.2-astra
  const root = mkdtempSync(join(tmpdir(), 'arconte-cli-gemini-'));
  try {
    const projectDir = join(root, 'Proyecto Gemini');
    mkdirSync(projectDir);
    const store = new AcpWorkspaceStore(root);
    store.state.projects.push({
      id: 'pg', name: 'Proyecto Gemini', root: projectDir, createdAt: new Date().toISOString(),
      requestedModel: null, confirmedModel: null, agentVersion: null, executablePath: null, preferences: {},
    });
    store.save();

    const calls: { provider: string; model: string }[] = [];
    const service = new CliAgentService({
      dataRoot: root,
      executableFor: () => process.execPath,
      async execute(options) {
        calls.push({ provider: options.provider, model: options.model });
        return { status: 'completed', output: `OK:${options.model}`, message: null, sessionId: `sid-${options.provider}` };
      },
    });
    service.run({ projectId: 'pg', provider: 'gemini', model: 'gemini-4-neon-xhigh', file: '', prompt: 'Hola Neon' });
    await new Promise(setImmediate);
    await new Promise(setImmediate);
    service.run({ projectId: 'pg', provider: 'opencode', model: 'omniroute/codex/gpt-6.2-astra', file: '', prompt: 'Hola Astra' });
    await new Promise(setImmediate);
    await new Promise(setImmediate);
    await service.close();

    assert.deepEqual(calls, [
      { provider: 'gemini', model: 'gemini-4-neon-xhigh' },
      { provider: 'opencode', model: 'omniroute/codex/gpt-6.2-astra' },
    ]);
    assert.equal(service.snapshot('pg', 'gemini').activeSessionId, 'sid-gemini');
    assert.equal(service.snapshot('pg', 'opencode').runs[0]!.output, 'OK:omniroute/codex/gpt-6.2-astra');

    // Seguridad Pass 2: rechaza .cmd, aisla claves ajenas por lista positiva y exige claude.ai verificado
    const cmdBlocked = await runCliAgent({
      provider: 'opencode',
      executable: 'C:\\tools\\opencode.cmd',
      cwd: tmpdir(),
      model: 'omniroute/codex/gpt-6.2-astra',
      prompt: 'Hola',
      signal: new AbortController().signal,
    });
    assert.equal(cmdBlocked.status, 'failed');
    assert.match(cmdBlocked.message ?? '', /\.exe/);

    const prevOpenAi = process.env.OPENAI_API_KEY;
    const prevDeepSeek = process.env.DEEPSEEK_API_KEY;
    process.env.OPENAI_API_KEY = `${'sk-'}crossprovidersecret1234`;
    process.env.DEEPSEEK_API_KEY = `${'sk-'}anothersecret123456`;
    try {
      const isolatedFake = fakeProcess([JSON.stringify({ type: 'text', sessionID: 'ses_iso', part: { text: 'Aislado.' } })]);
      await runCliAgent({
        provider: 'opencode',
        executable: 'opencode.exe',
        cwd: tmpdir(),
        model: 'omniroute/codex/gpt-6.2-astra',
        prompt: 'Aislamiento',
        signal: new AbortController().signal,
        spawnProcess: isolatedFake.spawnProcess,
      });
      assert.equal(isolatedFake.captured[0]!.env.OPENAI_API_KEY, undefined);
      assert.equal(isolatedFake.captured[0]!.env.DEEPSEEK_API_KEY, undefined);
    } finally {
      if (prevOpenAi === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = prevOpenAi;
      if (prevDeepSeek === undefined) delete process.env.DEEPSEEK_API_KEY;
      else process.env.DEEPSEEK_API_KEY = prevDeepSeek;
    }

    const claudeUnauthed = fakeProcess([]);
    const authRejected = await runCliAgent({
      provider: 'claude',
      executable: 'claude.exe',
      cwd: tmpdir(),
      model: 'claude-fable-5-2',
      prompt: 'No debe enviarse',
      signal: new AbortController().signal,
      spawnProcess: claudeUnauthed.spawnProcess,
      async verifyClaudeAuth() {
        throw new Error('Se requiere una sesión de suscripción claude.ai verificada en Claude Code.');
      },
    });
    assert.equal(authRejected.status, 'failed');
    assert.match(authRejected.message ?? '', /claude\.ai/);
    assert.equal(claudeUnauthed.captured.length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
