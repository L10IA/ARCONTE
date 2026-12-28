import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  BASE_TEAM_TEMPLATE,
  resolveTeamPlan,
  validateTeamTemplate,
  type MemberRef,
  type TeamTemplate,
} from '../../packages/contracts/src/api-workers.ts';
import { teamPermissionScopes, type TeamExecutionRun } from '../../packages/contracts/src/team-execution.ts';
import { ApiConnectionService, type SecretCipher } from '../../packages/core/src/api-connection-service.ts';
import {
  normalizeWorkerBaseUrl,
  resolveWorkerModelDefaults,
  stripReasoningBlocks,
  workerChatCompletion,
} from '../../packages/core/src/api-worker-client.ts';
import { findOutboundPrivateData } from '../../packages/core/src/outbound-privacy.ts';
import { PolicyBrokerService } from '../../packages/core/src/policy-broker-service.ts';
import { TeamExecutionService } from '../../packages/core/src/team-execution-service.ts';
import { parseReview, validateOrchestratorPlan } from '../../packages/core/src/team-hierarchy.ts';
import { TeamTemplateService } from '../../packages/core/src/team-template-service.ts';

// Llave ficticia construida por partes para que los escáneres no la confundan con un secreto real.
const FAKE_KEY = ['nv', 'api-', 'PRUEBA', 'centinela', '0123456789abcdef'].join('');
const OTHER_KEY = ['nv', 'api-', 'OTRA', 'centinela', 'fedcba9876543210'].join('');

function workspace(t: TestContext) {
  const root = resolve(tmpdir());
  const base = mkdtempSync(join(root, 'arconte-api-workers-'));
  t.after(() => {
    assert.equal(dirname(resolve(base)), root);
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const dataRoot = join(base, 'data');
  mkdirSync(dataRoot);
  return { base, dataRoot };
}

/** Cifrado reversible de prueba: no deja el texto plano en disco. */
function fakeCipher(available = true): SecretCipher {
  return {
    isAvailable: () => available,
    encrypt: plain => Buffer.from('cifrado:' + Buffer.from(plain, 'utf8').toString('base64').split('').reverse().join('')),
    decrypt: blob => Buffer.from(blob.toString('utf8').slice('cifrado:'.length).split('').reverse().join(''), 'base64').toString('utf8'),
  };
}

interface MockCall { url: string; method: string; auth: string | null; body: unknown }

async function mockProvider(t: TestContext, handler: (req: IncomingMessage, res: ServerResponse, body: string, n: number) => void) {
  const calls: MockCall[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      calls.push({ url: req.url ?? '', method: req.method ?? '', auth: req.headers.authorization ?? null, body: body ? JSON.parse(body) : null });
      handler(req, res, body, calls.length);
    });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise<void>(r => server.close(() => r())));
  const port = (server.address() as { port: number }).port;
  return { baseUrl: `http://127.0.0.1:${port}/v1`, calls };
}

const json = (res: ServerResponse, status: number, data: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(data));
};

const completion = (content: string) => ({ model: 'modelo-prueba', choices: [{ message: { role: 'assistant', content } }], usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 } });

test('URL base: HTTPS obligatorio salvo loopback; sin credenciales, consulta ni fragmento', () => {
  assert.equal(normalizeWorkerBaseUrl('https://integrate.api.nvidia.com/v1/').baseUrl, 'https://integrate.api.nvidia.com/v1');
  assert.equal(normalizeWorkerBaseUrl('http://127.0.0.1:11434/v1').loopback, true);
  assert.equal(normalizeWorkerBaseUrl('https://openrouter.ai/api/v1').loopback, false);
  for (const bad of ['http://proveedor.example.com/v1', 'https://usuario:clave@proveedor.example.com', 'https://p.example.com/v1?x=1', 'https://p.example.com/#f', 'ftp://p.example.com', 'no-es-url']) {
    assert.throws(() => normalizeWorkerBaseUrl(bad), Error, bad);
  }
});

