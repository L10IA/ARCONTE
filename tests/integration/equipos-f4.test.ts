import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { validateTeamTemplate, type MemberRef, type SeatBudget, type TeamTemplate } from '../../packages/contracts/src/api-workers.ts';
import { orchestratorPlanScope, parseTeamInput, teamPermissionScopes, type TeamExecutionRun } from '../../packages/contracts/src/team-execution.ts';
import { ApiConnectionService, type ApiWorkerCall, type SecretCipher } from '../../packages/core/src/api-connection-service.ts';
import { PolicyBrokerService } from '../../packages/core/src/policy-broker-service.ts';
import { TeamExecutionService, type TeamExecutor } from '../../packages/core/src/team-execution-service.ts';
import { ConnectionGate, parseReview, reviewChain, validateOrchestratorPlan, workerTokensUsed } from '../../packages/core/src/team-hierarchy.ts';
import { TeamTemplateService } from '../../packages/core/src/team-template-service.ts';

// Llave ficticia construida por partes para que los escáneres no la confundan con un secreto real.
const FAKE_KEY = ['nv', 'api-', 'PRUEBA', 'jerarquia', '0123456789abcdef'].join('');

const cli = (agentId: 'claude-code' | 'codex' | 'antigravity' | 'opencode', model: string): MemberRef => ({ kind: 'cli-agent', agentId, model });
const api = (connectionId: string, model: string): MemberRef => ({ kind: 'api-worker', connectionId, model });
const budget = (over: Partial<SeatBudget> = {}): SeatBudget => ({ maxOutputTokens: 4096, maxCalls: 4, maxConcurrent: 2, ...over });
const seat = (id: string, member: MemberRef, b: Partial<SeatBudget> = {}) =>
  ({ id, label: id, member, fallback: [], access: 'read-only' as const, budget: budget(b) });

function template(levels: TeamTemplate['levels'], over: Partial<TeamTemplate> = {}): TeamTemplate {
  return {
    schemaVersion: 1, id: 'tpl-0123456789ab', name: 'Jerarquía F4', builtin: false, revision: 1, updatedAt: '2026-11-28T00:00:00.000Z',
    levels, verifier: seat('verificador', cli('claude-code', 'claude-opus-5-5')), secondOpinion: null, runTokenCap: null, ...over,
  };
}

const json = (res: ServerResponse, data: unknown) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
const reply = (content: string, total = 18) =>
  ({ model: 'modelo-prueba', choices: [{ message: { role: 'assistant', content } }], usage: { prompt_tokens: total - 7, completion_tokens: 7, total_tokens: total } });

interface ChatCall { model: string; maxTokens: number | undefined; messages: { role: string; content: string }[] }

