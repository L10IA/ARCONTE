import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';
import { rendererLoader } from './renderer-loader.ts';
import type { TeamTemplate } from '../../packages/contracts/src/api-workers.ts';
import type { TeamExecutionRun, TeamWorkstream } from '../../packages/contracts/src/team-execution.ts';

// Conexión de las vistas de equipos a Configuración y a «Producción y calidad» (especificación, sección 10),
// la interfaz de F4 y los contadores de uso (sección 7).
const renderer = new URL('../../apps/desktop/src/renderer/', import.meta.url);
const hook = registerHooks({ load: rendererLoader(renderer) });
after(() => hook.deregister());

const { createElement } = await import('react');
const { renderToStaticMarkup } = await import('react-dom/server');
const usage = await import('../../apps/desktop/src/renderer/teams/team-usage.ts');
const section = await import('../../apps/desktop/src/renderer/studios/collaboration/TeamRunsSection.tsx');

const read = (rel: string) => readFileSync(new URL(rel, renderer), 'utf8');
const noop = () => undefined;
const CONN = 'conn-0123456789ab';
const HOST = 'integrate.api.nvidia.com';
const worker = { connectionId: CONN, host: HOST, accountKey: 'huella-ficticia' };
const budget = { maxOutputTokens: 4096, maxCalls: 3, maxConcurrent: 2 };

function workstream(slot: number, agentId: string, extra: Partial<TeamWorkstream> = {}): TeamWorkstream {
  return {
    id: `ws-${slot}`, slot, title: `Frente ${slot}`, question: 'Pregunta', agentId: agentId as TeamWorkstream['agentId'], model: 'm',
    sourceFiles: ['README.md'], limits: '', expectedOutput: '', attempts: [], activeAttemptId: null, ...extra,
  };
}

function baseRun(overrides: Partial<TeamExecutionRun> = {}): TeamExecutionRun {
  return {
    id: 'run-1', projectId: 'p1', taskId: 't1', planConfirmedAt: null, permissionBundleId: null, approvedPermissions: [],
    title: 'Equipo de prueba', objective: 'Objetivo', acceptanceCriteria: ['Criterio'],
    baseline: {
      projectId: 'p1', projectRoot: 'C:/proyecto', capturedAt: '2026-11-28T00:00:00.000Z', gitCommit: null, gitStatusBefore: null,
      gitIdentityBefore: null, gitIdentityAfter: null, gitCommitAfter: null, gitStatusAfter: null, gitUnchanged: null,
      gitUnknownReason: null, sourceHashes: [{ relativePath: 'README.md', sha256: 'a'.repeat(64) }],
    },
    availability: [], coordinator: `api:${CONN}`, antigravityAvailable: true, coordinatorHistory: [],
    status: 'awaiting-plan-confirmation', cancellationState: 'none',
    workstreams: [workstream(1, `api:${CONN}`, { worker }), workstream(2, 'codex')],
    verifierAgentId: 'claude-code', verifierModel: 'v',
    verification: {
      status: 'not-started', verifierAgentId: null, verifierModel: null, verifierRequestedModel: null, verifierSessionId: null,
      checkedAt: null, sourceDriftDetected: false, driftedFiles: [], summary: 'Pendiente', rawResponse: null, criteriaVerdicts: [],
      pendingPoints: [], error: null,
    },
    userDecision: { status: 'pending', decidedBy: null, decidedAt: null, note: null },
    createdAt: '2026-11-28T00:00:00.000Z', updatedAt: '2026-11-28T00:00:00.000Z',
    ...overrides,
  };
}

const attempt = (agentId: string, tokens: number, extra: Record<string, unknown> = {}) => ({
  attemptId: `a-${agentId}`, attemptNumber: 1, agentId, requestedModel: 'm', effectiveModel: 'm', sessionId: null, status: 'completed',
  startedAt: null, finishedAt: null, output: 'Informe', evidenceRefs: [], error: null, reconciledAt: null, reconciliationNote: null,
  tokenUsage: { inputTokens: null, outputTokens: null, totalTokens: tokens }, ...extra,
}) as TeamWorkstream['attempts'][number];

