import { randomUUID } from 'node:crypto';
import { projectContextPolicy } from './context-efficiency.ts';
import { DELEGATION_AGENT_IDS } from '../../contracts/src/agent.ts';
import { teamAgentReady } from '../../contracts/src/team-execution.ts';
import { teamRoles, type TeamRole } from '../../contracts/src/agent-capabilities.ts';
import {
  BASE_TEAM_TEMPLATE_ID,
  isApiWorkerMemberId,
  memberIdOf,
  resolveTeamPlan,
  sameMember,
  type ApiWorkerMemberId,
  type MemberRef,
  type ResolvedSeat,
  type ResolvedTeamPlan,
  type SeatBudget,
  type TeamMemberId,
  type TeamSeat,
  type TeamTemplate,
} from '../../contracts/src/api-workers.ts';
import type { PolicyAgentId } from '../../contracts/src/policy-broker.ts';
import type {
  ConfirmTeamRunInput,
  ProposeTeamRunInput,
  TeamAgentAvailability,
  TeamBaselineSourceHash,
  TeamExecutionRun,
  TeamRunSeat,
  TeamTokenUsage,
  TeamWorkstream,
} from '../../contracts/src/team-execution.ts';
import type { WorkerChatMessage } from './api-worker-client.ts';
import { isAllowedEgmModelForAgent } from './egm-factory-pack.ts';
import type { PolicyBrokerService } from './policy-broker-service.ts';
import { safeQuotaEvidence } from './quota-work.ts';
import { MAX_SOURCE_FILES, normalizeRel, type readGitBaseline } from './team-execution-git.ts';
import { TEAM_CANDIDATES, sealWorker, type TeamApiWorkers } from './team-execution-permissions.ts';
import { defaultModelFor } from './team-execution-verdicts.ts';
import {
  FRONT_ANGLES,
  WORKER_LIMITS,
  callWorker,
  usageOfError,
  workerReport,
  type JobTally,
  type TeamWorkerRuntime,
} from './team-execution-workers.ts';
import {
  MAX_PLAN_CORRECTIONS,
  budgetOf,
  orchestratorPlanPrompt,
  sumUsage,
  validateOrchestratorPlan,
} from './team-hierarchy.ts';

export async function buildAvailability(
  antigravityAvailable: boolean,
  options: {
    policyBroker?: PolicyBrokerService;
    inspectAvailability?: () => Promise<TeamAgentAvailability[]> | TeamAgentAvailability[];
  },
): Promise<TeamAgentAvailability[]> {
  const quotas = new Map<PolicyAgentId, 'available' | 'exhausted' | 'unknown'>();
  if (options.policyBroker) {
    const snap = await options.policyBroker.getSnapshot();
    for (const q of snap.quotas) {
      quotas.set(
        q.provider,
        q.state === 'exhausted' ? 'exhausted' : q.state === 'active' ? 'available' : 'unknown',
      );
    }
  }

  if (options.inspectAvailability) {
    const custom = await options.inspectAvailability();
    return custom.map(entry => ({
      ...entry,
      quotaState: quotas.get(entry.agentId) ?? entry.quotaState,
    }));
  }

  return [
    {
      agentId: 'antigravity',
      installed: antigravityAvailable,
      supportsReadOnly: true,
      roles: [...teamRoles],
      defaultModel: 'gemini-4-neon-high',
      quotaState: antigravityAvailable ? (quotas.get('antigravity') ?? 'unknown') : 'exhausted',
      detail: 'Antigravity CLI recibe el texto aprobado en un perfil temporal aislado sin herramientas.',
    },
    {
      agentId: 'claude-code',
      installed: true,
      supportsReadOnly: true,
      defaultModel: 'claude-opus-5-5',
      quotaState: quotas.get('claude-code') ?? 'unknown',
      detail: 'Claude Code recibe el texto aprobado sin herramientas nativas.',
    },
    {
      agentId: 'codex',
      installed: true,
      supportsReadOnly: true,
      defaultModel: 'gpt-6.2-astra',
      quotaState: quotas.get('codex') ?? 'unknown',
      detail: 'Codex app-server / exec en sandbox read-only.',
    },
    {
      agentId: 'opencode',
      installed: false,
      supportsReadOnly: false,
      defaultModel: 'kimi-k2',
      quotaState: 'unknown',
      detail: 'Sin modo de solo lectura verificable para equipos.',
    },
  ];
}

