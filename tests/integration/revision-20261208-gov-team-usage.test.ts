import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { MemberRef, SeatBudget, TeamTemplate } from '../../packages/contracts/src/api-workers.ts';
import { teamPermissionScopes, type TeamExecutionRun } from '../../packages/contracts/src/team-execution.ts';
import { ApiConnectionService, type SecretCipher } from '../../packages/core/src/api-connection-service.ts';
import { PolicyBrokerService } from '../../packages/core/src/policy-broker-service.ts';
import { TeamExecutionService, type TeamExecutor } from '../../packages/core/src/team-execution-service.ts';
import { frontCallsUsed, workerTokensUsed } from '../../packages/core/src/team-hierarchy.ts';
import { TeamTemplateService } from '../../packages/core/src/team-template-service.ts';

// Llave ficticia construida por partes para que los escáneres no la confundan con un secreto real.
const FAKE_KEY = ['nv', 'api-', 'PRUEBA', 'revision', '0123456789abcdef'].join('');

const cli = (agentId: 'claude-code' | 'codex', model: string): MemberRef => ({ kind: 'cli-agent', agentId, model });
const api = (connectionId: string, model: string): MemberRef => ({ kind: 'api-worker', connectionId, model });
const seat = (id: string, member: MemberRef, budget: Partial<SeatBudget> = {}) =>
  ({ id, label: id, member, fallback: [], access: 'read-only' as const, budget: { maxOutputTokens: 4096, maxCalls: 4, maxConcurrent: 2, ...budget } });
const json = (res: ServerResponse, data: unknown) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };

test('revisión 2026-12-08 · cancelar con un trabajo en curso conserva las llamadas y los tokens ya consumidos', async t => {
  const base = mkdtempSync(join(tmpdir(), 'arconte-rev-gov-team-'));
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const dataRoot = join(base, 'data');
  const projectRoot = join(base, 'repo');
  mkdirSync(dataRoot);
  mkdirSync(projectRoot);
  writeFileSync(join(projectRoot, 'SPEC.md'), 'Criterios verificables.\n');
  for (const args of [['init'], ['config', 'user.email', 'equipo@arconte.invalid'], ['config', 'user.name', 'ARCONTE'], ['add', '.'], ['commit', '-m', 'base']]) {
    execFileSync('git', args, { cwd: projectRoot, stdio: 'ignore', windowsHide: true });
  }

  // El frente (modelo-a) responde; el supervisor (modelo-b) queda en curso hasta que se cancela.
  const seen: string[] = [];
  let supervisorStarted!: () => void;
  const supervisorPending = new Promise<void>(resolve => { supervisorStarted = resolve; });
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      if (req.url?.endsWith('/models')) return json(res, { data: [] });
      const data = JSON.parse(body) as { model: string };
      seen.push(data.model);
      // La revisión del informe del obrero queda sin respuesta: su llamada sigue en curso al cancelar.
      if (data.model === 'modelo-b') { if (body.includes('Informe del obrero')) supervisorStarted(); return; }
      json(res, {
        model: 'modelo-prueba', choices: [{ message: { role: 'assistant', content: 'Informe del obrero sobre SPEC.md' } }],
        usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
      });
    });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise<void>(r => { server.closeAllConnections(); server.close(() => r()); }));
  const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;

  const cipher: SecretCipher = {
    isAvailable: () => true,
    encrypt: plain => Buffer.from('c:' + Buffer.from(plain, 'utf8').toString('base64')),
    decrypt: blob => Buffer.from(blob.toString('utf8').slice(2), 'base64').toString('utf8'),
  };
  const connections = new ApiConnectionService(dataRoot, { cipher, retryBaseMs: 1 });
  const conn = (await connections.create({ label: 'Obreros', preset: 'local', baseUrl })).connections[0]!.id;
  await connections.setKey({ id: conn, apiKey: FAKE_KEY });
  await connections.setEnabledModels({ id: conn, models: ['modelo-a', 'modelo-b'] });
  const templates = new TeamTemplateService(dataRoot);
  const executor: TeamExecutor = async input => ({
    status: 'completed', output: input.role === 'verifier' ? '{"criteriaVerdicts":[]}' : 'Informe', criteriaVerdicts: [],
    effectiveModel: input.model, sessionId: 'ses', error: null,
  });
  const team = new TeamExecutionService(dataRoot, {
    gitTimeoutMs: 60_000,
    policyBroker: new PolicyBrokerService(dataRoot),
    getProjects: () => [{ id: 'proj', name: 'Proyecto', root: projectRoot }],
    getTasks: () => [{ id: 'task', projectId: 'proj' }],
    apiWorkers: connections,
    templates,
    teamExecutor: executor,
  });
  const tpl: TeamTemplate = {
    schemaVersion: 1, id: 'tpl-0123456789ab', name: 'Revisión consumo', builtin: false, revision: 1, updatedAt: '2026-12-08T00:00:00.000Z',
    levels: [
      { id: 'orquestacion', name: 'Orquestación', role: 'orchestration', seats: [seat('orquestador', cli('claude-code', 'claude-opus-5-5'))] },
      { id: 'supervision', name: 'Gerencia', role: 'supervision', seats: [seat('jefe', api(conn, 'modelo-b'))] },
      { id: 'frentes', name: 'Frentes', role: 'workers', seats: [seat('obrero', api(conn, 'modelo-a'), { maxCalls: 1 }), seat('linea-codex', cli('codex', 'gpt-6.2-astra'))] },
    ],
    verifier: seat('verificador', cli('claude-code', 'claude-opus-5-5')), secondOpinion: null, runTokenCap: null,
  };
  const templateId = (await templates.save({ template: tpl })).templates.find(x => x.name === tpl.name && !x.builtin)!.id;

  const proposed = await team.proposeTeamRun({ projectId: 'proj', taskId: 'task', objective: 'Revisar.', sourceFiles: ['SPEC.md'], templateId });
  await team.confirmAndLaunchTeamRun({ runId: proposed.run.id, approvedPermissions: teamPermissionScopes(proposed.run) });
  await supervisorPending;

  const cancelled = await team.cancelTeamRun({ runId: proposed.run.id });
  const run: TeamExecutionRun = cancelled.run;
  assert.equal(run.status, 'cancelled');
  const ws = run.workstreams[0]!;
  const attempt = ws.attempts.at(-1)!;
  assert.equal(attempt.status, 'cancelled', 'el estado del intento lo fija la cancelación');
  assert.equal(attempt.output, null, 'el resultado descartado no se publica');
  assert.ok((attempt.calls ?? 0) >= 1, 'la llamada del frente que ya salió debe contarse');
  assert.ok((attempt.tokenUsage?.totalTokens ?? 0) >= 18, 'los tokens ya consumidos deben contarse');
  assert.ok(frontCallsUsed(ws) >= 1);
  assert.ok(workerTokensUsed(run) >= 18);

  // Con maxCalls = 1 el reintento ya no puede lanzar otra llamada del frente.
  const retried = await team.reconcileAndRetryWorkstream({
    runId: run.id, workstreamId: ws.id, previousAttemptId: attempt.attemptId, approvedPermissions: teamPermissionScopes(run),
  });
  const blocked = retried.run.workstreams[0]!.attempts.at(-1)!;
  assert.equal(blocked.status, 'blocked');
  assert.match(blocked.error ?? '', /budget-exhausted/);
  assert.equal(seen.filter(model => model === 'modelo-a').length, 1, 'el frente no superó su presupuesto de llamadas');
});
