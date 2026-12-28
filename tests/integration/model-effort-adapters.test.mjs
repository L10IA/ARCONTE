import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { PassThrough, Writable } from 'node:stream';
import { test } from 'node:test';
import { probeCodexModels, runCodexAppServer } from '../../packages/agents/src/codex-app-server.ts';
import { runCliAgent } from '../../packages/agents/src/cli-agent-runner.ts';

function child(input) {
  const proc = new EventEmitter();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.kill = () => proc.emit('exit', 0);
  proc.stdin = new Writable({
    write(chunk, _, done) {
      input(chunk.toString());
      done();
    },
  });
  return proc;
}

const codexModel = {
  id: 'first', model: 'gpt-6.3-astra', isDefault: true,
  supportedReasoningEfforts: [
    { reasoningEffort: 'high' }, { reasoningEffort: 'high' }, { reasoningEffort: 'low' },
    { reasoningEffort: 'invented' }, {}, null, 'medium',
  ],
};

function codex(models = [codexModel], configured, rerouted) {
  const requests = [];
  const cwd = tmpdir();
  function start(args) {
    const proc = child(line => {
      const { id, method, params } = JSON.parse(line);
      requests.push({ method, params });
      if (id === undefined) return;
      const send = msg => proc.stdout.write(JSON.stringify(msg) + '\n');
      const respond = result => send({ id, result });
      const event = (name, extra) => send({ method: name, params: { threadId: 'thread', turnId: 'turn', ...extra } });
      switch (method) {
        case 'initialize': return respond({ userAgent: 'arconte/0.163.0 (Windows)' });
        case 'config/read': return respond({ config: {
          features: Object.fromEntries(args.flatMap((flag, i) => ['--enable', '--disable'].includes(flag)
            ? [[args[i + 1], flag === '--enable']] : [])),
          model: configured, model_provider: 'openai', chatgpt_base_url: 'https://chatgpt.com/backend-api/',
          notify: [], history: { persistence: 'none' }, web_search: 'disabled', project_doc_max_bytes: 0,
        } });
        case 'model/list': return respond({ data: models });
        case 'account/read': return respond({ account: { type: 'chatgpt' } });
        case 'thread/start':
        case 'thread/resume': return respond({
          cwd, model: rerouted || params.model, modelProvider: 'openai', approvalPolicy: 'never',
          sandbox: { type: 'readOnly', networkAccess: false }, instructionSources: [],
          thread: { id: 'thread', ephemeral: params.ephemeral ?? false },
        });
        case 'turn/start':
          respond({ turn: { id: 'turn' } });
          event('item/completed', { item: { type: 'agentMessage', id: 'answer', text: 'ok' } });
          return event('turn/completed', { turn: { id: 'turn', status: 'completed' } });
        default: return send({ id, error: { code: -32601, message: 'unexpected method' } });
      }
    });
    return proc;
  }
  const options = { cwd, executable: 'unused', start, clientVersion: '1.0.0' };
  return {
    requests,
    catalog: () => probeCodexModels(options),
    run: values => runCodexAppServer({ ...options, file: '', content: '', prompt: 'Hola', onModel() {},
      signal: new AbortController().signal, ...values }),
  };
}

test('Codex ofrece solo los esfuerzos anunciados y conocidos del modelo visible', async () => {
  const { models } = await codex([codexModel, { ...codexModel, id: 'hidden', hidden: true }]).catalog();
  assert.equal(models.length, 1);
  assert.deepEqual([...models[0].efforts].sort(), ['high', 'low']);
});

test('Codex pasa el esfuerzo en turn/start, también en reanudación, sin cambiar el texto', async () => {
  for (const values of [{ requestedModel: 'first', effort: 'high' }, { effort: 'low' },
    { effort: 'high', ephemeral: false, resumeThreadId: 'thread' }, { requestedModel: 'first' }]) {
    const fake = codex();
    const result = await fake.run(values);
    assert.equal(result.status, 'completed', result.message);
    const turns = fake.requests.filter(r => r.method === 'turn/start');
    assert.equal(turns.length, 1);
    const [{ params }] = turns;
    assert.equal(Object.hasOwn(params, 'effort'), !!values.effort);
    assert.equal(params.effort, values.effort);
    assert.deepEqual(JSON.parse(params.input[0].text), { request: 'Hola' });
    assert.deepEqual(params.sandboxPolicy, { type: 'readOnly', networkAccess: false });
    assert.equal(fake.requests.filter(r => r.method === 'model/list').length, 1);
  }
});

