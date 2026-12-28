import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CliAgentService } from '../../packages/core/src/cli-agent-service.ts';
import { CodexProjectService } from '../../packages/core/src/codex-project-service.ts';
import { ContextMemoryService } from '../../packages/core/src/context-memory-service.ts';
import { ProjectAgentAdapter } from '../../packages/core/src/project-agent-adapter.ts';
import { resolveObservedRuns } from '../../packages/core/src/observed-run-samples.ts';
import { summarizeProjectUsage } from '../../packages/core/src/agent-token-usage.ts';
import { parseClaudeOutput, parseOpenCodeOutput } from '../../packages/agents/src/cli-agent-runner.ts';
import { AcpWorkspaceStore } from '../../packages/storage/src/acp-workspace-store.ts';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'arconte-provider-lifecycle-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new AcpWorkspaceStore(root);
  for (const id of ['alpha', 'beta']) {
    mkdirSync(join(root, id));
    store.state.projects.push({ id, name: id, root: join(root, id), createdAt: new Date().toISOString(),
      requestedModel: null, confirmedModel: null, agentVersion: null, executablePath: null, preferences: {} });
  }
  store.save();
  return root;
}

for (const provider of ['codex', 'claude']) {
  test(`§6.1 ${provider}: dos turnos, un run de arnés, identidad durable y reconciliación sin reenvío`, async t => {
    const root = fixture(t);
    const telemetry = { inputTokens: 7, outputTokens: 3, cachedInputTokens: 0, totalTokens: 10, usageKey: 'sample' };
    const model = provider === 'codex' ? 'gpt-6.2-astra' : 'claude-fable-5-2';
    const nativeId = 'native-35';
    let sends = 0;
    let inspections = 0;
    let turnIndex = 0;
    let operationKey = 'a'.repeat(2048);
    const handles = [];
    let finished = Promise.withResolvers();
    const wait = Promise.withResolvers();
    const options = {
      dataRoot: root, executable: process.execPath, executableFor: () => process.execPath, clientVersion: '0.1.17',
      probeModels: async () => ({ models: [{ id: model, model, isDefault: true }], effectiveDefaultModel: model, cliVersion: '0.169.1' }),
      execute: async input => {
        sends++;
        const turn = 'turn-' + sends;
        if (provider === 'codex') {
          input.onModel(model, '0.169.1');
          input.onIdentity(nativeId, null);
          input.onIdentity(nativeId, turn);
        } else {
          input.onStreamEvent({ type: 'system', provider, sessionId: nativeId, data: {} });
        }
        if (sends === 1) await wait.promise;
        return { status: 'completed', output: 'respuesta', message: null, threadId: nativeId, turnId: turn,
          sessionId: nativeId, tokenUsage: { ...telemetry, usageKey: turn } };
      },
    };
    const makeService = () => provider === 'codex' ? new CodexProjectService(options) : new CliAgentService(options);
    const host = {
      inspectProfile: async id => {
        inspections++;
        return { schemaVersion: 1, profile: { schemaVersion: 1, id, provider, preferredModel: model }, capabilities: [] };
      },
      reserve: async req => ({
        runId: 'harness-run', workspaceId: 'alpha', taskId: 'task', contextBundleId: 'bundle', profileId: 'profile',
        operationKey, turnIndex, repairCycle: 0, prompt: 'Contenido verificado del proyecto', file: '', mode: 'read-only',
        signal: new AbortController().signal, assertCurrent() {},
        onIdentity(sid) { handles.push(sid); }, onFinished(run) { finished.resolve(run); },
      }),
      events: async function* () {}, respondApproval: async () => {},
    };
    const cwd = join(root, 'alpha');
    const memory = new ContextMemoryService(root, { claudeRoot: null, codexRoot: null, antigravityRoot: null,
      projects: [{ id: 'alpha', name: 'alpha', root: cwd }] });
    const makeAdapter = service => new ProjectAgentAdapter({ provider, service }, 'profile', 'alpha', host, memory);
    const req = { schemaVersion: 1, taskId: 'task', workspaceId: 'alpha', profileId: 'profile', contextBundleId: 'bundle',
      model, criteria: [], limits: { timeoutMs: 6000 }, permissions: [] };
    const service = makeService();
    const adapter = makeAdapter(service);
    const grants = [{ schemaVersion: 1, id: 'grant', projectId: 'alpha' }];
    for (const invalid of [
      { ...req, criteria: [' '] },
      { ...req, limits: { ...req.limits, maxRepairCycles: -1 } },
      { ...req, permissionRefs: grants },
      { ...req, permissions: [{ ...grants[0], id: '' }] },
      { ...req, injectedContext: 'fixture' },
    ]) {
      await assert.rejects(adapter.start(invalid), /invalid agent run request/);
    }
    await assert.rejects(adapter.resume(req), /alcance/i);
    assert.equal(inspections, 0);
    assert.equal(sends, 0);
    const handle = await adapter.start(req);
    assert.deepEqual(handle, { schemaVersion: 1, runId: 'harness-run', nativeSessionId: nativeId });
    const historyPath = join(root, provider === 'codex' ? 'codex' : 'cli-agents', 'project-runs-v1.json');
    const disk = JSON.parse(readFileSync(historyPath)).runs[0];
    assert.equal(disk.threadId ?? disk.sessionId, nativeId);
    assert.equal(disk.status, 'running');
    assert.equal(disk.harnessRunId, handle.runId);
    wait.resolve();
    assert.equal((await finished.promise).status, 'completed');
    await service.close();

    const reopened = makeService();
    const afterRestart = makeAdapter(reopened);
    await assert.rejects(afterRestart.resume({ ...req, nativeSessionId: nativeId }), /reconcilia/i);
    operationKey = 'action-b';
    await assert.rejects(afterRestart.resume({ ...req, nativeSessionId: nativeId }), /reconcilia/i);
    assert.equal(sends, 1);
    ++turnIndex;
    finished = Promise.withResolvers();
    const resumed = await afterRestart.resume({ ...req, nativeSessionId: nativeId });
    assert.deepEqual(resumed, handle);
    await finished.promise;
    await reopened.close();
    assert.deepEqual((await afterRestart.listSessions('profile')).nativeSessionIds, [nativeId]);
    await assert.rejects(afterRestart.readSession('profile', nativeId), /transcripción/i);
    const transcript = join(root, 'native.jsonl');
    const timestamp = new Date().toISOString();
    const messages = provider === 'codex' ? [
      { type: 'session_meta', payload: { id: nativeId, cwd }, timestamp },
      { type: 'event_msg', payload: { type: 'user_message', message: 'mensaje original' }, timestamp },
    ] : [{ type: 'user', uuid: 'source-message', sessionId: nativeId, cwd, timestamp,
      message: { role: 'user', content: 'mensaje original' } }];
    writeFileSync(transcript, messages.map(message => JSON.stringify(message)).join('\n') + '\n');
    memory.importSources({ sources: [{ provider: provider === 'codex' ? 'codex' : 'claude-code', filePath: transcript }] });
    const imported = await afterRestart.readSession('profile', nativeId);
    assert.match(imported.sourceVersion, /^sha256:[a-f0-9]{64}$/);
    assert.equal(imported.messages[0].text, 'mensaje original');
    assert.deepEqual(JSON.parse(readFileSync(historyPath)).runs.map(row => [row.harnessRunId, row.turnIndex]),
      [['harness-run', 1], ['harness-run', 0]]);
    assert.equal(resolveObservedRuns(root).reduce((sum, row) => sum + row.outputTokens, 0), 6);
    const history = JSON.parse(readFileSync(historyPath));
    for (const invalid of [
      { ...history, version: 2 },
      { ...history, runs: [...history.runs, history.runs[0]] },
      { ...history, runs: [{ ...history.runs[0], status: 'fixture' }] },
      { ...history, runs: [{ ...history.runs[0], operationKey: 'b'.repeat(2049) }] },
    ]) {
      writeFileSync(historyPath, JSON.stringify(invalid));
      assert.throws(makeService, /formato incompatible/i);
      assert.deepEqual(resolveObservedRuns(root), []);
    }
    assert.ok(handles.every(id => id === nativeId));
    await assert.rejects(afterRestart.start({ ...req, workspaceId: 'beta' }), /alcance/i);
    assert.throws(() => afterRestart.events('unknown'), /perfil/i);
  });
}