/** Reparto desde una plantilla personalizada, con la regla de desplazamiento y el principio 5. */
export function planFromTemplate(
  template: TeamTemplate,
  availability: TeamAgentAvailability[],
  preferAntigravity: boolean,
  objective: string,
  sources: string[],
  apiWorkers?: TeamApiWorkers,
) {
  const cliAvailable = (agentId: PolicyAgentId, role: TeamRole = 'verifier') => {
    if (agentId === 'antigravity' && !preferAntigravity) return false;
    const entry = availability.find(a => a.agentId === agentId);
    return teamAgentReady(entry, role);
  };
  const apiAvailable = (connectionId: string, model: string) =>
    Boolean(apiWorkers?.seal(connectionId)?.enabledModels.includes(model));
  const resolved = resolveTeamPlan(template, { cliAvailable, apiAvailable });
  if (resolved.blockers.length) throw new Error('[team:template-unavailable] ' + resolved.blockers.join(' '));
  if (resolved.fronts.length < 2 || resolved.fronts.length > 8) throw new Error('[team:invalid-template] La plantilla necesita de 2 a 8 frentes.');
  const verifier = resolved.verifier.member;
  if (verifier.kind !== 'cli-agent' || !TEAM_CANDIDATES.has(verifier.agentId) || !isAllowedEgmModelForAgent(verifier.agentId, verifier.model)) {
    throw new Error('[team:invalid-model] El verificador de la plantilla o su modelo no son válidos.');
  }
  const templateSeats = new Map<string, TeamSeat>([
    ...template.levels.flatMap(l => l.seats),
    template.verifier,
    ...(template.secondOpinion ? [template.secondOpinion] : []),
  ].map(s => [s.id, s]));
  const budgetFor = (seatId: string): SeatBudget => ({ ...(templateSeats.get(seatId)?.budget ?? budgetOf(undefined)) });
  // Supervisores, segunda opinión y orquestador por API: agente CLI con solo lectura verificada o obrero sellado.
  const runSeat = (seat: ResolvedSeat, role: string, level: number): TeamRunSeat => {
    const member = seat.member;
    if (member.kind === 'cli-agent' && (!TEAM_CANDIDATES.has(member.agentId) || !isAllowedEgmModelForAgent(member.agentId, member.model))) {
      throw new Error('[team:readonly-unsupported] El puesto «' + seat.label + '» requiere un cliente compatible con esta función de solo lectura y un modelo de su catálogo.');
    }
    const agentId = memberIdOf(member);
    return {
      role, seatId: seat.seatId, label: seat.label, level, agentId, model: member.model, budget: budgetFor(seat.seatId),
      ...(member.kind === 'api-worker' ? { worker: sealWorker(apiWorkers, agentId as ApiWorkerMemberId, member.model) } : {}),
    };
  };
  const supervisionLevels = template.levels.filter(l => l.role === 'supervision');
  const levelOf = (seatId: string) => supervisionLevels.length - supervisionLevels.findIndex(l => l.seats.some(s => s.id === seatId));
  const supervisors = resolved.supervision.map(s => runSeat(s, 'review:' + s.seatId, levelOf(s.seatId)));
  const authors = [...resolved.fronts.map(f => f.member), resolved.verifier.member];
  const secondOpinionSkipped = Boolean(resolved.secondOpinion && authors.some(m => sameMember(m, resolved.secondOpinion!.member)));
  const secondOpinion = resolved.secondOpinion && !secondOpinionSkipped ? runSeat(resolved.secondOpinion, 'second-opinion', 0) : null;
  const orchestratorSeat = resolved.orchestrator.member.kind === 'api-worker' ? runSeat(resolved.orchestrator, 'orchestrator', 0) : null;
  const workstreams = resolved.fronts.map((front, index): TeamWorkstream => {
    const member = front.member;
    if (member.kind === 'cli-agent' && !isAllowedEgmModelForAgent(member.agentId, member.model)) {
      throw new Error('[team:invalid-model] Modelo "' + member.model + '" no pertenece al catálogo de ' + member.agentId + '.');
    }
    const memberId = memberIdOf(member);
    const worker = member.kind === 'api-worker' ? sealWorker(apiWorkers, memberId as ApiWorkerMemberId, member.model) : null;
    return {
      seatId: front.seatId,
      budget: budgetFor(front.seatId),
      id: 'ws-' + (index + 1),
      slot: index + 1,
      title: front.label + ' · ' + (member.kind === 'api-worker' ? 'obrero por API' : member.agentId),
      question: FRONT_ANGLES[index % FRONT_ANGLES.length] + ': ' + objective,
      agentId: memberId,
      model: member.model,
      sourceFiles: [...sources],
      limits: worker ? WORKER_LIMITS : 'Solo lectura verificable; no modificar archivos del proyecto.',
      expectedOutput: 'Hallazgos con rutas, evidencias verificables y pendientes.',
      attempts: [],
      activeAttemptId: null,
      ...(worker ? { worker } : {}),
    };
  }) as TeamExecutionRun['workstreams'];
  const substitutions = [resolved.orchestrator, ...resolved.supervision, ...resolved.fronts, resolved.verifier].filter(s => s.reason).map(s => s.label + ': ' + s.reason);
  if (secondOpinionSkipped) substitutions.push('Segunda opinión omitida: coincide con el autor de un frente o con el verificador.');
  return {
    extra: { supervisors, secondOpinion, orchestratorSeat, orchestratorPlan: null, runTokenCap: template.runTokenCap } as Partial<TeamExecutionRun>,
    coordinator: memberIdOf(resolved.orchestrator.member),
    orchestrator: resolved.orchestrator.member,
    workstreams,
    verifierAgentId: verifier.agentId as PolicyAgentId,
    verifierModel: verifier.model,
    reason: 'Reparto de la plantilla «' + template.name + '» (revisión ' + template.revision + ').' + (substitutions.length ? ' ' + substitutions.join(' ') : ''),
    antigravityAvailable: cliAvailable('antigravity', 'verifier'),
    templateId: template.id,
    hierarchy: resolved as ResolvedTeamPlan | null,
  };
}