async function setup(t: TestContext, answer: (call: ChatCall, n: number) => { content: string; total?: number }, executorOverride?: TeamExecutor) {
  const root = resolve(tmpdir());
  const base = mkdtempSync(join(root, 'arconte-equipos-f4-'));
  t.after(() => {
    assert.equal(dirname(resolve(base)), root);
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const dataRoot = join(base, 'data');
  mkdirSync(dataRoot);
  const projectRoot = join(base, 'repo');
  mkdirSync(projectRoot);
  writeFileSync(join(projectRoot, 'SPEC.md'), 'Criterios verificables del equipo jerárquico.\n');
  writeFileSync(join(projectRoot, 'NOTAS.md'), 'Notas de apoyo del proyecto.\n');
  for (const args of [['init'], ['config', 'user.email', 'equipo@arconte.invalid'], ['config', 'user.name', 'ARCONTE'], ['add', '.'], ['commit', '-m', 'base']]) {
    execFileSync('git', args, { cwd: projectRoot, stdio: 'ignore', windowsHide: true });
  }
  const calls: ChatCall[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      if (req.url?.endsWith('/models')) return json(res, { data: [] });
      const data = JSON.parse(body);
      const call = { model: data.model, maxTokens: data.max_tokens, messages: data.messages };
      calls.push(call);
      const out = answer(call, calls.length);
      json(res, reply(out.content, out.total));
    });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise<void>(r => server.close(() => r())));
  const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
  const cipher: SecretCipher = {
    isAvailable: () => true,
    encrypt: plain => Buffer.from('c:' + Buffer.from(plain, 'utf8').toString('base64')),
    decrypt: blob => Buffer.from(blob.toString('utf8').slice(2), 'base64').toString('utf8'),
  };
  const connections = new ApiConnectionService(dataRoot, { cipher, retryBaseMs: 1 });
  const conn = (await connections.create({ label: 'Obreros', preset: 'local', baseUrl })).connections[0]!.id;
  await connections.setKey({ id: conn, apiKey: FAKE_KEY });
  await connections.setEnabledModels({ id: conn, models: ['modelo-a', 'modelo-b', 'modelo-c', 'modelo-o'] });
  const templates = new TeamTemplateService(dataRoot);
  const cliCalls: string[] = [];
  const executor: TeamExecutor = async input => {
    cliCalls.push(`${input.role}:${input.agentId}`);
    if (input.role === 'verifier') return { status: 'completed', output: '{"criteriaVerdicts":[]}', criteriaVerdicts: [], effectiveModel: input.model, sessionId: 'ses-v', error: null };
    return { status: 'completed', output: 'Informe de Codex sobre SPEC.md', effectiveModel: input.model, sessionId: 'ses-c', error: null };
  };
  const team = new TeamExecutionService(dataRoot, {
    gitTimeoutMs: 60_000,
    policyBroker: new PolicyBrokerService(dataRoot),
    getProjects: () => [{ id: 'proj', name: 'Proyecto', root: projectRoot }],
    getTasks: () => [{ id: 'task', projectId: 'proj' }],
    apiWorkers: connections,
    templates,
    teamExecutor: executorOverride ?? executor,
  });
  const useTemplate = async (tpl: TeamTemplate) => {
    const snap = await templates.save({ template: tpl });
    return snap.templates.find(x => x.name === tpl.name && !x.builtin)!.id;
  };
  return { team, conn, calls, cliCalls, useTemplate, connections, dataRoot };
}

async function waitFor(team: TeamExecutionService, id: string, ready: (run: TeamExecutionRun) => boolean) {
  const deadline = Date.now() + 60_000;
  do {
    const run = (await team.getSnapshot()).runs.find(r => r.id === id)!;
    if (ready(run)) return run;
    await new Promise(r => setTimeout(r, 10));
  } while (Date.now() < deadline);
  assert.fail('No llegó el estado esperado de ' + id);
}

const userText = (call: ChatCall) => call.messages.filter(m => m.role === 'user').map(m => m.content).join('\n');