test('cliente: reintenta 429 y 503 con Retry-After, rechaza redirecciones y no reintenta 401', async t => {
  const flaky = await mockProvider(t, (_req, res, _body, n) => {
    if (n === 1) return json(res, 429, {}, { 'Retry-After': '0' });
    if (n === 2) return json(res, 503, {});
    json(res, 200, completion('listo'));
  });
  const ok = await workerChatCompletion({ model: 'm', messages: [{ role: 'user', content: 'hola' }] }, { baseUrl: flaky.baseUrl, apiKey: FAKE_KEY, retryBaseMs: 1 });
  assert.equal(ok.content, 'listo');
  assert.deepEqual(ok.usage, { inputTokens: 11, outputTokens: 7, totalTokens: 18 });
  assert.equal(flaky.calls.length, 3);
  assert.equal(flaky.calls[0]!.auth, 'Bearer ' + FAKE_KEY);

  const redirect = await mockProvider(t, (_req, res) => { res.writeHead(302, { Location: 'https://otro.example.com/robar' }); res.end(); });
  await assert.rejects(workerChatCompletion({ model: 'm', messages: [] }, { baseUrl: redirect.baseUrl, apiKey: FAKE_KEY, retryBaseMs: 1 }), /redirigir/);

  const denied = await mockProvider(t, (_req, res) => json(res, 401, { error: 'no' }));
  await assert.rejects(workerChatCompletion({ model: 'm', messages: [] }, { baseUrl: denied.baseUrl, apiKey: FAKE_KEY, retryBaseMs: 1 }),
    err => /401/.test((err as Error).message) && !(err as Error).message.includes(FAKE_KEY));
  assert.equal(denied.calls.length, 1);

  const huge = await mockProvider(t, (_req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('"' + 'x'.repeat(2 * 1024 * 1024 + 10) + '"'); });
  await assert.rejects(workerChatCompletion({ model: 'm', messages: [] }, { baseUrl: huge.baseUrl, apiKey: null, retryBaseMs: 1 }), /límite/);
});

test('conexiones: la llave nunca sale del servicio, se cifra en disco y cambiar host u olvidarla la retira', async t => {
  const w = workspace(t);
  const provider = await mockProvider(t, (req, res) => req.url?.endsWith('/models')
    ? json(res, 200, { data: [{ id: 'modelo-b' }, { id: 'modelo-a' }] })
    : json(res, 200, completion('ok')));
  const service = new ApiConnectionService(w.dataRoot, { cipher: fakeCipher(), retryBaseMs: 1 });
  const empty = await service.getSnapshot();
  assert.deepEqual(empty.connections, [], 'Una instalación limpia no trae conexiones.');

  let snap = await service.create({ label: 'Local de prueba', preset: 'local', baseUrl: provider.baseUrl });
  const id = snap.connections[0]!.id;
  assert.equal(snap.connections[0]!.dataLeavesDevice, false);
  snap = await service.setKey({ id, apiKey: FAKE_KEY });
  assert.equal(snap.connections[0]!.hasKey, true);
  assert.equal(snap.connections[0]!.keyStorage, 'encrypted');

  const models = await service.discoverModels({ id });
  assert.deepEqual(models.models, ['modelo-a', 'modelo-b']);
  snap = await service.setEnabledModels({ id, models: ['modelo-a'] });
  const tested = await service.test({ id });
  assert.equal(tested.ok, true);
  const sealA = service.seal(id)!;

  // Ningún resultado, ni archivo en disco, contiene la llave en claro.
  const everything = JSON.stringify([snap, models, tested, sealA, await service.getSnapshot()]);
  assert.ok(!everything.includes(FAKE_KEY));
  const onDisk = readdirSync(join(w.dataRoot, 'api-workers'), { recursive: true, withFileTypes: true })
    .filter(e => e.isFile()).map(e => readFileSync(join(e.parentPath, e.name)).toString('utf8')).join('\n');
  assert.ok(!onDisk.includes(FAKE_KEY), 'La llave no queda en claro en el disco.');
  await assert.rejects(service.call({ connectionId: id, model: 'modelo-b', messages: [] }), /no está habilitado/);

  // Cambiar la llave cambia la huella; cambiar de host retira la llave.
  await service.setKey({ id, apiKey: OTHER_KEY });
  assert.notEqual(service.seal(id)!.accountKey, sealA.accountKey);
  snap = await service.update({ id, baseUrl: provider.baseUrl.replace('127.0.0.1', 'localhost') });
  assert.equal(snap.connections[0]!.hasKey, false);
  snap = await service.setKey({ id, apiKey: FAKE_KEY });
  snap = await service.forgetKey({ id });
  assert.equal(snap.connections[0]!.hasKey, false);

  // Sin cifrado del sistema solo se admite una llave de sesión, en memoria.
  const noCrypto = new ApiConnectionService(w.dataRoot, { cipher: fakeCipher(false) });
  await assert.rejects(noCrypto.setKey({ id, apiKey: FAKE_KEY }), /no ofrece cifrado/);
  const session = await noCrypto.setKey({ id, apiKey: FAKE_KEY, sessionOnly: true });
  assert.equal(session.connections[0]!.keyStorage, 'session');
  assert.equal((await new ApiConnectionService(w.dataRoot, { cipher: fakeCipher(false) }).getSnapshot()).connections[0]!.hasKey, false);

  await assert.rejects(service.create({ label: 'Remota sin TLS', preset: 'openai-compatible', baseUrl: 'http://proveedor.example.com/v1' }), /HTTPS/);
});