export interface OrchestratorPlanDoc {
  relativePath: string;
  sha256: string;
  content: string;
}

export interface OrchestratorPlanLoopResult {
  attempts: number;
  usage: TeamTokenUsage | null;
  plan: ReturnType<typeof validateOrchestratorPlan>['plan'];
  errors: string[];
  failure: Error | null;
  responses: string[];
  unconfirmed: boolean;
}

export async function runOrchestratorPlanLoop(
  runtime: TeamWorkerRuntime,
  run: TeamExecutionRun,
  seat: TeamRunSeat,
  docs: OrchestratorPlanDoc[],
  callsUsed: number,
  signal: AbortSignal,
  tally: JobTally,
): Promise<OrchestratorPlanLoopResult> {
  const paths = docs.map(d => d.relativePath);
  const policy = projectContextPolicy(runtime.dataRoot, run.projectId);
  const seatIds = run.workstreams.map(ws => ws.seatId ?? ws.id);
  const fronts = run.workstreams.map(ws => ({
    seatId: ws.seatId ?? ws.id,
    label: ws.title,
    member: (isApiWorkerMemberId(ws.agentId) ? 'obrero por API' : ws.agentId) + ' · ' + ws.model,
  }));
  const messages: WorkerChatMessage[] = [
    { role: 'system', content: orchestratorPlanPrompt(fronts, paths) },
    {
      role: 'user',
      content: [
        `# Objetivo\n${run.objective}`,
        '## Criterios',
        ...run.acceptanceCriteria,
        '## Fuentes seleccionadas',
        ...docs.map(d => `### ${d.relativePath}@${d.sha256}\n${policy.document(d.relativePath, d.content)}`),
      ].join('\n'),
    },
  ];
  let attempts = 0;
  let usage: TeamTokenUsage | null = null;
  let plan: ReturnType<typeof validateOrchestratorPlan>['plan'] = null;
  let errors: string[] = [];
  let failure: Error | null = null;
  const responses: string[] = [];
  let unconfirmed = false;
  while (attempts < 1 + MAX_PLAN_CORRECTIONS && callsUsed + attempts < seat.budget.maxCalls && !signal.aborted) {
    let content: string;
    try {
      const res = await callWorker(runtime, run.id, seat, messages, signal, tally, 'orchestrator', policy.verify);
      content = res.content;
      responses.push(workerReport(content));
      usage = sumUsage(usage, res.usage);
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error));
      // Solo cuenta la llamada que llegó a salir.
      const spent = usageOfError(error);
      if (spent) { attempts += 1; usage = sumUsage(usage, spent); unconfirmed = true; }
      break;
    }
    attempts += 1;
    ({ plan, errors } = validateOrchestratorPlan(content, seatIds, paths));
    if (plan) break;
    messages.push(
      { role: 'assistant', content: content.slice(0, 16 * 1024) },
      { role: 'user', content: 'El plan no es válido:\n- ' + errors.join('\n- ') + '\nDevuelve el objeto JSON corregido completo.' },
    );
  }
  return { attempts, usage, plan, errors, failure, responses, unconfirmed };
}