test('supervisión: el supervisor por API devuelve, el frente rehace y el supervisor corrige; el otro frente se acepta', async t => {
  const env = await setup(t, call => {
    if (call.model === 'modelo-a') return { content: call.messages.length > 2 ? 'Informe del obrero v2 sobre SPEC.md' : 'Informe del obrero v1 sobre SPEC.md' };
    const text = userText(call);
    if (text.includes('obrero v1')) return { content: '{"decision":"return","note":"Falta cobertura.","instructions":"Cubre todos los criterios."}' };
    if (text.includes('obrero v2')) return { content: '```json\n{"decision":"correct","note":"Ajuste menor.","correctedReport":"Informe corregido sobre SPEC.md"}\n```' };
    return { content: '{"decision":"accept","note":"Cumple."}' };
  });
  const id = await env.useTemplate(template([
    { id: 'orquestacion', name: 'Orquestación', role: 'orchestration', seats: [seat('orquestador', cli('claude-code', 'claude-opus-5-5'))] },
    { id: 'supervision', name: 'Gerencia', role: 'supervision', seats: [seat('jefe', api(env.conn, 'modelo-b'), { maxOutputTokens: 2048 })] },
    { id: 'frentes', name: 'Frentes', role: 'workers', seats: [seat('obrero', api(env.conn, 'modelo-a'), { maxCalls: 3 }), seat('linea-codex', cli('codex', 'gpt-6.2-astra'))] },
  ]));
  const proposed = await env.team.proposeTeamRun({ projectId: 'proj', taskId: 'task', objective: 'Revisar la especificación.', sourceFiles: ['SPEC.md'], templateId: id });
  const run = proposed.run;
  assert.equal(run.supervisors?.length, 1);
  assert.equal(run.supervisors![0]!.role, 'review:jefe');
  assert.equal(run.workstreams[0]!.seatId, 'obrero');
  assert.equal(run.workstreams[0]!.budget?.maxCalls, 3);
  const scopes = teamPermissionScopes(run);
  assert.deepEqual(scopes.map(s => s.role), ['ws-1', 'ws-2', 'review:jefe', 'verifier']);
  assert.ok(scopes[2]!.destination && scopes[2]!.accountKey, 'El supervisor por API queda sellado en la autorización.');

  const launched = await env.team.confirmAndLaunchTeamRun({ runId: run.id, approvedPermissions: scopes });
  const done = await waitFor(env.team, launched.run.id, r => r.status !== 'running');
  const worker = done.workstreams[0]!.attempts.at(-1)!;
  assert.equal(worker.status, 'completed', worker.error ?? '');
  assert.deepEqual(worker.reviews?.map(r => r.decision), ['returned', 'corrected']);
  assert.equal(worker.calls, 2);
  assert.equal(worker.workerOutput, 'Informe del obrero v2 sobre SPEC.md');
  assert.match(worker.output ?? '', /^\[Corregido por el supervisor «jefe»\]\n\nInforme corregido sobre SPEC\.md$/);
  assert.equal(worker.tokenUsage?.totalTokens, 36, 'Las dos llamadas del obrero se suman.');
  const codex = done.workstreams[1]!.attempts.at(-1)!;
  assert.deepEqual(codex.reviews?.map(r => r.decision), ['accepted']);
  assert.equal(done.status, 'awaiting-verification');
  // Presupuesto por llamada: el obrero pide su salida sellada y el supervisor la suya.
  assert.deepEqual(env.calls.filter(c => c.model === 'modelo-a').map(c => c.maxTokens), [4096, 4096]);
  assert.ok(env.calls.filter(c => c.model === 'modelo-b').every(c => c.maxTokens === 2048));
  assert.equal(env.calls.length, 5);
  assert.equal(workerTokensUsed(done), 5 * 18);
  assert.ok(!JSON.stringify(done).includes(FAKE_KEY));
});

test('supervisión: sin llamadas para rehacer, la devolución escala al usuario y el reintento queda bloqueado por presupuesto', async t => {
  const env = await setup(t, call => call.model === 'modelo-a'
    ? { content: 'Informe del obrero sobre SPEC.md' }
    : { content: '{"decision":"return","note":"No sirve.","instructions":"Rehazlo."}' });
  const id = await env.useTemplate(template([
    { id: 'orquestacion', name: 'Orquestación', role: 'orchestration', seats: [seat('orquestador', cli('claude-code', 'claude-opus-5-5'))] },
    { id: 'supervision', name: 'Gerencia', role: 'supervision', seats: [seat('jefe', api(env.conn, 'modelo-b'))] },
    { id: 'frentes', name: 'Frentes', role: 'workers', seats: [seat('obrero', api(env.conn, 'modelo-a'), { maxCalls: 1 }), seat('linea-codex', cli('codex', 'gpt-6.2-astra'))] },
  ]));
  const proposed = await env.team.proposeTeamRun({ projectId: 'proj', taskId: 'task', objective: 'Revisar.', sourceFiles: ['SPEC.md'], templateId: id });
  await env.team.confirmAndLaunchTeamRun({ runId: proposed.run.id, approvedPermissions: teamPermissionScopes(proposed.run) });
  const done = await waitFor(env.team, proposed.run.id, r => r.status !== 'running');
  const worker = done.workstreams[0]!.attempts.at(-1)!;
  assert.equal(worker.status, 'failed');
  assert.match(worker.error ?? '', /review-escalated/);
  assert.deepEqual(worker.reviews?.map(r => r.decision), ['escalated']);
  assert.equal(done.status, 'partial-failed');
  assert.equal(env.calls.filter(c => c.model === 'modelo-a').length, 1, 'El frente no superó su presupuesto de llamadas.');

  const retried = await env.team.reconcileAndRetryWorkstream({ runId: done.id, workstreamId: 'ws-1', previousAttemptId: worker.attemptId });
  const blocked = retried.run.workstreams[0]!.attempts.at(-1)!;
  assert.equal(blocked.status, 'blocked');
  assert.match(blocked.error ?? '', /budget-exhausted/);
  assert.equal(env.calls.filter(c => c.model === 'modelo-a').length, 1);
});