test('CLI rechaza una sesión de un historial antiguo compartida entre dos proyectos antes de iniciar el proceso', async t => {
  const root = fixture(t);
  let calls = 0;
  const options = { dataRoot: root, executableFor: () => process.execPath, execute: async () => {
    ++calls;
    return { status: 'completed', output: 'result', message: null, sessionId: 'shared' };
  } };
  const request = { projectId: 'alpha', provider: 'claude', model: 'claude-fable-5-2', prompt: 'contexto privado' };
  const initial = new CliAgentService(options);
  initial.run(request);
  await new Promise(setImmediate);
  await initial.close();
  const path = join(root, 'cli-agents', 'project-runs-v1.json');
  const history = JSON.parse(readFileSync(path));
  history.runs.push({ ...history.runs[0], id: 'other', projectId: 'beta' });
  writeFileSync(path, JSON.stringify(history));
  const restored = new CliAgentService(options);
  assert.throws(() => restored.run({ ...request, sessionId: 'shared' }), /no pertenece/);
  assert.throws(() => restored.run(request), /más de un proyecto/);
  assert.equal(calls, 1);
  await restored.close();
});

test('salida parcial y errores de proceso nunca confirman un resultado', () => {
  const partial = JSON.stringify({ type: 'text', part: { text: 'incompleto' }, sessionID: 'foo' });
  for (const code of [1, null]) {
    const result = parseOpenCodeOutput('kimi', partial, '', code);
    assert.notEqual(result.status, 'completed');
    assert.equal(result.output, '');
    assert.equal(result.sessionId, 'foo');
  }
  assert.notEqual(parseClaudeOutput(JSON.stringify({ type: 'system', value: 'private fixture' }), '', 0).status, 'completed');
});

test('un subtotal aislado de caché no se presenta como consumo total medido', () => {
  const parsed = parseClaudeOutput(JSON.stringify({ type: 'result', result: 'respuesta', usage: { cache_read_input_tokens: 30 } }), '', 0);
  assert.equal(parsed.tokenUsage.cachedInputTokens, 30);
  assert.equal(parsed.tokenUsage.totalTokens, null);
  const summary = summarizeProjectUsage('alpha', [{ id: 'sample', projectId: 'alpha', tokenUsage: parsed.tokenUsage }]);
  assert.equal(summary.countedRuns, 1);
  assert.equal(summary.reportedTotalRuns, 0);
});