function renderSection(runs: TeamExecutionRun[], props: Record<string, unknown> = {}) {
  return renderToStaticMarkup(createElement(section.TeamRunsSection, {
    teamSnap: { statePath: '', updatedAt: '', runs }, projects: [], projectTasks: [], busy: false, fixedProjectId: 'p1',
    fixedProjectName: 'Proyecto', teamProjectId: 'p1', setTeamProjectId: noop, teamTaskId: '', setTeamTaskId: noop,
    teamTitle: '', setTeamTitle: noop, teamSourcesCsv: '', setTeamSourcesCsv: noop, teamObjective: '', setTeamObjective: noop,
    teamCriteriaText: '', setTeamCriteriaText: noop, teamAgyAvailable: true, setTeamAgyAvailable: noop, teamNotes: {},
    setTeamNotes: noop, onProposeTeam: noop, onLaunchTeam: noop, onReconcileAndRetry: noop, onSetAvailability: noop,
    onCancelTeam: noop, onRunVerification: noop, onAcceptReport: noop, ...props,
  }));
}

test('Configuración gana la categoría «Equipo» y las Conexiones por API van en Integraciones', () => {
  const src = read('settings/SettingsWorkspace.tsx');
  assert.match(src, /id: 'team',\s*testId: 'settings-nav-team',\s*label: 'Equipo'/);
  const integrations = src.slice(src.indexOf("{category === 'integrations' && ("), src.indexOf("{category === 'team'"));
  assert.match(integrations, /<TeamsSettingsSection view="connections" \/>/);
  assert.match(src, /\{category === 'team' && <TeamsSettingsSection view="team" \/>\}/);
  assert.ok(read('ui/icons.tsx').includes("'team':"));
});

test('Colaboración propone con la plantilla elegida y pide la autorización exacta del orquestador', () => {
  const src = read('collaboration-panel.tsx');
  assert.match(src, /\.\.\.\(teamTemplateId \? \{ templateId: teamTemplateId \} : \{\}\)/);
  assert.match(src, /\.planWithOrchestrator\(\{ runId: run\.id, approvedPermissions: \[scope\] \}\)/);
  // Plantillas y conexiones son opcionales: un fallo no rompe el panel.
  assert.match(src, /teamTemplates\?\.getSnapshot\(\)\.catch\(\(\) => null\)/);
  assert.match(src, /apiConnections\?\.getSnapshot\(\)\.catch\(\(\) => null\)/);
});

test('Los contadores separan obreros, agentes y revisión, y marcan lo estimado', () => {
  const run = baseRun({
    workstreams: [
      workstream(1, `api:${CONN}`, {
        worker,
        activeAttemptId: `a-api:${CONN}`,
        attempts: [attempt(`api:${CONN}`, 1000, {
          reviews: [
            { reviewerRole: 'review:sup-1', reviewerAgentId: 'codex', reviewerModel: 'm', decision: 'returned', round: 0, note: 'Falta cita', at: '',
              tokenUsage: { inputTokens: 900, outputTokens: 400, totalTokens: null } },
            { reviewerRole: 'review:sup-1', reviewerAgentId: 'codex', reviewerModel: 'm', decision: 'accepted', round: 1, note: '', at: '', tokenUsage: null },
          ],
        })],
      }),
      workstream(2, 'codex', { activeAttemptId: 'a-codex', attempts: [attempt('codex', 500)] }),
    ],
    orchestratorPlan: { status: 'applied', at: '', attempts: 1, callsUsed: 1, note: 'ok',
      tokenUsage: { inputTokens: null, outputTokens: null, totalTokens: 200, estimated: true } },
  });
  run.verification.secondOpinion = { status: 'completed', agentId: `api:${CONN}`, model: 'm', output: 'Opinión', error: null, at: '', callsUsed: 1,
    tokenUsage: { inputTokens: null, outputTokens: null, totalTokens: 50 } };
  const totals = usage.summarizeTeamUsage([run]);
  assert.deepEqual(
    [totals.workerTokens, totals.agentTokens, totals.reviewTokens, totals.workerDraftTokens, totals.estimated, totals.entries],
    [1250, 500, 1300, 1000, true, 5],
  );
  assert.equal(usage.reviewCostsMore(totals), true, 'revisar (1300) costó más que redactar (1000)');
  assert.deepEqual(usage.describeTeamUsage(totals), ['Tokens de obreros: 1,250', 'Tokens de agentes: 500', 'Tokens de revisión de obreros: 1,300']);
  assert.equal(usage.describeUsage(null), 'sin consumo registrado');
  assert.equal(usage.summarizeTeamUsage([baseRun()]).entries, 0);

  const html = renderSection([run], { connectionLabels: { [CONN]: 'Mi NIM' } });
  assert.match(html, /data-testid="team-usage-totals"[^>]*>Tokens de obreros: 1,250 · Tokens de agentes: 500 · Tokens de revisión de obreros: 1,300/);
  assert.ok(html.includes('revisar costó más que redactar'));
  assert.ok(html.includes('data-testid="team-reviews-ws-1"'));
  assert.ok(html.includes('Revisión 1: Devuelto al frente'));
  assert.ok(html.includes('Revisión 2: Aceptado'));
  assert.ok(html.includes('obrero por API «Mi NIM»'));
  assert.ok(html.includes(`los datos salen a ${HOST}`));
  assert.ok(html.includes('Segunda opinión (no vinculante):'));
  assert.ok(html.includes('No cambia los veredictos del verificador'));
});