test('supervisión: el presupuesto del supervisor vale entre frentes paralelos y los niveles de arriba solo entran al escalar', async t => {
  const env = await setup(t, call => call.model === 'modelo-b'
    ? { content: '{"decision":"accept","note":"Cumple."}' }
    : { content: 'Informe del obrero sobre SPEC.md' });
  const id = await env.useTemplate(template([
    { id: 'orquestacion', name: 'Orquestación', role: 'orchestration', seats: [seat('orquestador', cli('claude-code', 'claude-opus-5-5'))] },
    { id: 'direccion', name: 'Dirección', role: 'supervision', seats: [seat('gerente', cli('codex', 'gpt-6.2-astra'))] },
    { id: 'supervision', name: 'Jefatura', role: 'supervision', seats: [seat('jefe', api(env.conn, 'modelo-b'), { maxCalls: 1 })] },
    { id: 'frentes', name: 'Frentes', role: 'workers', seats: [seat('obrero-a', api(env.conn, 'modelo-a')), seat('obrero-c', api(env.conn, 'modelo-c'))] },
  ]));
  const proposed = await env.team.proposeTeamRun({ projectId: 'proj', taskId: 'task', objective: 'Revisar.', sourceFiles: ['SPEC.md'], templateId: id });
  assert.deepEqual(proposed.run.supervisors?.map(s => [s.role, s.level]), [['review:gerente', 2], ['review:jefe', 1]]);
  await env.team.confirmAndLaunchTeamRun({ runId: proposed.run.id, approvedPermissions: teamPermissionScopes(proposed.run) });
  const done = await waitFor(env.team, proposed.run.id, r => r.status !== 'running');
  const decisions = done.workstreams.map(ws => ws.attempts.at(-1)!.reviews?.map(r => r.decision).join(',')).sort();
  assert.deepEqual(decisions, ['accepted', 'skipped'], 'Una sola llamada del supervisor con maxCalls 1, aunque los frentes terminen a la vez.');
  assert.equal(env.calls.filter(c => c.model === 'modelo-b').length, 1);
  assert.ok(done.workstreams.every(ws => ws.attempts.at(-1)!.status === 'completed'), 'Sin revisión, el informe pasa al verificador.');
  assert.ok(!env.cliCalls.some(c => c.startsWith('reviewer:')), 'El nivel superior no revisa si nadie escaló.');
});

