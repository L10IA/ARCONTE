import { isApiWorkerMemberId } from '../../../../../packages/contracts/src/api-workers.ts';
import type {
  TeamExecutionRun,
  TeamReviewDecision,
  TeamTokenUsage,
} from '../../../../../packages/contracts/src/team-execution.ts';

/**
 * Contadores de uso de las ejecuciones en equipo (especificación de equipos, sección 7).
 * - Obreros: frentes, orquestador y segunda opinión por API.
 * - Agentes: frentes y segunda opinión con agente CLI.
 * - Revisión: lo que gastaron los supervisores al revisar los informes de los frentes.
 * Solo suma lo registrado en `tokenUsage`; la verificación CLI no informa tokens.
 * No hay contador de «ahorro estimado».
 */
export interface TeamUsageTotals {
  workerTokens: number;
  agentTokens: number;
  /** Lo que gastaron los supervisores al revisar informes de obreros por API. */
  reviewTokens: number;
  /** Registros sumados en cada contador: sin registros se muestra «sin registrar», no 0. */
  workerEntries: number;
  agentEntries: number;
  reviewEntries: number;
  /** Tokens de los informes de frentes por API, sin orquestador ni segunda opinión. */
  workerDraftTokens: number;
  /** Algún consumo lo estimó ARCONTE (4 caracteres por token) porque el proveedor no lo informó. */
  estimated: boolean;
  /** Registros de consumo sumados. */
  entries: number;
}

export const EMPTY_TEAM_USAGE: Readonly<TeamUsageTotals> = Object.freeze({
  workerTokens: 0, agentTokens: 0, reviewTokens: 0, workerEntries: 0, agentEntries: 0, reviewEntries: 0,
  workerDraftTokens: 0, estimated: false, entries: 0,
});

export function usageTokens(usage: TeamTokenUsage | null | undefined): number | null {
  if (!usage) return null;
  if (typeof usage.totalTokens === 'number' && Number.isFinite(usage.totalTokens)) return Math.max(0, usage.totalTokens);
  const parts = [usage.inputTokens, usage.outputTokens].filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
  return parts.length ? Math.max(0, parts.reduce((a, b) => a + b, 0)) : null;
}

export function summarizeTeamUsage(runs: readonly TeamExecutionRun[]): TeamUsageTotals {
  const out: TeamUsageTotals = { ...EMPTY_TEAM_USAGE };
  const add = (usage: TeamTokenUsage | null | undefined, bucket: 'workerTokens' | 'agentTokens' | 'reviewTokens', draft = false) => {
    const tokens = usageTokens(usage);
    if (tokens === null) return;
    out[bucket] += tokens;
    out[bucket === 'workerTokens' ? 'workerEntries' : bucket === 'agentTokens' ? 'agentEntries' : 'reviewEntries'] += 1;
    if (draft) out.workerDraftTokens += tokens;
    if (usage?.estimated) out.estimated = true;
    out.entries += 1;
  };
  for (const run of runs) {
    for (const ws of run.workstreams) {
      for (const attempt of ws.attempts) {
        const api = isApiWorkerMemberId(attempt.agentId);
        add(attempt.tokenUsage, api ? 'workerTokens' : 'agentTokens', api);
        // Revisar a un obrero es «revisión de obreros»; revisar a un agente CLI cuenta según quién revisa.
        for (const review of attempt.reviews ?? []) {
          add(review.tokenUsage, api ? 'reviewTokens' : isApiWorkerMemberId(review.reviewerAgentId) ? 'workerTokens' : 'agentTokens');
        }
      }
    }
    add(run.orchestratorPlan?.tokenUsage, 'workerTokens');
    const second = run.verification.secondOpinion;
    if (second) add(second.tokenUsage, isApiWorkerMemberId(second.agentId) ? 'workerTokens' : 'agentTokens');
  }
  return out;
}

const fmt = (n: number) => n.toLocaleString('es-MX');

/** Texto de un consumo individual: «1,234 tokens (estimado)» o «sin consumo registrado». */
export function describeUsage(usage: TeamTokenUsage | null | undefined): string {
  const tokens = usageTokens(usage);
  if (tokens === null) return 'sin consumo registrado';
  return `${fmt(tokens)} tokens${usage?.estimated ? ' (estimado)' : ''}`;
}

const counted = (tokens: number, entries: number) => (entries ? fmt(tokens) : 'sin registrar');

export function describeTeamUsage(totals: TeamUsageTotals): string[] {
  return [
    `Tokens de obreros: ${counted(totals.workerTokens, totals.workerEntries)}`,
    `Tokens de agentes: ${counted(totals.agentTokens, totals.agentEntries)}`,
    `Tokens de revisión de obreros: ${counted(totals.reviewTokens, totals.reviewEntries)}`,
  ];
}

/** La interfaz deja ver cuándo revisar costó más que redactar (sección 7). */
export function reviewCostsMore(totals: TeamUsageTotals): boolean {
  return totals.reviewTokens > 0 && totals.reviewTokens > totals.workerDraftTokens;
}

export const REVIEW_DECISION_LABELS: Readonly<Record<TeamReviewDecision, string>> = {
  accepted: 'Aceptado',
  corrected: 'Corregido por el supervisor',
  returned: 'Devuelto al frente',
  escalated: 'Escalado al nivel superior',
  invalid: 'Dictamen inválido (pasa sin cambios)',
  failed: 'Revisión fallida (pasa sin cambios)',
  skipped: 'Revisión omitida',
};

export const SECOND_OPINION_STATUS_LABELS: Readonly<Record<'completed' | 'failed' | 'skipped', string>> = {
  completed: 'Completada',
  failed: 'Falló',
  skipped: 'Omitida',
};

export const ORCHESTRATOR_PLAN_STATUS_LABELS: Readonly<Record<'applied' | 'rejected' | 'failed', string>> = {
  applied: 'Reparto aplicado; revísalo antes de autorizar',
  rejected: 'Plan no aplicado; se mantiene el reparto de ARCONTE',
  failed: 'El orquestador no respondió; se mantiene el reparto de ARCONTE',
};

const LOOPBACK_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|\[?::1\]?)$/i;

/**
 * Destino de los datos de un obrero por API, con el mismo criterio que Configuración:
 * una conexión local (o un host de bucle local) «no sale del equipo».
 */
export function destinationText(connectionId: string | null, host: string, localConnectionIds: readonly string[] = []): string {
  if ((connectionId && localConnectionIds.includes(connectionId)) || LOOPBACK_HOST.test(host)) return 'los datos no salen del equipo';
  return `los datos salen a ${host}`;
}

/** Nombre legible de un miembro de equipo: los obreros por API se muestran por su conexión. */
export function memberLabel(agentId: string, connectionLabels: Readonly<Record<string, string>> = {}): string {
  if (isApiWorkerMemberId(agentId)) {
    const id = agentId.slice(4);
    return `obrero por API «${connectionLabels[id] ?? id}»`;
  }
  return agentId;
}