test('El orquestador por API muestra su autorización, su resultado y respeta su presupuesto de llamadas', () => {
  const orchestratorSeat = { role: 'orchestrator', seatId: 'orq', label: 'Orquestador', level: 0, agentId: `api:${CONN}` as const, model: 'm', worker, budget };
  const fresh = renderSection([baseRun({ orchestratorSeat })], { onPlanWithOrchestrator: noop });
  assert.ok(fresh.includes('data-testid="team-orchestrator-plan-run-1"'));
  assert.ok(fresh.includes('Orquestador (propone el reparto)'));
  assert.doesNotMatch(fresh, /data-testid="team-orchestrator-plan-run-1"[^>]*disabled/);

  const spent = renderSection([baseRun({ orchestratorSeat, orchestratorPlan: { status: 'rejected', at: '', attempts: 3, callsUsed: 3, note: 'Plan inválido' } })],
    { onPlanWithOrchestrator: noop });
  assert.ok(spent.includes('Plan no aplicado; se mantiene el reparto de ARCONTE'));
  assert.ok(spent.includes('Llamadas 3 de 3'));
  assert.match(spent, /<button[^>]*disabled=""[^>]*data-testid="team-orchestrator-plan-run-1"/);

  // Sin orquestador por API (CLI o «Equipo base») no aparece el botón.
  assert.ok(!renderSection([baseRun()], { onPlanWithOrchestrator: noop }).includes('team-orchestrator-plan-'));
});

test('El selector de plantilla ofrece la predeterminada y las demás; las etiquetas de permiso nombran cada puesto', () => {
  const templates = [
    { id: 'builtin-equipo-base', name: 'Equipo base' },
    { id: 'tpl-1', name: 'Mi equipo NIM' },
  ] as TeamTemplate[];
  const html = renderSection([], { templates, defaultTemplateId: 'tpl-1', teamTemplateId: '', setTeamTemplateId: noop });
  assert.ok(html.includes('data-testid="team-template-select"'));
  assert.ok(html.includes('Predeterminada: Mi equipo NIM'));
  assert.match(html, /<option value="builtin-equipo-base">Equipo base<\/option>/);
  assert.ok(!html.includes('<option value="tpl-1">'), 'la predeterminada no se repite');
  assert.ok(!renderSection([]).includes('team-template-select'), 'sin plantillas cargadas el selector no aparece');

  const run = baseRun({ supervisors: [{ role: 'review:sup-1', seatId: 'sup-1', label: 'Revisora', level: 1, agentId: 'codex', model: 'm', budget }] });
  assert.equal(section.scopeRoleLabel(run, 'review:sup-1'), 'Supervisión · Revisora');
  assert.equal(section.scopeRoleLabel(run, 'ws-2'), 'Frente 2: Frente 2');
  assert.equal(section.scopeRoleLabel(run, 'second-opinion'), 'Segunda opinión (no vinculante)');
  assert.equal(section.scopeRoleLabel(run, 'verifier'), 'Verificador (recibe todos los informes)');
});