test('filtro de salida: bloquea llaves de proveedores, correos y rutas personales', () => {
  const hits = findOutboundPrivateData([
    { source: 'a.md', text: 'clave ' + FAKE_KEY },
    { source: 'b.md', text: 'contacto: persona@empresa.com.mx' },
    { source: 'c.md', text: 'ver C:\\Users\\alguien\\Desktop\\x.txt' },
    { source: 'd.md', text: 'Texto técnico sin datos sensibles.' },
  ]);
  assert.deepEqual([...new Set(hits.map(h => h.source))].sort(), ['a.md', 'b.md', 'c.md']);
});

const cli = (agentId: 'antigravity' | 'claude-code' | 'codex', model: string): MemberRef => ({ kind: 'cli-agent', agentId, model });
const api = (connectionId: string, model: string): MemberRef => ({ kind: 'api-worker', connectionId, model });
const seat = (id: string, member: MemberRef, fallback: MemberRef[] = []) =>
  ({ id, label: id, member, fallback, access: 'read-only' as const, budget: { maxOutputTokens: 4096, maxCalls: 2, maxConcurrent: 1 } });

function customTemplate(connectionId: string, overrides: Partial<TeamTemplate> = {}): TeamTemplate {
  return {
    schemaVersion: 1, id: 'tpl-0123456789ab', name: 'Equipo con obreros', builtin: false, revision: 1, updatedAt: '2026-11-28T00:00:00.000Z',
    levels: [
      { id: 'orquestacion', name: 'Orquestación', role: 'orchestration', seats: [seat('orquestador', api(connectionId, 'modelo-a'))] },
      { id: 'supervision', name: 'Segundo al mando', role: 'supervision', seats: [seat('segundo', cli('claude-code', 'claude-opus-5-5'))] },
      { id: 'frentes', name: 'Frentes', role: 'workers', seats: [seat('obrero-1', api(connectionId, 'modelo-a')), seat('linea-codex', cli('codex', 'gpt-6.2-astra'))] },
    ],
    verifier: seat('verificador', cli('claude-code', 'claude-opus-5-5')),
    secondOpinion: null,
    runTokenCap: null,
    ...overrides,
  };
}

test('plantillas: valida las reglas de la sección 3 y los topes 4/4/8', () => {
  const conn = 'conn-0123456789ab';
  assert.deepEqual(validateTeamTemplate(BASE_TEAM_TEMPLATE), []);
  assert.deepEqual(validateTeamTemplate(customTemplate(conn)), []);
  const t = customTemplate(conn);
  const errors = (tpl: TeamTemplate) => validateTeamTemplate(tpl).join(' ');
  assert.match(errors({ ...t, verifier: seat('verificador', api(conn, 'modelo-a')) }), /verificador/i);
  assert.match(errors({ ...t, verifier: seat('verificador', cli('codex', 'gpt-6.2-astra')) }), /titular de un frente/);
  const fronts = (n: number) => ({ ...t, levels: [t.levels[0]!, { ...t.levels[2]!, seats: Array.from({ length: n }, (_, i) => seat('f-' + i, api(conn, 'modelo-a'))) }] });
  assert.match(errors(fronts(1)), /de 2 a 8/);
  assert.match(errors(fronts(9)), /de 2 a 8/);
  assert.deepEqual(validateTeamTemplate(fronts(8)), []);
  const opencode = { ...t, levels: [t.levels[0]!, { ...t.levels[2]!, seats: [seat('a', { kind: 'cli-agent', agentId: 'opencode', model: 'kimi-k2' }), seat('b', api(conn, 'modelo-a'))] }] };
  assert.match(errors(opencode), /solo lectura/);
  const tooDeep = { ...t, levels: [t.levels[0]!, t.levels[1]!, { ...t.levels[1]!, id: 's2' }, { ...t.levels[1]!, id: 's3' }, t.levels[2]!] };
  assert.match(errors(tooDeep), /niveles/);
});

test('«Equipo base» reparte igual con Antigravity disponible o sin él', () => {
  for (const agy of [true, false]) {
    const plan = resolveTeamPlan(BASE_TEAM_TEMPLATE, {
      cliAvailable: (a: string) => a !== 'antigravity' || agy, apiAvailable: () => false,
    });
    assert.deepEqual(plan.blockers, []);
    assert.deepEqual(plan.orchestrator.member, cli('claude-code', 'claude-opus-5-5'));
    assert.deepEqual(plan.fronts.map(f => f.member), [cli('codex', 'gpt-6.2-astra'), cli('codex', 'gpt-6.2-astra')]);
    assert.deepEqual(plan.verifier.member, cli('claude-code', 'claude-opus-5-5'));
  }
});