test('tope de tokens por ejecución: con frentes en paralelo, la llamada que lo pasaría no sale y el reintento espera al usuario', async t => {
  const env = await setup(t, () => ({ content: 'Informe sobre SPEC.md', total: 990 }));
  const id = await env.useTemplate(template([
    { id: 'orquestacion', name: 'Orquestación', role: 'orchestration', seats: [seat('orquestador', cli('claude-code', 'claude-opus-5-5'))] },
    { id: 'frentes', name: 'Frentes', role: 'workers', seats: [
      seat('obrero-a', api(env.conn, 'modelo-a'), { maxConcurrent: 2 }),
      seat('obrero-c', api(env.conn, 'modelo-c'), { maxConcurrent: 2 }),
    ] },
  ], { runTokenCap: 1000 }));
  const proposed = await env.team.proposeTeamRun({ projectId: 'proj', taskId: 'task', objective: 'Revisar.', sourceFiles: ['SPEC.md'], templateId: id });
  assert.equal(proposed.run.runTokenCap, 1000);
  await env.team.confirmAndLaunchTeamRun({ runId: proposed.run.id, approvedPermissions: teamPermissionScopes(proposed.run) });
  const done = await waitFor(env.team, proposed.run.id, r => r.status !== 'running');
  const attempts = done.workstreams.map(ws => ws.attempts.at(-1)!);
  assert.deepEqual(attempts.map(a => a.status).sort(), ['completed', 'failed']);
  const failed = attempts.find(a => a.status === 'failed')!;
  assert.match(failed.error ?? '', /token-cap-reached/);
  assert.equal(failed.calls, 0, 'La llamada bloqueada no cuenta como llamada.');
  assert.equal(env.calls.length, 1, 'Solo una llamada salió hacia el proveedor.');
  const sent = env.calls[0]!;
  assert.ok(sent.maxTokens! < 1000 && sent.maxTokens! >= 256, 'La salida se limita a lo que queda del tope, descontando la entrada.');
  const ws = done.workstreams.find(w => w.attempts.at(-1)!.status === 'failed')!;
  const retried = await env.team.reconcileAndRetryWorkstream({ runId: done.id, workstreamId: ws.id, previousAttemptId: failed.attemptId });
  assert.match(retried.run.workstreams.find(w => w.id === ws.id)!.attempts.at(-1)!.error ?? '', /token-cap-reached/);
  assert.equal(env.calls.length, 1);
});

test('El checkpoint conserva texto visible, modelo y sesión de una segunda opinión sin sustituir el dictamen', async t => {
  const started = Promise.withResolvers<void>();
  let opinions = 0;
  const env = await setup(t, () => ({ content: 'Informe de frente' }), async input => {
    if (input.role === 'verifier') return { status: 'completed', output: 'Dictamen principal', effectiveModel: input.model, sessionId: 'verifier-1', error: null };
    assert.equal(input.workstreamId, 'second-opinion');
    opinions++;
    started.resolve();
    await new Promise<void>(resolve => input.signal.addEventListener('abort', () => resolve(), { once: true }));
    return { status: 'cancelled', output: 'Hallazgo parcial de fixture@arconte.invalid', effectiveModel: input.model, sessionId: 'opinion-1', error: null };
  });
  const id = await env.useTemplate(template([
    { id: 'orquestacion', name: 'Orquestación', role: 'orchestration', seats: [seat('orquestador', cli('claude-code', 'claude-opus-5-5'))] },
    { id: 'frentes', name: 'Frentes', role: 'workers', seats: [seat('uno', api(env.conn, 'modelo-a')), seat('dos', api(env.conn, 'modelo-c'))] },
  ], { secondOpinion: seat('segunda', cli('codex', 'gpt-6.2-astra')) }));
  const { run } = await env.team.proposeTeamRun({ projectId: 'proj', taskId: 'task', objective: 'Revisar.', sourceFiles: ['SPEC.md'], templateId: id });
  await env.team.confirmAndLaunchTeamRun({ runId: run.id, approvedPermissions: teamPermissionScopes(run) });
  await waitFor(env.team, run.id, r => r.status === 'awaiting-verification');
  await env.team.runTeamVerification({ runId: run.id });
  await started.promise;
  await waitFor(env.team, run.id, r => r.verification.status === 'completed');
  const rows = await env.team.stopQuotaWork();
  assert.equal(rows[0]?.outcome, 'unconfirmed');
  const stored = JSON.parse(readFileSync(join(env.dataRoot, 'team-execution', 'team-runs-v1.json'), 'utf8')).runs[0] as TeamExecutionRun;
  assert.equal(stored.verification.rawResponse, 'Dictamen principal');
  const opinion = stored.verification.secondOpinion!;
  assert.equal(opinion.status, 'failed');
  assert.equal(opinion.output, 'Hallazgo parcial de [REDACTED:EMAIL]');
  assert.equal(opinion.effectiveModel, 'gpt-6.2-astra');
  assert.equal(opinion.sessionId, 'opinion-1');
  assert.equal(opinions, 1);
});

