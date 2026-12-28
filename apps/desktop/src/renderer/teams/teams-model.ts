import { DELEGATION_AGENT_IDS } from '../../../../../packages/contracts/src/agent.ts';
import {
  DEFAULT_SEAT_BUDGET,
  READONLY_TEAM_AGENTS,
  type ApiConnection,
  type MemberRef,
  type TeamLevel,
  type TeamSeat,
  type TeamTemplate,
} from '../../../../../packages/contracts/src/api-workers.ts';
import { cliAgentModels } from '../../../../../packages/contracts/src/cli-agent-project.ts';
import { EGM_DEFAULT_MODELS, isAllowedEgmModelForAgent } from '../../../../../packages/core/src/egm-factory-pack.ts';

/** Agentes CLI que pueden ocupar un puesto (FORJA no participa en equipos). */
export type TeamCliAgent = Extract<MemberRef, { kind: 'cli-agent' }>['agentId'];
export const TEAM_CLI_AGENTS: readonly TeamCliAgent[] = DELEGATION_AGENT_IDS;
export const READONLY_CLI_AGENTS: readonly TeamCliAgent[] = READONLY_TEAM_AGENTS;

export const TEAM_AGENT_LABELS: Readonly<Record<TeamCliAgent, string>> = {
  antigravity: 'Antigravity',
  'claude-code': 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  kimi: 'Kimi',
  deepseek: 'DeepSeek',
};

/** Modelo por defecto al elegir un agente: el mismo que usa el pack EGM. */
export function defaultModelFor(agentId: TeamCliAgent, codexModels: readonly string[] = []): string {
  if (agentId === 'codex' && codexModels.length && !codexModels.includes(EGM_DEFAULT_MODELS.codex)) return codexModels[0]!;
  return EGM_DEFAULT_MODELS[agentId];
}

/**
 * Catálogo de modelos de un agente CLI. Codex no tiene catálogo fijo: se usa el que reporta su CLI
 * (`codex.listModels`) y, sin él, su modelo predeterminado.
 */
export function modelsForAgent(agentId: TeamCliAgent, codexModels: readonly string[] = []): string[] {
  switch (agentId) {
    case 'claude-code': return cliAgentModels.claude.map(m => m.id);
    case 'antigravity': return cliAgentModels.gemini.filter(m => !m.id.includes('orchestrator')).map(m => m.id);
    case 'opencode': return cliAgentModels.opencode.map(m => m.id);
    case 'kimi': return cliAgentModels.kimi.map(m => m.id);
    case 'deepseek': return cliAgentModels.deepseek.map(m => m.id);
    case 'codex': {
      const list = codexModels.filter(m => isAllowedEgmModelForAgent('codex', m));
      return list.length ? [...new Set(list)] : [EGM_DEFAULT_MODELS.codex];
    }
  }
}

export function isModelInCatalog(member: MemberRef, connections: readonly ApiConnection[], codexModels: readonly string[] = []): boolean {
  if (member.kind === 'cli-agent') return modelsForAgent(member.agentId, codexModels).includes(member.model);
  return connections.find(c => c.id === member.connectionId)?.enabledModels.includes(member.model) ?? false;
}

export function describeMember(member: MemberRef, connections: readonly ApiConnection[]): string {
  if (member.kind === 'cli-agent') return `${TEAM_AGENT_LABELS[member.agentId] ?? member.agentId} (${member.model || 'sin modelo'})`;
  const connection = connections.find(c => c.id === member.connectionId);
  const name = connection ? connection.label : 'Conexión no disponible';
  return `${name} (${member.model || 'sin modelo'})`;
}

const seatsOf = (template: TeamTemplate, role: TeamLevel['role']) =>
  template.levels.filter(l => l.role === role).flatMap(l => l.seats);

/** El resumen de texto y el visual usan los mismos puestos, en el mismo orden. */
export function organigramParts(template: TeamTemplate): (string | MemberRef)[] {
  const parts: (string | MemberRef)[] = [];
  function list(seats: TeamSeat[]) {
    if (!seats.length) parts.push('nadie');
    seats.forEach((seat, i) => {
      if (i) parts.push(', ');
      parts.push(seat.member);
    });
  }
  parts.push('Orquesta: ');
  list(seatsOf(template, 'orchestration'));
  parts.push(' · Supervisa: ');
  const supervision = template.levels.filter(l => l.role === 'supervision');
  if (!supervision.length) parts.push('nadie');
  supervision.forEach((level, i) => {
    if (i) parts.push('; ');
    parts.push(level.name + ': ');
    list(level.seats);
  });
  parts.push(' · Frentes: ');
  list(seatsOf(template, 'workers'));
  parts.push(' · Verifica: ', template.verifier.member);
  if (template.secondOpinion) parts.push(' · Segunda opinión: ', template.secondOpinion.member);
  return parts;
}

export function describeOrganigram(template: TeamTemplate, connections: readonly ApiConnection[]): string {
  return organigramParts(template).map(part => typeof part === 'string' ? part : describeMember(part, connections)).join('');
}