test('una plantilla propia puede poner a Antigravity y conserva el relevo con desplazamiento', () => {
  const claude = cli('claude-code', 'claude-opus-5-5');
  const codex = cli('codex', 'gpt-6.2-astra');
  const gemini = cli('antigravity', 'gemini-4-neon-high');
  const template = structuredClone(BASE_TEAM_TEMPLATE);
  Object.assign(template, { id: 'tpl-0123456789ab', builtin: false });
  template.levels[0]!.seats[0] = seat('orquestador', gemini, [claude]);
  template.levels.at(-1)!.seats[0] = seat('ws-1', claude, [codex]);
  template.verifier = seat('verificador', gemini, [claude]);
  assert.deepEqual(validateTeamTemplate(template), []);
  const probe = (agy: boolean) => ({ cliAvailable: (a: string) => a !== 'antigravity' || agy, apiAvailable: () => false });
  const online = resolveTeamPlan(template, probe(true));
  assert.deepEqual(online.blockers, []);
  assert.deepEqual([online.orchestrator.member, ...online.fronts.map(f => f.member), online.verifier.member], [gemini, claude, codex, gemini]);
  const offline = resolveTeamPlan(template, probe(false));
  assert.deepEqual(offline.blockers, []);
  assert.deepEqual([offline.orchestrator.member, ...offline.fronts.map(f => f.member), offline.verifier.member], [claude, codex, codex, claude]);
  assert.match(offline.fronts[0]!.reason ?? '', /Desplazado/);
});

test('un relevo de investigación preserva la independencia y explica por qué cambia el verificador', () => {
  const template = customTemplate('conn-0123456789ab');
  const author = cli('claude-code', 'claude-opus-5-5');
  const backup = cli('codex', 'gpt-6.2-astra');
  const unavailable = api('conn-fedcba987654', 'otro-modelo');
  template.levels[2]!.seats[1] = seat('investigar', unavailable, [author]);
  template.verifier = seat('verificar', author, [backup]);
  assert.deepEqual(validateTeamTemplate(template), []);
  const original = structuredClone(template);
  const plan = resolveTeamPlan(template, {
    cliAvailable: () => true,
    apiAvailable: id => id === 'conn-0123456789ab',
  });
  assert.deepEqual(plan.blockers, []);
  assert.deepEqual(plan.fronts[1]!.member, author);
  assert.deepEqual(plan.verifier.member, backup);
  assert.match(plan.verifier.reason ?? '', /independiente de quienes investigan/);
  assert.deepEqual(template, original);
});

test('servicio de plantillas: «Equipo base» no se edita, revisiones y predeterminada', async t => {
  const w = workspace(t);
  const svc = new TeamTemplateService(w.dataRoot);
  let snap = await svc.getSnapshot();
  assert.equal(snap.templates.length, 1);
  assert.equal(snap.defaultTemplateId, BASE_TEAM_TEMPLATE.id);
  await assert.rejects(svc.save({ template: { ...BASE_TEAM_TEMPLATE } }), /no se edita/);
  await assert.rejects(svc.remove({ id: BASE_TEAM_TEMPLATE.id }), /no se puede borrar/);
  snap = await svc.duplicate({ id: BASE_TEAM_TEMPLATE.id });
  const copy = snap.templates[1]!;
  assert.equal(copy.builtin, false);
  assert.equal(copy.revision, 1);
  await assert.rejects(svc.save({ template: { ...copy, revision: 0 } }), /otra ventana/);
  snap = await svc.save({ template: { ...copy, name: 'Mi equipo' } });
  assert.equal(snap.templates[1]!.revision, 2);
  await svc.setDefault({ id: copy.id });
  assert.equal(svc.resolve().name, 'Mi equipo');
  snap = await svc.remove({ id: copy.id });
  assert.equal(snap.defaultTemplateId, BASE_TEAM_TEMPLATE.id);
});