test('El checkpoint registra la planificación parcial del orquestador y el gasto de la corrección sin lanzar frentes', async t => {
  const env = await setup(t, () => ({ content: 'Respuesta preliminar fuera de esquema' }));
  const id = await env.useTemplate(template([
    { id: 'orquestacion', name: 'Orquestación', role: 'orchestration', seats: [seat('orquestador', api(env.conn, 'modelo-o'), { maxCalls: 2 })] },
    { id: 'frentes', name: 'Frentes', role: 'workers', seats: [seat('obrero', api(env.conn, 'modelo-a')), seat('linea-codex', cli('codex', 'gpt-6.2-astra'))] },
  ]));
  const { run } = await env.team.proposeTeamRun({ projectId: 'proj', taskId: 'task', objective: 'Revisar.', sourceFiles: ['SPEC.md'], templateId: id });
  const correction = Promise.withResolvers<void>();
  const ack = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const call = env.connections.call.bind(env.connections);
  let calls = 0;
  t.mock.method(env.connections, 'call', async (input: ApiWorkerCall) => {
    if (++calls === 1) return call(input);
    correction.resolve();
    input.signal!.addEventListener('abort', () => ack.resolve(), { once: true });
    await finish.promise;
    throw new Error('Se cerró la conexión de prueba sin respuesta.');
  });
  const input = { runId: run.id, approvedPermissions: [orchestratorPlanScope(run)!] };
  const pending = assert.rejects(env.team.planWithOrchestrator(input), /conexión de prueba/);
  await correction.promise;
  let settled = false;
  const stopping = env.team.stopQuotaWork().then(rows => { settled = true; return rows; });
  await ack.promise;
  assert.equal(settled, false);
  finish.resolve();
  const [receipt] = await stopping;
  await pending;
  assert.equal(receipt?.state, 'interrupted');
  assert.equal(receipt?.outcome, 'unconfirmed');
  assert.equal(receipt?.model, 'modelo-o');
  const stored = JSON.parse(readFileSync(join(env.dataRoot, 'team-execution', 'team-runs-v1.json'), 'utf8')).runs[0] as TeamExecutionRun;
  assert.deepEqual(stored.workstreams, run.workstreams);
  assert.equal(stored.status, 'awaiting-plan-confirmation');
  assert.equal(stored.orchestratorPlan?.attempts, 2);
  assert.equal(stored.orchestratorPlan?.callsUsed, 2);
  assert.ok((stored.orchestratorPlan?.tokenUsage?.totalTokens ?? 0) > 18);
  assert.deepEqual(stored.orchestratorPlan?.quotaPause, { unconfirmed: true, responses: ['Respuesta preliminar fuera de esquema'] });
  await assert.rejects(env.team.planWithOrchestrator(input), /budget-exhausted/);
  assert.equal(calls, 2);
});