export const STALE_REVISION_MESSAGE = 'La plantilla cambió en otra ventana. Vuelve a cargarla antes de guardar.';

/**
 * Mensaje legible de un error de IPC: quita «Error invoking remote method…» y el código `[zona:causa]`.
 * Si se pasa un secreto (la llave recién enviada), se elimina de cualquier mensaje.
 */
export function friendlyError(error: unknown, secret?: string): string {
  let text = error instanceof Error ? error.message : typeof error === 'string' ? error : 'Ocurrió un error inesperado.';
  if (/stale-revision/.test(text)) return STALE_REVISION_MESSAGE;
  text = text.replace(/^Error invoking remote method '[^']*':\s*/, '').replace(/^(?:Error:\s*)+/, '');
  text = text.replace(/\[[a-z0-9-]+:[a-z0-9-]+\]\s*/gi, '').trim();
  if (secret && secret.length >= 4) text = text.split(secret).join('[llave omitida]');
  return text || 'Ocurrió un error inesperado.';
}

// ── Errores de validación agrupados junto al campo afectado ──────────────────────────────

export interface GroupedTemplateErrors {
  name: string[];
  cap: string[];
  structure: string[];
  /** Errores propios de cada nivel (nombre, identificador, número de puestos). */
  levels: string[][];
  /** Errores de cada puesto de nivel, por índice `nivel:puesto`. */
  seats: Record<string, string[]>;
  verifier: string[];
  secondOpinion: string[];
  other: string[];
  total: number;
}

export const seatKey = (levelIndex: number, seatIndex: number) => `${levelIndex}:${seatIndex}`;

export function groupTemplateErrors(template: TeamTemplate, errors: readonly string[]): GroupedTemplateErrors {
  const out: GroupedTemplateErrors = {
    name: [], cap: [], structure: [], levels: template.levels.map(() => []), seats: {}, verifier: [], secondOpinion: [], other: [], total: errors.length,
  };
  const pushSeat = (key: string, error: string) => { (out.seats[key] ??= []).push(error); };
  const seatById = (seatId: string): string | null => {
    for (const [li, level] of template.levels.entries()) {
      const si = level.seats.findIndex(s => s.id === seatId);
      if (si >= 0) return seatKey(li, si);
    }
    return null;
  };
  for (const error of errors) {
    let match: RegExpMatchArray | null;
    if (/^Nombre de plantilla/.test(error)) out.name.push(error);
    else if (/^Tope de tokens/.test(error)) out.cap.push(error);
    else if (/^(?:Verificación|El verificador)/.test(error)) out.verifier.push(error);
    else if (/^Segunda opinión/.test(error)) out.secondOpinion.push(error);
    else if ((match = error.match(/^Nivel (\d+), puesto (\d+)/))) {
      const li = Number(match[1]) - 1;
      const si = Number(match[2]) - 1;
      if (template.levels[li]?.seats[si]) pushSeat(seatKey(li, si), error); else out.other.push(error);
    } else if ((match = error.match(/^Nivel (\d+):/))) (out.levels[Number(match[1]) - 1] ?? out.other).push(error);
    else if ((match = error.match(/^Nivel «(.*)»:/))) {
      const name = match[1];
      const index = template.levels.findIndex(l => l.name === name);
      (out.levels[index] ?? out.structure).push(error);
    } else if ((match = error.match(/^Puesto(?: repetido:)? ([a-z0-9-]+)[:.]/))) {
      const key = seatById(match[1]!);
      if (key) pushSeat(key, error); else out.other.push(error);
    } else if (/nivel/i.test(error)) out.structure.push(error);
    else out.other.push(error);
  }
  return out;
}

// ── Fábricas de puestos y niveles ─────────────────────────────────────────────────────────

export function usedSeatIds(template: TeamTemplate): Set<string> {
  const ids = new Set<string>(template.levels.flatMap(l => l.seats.map(s => s.id)));
  ids.add(template.verifier.id);
  if (template.secondOpinion) ids.add(template.secondOpinion.id);
  return ids;
}

export function nextId(prefix: string, used: ReadonlySet<string>): string {
  for (let n = 1; ; n += 1) {
    const id = `${prefix}-${n}`;
    if (!used.has(id)) return id;
  }
}

export function cliMember(agentId: TeamCliAgent, codexModels: readonly string[] = []): MemberRef {
  return { kind: 'cli-agent', agentId, model: defaultModelFor(agentId, codexModels) };
}

export function apiMember(connections: readonly ApiConnection[]): MemberRef {
  const first = connections[0];
  return { kind: 'api-worker', connectionId: first?.id ?? '', model: first?.enabledModels[0] ?? '' };
}

export function newSeat(id: string, label: string, member: MemberRef): TeamSeat {
  return { id, label, member, fallback: [], access: 'read-only', budget: { ...DEFAULT_SEAT_BUDGET } };
}

export function cloneTemplate(template: TeamTemplate): TeamTemplate {
  return structuredClone(template);
}