test('equipo con obrero por API: sella destino y llave, filtra la salida, mide tokens y verifica un agente CLI', async t => {
  const w = workspace(t);
  const projectRoot = join(w.base, 'repo');
  mkdirSync(projectRoot);
  writeFileSync(join(projectRoot, 'SPEC.md'), 'Criterios verificables del equipo con obreros.\n');
  writeFileSync(join(projectRoot, 'PRIVADO.md'), 'Contacto: persona@empresa.com.mx\n');
  for (const args of [['init'], ['config', 'user.email', 'equipo@arconte.invalid'], ['config', 'user.name', 'ARCONTE'], ['add', '.'], ['commit', '-m', 'base']]) {
    execFileSync('git', args, { cwd: projectRoot, stdio: 'ignore', windowsHide: true });
  }
  const provider = await mockProvider(t, (req, res) => req.url?.endsWith('/models')
    ? json(res, 200, { data: [{ id: 'modelo-a' }] })
    : json(res, 200, completion('Informe del obrero sobre SPEC.md: cobertura completa.')));
  const connections = new ApiConnectionService(w.dataRoot, { cipher: fakeCipher(), retryBaseMs: 1 });
  const conn = (await connections.create({ label: 'Obreros locales', preset: 'local', baseUrl: provider.baseUrl })).connections[0]!.id;
  await connections.setKey({ id: conn, apiKey: FAKE_KEY });
  await connections.setEnabledModels({ id: conn, models: ['modelo-a'] });
  const templates = new TeamTemplateService(w.dataRoot);
  await templates.save({ template: customTemplate(conn) });
  const templateId = (await templates.getSnapshot()).templates[1]!.id;

  const policyBroker = new PolicyBrokerService(w.dataRoot);
  const cliCalls: string[] = [];
  const team = new TeamExecutionService(w.dataRoot, {
    gitTimeoutMs: 60_000,
    policyBroker,
    getProjects: () => [{ id: 'proj', name: 'Proyecto', root: projectRoot }],
    getTasks: () => [{ id: 'task', projectId: 'proj' }],
    apiWorkers: connections,
    templates,
    teamExecutor: async input => {
      cliCalls.push(`${input.role}:${input.agentId}`);
      return input.role === 'verifier'
        ? { status: 'completed', output: '{"criteriaVerdicts":[]}', criteriaVerdicts: [], effectiveModel: input.model, sessionId: 'ses-v', error: null }
        : { status: 'completed', output: 'Informe de Codex sobre SPEC.md', effectiveModel: input.model, sessionId: 'ses-c', error: null };
    },
  });

  const proposed = await team.proposeTeamRun({ projectId: 'proj', taskId: 'task', objective: 'Revisar la especificación.', sourceFiles: ['SPEC.md'], templateId });
  const run = proposed.run;
  assert.equal(run.templateId, templateId);
  assert.equal(run.coordinator, 'api:' + conn, 'El usuario eligió un obrero por API como orquestador.');
  assert.equal(run.workstreams[0]!.agentId, 'api:' + conn);
  assert.equal(run.workstreams[0]!.worker?.host, new URL(provider.baseUrl).host);
  assert.equal(run.verifierAgentId, 'claude-code');
  const scopes = teamPermissionScopes(run);
  assert.equal(scopes[0]!.destination, new URL(provider.baseUrl).host);
  assert.ok(!JSON.stringify(run).includes(FAKE_KEY));

  // Si la llave cambia después de proponer, la autorización ya no coincide.
  // ARCONTE guarda el sello nuevo para que el usuario autorice el reparto vigente.
  await connections.setKey({ id: conn, apiKey: OTHER_KEY });
  await assert.rejects(team.confirmAndLaunchTeamRun({ runId: run.id, approvedPermissions: scopes }), /plan-changed/);
  const sealed = (await team.getSnapshot()).runs.find(r => r.id === run.id)!;
  assert.notEqual(sealed.workstreams[0]!.worker?.accountKey, run.workstreams[0]!.worker?.accountKey);
  const launched = await team.confirmAndLaunchTeamRun({ runId: run.id, approvedPermissions: teamPermissionScopes(sealed) });
  const done = await waitFor(team, launched.run.id, r => r.status !== 'running');
  const workerAttempt = done.workstreams[0]!.attempts.at(-1)!;
  assert.equal(workerAttempt.status, 'completed', workerAttempt.error ?? '');
  assert.deepEqual(workerAttempt.tokenUsage, { inputTokens: 11, outputTokens: 7, totalTokens: 18 });
  const chat = provider.calls.filter(c => c.url.endsWith('/chat/completions'));
  assert.equal(chat.length, 1);
  assert.equal(chat[0]!.auth, 'Bearer ' + OTHER_KEY);
  // El supervisor CLI revisa los dos frentes; su respuesta no es JSON y el informe pasa sin cambios al verificador.
  assert.deepEqual(cliCalls.sort(), ['researcher:codex', 'reviewer:claude-code', 'reviewer:claude-code']);
  assert.deepEqual(done.workstreams.map(ws => ws.attempts.at(-1)!.reviews?.map(r => r.decision)), [['invalid'], ['invalid']]);
  assert.ok(scopes.some(s => s.role === 'review:segundo' && s.agentId === 'claude-code'));
  assert.ok(!JSON.stringify(await team.getSnapshot()).includes(FAKE_KEY));
  assert.ok(!JSON.stringify(await team.getSnapshot()).includes(OTHER_KEY));

  // Un archivo con datos sensibles no sale hacia el obrero.
  const blocked = await team.proposeTeamRun({ projectId: 'proj', taskId: 'task', objective: 'Revisar datos.', sourceFiles: ['PRIVADO.md'], templateId });
  const blockedRun = await team.confirmAndLaunchTeamRun({ runId: blocked.run.id, approvedPermissions: teamPermissionScopes(blocked.run) });
  const settledBlocked = await waitFor(team, blockedRun.run.id, r => r.status !== 'running');
  assert.match(settledBlocked.workstreams[0]!.attempts.at(-1)!.error ?? '', /outbound-private-data/);
  assert.equal(provider.calls.filter(c => c.url.endsWith('/chat/completions')).length, 1, 'No hubo una segunda llamada al proveedor.');

  // Reintento tras rotar la llave: primero se rechaza la autorización vieja sin destruir el lote; con la nueva se reintenta.
  await connections.setKey({ id: conn, apiKey: FAKE_KEY });
  const failed = settledBlocked.workstreams[0]!.attempts.at(-1)!;
  await assert.rejects(team.reconcileAndRetryWorkstream({ runId: settledBlocked.id, workstreamId: 'ws-1', previousAttemptId: failed.attemptId,
    approvedPermissions: teamPermissionScopes(settledBlocked) }), /plan-changed/);
  const refreshed = (await team.getSnapshot()).runs.find(r => r.id === settledBlocked.id)!;
  assert.ok(refreshed.permissionBundleId, 'El lote anterior sigue vigente tras el rechazo.');
  const retried = await team.reconcileAndRetryWorkstream({ runId: refreshed.id, workstreamId: 'ws-1', previousAttemptId: failed.attemptId,
    approvedPermissions: teamPermissionScopes(refreshed) });
  assert.notEqual(retried.run.permissionBundleId, refreshed.permissionBundleId);
  const afterRetry = await waitFor(team, refreshed.id, r => r.status !== 'running');
  assert.match(afterRetry.workstreams[0]!.attempts.at(-1)!.error ?? '', /outbound-private-data/, 'El reintento llegó a ejecutarse.');

  // El obrero no puede verificar.
  const third = await team.proposeTeamRun({ projectId: 'proj', taskId: 'task', objective: 'Otra revisión.', sourceFiles: ['SPEC.md'], templateId });
  await assert.rejects(team.confirmAndLaunchTeamRun({ runId: third.run.id, approvedPermissions: teamPermissionScopes(third.run), verifierAgentId: ('api:' + conn) as never }), /no puede verificar/);
});