test('Codex bloquea nivel no declarado, modelo ambiguo, oculto o catálogo ausente antes de autorizar', async () => {
  for (const [models, effort] of [
    [[codexModel], 'medium'], [[codexModel], 'unexpected'], [[codexModel], null],
    [[codexModel, { ...codexModel, id: 'other' }], 'high'],
    [[{ ...codexModel, hidden: true }], 'high'],
    [[{ ...codexModel, supportedReasoningEfforts: undefined }], 'high'], [[], 'high'],
  ]) {
    const fake = codex(models);
    let asked = 0;
    const result = await fake.run({ effort, authorizeDispatch: async () => { asked++; return null; } });
    assert.equal(result.status, 'failed');
    assert.equal(asked, 0);
    assert.equal(fake.requests.some(r => r.method.startsWith('turn/') || r.method.startsWith('thread/')), false);
  }
  const rerouted = codex([codexModel], 'first', 'changed');
  const result = await rerouted.run({ effort: 'high' });
  assert.equal(result.status, 'failed');
  assert.equal(rerouted.requests.some(r => r.method === 'turn/start'), false);
});

async function checkClaudeEfforts(model) {
  for (const effort of ['low', 'medium', 'high', 'xhigh', 'max', undefined]) {
    let captured;
    const result = await runCliAgent({
      provider: 'claude', executable: 'claude.exe', model, cwd: tmpdir(), effort,
      prompt: 'Hola', allowedTools: [], readOnly: true, signal: new AbortController().signal,
      spawnProcess(_cmd, args) {
        captured = { args, text: '' };
        const proc = child(chunk => { captured.text += chunk; });
        proc.stdin.once('finish', () => {
          proc.stdout.end(JSON.stringify({ type: 'result', result: 'ok', is_error: false, session_id: 'sample' }));
          proc.stderr.end();
          proc.emit('close', 0);
        });
        return proc;
      },
    });
    assert.equal(result.status, 'completed', result.message);
    assert.equal(captured.text, 'Hola');
    const { args } = captured;
    assert.equal(args[args.indexOf('--model') + 1], model);
    assert.equal(args.filter(x => x === '--effort').length, effort ? 1 : 0);
    if (effort) assert.equal(args[args.indexOf('--effort') + 1], effort);
    assert.equal(args[args.indexOf('--tools') + 1], '');
    assert.ok(args.includes('--safe-mode'));
  }
}

for (const model of ['claude-opus-5-5', 'claude-opus-5-6']) {
  test(`Claude Code usa ${model} y el esfuerzo solicitado sin alterar el texto ni habilitar herramientas`, () => checkClaudeEfforts(model));
}

test('Un esfuerzo incompatible no admite iniciar sesión, consultar la cuenta o abrir el cliente', async () => {
  for (const [provider, model, effort] of [
    ['claude', 'claude-sonnet-4-6', 'xhigh'], ['claude', 'claude-haiku-4-5', 'medium'],
    ['claude', 'claude-opus-5-5', 'ultracode'], ['claude', 'claude-opus-5-5', '--tools'],
    ['claude', 'claude-opus-5-6', 'ultra'], ['claude', 'claude-opus-5-6', 'minimal'],
    ['opencode', 'claude-opus-5-5', 'high'], ['gemini', 'gemini-4-neon-high', 'high'],
  ]) {
    let attempts = 0;
    const result = await runCliAgent({
      provider, model, effort, executable: 'unused', cwd: tmpdir(), prompt: 'Hola',
      signal: new AbortController().signal, verifyClaudeAuth: async () => { attempts++; },
      spawnProcess() { attempts++; throw new Error('no spawn'); },
    });
    assert.equal(result.status, 'failed');
    assert.equal(attempts, 0);
    assert.match(result.message, /esfuerzo/);
  }
});
