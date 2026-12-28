import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { bindWorkflowProjects } from '../../apps/desktop/src/main/governance/workflow-delegation.ts';

test('Una etapa pierde su permiso si cambia la carpeta registrada o se elimina el proyecto mientras espera', async () => {
  const project = { id: 'p', root: tmpdir() };
  let registry = [project];
  let sends = 0;
  const authorize = bindWorkflowProjects(async () => () => { sends++; }, () => registry);
  const input = { projectId: project.id, projectRoot: project.root };
  const permit = await authorize(input);
  registry = [{ ...project, root: join(project.root, 'reasignada') }];
  assert.throws(permit, /cambió de carpeta/);
  registry = [];
  assert.throws(permit, /ya no está registrado/);
  assert.equal(sends, 0);
});

test('EGM y Equipo despachan cada paquete exacto al broker desde los adaptadores Desktop', async t => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'arconte-workflow-delegation-'));
  const projectRoot = join(dataRoot, 'real-project');
  mkdirSync(projectRoot);
  const module = source => ({ url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true });
  const hooks = registerHooks({ resolve(id, ctx, next) {
    if (id === 'electron') return module('export const app={isPackaged:true,getPath:()=>""}');
    if (id.endsWith('/cli-agent-project.ts') && ctx.parentURL?.includes('/governance/')) {
      return module('export const resolveCliExecutable=()=>process.execPath');
    }
    if (ctx.parentURL?.includes('/governance/') && id.endsWith('/cli-agent-runner.ts')) {
      return module('export const runCliAgent=o=>globalThis.workflowDispatchFixture(o)');
    }
    if (ctx.parentURL?.includes('/governance/') && id.endsWith('/codex-app-server.ts')) {
      return module('export const resolveCodexExecutable=()=>process.execPath;export const runCodexAppServer=o=>globalThis.workflowDispatchFixture(o)');
    }
    if (ctx.parentURL?.includes('/governance/') && id.endsWith('/antigravity-text-turn.ts')) {
      return module('export const hashAntigravityExecutable=async p=>({executable:p,sha256:"a".repeat(64)});export const prepareAntigravityText=o=>globalThis.workflowAntigravityFixture(o)');
    }
    return next(id, ctx);
  } });
  t.after(() => {
    hooks.deregister();
    delete globalThis.workflowDispatchFixture;
    delete globalThis.workflowAntigravityFixture;
    rmSync(dataRoot, { recursive: true, force: true });
  });
  const { createDesktopEgmStageExecutor } = await import('../../apps/desktop/src/main/governance/egm-executor.ts');
  const { createDesktopTeamExecutor } = await import('../../apps/desktop/src/main/governance/team-executor.ts');
  const sent = [];
  let expected, deny = false;
  let account = { key: '1'.repeat(64), label: 'fixture@example.org' };
  let approvals = 0;
  const authorize = async req => {
    ++approvals;
    assert.equal(req.agentId, expected.agentId);
    assert.equal(req.projectRoot, projectRoot);
    assert.equal(req.projectId, expected.projectId);
    assert.equal(req.operation, expected.operation);
    assert.equal(req.model, expected.model);
    assert.equal(req.file, '');
    const actual = globalThis.workflowDispatchFixture.text;
    assert.deepEqual(req.bundle, { label: expected.label, bytes: Buffer.byteLength(actual),
      sha256: createHash('sha256').update(actual, 'utf8').digest('hex') });
    if (deny || req.signal.aborted) return null;
    return () => req.signal.throwIfAborted();
  };
  globalThis.workflowDispatchFixture = async options => {
    const codex = options.requestedModel !== undefined;
    assert.notEqual(options.cwd, projectRoot);
    if (options.provider === 'claude') assert.deepEqual(options.allowedTools, []);
    const text = codex ? JSON.stringify({ request: options.prompt, document: { name: options.file, text: options.content } }) : options.prompt;
    assert.ok(text.includes('Sólo la fuente'));
    assert.ok(text.includes('¿Qué dice?'));
    globalThis.workflowDispatchFixture.text = text;
    let permit;
    try { permit = await options.authorizeDispatch(options.provider === 'gemini' ? null : account, options.signal); }
    catch (error) { return { status: 'failed', message: error.message, output: '', sessionId: null }; }
    if (!permit) return { status: 'cancelled', message: 'Denegación', output: '', sessionId: null };
    permit();
    sent.push({ session: options.sessionId, text });
    if (codex) options.onModel(options.requestedModel, 'test');
    return { status: 'completed', output: 'resultado', message: null, sessionId: 'ses-egm', effectiveModel: options.model };
  };
  globalThis.workflowAntigravityFixture = async options => {
    assert.equal(options.executablePath, process.execPath);
    assert.equal(options.executableSha256, 'a'.repeat(64));
    assert.ok(options.text.includes('Sólo la fuente'));
    assert.ok(options.text.includes('¿Qué dice?'));
    options.verifySource();
    globalThis.workflowDispatchFixture.text = options.text;
    const permit = await options.authorize({
      agentId: 'antigravity',
      operation: options.operation ?? 'team-step',
      model: options.model,
      bundle: {
        label: options.label,
        bytes: Buffer.byteLength(options.text),
        sha256: createHash('sha256').update(options.text, 'utf8').digest('hex'),
      },
      projectId: options.projectId,
      projectRoot: options.projectRoot,
      file: '',
      account: null,
      signal: options.signal,
    });
    if (!permit) throw Object.assign(new Error('No hay autorización vigente para este contenido.'), { code: 'AGY_PERMISSION' });
    return {
      agent: 'arconte-fixture',
      model: options.model,
      conversationId: 'conv-agy-1',
      partialOutput: '',
      tokenUsage: { inputTokens: 12, outputTokens: 8, cachedInputTokens: 0, totalTokens: 20, usageKey: 'conv-agy-1:1' },
      ready: true,
      async run() {
        permit();
        sent.push({ session: null, text: options.text });
        return 'resultado';
      },
      async dispose() {},
    };
  };
  const egm = createDesktopEgmStageExecutor(dataRoot, 'test', authorize);
  const team = createDesktopTeamExecutor(dataRoot, 'test', authorize);
  const context = { readOnly: true, projectRoot, projectId: 'p', prompt: '¿Qué dice?', contextMarkdown: 'Sólo la fuente', model: 'test-model' };
  const stage = { ...context, stageId: 'draft', action: 'redactar', egmRunId: 'egm-1', agentId: 'claude-code', sessionId: null };
  const step = { ...context, runId: 'team-1', role: 'researcher', workstreamId: 'ws-1', signal: new AbortController().signal };
  await t.test('el plazo de EGM excluye la espera de aprobación e incluye la segunda verificación de cuenta', async sub => {
    sub.mock.timers.enable({ apis: ['setTimeout'] });
    const samples = [];
    const delayed = createDesktopEgmStageExecutor(dataRoot, 'test', async req => {
      sub.mock.timers.tick(240_001);
      samples.push(req.signal.aborted);
      return () => req.signal.throwIfAborted();
    });
    sub.mock.method(globalThis, 'workflowDispatchFixture', async options => {
      const permit = await options.authorizeDispatch(account, options.signal);
      sub.mock.timers.tick(5_000);
      permit();
      sub.mock.timers.tick(234_999);
      samples.push(options.signal.aborted);
      permit();
      sub.mock.timers.tick(1);
      samples.push(options.signal.aborted);
      return { status: 'interrupted', output: '', message: 'Plazo agotado' };
    });
    await delayed(stage);
    assert.deepEqual(samples, [false, false, true]);
  });
  await t.test('la sesión del autor requiere la cuenta, proyecto, modelo y ejecución del borrador', async () => {
    expected = { ...stage, operation: 'egm-stage', label: 'EGM · draft · redactar' };
    const draft = await egm(stage);
    assert.equal(draft.sessionId, 'ses-egm');
    const nextStage = { ...stage, stageId: 'propose-adjustments', action: 'evaluar-y-proponer', sessionId: draft.sessionId,
      authorSession: JSON.parse(JSON.stringify(draft.authorSession)) };
    expected = { ...nextStage, operation: 'egm-stage', label: 'EGM · propose-adjustments · evaluar-y-proponer' };
    const restartedExecutor = createDesktopEgmStageExecutor(dataRoot, 'test', authorize);
    assert.equal((await restartedExecutor(nextStage)).status, 'completed');
    assert.equal(sent.at(-1).session, 'ses-egm');
    const prior = { sends: sent.length, asks: approvals };
    await assert.rejects(egm({ ...nextStage, stageId: 'review' }), /sesión nueva/);
    for (const change of [{ projectId: 'other' }, { model: 'other' }, { egmRunId: 'other' }]) {
      await assert.rejects(egm({ ...nextStage, ...change }), /cuenta verificada/);
    }
    account = { key: '2'.repeat(64), label: 'another@example.org' };
    assert.equal((await restartedExecutor(nextStage)).status, 'failed');
    assert.equal(sent.length, prior.sends);
    assert.equal(approvals, prior.asks);
  });
  await t.test('la revisión Codex y las etapas Antigravity nacen aisladas, mientras forja se bloquea antes de autorizar', async () => {
    const review = { ...stage, agentId: 'codex', stageId: 'review', action: 'revisar' };
    expected = { ...review, operation: 'egm-stage', label: 'EGM · review · revisar' };
    assert.equal((await egm(review)).sessionId, null);
    const agyDraft = { ...stage, agentId: 'antigravity', model: 'gemini-4-neon-high' };
    expected = { ...agyDraft, operation: 'egm-stage', label: 'EGM · draft · redactar' };
    const agyRes = await egm(agyDraft);
    assert.equal(agyRes.status, 'completed');
    assert.equal(agyRes.sessionId, null);
    assert.equal(agyRes.effectiveModel, 'gemini-4-neon-high');
    const prior = [approvals, sent.length];
    const blocked = await egm({ ...stage, agentId: 'forja' });
    assert.equal(blocked.status, 'failed');
    assert.match(blocked.error, /readonly-unsupported/);
    assert.deepEqual([approvals, sent.length], prior);
  });
  await t.test('Desktop empaquetado descarta roles incompatibles antes del permiso aunque se solicite el doble', async () => {
    const prior = [approvals, sent.length];
    const previous = process.env.ARCONTE_TEAM_TEST_EXECUTOR;
    try {
      process.env.ARCONTE_TEAM_TEST_EXECUTOR = '1';
      for (const role of ['researcher', 'reviewer', 'verifier']) {
        for (const agentId of ['opencode', 'kimi', 'deepseek']) {
          const result = await team({ ...step, agentId, role, readOnly: true });
          assert.equal(result.status, 'failed');
          assert.match(result.error, /readonly-unsupported/);
        }
        assert.equal((await team({ ...step, agentId: 'codex', role, readOnly: false })).status, 'failed');
        assert.equal((await team({ ...step, agentId: 'antigravity', role, readOnly: false })).status, 'failed');
      }
      assert.equal((await team({ ...step, agentId: 'claude-code', role: 'inventado' })).status, 'failed');
      assert.deepEqual([approvals, sent.length], prior);
    } finally {
      if (previous === undefined) delete process.env.ARCONTE_TEAM_TEST_EXECUTOR;
      else process.env.ARCONTE_TEAM_TEST_EXECUTOR = previous;
    }
  });
  await t.test('cada investigación, verificación y cancelación conserva el rol y el paquete (incluyendo Antigravity)', async () => {
    for (const agentId of ['codex', 'claude-code', 'antigravity']) {
      const investigation = { ...step, agentId, ...(agentId === 'antigravity' && { model: 'gemini-helium-high' }) };
      expected = { ...investigation, operation: 'team-step', label: 'Equipo · investigación · ws-1' };
      const res = await team(investigation);
      assert.equal(res.status, 'completed');
      if (agentId === 'antigravity') assert.equal(res.tokenUsage?.totalTokens, 20);
    }
    for (const agentId of ['claude-code', 'antigravity']) {
      const verification = {
        ...step,
        role: 'verifier',
        workstreamId: null,
        agentId,
        ...(agentId === 'antigravity' && { model: 'gemini-4-neon-high' }),
      };
      expected = { ...verification, operation: 'team-step', label: 'Equipo · verificación' };
      const sends = sent.length;
      deny = true;
      assert.equal((await team(verification)).status, 'cancelled');
      deny = false;
      assert.equal((await team({ ...verification, signal: AbortSignal.abort() })).status, 'cancelled');
      assert.equal(sent.length, sends);
    }
  });
});