test('revisión independiente: llave atada a su host, destino comprobado al enviar, niveles intermedios y registro dañado', async t => {
  const w = workspace(t);
  const provider = await mockProvider(t, (_req, res) => json(res, 200, completion('ok')));
  const service = new ApiConnectionService(w.dataRoot, { cipher: fakeCipher(), retryBaseMs: 1 });
  const id = (await service.create({ label: 'Remota', preset: 'openai-compatible', baseUrl: 'https://a.example.com/v1' })).connections[0]!.id;
  await service.setKey({ id, apiKey: FAKE_KEY });
  // Simula restaurar un respaldo con otro host: la llave guardada no vale para ese host.
  const statePath = join(w.dataRoot, 'api-workers', 'connections-v1.json');
  const saved = JSON.parse(readFileSync(statePath, 'utf8'));
  saved.connections[0].baseUrl = 'https://b.example.com/v1';
  writeFileSync(statePath, JSON.stringify(saved));
  assert.equal((await service.getSnapshot()).connections[0]!.hasKey, false);
  assert.equal(service.seal(id), null);

  // El destino autorizado se comprueba justo antes de enviar.
  const local = (await service.create({ label: 'Local', preset: 'local', baseUrl: provider.baseUrl })).connections[1]!.id;
  await service.setEnabledModels({ id: local, models: ['m'] });
  const seal = service.seal(local)!;
  await assert.rejects(service.call({ connectionId: local, model: 'm', messages: [], expected: { host: 'otro.example.com', accountKey: seal.accountKey } }), /destination-changed/);
  assert.equal(provider.calls.length, 0);
  assert.equal((await service.call({ connectionId: local, model: 'm', messages: [], expected: { host: seal.host, accountKey: seal.accountKey } })).content, 'ok');

  const conn = 'conn-0123456789ab';
  const tpl = customTemplate(conn);
  const bogus = { ...tpl, levels: [tpl.levels[0]!, { ...tpl.levels[1]!, role: 'otro' as never }, tpl.levels[2]!] };
  assert.match(validateTeamTemplate(bogus).join(' '), /intermedios/);

  // Un registro de plantillas dañado no impide proponer con «Equipo base».
  mkdirSync(join(w.dataRoot, 'team-templates'), { recursive: true });
  writeFileSync(join(w.dataRoot, 'team-templates', 'templates-v1.json'), '{"version": 9}');
  const templates = new TeamTemplateService(w.dataRoot);
  assert.throws(() => templates.resolve(null), /incompatible/);
  const projectRoot = join(w.base, 'repo');
  mkdirSync(projectRoot);
  writeFileSync(join(projectRoot, 'SPEC.md'), 'Especificación.\n');
  const team = new TeamExecutionService(w.dataRoot, {
    gitTimeoutMs: 60_000,
    getProjects: () => [{ id: 'proj', name: 'Proyecto', root: projectRoot }],
    getTasks: () => [{ id: 'task', projectId: 'proj' }],
    templates,
  });
  // Con Antigravity disponible, Claude Code sigue coordinando y verificando salvo petición expresa.
  const request = { projectId: 'proj', taskId: 'task', objective: 'Revisar.', sourceFiles: ['SPEC.md'] };
  for (const [input, lead, fronts] of [
    [request, 'claude-code', ['codex', 'codex']],
    [{ ...request, antigravityAvailable: false }, 'claude-code', ['codex', 'codex']],
    [{ ...request, antigravityAvailable: true }, 'antigravity', ['claude-code', 'codex']],
  ] as const) {
    const { run } = await team.proposeTeamRun(input);
    assert.equal(run.coordinator, lead);
    assert.equal(run.verifierAgentId, lead);
    assert.equal(run.antigravityAvailable, lead === 'antigravity');
    assert.deepEqual(run.workstreams.map(ws => ws.agentId), fronts);
    assert.equal(run.templateId, BASE_TEAM_TEMPLATE.id);
  }
});