test('orquestador por API propone el reparto con corrección; la segunda opinión no cambia el dictamen', async t => {
  let orchestratorCalls = 0;
  const env = await setup(t, call => {
    if (call.model === 'modelo-o') {
      orchestratorCalls += 1;
      return { content: orchestratorCalls === 1 ? 'Propongo repartirlo así: primero el obrero.' : JSON.stringify({ workstreams: [
        { seatId: 'obrero', title: 'Cobertura de criterios', question: 'Pregunta del orquestador para el obrero.', expectedOutput: 'Tabla de criterios.', sourceFiles: ['SPEC.md'] },
        { seatId: 'linea-codex', title: 'Riesgos', question: 'Pregunta del orquestador para Codex.', sourceFiles: ['NOTAS.md'] },
      ] }) };
    }
    if (call.model === 'modelo-b') return { content: 'Segunda opinión: coincido con los informes.' };
    return { content: 'Informe del obrero sobre SPEC.md' };
  });
  const id = await env.useTemplate(template([
    { id: 'orquestacion', name: 'Orquestación', role: 'orchestration', seats: [seat('orquestador', api(env.conn, 'modelo-o'))] },
    { id: 'frentes', name: 'Frentes', role: 'workers', seats: [seat('obrero', api(env.conn, 'modelo-a')), seat('linea-codex', cli('codex', 'gpt-6.2-astra'))] },
  ], { secondOpinion: seat('segunda', api(env.conn, 'modelo-b')) }));
  const proposed = await env.team.proposeTeamRun({ projectId: 'proj', taskId: 'task', objective: 'Revisar la especificación.', sourceFiles: ['SPEC.md', 'NOTAS.md'], templateId: id });
  const run = proposed.run;
  assert.equal(run.orchestratorSeat?.role, 'orchestrator');
  assert.equal(run.secondOpinion?.role, 'second-opinion');
  const scope = orchestratorPlanScope(run)!;
  assert.deepEqual(scope.sourceFiles, ['SPEC.md', 'NOTAS.md']);
  await assert.rejects(env.team.planWithOrchestrator({ runId: run.id, approvedPermissions: [] }), /plan-changed/);
  assert.equal(orchestratorCalls, 0, 'Sin autorización no sale nada hacia el orquestador.');

  const planned = await env.team.planWithOrchestrator({ runId: run.id, approvedPermissions: [scope] });
  assert.equal(planned.run.orchestratorPlan?.status, 'applied');
  assert.equal(planned.run.orchestratorPlan?.attempts, 2, 'El primer plan inválido se corrigió una vez.');
  assert.equal(planned.run.orchestratorPlan?.tokenUsage?.totalTokens, 36);
  assert.equal(planned.run.workstreams[0]!.question, 'Pregunta del orquestador para el obrero.');
  assert.deepEqual(planned.run.workstreams[1]!.sourceFiles, ['NOTAS.md']);
  assert.equal(planned.run.status, 'awaiting-plan-confirmation', 'El usuario revisa y confirma el reparto propuesto.');
  const correction = env.calls.filter(c => c.model === 'modelo-o')[1]!;
  assert.match(correction.messages.at(-1)!.content, /no es válido/);

  const scopes = teamPermissionScopes(planned.run);
  assert.deepEqual(scopes.map(s => s.role), ['ws-1', 'ws-2', 'second-opinion', 'verifier']);
  await env.team.confirmAndLaunchTeamRun({ runId: run.id, approvedPermissions: scopes });
  const researched = await waitFor(env.team, run.id, r => r.status !== 'running');
  assert.equal(researched.status, 'awaiting-verification');
  await env.team.runTeamVerification({ runId: run.id });
  const verified = await waitFor(env.team, run.id, r => r.status !== 'verifying' && Boolean(r.verification.secondOpinion));
  assert.equal(verified.status, 'awaiting-acceptance');
  const second = verified.verification.secondOpinion!;
  assert.equal(second.status, 'completed', second.error ?? '');
  assert.equal(second.output, 'Segunda opinión: coincido con los informes.');
  assert.equal(second.callsUsed, 1);
  assert.ok(verified.verification.criteriaVerdicts.every(v => v.status === 'pending'), 'La segunda opinión no es vinculante.');
  assert.ok(!JSON.stringify(verified).includes(FAKE_KEY));
});