test('Revisión de obreros solo cuenta lo revisado a obreros; sin registros se dice «sin registrar»', () => {
  // Frente CLI revisado por un supervisor por API: es gasto de obreros, no «revisión de obreros».
  const run = baseRun({
    workstreams: [
      workstream(1, 'codex', {
        activeAttemptId: 'a-codex',
        attempts: [attempt('codex', 0, {
          tokenUsage: null,
          reviews: [{ reviewerRole: 'review:sup-1', reviewerAgentId: 'api:' + CONN, reviewerModel: 'm', decision: 'accepted', round: 0, note: '', at: '',
            tokenUsage: { inputTokens: null, outputTokens: null, totalTokens: 1200 } }],
        })],
      }),
      workstream(2, 'claude-code'),
    ],
  });
  const totals = usage.summarizeTeamUsage([run]);
  assert.deepEqual([totals.workerTokens, totals.agentTokens, totals.reviewTokens], [1200, 0, 0]);
  assert.equal(usage.reviewCostsMore(totals), false, 'no hubo informe de obrero que comparar');
  assert.deepEqual(usage.describeTeamUsage(totals),
    ['Tokens de obreros: 1,200', 'Tokens de agentes: sin registrar', 'Tokens de revisión de obreros: sin registrar']);
});

test('Las conexiones locales no «salen», las revisiones se numeran en orden y el tope usa el cómputo del servicio', () => {
  const local = { connectionId: CONN, host: '127.0.0.1', accountKey: 'huella' };
  assert.equal(usage.destinationText(CONN, 'mi-servidor.lan', [CONN]), 'los datos no salen del equipo');
  assert.equal(usage.destinationText('conn-otro', 'localhost', []), 'los datos no salen del equipo');
  assert.equal(usage.destinationText(CONN, HOST, []), `los datos salen a ${HOST}`);

  const review = (decision: string, round: number) => ({ reviewerRole: 'review:sup-1', reviewerAgentId: 'codex', reviewerModel: 'm', decision, round, note: '', at: '',
    tokenUsage: { inputTokens: null, outputTokens: null, totalTokens: 10 } });
  const run = baseRun({
    runTokenCap: 5000,
    workstreams: [
      workstream(1, `api:${CONN}`, { worker: local, activeAttemptId: `a-api:${CONN}`,
        attempts: [attempt(`api:${CONN}`, 100, { reviews: [review('returned', 0), review('escalated', 1), review('accepted', 1)] })] }),
      workstream(2, 'codex'),
    ],
  } as Partial<TeamExecutionRun>);
  const html = renderSection([run]);
  assert.ok(html.includes('los datos no salen del equipo'));
  assert.ok(!html.includes('los datos salen a 127.0.0.1'));
  for (const label of ['Revisión 1: Devuelto al frente', 'Revisión 2: Escalado al nivel superior', 'Revisión 3: Aceptado']) assert.ok(html.includes(label), label);
  assert.ok(html.includes('Tope de tokens de obreros: 130 de 5,000 (incluye revisiones, segunda opinión y plan)'));
});

test('Equipos distingue investigar, reintentar y verificar aunque los clientes sigan conectados', () => {
  const run = baseRun({ workstreams: [workstream(1, 'codex'), workstream(2, 'codex')],
    availability: (['codex', 'claude-code'] as const).map(agentId => ({
      agentId, installed: true, supportsReadOnly: true, quotaState: 'available',
      roles: agentId === 'codex' ? ['researcher'] : ['verifier'], defaultModel: '', detail: '',
    })),
  });
  assert.doesNotMatch(renderSection([run]), /<button[^>]*disabled=""[^>]*data-testid="team-launch-run-1"/);
  run.availability[1]!.roles = ['researcher'];
  assert.match(renderSection([run]), /Claude Code.*verificar los informes/);
  run.planConfirmedAt = '2026-12-12T00:00:00Z';
  run.status = 'awaiting-verification';
  assert.match(renderSection([run]), /<button[^>]*disabled=""[^>]*data-testid="team-verify-run-1"/);
  run.availability[1]!.roles = ['verifier'];
  assert.doesNotMatch(renderSection([run]), /<button[^>]*disabled=""[^>]*data-testid="team-verify-run-1"/);
  run.status = 'partial-failed';
  run.availability[0]!.roles = ['reviewer'];
  run.workstreams[0]!.attempts = [attempt('codex', 1, { status: 'failed' })];
  run.workstreams[0]!.activeAttemptId = 'a-codex';
  assert.match(renderSection([run]), /Codex.*investigar las fuentes.*antes de reintentar/);
});