test('limpieza <think>, defaults por modelo/rol, truncamiento y aviso en TeamExecutionService', async t => {
  assert.equal(stripReasoningBlocks('<think>plan</think>\nrespuesta limpia'), 'respuesta limpia');
  assert.equal(stripReasoningBlocks('<think>truncado'), '');
  assert.deepEqual(resolveWorkerModelDefaults('nvidia/nemotron-3-ultra-550b-a55b', 'front'), { temperature: 0.2, maxOutputTokens: 12288 });
  assert.deepEqual(resolveWorkerModelDefaults('nvidia/nemotron-3-ultra-550b-a55b', 'review'), { temperature: 0.1, maxOutputTokens: 12288 });
  assert.deepEqual(resolveWorkerModelDefaults('moonshotai/kimi-k3.1-pro', 'front'), { temperature: 0.15, maxOutputTokens: 8192 });
  assert.deepEqual(resolveWorkerModelDefaults('nvidia/nemotron-3.5-lightning-30b-a3b', 'front'), { temperature: 0.15, maxOutputTokens: 4096 });
  assert.deepEqual(resolveWorkerModelDefaults('modelo-personalizado', 'orchestrator'), { temperature: 0.1, maxOutputTokens: 4096 });

  const thinkOk = await mockProvider(t, (_req, res) => json(res, 200, {
    model: 'nvidia/nemotron-3-ultra-550b-a55b',
    choices: [{ message: { role: 'assistant', content: '<think>interno</think>\nResultado final' }, finish_reason: 'length' }],
    usage: { prompt_tokens: 5, completion_tokens: 9, total_tokens: 14 },
  }));
  const chat = await workerChatCompletion(
    { model: 'nvidia/nemotron-3-ultra-550b-a55b', messages: [{ role: 'user', content: 'hola' }] },
    { baseUrl: thinkOk.baseUrl, apiKey: FAKE_KEY, retryBaseMs: 1 },
  );
  assert.equal(chat.content, 'Resultado final');
  assert.equal(chat.finishReason, 'length');
  assert.equal(chat.truncated, true);

  const onlyReasoning = await mockProvider(t, (_req, res) => json(res, 200, {
    choices: [{ message: { role: 'assistant', content: '', reasoning_content: 'solo pensamiento' }, finish_reason: 'length' }],
  }));
  await assert.rejects(
    workerChatCompletion({ model: 'm', messages: [{ role: 'user', content: 'hola' }] }, { baseUrl: onlyReasoning.baseUrl, apiKey: FAKE_KEY, retryBaseMs: 1 }),
    /razonamiento interno/,
  );

  assert.equal(parseReview('<think>analisis</think>\n{"decision":"accept","note":"ok"}', true).decision, 'accepted');
  assert.equal(
    validateOrchestratorPlan('<think>reparto</think>\nAquí el plan:\n```json\n{"workstreams":[{"seatId":"a","title":"A","question":"Q","sourceFiles":["x.md"]}]}\n```', ['a'], ['x.md']).plan?.length,
    1,
  );

  const w = workspace(t);
  const projectRoot = join(w.base, 'repo');
  mkdirSync(projectRoot);
  writeFileSync(join(projectRoot, 'SPEC.md'), 'Especificación.\n');
  for (const args of [['init'], ['config', 'user.email', 'equipo@arconte.invalid'], ['config', 'user.name', 'ARCONTE'], ['add', '.'], ['commit', '-m', 'base']]) {
    execFileSync('git', args, { cwd: projectRoot, stdio: 'ignore', windowsHide: true });
  }
  const provider = await mockProvider(t, (_req, res) => json(res, 200, {
    model: 'moonshotai/kimi-k3.1-pro',
    choices: [{ message: { role: 'assistant', content: 'Informe parcial' }, finish_reason: 'length' }],
    usage: { prompt_tokens: 4, completion_tokens: 8, total_tokens: 12 },
  }));
  const connections = new ApiConnectionService(w.dataRoot, { cipher: fakeCipher(), retryBaseMs: 1 });
  const conn = (await connections.create({ label: 'NIM', preset: 'local', baseUrl: provider.baseUrl })).connections[0]!.id;
  await connections.setKey({ id: conn, apiKey: FAKE_KEY });
  await connections.setEnabledModels({ id: conn, models: ['moonshotai/kimi-k3.1-pro'] });
  const templates = new TeamTemplateService(w.dataRoot);
  await templates.save({
    template: customTemplate(conn, {
      levels: [
        { id: 'orquestacion', name: 'Orquestación', role: 'orchestration', seats: [seat('orquestador', cli('claude-code', 'claude-opus-5-5'))] },
        { id: 'frentes', name: 'Frentes', role: 'workers', seats: [seat('obrero-1', api(conn, 'moonshotai/kimi-k3.1-pro')), seat('linea-codex', cli('codex', 'gpt-6.2-astra'))] },
      ],
    }),
  });
  const templateId = (await templates.getSnapshot()).templates[1]!.id;
  const team = new TeamExecutionService(w.dataRoot, {
    gitTimeoutMs: 60_000,
    policyBroker: new PolicyBrokerService(w.dataRoot),
    getProjects: () => [{ id: 'proj', name: 'Proyecto', root: projectRoot }],
    getTasks: () => [{ id: 'task', projectId: 'proj' }],
    apiWorkers: connections,
    templates,
    teamExecutor: async input => input.role === 'verifier'
      ? { status: 'completed', output: '{"criteriaVerdicts":[]}', criteriaVerdicts: [], effectiveModel: input.model, sessionId: 'sv', error: null }
      : { status: 'completed', output: 'Informe de Codex', effectiveModel: input.model, sessionId: 'sc', error: null },
  });
  const proposed = await team.proposeTeamRun({ projectId: 'proj', taskId: 'task', objective: 'Revisar.', sourceFiles: ['SPEC.md'], templateId });
  const launched = await team.confirmAndLaunchTeamRun({ runId: proposed.run.id, approvedPermissions: teamPermissionScopes(proposed.run) });
  const done = await waitFor(team, launched.run.id, r => r.status !== 'running');
  const workerOutput = done.workstreams[0]!.attempts.at(-1)!.output ?? '';
  assert.match(workerOutput, /alcanzó el límite de tokens/);
  const sentBody = provider.calls.find(c => c.url.endsWith('/chat/completions'))?.body as { temperature?: number } | undefined;
  assert.equal(sentBody?.temperature, 0.15);
});

async function waitFor(team: TeamExecutionService, id: string, ready: (run: TeamExecutionRun) => boolean) {
  const deadline = Date.now() + 60_000;
  do {
    const run = (await team.getSnapshot()).runs.find(r => r.id === id)!;
    if (ready(run)) return run;
    await new Promise(r => setTimeout(r, 10));
  } while (Date.now() < deadline);
  assert.fail('No llegó el estado esperado de ' + id);
}