test('piezas puras: plan, dictamen, cadena de revisión, plantilla, contratos y cupo por conexión', async () => {
  const ok = validateOrchestratorPlan(JSON.stringify({ workstreams: [
    { seatId: 'a', title: 'A', question: 'QA', sourceFiles: ['x.md'] }, { seatId: 'b', title: 'B', question: 'QB', sourceFiles: [] },
  ] }), ['a', 'b'], ['x.md']);
  assert.equal(ok.plan?.length, 2);
  const bad = validateOrchestratorPlan(JSON.stringify({ workstreams: [
    { seatId: 'a', title: 'A', question: 'QA', sourceFiles: ['fuera.md'], extra: 1 }, { seatId: 'a', title: '', question: 'Q' },
  ] }), ['a', 'b'], ['x.md']);
  assert.equal(bad.plan, null);
  assert.match(bad.errors.join(' '), /no admitidos/);
  assert.match(bad.errors.join(' '), /fuentes seleccionadas/);
  assert.match(bad.errors.join(' '), /dos veces/);
  assert.match(bad.errors.join(' '), /Falta el frente b/);

  assert.equal(parseReview('{"decision":"accept"}', true).decision, 'accepted');
  assert.equal(parseReview('{"decision":"correct","correctedReport":"x"}', false).decision, 'invalid', 'El verificador no corrige.');
  assert.equal(parseReview('{"decision":"return"}', true).decision, 'invalid', 'Devolver exige instrucciones.');
  assert.equal(parseReview('texto libre', true).decision, 'invalid');

  const supervisors = [
    { role: 'review:s1', seatId: 's1', label: 's1', level: 1, agentId: 'codex' as const, model: 'gpt-6.2-astra', budget: budget() },
    { role: 'review:s2', seatId: 's2', label: 's2', level: 1, agentId: 'claude-code' as const, model: 'claude-opus-5-5', budget: budget() },
    { role: 'review:g', seatId: 'g', label: 'g', level: 2, agentId: 'codex' as const, model: 'gpt-6.2-astra', budget: budget() },
  ];
  const fakeRun = { supervisors } as unknown as TeamExecutionRun;
  const ws = (slot: number) => ({ slot } as TeamExecutionRun['workstreams'][number]);
  assert.deepEqual(reviewChain(fakeRun, ws(1), cli('claude-code', 'claude-opus-5-5')).map(s => s.role), ['review:s1', 'review:g']);
  assert.deepEqual(reviewChain(fakeRun, ws(1), cli('codex', 'gpt-6.2-astra')).map(s => s.role), ['review:s2'], 'El autor nunca revisa su entregable.');
  assert.deepEqual(reviewChain(fakeRun, ws(2), api('conn-0123456789ab', 'm')).map(s => s.role), ['review:s2', 'review:g']);

  const conn = 'conn-0123456789ab';
  const tpl = template([
    { id: 'orquestacion', name: 'Orquestación', role: 'orchestration', seats: [seat('orquestador', cli('claude-code', 'claude-opus-5-5'))] },
    { id: 'supervision', name: 'Gerencia', role: 'supervision', seats: [seat('jefe', cli('opencode', 'kimi-k2'))] },
    { id: 'frentes', name: 'Frentes', role: 'workers', seats: [seat('a', api(conn, 'm')), seat('b', cli('codex', 'gpt-6.2-astra'))] },
  ], { secondOpinion: seat('segunda', cli('opencode', 'kimi-k2')) });
  const errors = validateTeamTemplate(tpl).join(' ');
  assert.match(errors, /supervisor CLI/);
  assert.match(errors, /segunda opinión CLI/);

  const scopes = Array.from({ length: 18 }, (_, i) => ({ role: 'r' + i, agentId: 'codex', sourceFiles: ['a.md'] }));
  assert.equal(parseTeamInput('confirmAndLaunchTeamRun', { runId: 'x', approvedPermissions: scopes }).approvedPermissions.length, 18);
  assert.throws(() => parseTeamInput('confirmAndLaunchTeamRun', { runId: 'x', approvedPermissions: [...scopes, scopes[0]] }), /18/);
  assert.throws(() => parseTeamInput('planWithOrchestrator', { runId: 'x' }), /approvedPermissions/);

  const gate = new ConnectionGate();
  let active = 0;
  let peak = 0;
  await Promise.all([1, 2, 3, 4].map(async () => {
    const release = await gate.acquire('c', 2);
    active += 1; peak = Math.max(peak, active);
    await new Promise(r => setTimeout(r, 5));
    active -= 1; release();
  }));
  assert.equal(peak, 2);
  const controller = new AbortController();
  const holds = [await gate.acquire('d', 1)];
  const waiting = gate.acquire('d', 1, controller.signal);
  controller.abort();
  await assert.rejects(waiting);
  holds[0]!();
  const again = await gate.acquire('d', 1);
  again();
});