export const VALID_TEAM_AGENTS = new Set<PolicyAgentId>(DELEGATION_AGENT_IDS);

export const cliAgentOf = (id: TeamMemberId | null | undefined): PolicyAgentId | null =>
  id && !isApiWorkerMemberId(id) ? id as PolicyAgentId : null;

export function buildProposedTeamRun(params: {
  input: ProposeTeamRunInput;
  projectId: string;
  taskId: string;
  objective: string;
  projectRoot: string;
  projectRootIdentity: string;
  verifyOrigin: () => void;
  normalizedSources: string[];
  sourceHashes: TeamBaselineSourceHash[];
  git: Awaited<ReturnType<typeof readGitBaseline>>;
  agyOk: boolean;
  availability: TeamAgentAvailability[];
  acceptanceCriteria: string[];
  nowIso: string;
  templates?: { resolve(id?: string | null): TeamTemplate };
  apiWorkers?: TeamApiWorkers;
}): TeamExecutionRun {
  const {
    input, projectId, taskId, objective, projectRoot, projectRootIdentity, verifyOrigin,
    normalizedSources, sourceHashes, git, agyOk, availability, acceptanceCriteria, nowIso, templates, apiWorkers,
  } = params;
  const legacyCoordinator: 'antigravity' | 'claude-code' = agyOk ? 'antigravity' : 'claude-code';
  if (input.templateId && !templates) throw new Error('[team:template-not-found] La plantilla de equipo no existe.');
  let template: TeamTemplate | null = null;
  if (input.templateId) template = templates!.resolve(input.templateId);
  else {
    try { template = templates?.resolve(null) ?? null; }
    catch { template = null; } // Sin plantilla explícita, «Equipo base» sigue disponible aunque el registro esté dañado.
  }
  const custom = template && !template.builtin ? template : null;
  const workstream1: TeamWorkstream = agyOk
    ? {
        id: 'ws-1',
        slot: 1,
        title: '1. Requisitos y evidencias',
        question: `Revisa qué requisitos cumplen los archivos. Objetivo del equipo\n${objective}`,
        agentId: 'claude-code',
        model: 'claude-opus-5-5',
        sourceFiles: [...normalizedSources],
        limits: 'Solo lectura. No modifiques archivos del proyecto.',
        expectedOutput: 'Hallazgos con rutas, evidencias verificables y pendientes.',
        attempts: [],
        activeAttemptId: null,
      }
    : {
        id: 'ws-1',
        slot: 1,
        title: '1. Estructura y cambios',
        question: `Analiza la estructura y los cambios necesarios. Objetivo del equipo\n${objective}`,
        agentId: 'codex',
        model: 'gpt-6.2-astra',
        sourceFiles: [...normalizedSources],
        limits: 'Solo lectura. No modifiques archivos del proyecto.',
        expectedOutput: 'Informe de hallazgos con rutas y citas.',
        attempts: [],
        activeAttemptId: null,
      };

  const workstream2: TeamWorkstream = {
    id: 'ws-2',
    slot: 2,
    title: '2. Riesgos y pruebas',
    question: `Identifica riesgos, condiciones que deben mantenerse y pruebas que faltan. Objetivo del equipo\n${objective}`,
    agentId: 'codex',
    model: 'gpt-6.2-astra',
    sourceFiles: [...normalizedSources],
    limits: 'Solo lectura en una sesión independiente. No modifiques archivos del proyecto.',
    expectedOutput: 'Lista de comprobaciones, riesgos y pruebas pendientes.',
    attempts: [],
    activeAttemptId: null,
  };

  const plan = custom
    ? planFromTemplate(custom, availability, input.antigravityAvailable !== false, objective, normalizedSources, apiWorkers)
    : {
        coordinator: legacyCoordinator as TeamMemberId,
        orchestrator: { kind: 'cli-agent', agentId: legacyCoordinator, model: defaultModelFor(legacyCoordinator) } as MemberRef,
        workstreams: [workstream1, workstream2] as TeamExecutionRun['workstreams'],
        verifierAgentId: (agyOk ? 'antigravity' : 'claude-code') as PolicyAgentId,
        verifierModel: agyOk ? 'gemini-4-neon-high' : 'claude-opus-5-5',
        reason: agyOk
          ? 'Coordinación inicial asignada a Antigravity.'
          : 'El equipo base usará dos sesiones de Codex en paralelo. Claude Code revisará los dos informes.',
        antigravityAvailable: agyOk,
        templateId: BASE_TEAM_TEMPLATE_ID,
        hierarchy: null as ResolvedTeamPlan | null,
        extra: undefined as Partial<TeamExecutionRun> | undefined,
      };

  verifyOrigin();
  return {
    id: `team-${Date.now()}-${randomUUID().slice(0, 6)}`,
    projectId,
    taskId,
    planConfirmedAt: null,
    permissionBundleId: null,
    approvedPermissions: [],
    title: input.title?.trim().slice(0, 160) || `Equipo: ${objective.slice(0, 72)}`,
    objective,
    acceptanceCriteria,
    baseline: {
      projectId,
      projectRoot,
      projectRootIdentity,
      capturedAt: nowIso,
      gitCommit: git.gitCommit,
      gitCommitAfter: null,
      gitIdentityBefore: git.identity,
      gitIdentityAfter: null,
      gitStatusBefore: git.gitStatus,
      gitStatusAfter: null,
      gitUnknownReason: git.reason,
      gitUnchanged: null,
      sourceHashes,
    },
    availability,
    coordinator: plan.coordinator,
    orchestrator: plan.orchestrator,
    templateId: plan.templateId,
    hierarchySnapshot: plan.hierarchy,
    ...(plan.extra ?? {}),
    antigravityAvailable: plan.antigravityAvailable,
    coordinatorHistory: [
      { at: nowIso, coordinator: plan.coordinator, reason: plan.reason, member: plan.orchestrator },
    ],
    status: 'awaiting-plan-confirmation',
    cancellationState: 'none',
    workstreams: plan.workstreams,
    verifierAgentId: plan.verifierAgentId,
    verifierModel: plan.verifierModel,
    verification: {
      status: 'not-started',
      verifierAgentId: plan.verifierAgentId,
      verifierRequestedModel: plan.verifierModel,
      verifierModel: null,
      verifierSessionId: null,
      checkedAt: null,
      sourceDriftDetected: false,
      driftedFiles: [],
      summary: 'Pendiente de completar las investigaciones en equipo.', rawResponse: null,
      criteriaVerdicts: [],
      pendingPoints: [],
      error: null,
    },
    userDecision: {
      status: 'pending',
      decidedBy: null,
      decidedAt: null,
      note: null,
    },
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

export function applyConfirmWorkstreamOverrides(run: TeamExecutionRun, workstreams: ConfirmTeamRunInput['workstreams']) {
  if (!Array.isArray(workstreams)) return;
  for (const ov of workstreams) {
    const target = run.workstreams.find(w => w.id === ov.id);
    if (!target) continue;
    if (ov.title?.trim()) target.title = ov.title.trim().slice(0, 160);
    if (ov.question?.trim()) target.question = ov.question.trim().slice(0, 1000);
    if (ov.limits?.trim()) target.limits = ov.limits.trim().slice(0, 400);
    if (ov.expectedOutput?.trim()) target.expectedOutput = ov.expectedOutput.trim().slice(0, 400);
    if (ov.agentId && isApiWorkerMemberId(ov.agentId)) {
      if (!ov.model?.trim()) throw new Error('[team:invalid-model] Indica el modelo del obrero por API.');
      target.agentId = ov.agentId;
      target.model = ov.model.trim();
      target.limits = WORKER_LIMITS;
    } else if (ov.agentId) {
      if (!VALID_TEAM_AGENTS.has(ov.agentId)) {
        throw new Error(`[team:invalid-agent] Proveedor inválido: ${String(ov.agentId)}`);
      }
      target.agentId = ov.agentId;
      target.model = ov.model?.trim() || defaultModelFor(ov.agentId);
    } else if (ov.model?.trim()) {
      target.model = ov.model.trim();
    }
    const cli = cliAgentOf(target.agentId);
    if (cli && TEAM_CANDIDATES.has(cli) && !isAllowedEgmModelForAgent(cli, target.model)) {
      throw new Error(`[team:invalid-model] Modelo "${target.model}" no pertenece al catálogo de ${target.agentId}.`);
    }
    if (Array.isArray(ov.sourceFiles)) {
      const norm: string[] = [];
      if (ov.sourceFiles.length > MAX_SOURCE_FILES) throw new Error('[team:too-many-files] Demasiadas fuentes.');
      for (const rel of ov.sourceFiles) {
        const check = normalizeRel(run.baseline.projectRoot, rel);
        norm.push(check.relPath);
      }
      target.sourceFiles = norm;
    }
  }
}

export function applyOrchestratorPlanOutcome(params: {
  live: TeamExecutionRun;
  stamp: string;
  at: string;
  operationId: string;
  quotaPaused: boolean;
  callsUsed: number;
  loop: OrchestratorPlanLoopResult;
}) {
  const { live, stamp, at, operationId, quotaPaused, callsUsed, loop } = params;
  const { attempts, usage, plan, errors, failure, responses, unconfirmed } = loop;
  const unchanged = live.updatedAt === stamp;
  const applied = Boolean(plan && unchanged && !quotaPaused);
  live.orchestratorPlan = {
    operationId,
    ...(quotaPaused && { quotaPause: { unconfirmed, responses: responses.map(safeQuotaEvidence).filter(Boolean) } }),
    status: applied ? 'applied' : failure || quotaPaused ? 'failed' : 'rejected',
    at, attempts, callsUsed: callsUsed + attempts,
    note: quotaPaused ? 'Planificación interrumpida por cuota. El reparto queda pendiente de confirmación.'
      : applied ? `Reparto propuesto por el orquestador en ${attempts} ${attempts === 1 ? 'intento' : 'intentos'}.`
      : failure ? failure.message.slice(0, 400)
        : plan ? 'El reparto cambió mientras planificaba el orquestador; no se aplicó su propuesta.'
          : 'El orquestador no entregó un plan válido: ' + errors.join(' ').slice(0, 360),
    tokenUsage: sumUsage(live.orchestratorPlan?.tokenUsage, usage),
  };
  if (applied) {
    for (const row of plan!) {
      const ws = live.workstreams.find(w => (w.seatId ?? w.id) === row.seatId)!;
      ws.title = row.title.slice(0, 160);
      ws.question = row.question.slice(0, 1000);
      if (row.expectedOutput) ws.expectedOutput = row.expectedOutput.slice(0, 400);
      ws.sourceFiles = row.sourceFiles;
    }
    live.coordinatorHistory.push({
      at,
      coordinator: live.coordinator,
      reason: live.orchestratorPlan.note,
      ...(live.orchestrator ? { member: live.orchestrator } : {}),
    });
  }
  live.updatedAt = at;
}