test('Equipo base explica el coste del relevo y bloquea un plan sin cliente antes de autorizarlo', () => {
  const run = baseRun({
    templateId: 'builtin-equipo-base', antigravityAvailable: false, coordinator: 'claude-code',
    workstreams: [workstream(1, 'codex'), workstream(2, 'codex')],
    availability: (['codex', 'antigravity', 'claude-code'] as const).map(agentId => ({
      agentId, installed: true, supportsReadOnly: agentId !== 'antigravity', quotaState: 'unknown',
      detail: 'Se requiere aislamiento del texto.', defaultModel: '',
    })),
  });
  const html = renderSection([run]);
  assert.doesNotMatch(html, /team-agy-available-toggle/);
  assert.match(html, /aislamiento del texto.*dos sesiones de Codex.*Claude Code.*cuota/);
  assert.doesNotMatch(html, /<button[^>]*disabled=""[^>]*data-testid="team-launch-run-1"/);
  run.availability[0]!.installed = false;
  const blocked = renderSection([run]);
  assert.match(blocked, /no encuentra el cliente de Codex/);
  assert.match(blocked, /<button[^>]*disabled=""[^>]*data-testid="team-launch-run-1"/);
});

test('Mientras el orquestador planifica se puede cancelar, pero no lanzar ni volver a planificar', () => {
  const orchestratorSeat = { role: 'orchestrator', seatId: 'orq', label: 'Orquestador', level: 0, agentId: `api:${CONN}` as const, model: 'm', worker, budget };
  const html = renderSection([baseRun({ orchestratorSeat })], { onPlanWithOrchestrator: noop, planningRunId: 'run-1' });
  assert.ok(html.includes('data-testid="team-orchestrator-planning-run-1"'));
  assert.match(html, /<button[^>]*disabled=""[^>]*data-testid="team-orchestrator-plan-run-1"/);
  assert.match(html, /<button[^>]*disabled=""[^>]*data-testid="team-launch-run-1"/);
  assert.doesNotMatch(html, /<button[^>]*disabled=""[^>]*data-testid="team-cancel-run-1"/);
  assert.ok(html.includes('data-testid="team-cancel-run-1"'));

  const src = read('collaboration-panel.tsx');
  const start = src.indexOf('onPlanWithOrchestrator={run =>');
  const handler = src.slice(start, src.indexOf('onLaunchTeam={run =>', start));
  assert.doesNotMatch(handler, /runAction\(/,'planificar no bloquea el panel con busy');
  assert.match(handler, /setPlanningRunId\(null\)/);
});

test('El plan muestra objetivo, criterios y límites de cada frente antes de autorizar',()=>{
  const run=baseRun({objective:'Preparar inventario', acceptanceCriteria:['Se conserva el original', 'Informe reproducible'],
    workstreams:[workstream(1,'codex',{limits:'Solo lectura',expectedOutput:'Lista de archivos'}),workstream(2,'claude-code')]});
  const html=renderSection([run]);
  assert.ok(html.indexOf('team-plan-review-run-1')>0);
  assert.ok(html.indexOf('team-plan-review-run-1')<html.indexOf('team-launch-run-1'));
  for (const label of ['Preparar inventario','Informe reproducible','Se conserva el original','Solo lectura','Lista de archivos','README.md','Pendiente de tu aprobación']) assert.ok(html.includes(label),label);
  assert.ok(!renderSection([{...run,status:'cancelled'}]).includes('team-plan-review-run-1'));
});
