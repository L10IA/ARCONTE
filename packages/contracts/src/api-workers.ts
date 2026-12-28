import type { PolicyAgentId } from './policy-broker.ts';
import type { TeamRole } from './agent-capabilities.ts';

/**
 * Equipos personalizables y obreros por API (docs/specs/equipos-personalizables.md).
 * ARCONTE no incluye llaves, conexiones activas ni modelos preconfigurados: todo lo aporta el usuario.
 */

export const API_CONNECTION_PRESETS = ['nvidia-nim', 'openrouter', 'openai-compatible', 'local'] as const;
export type ApiConnectionPreset = typeof API_CONNECTION_PRESETS[number];

/** Plantillas de alta: solo URL sugerida y documentación. Nunca llaves ni modelos. */
export const API_CONNECTION_PRESET_INFO: Readonly<Record<ApiConnectionPreset, { label: string; suggestedBaseUrl: string; docsUrl: string | null }>> = {
  'nvidia-nim': { label: 'NVIDIA NIM', suggestedBaseUrl: 'https://integrate.api.nvidia.com/v1', docsUrl: 'https://docs.api.nvidia.com/' },
  openrouter: { label: 'OpenRouter', suggestedBaseUrl: 'https://openrouter.ai/api/v1', docsUrl: 'https://openrouter.ai/docs' },
  'openai-compatible': { label: 'Compatible con OpenAI (otro)', suggestedBaseUrl: '', docsUrl: null },
  local: { label: 'Local (Ollama, LM Studio, vLLM)', suggestedBaseUrl: 'http://127.0.0.1:11434/v1', docsUrl: null },
};

export const MAX_API_CONNECTIONS = 16;
export const MAX_ENABLED_MODELS = 32;
export const API_MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,159}$/;
export const API_CONNECTION_ID_PATTERN = /^conn-[0-9a-f]{12}$/;

/** Lo que ve el renderer: nunca la llave. */
export interface ApiConnection {
  id: string;
  label: string;
  preset: ApiConnectionPreset;
  baseUrl: string;
  host: string;
  dataLeavesDevice: boolean;
  hasKey: boolean;
  keyStorage: 'encrypted' | 'session' | null;
  enabledModels: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ApiConnectionsSnapshot {
  connections: ApiConnection[];
  encryptionAvailable: boolean;
}

export interface CreateApiConnectionInput { label: string; preset: ApiConnectionPreset; baseUrl: string }
export interface UpdateApiConnectionInput { id: string; label?: string; baseUrl?: string }
export interface SetApiConnectionKeyInput { id: string; apiKey: string; sessionOnly?: boolean }
export interface ApiConnectionRef { id: string }
export interface SetEnabledModelsInput { id: string; models: string[] }

export interface ApiConnectionTestResult {
  ok: boolean;
  latencyMs: number | null;
  detail: string;
}

export interface ApiModelsResult {
  ok: boolean;
  models: string[];
  detail: string;
}

export interface ApiConnectionsApi {
  getSnapshot(): Promise<ApiConnectionsSnapshot>;
  create(input: CreateApiConnectionInput): Promise<ApiConnectionsSnapshot>;
  update(input: UpdateApiConnectionInput): Promise<ApiConnectionsSnapshot>;
  setKey(input: SetApiConnectionKeyInput): Promise<ApiConnectionsSnapshot>;
  forgetKey(input: ApiConnectionRef): Promise<ApiConnectionsSnapshot>;
  remove(input: ApiConnectionRef): Promise<ApiConnectionsSnapshot>;
  test(input: ApiConnectionRef): Promise<ApiConnectionTestResult>;
  discoverModels(input: ApiConnectionRef): Promise<ApiModelsResult>;
  setEnabledModels(input: SetEnabledModelsInput): Promise<ApiConnectionsSnapshot>;
}

// ── Miembros y plantillas ────────────────────────────────────────────────

/** Identificador de miembro en una ejecución: agente CLI o `api:<conexión>`. */
export type ApiWorkerMemberId = `api:${string}`;
export type TeamMemberId = PolicyAgentId | ApiWorkerMemberId;

export const isApiWorkerMemberId = (value: unknown): value is ApiWorkerMemberId =>
  typeof value === 'string' && value.startsWith('api:') && API_CONNECTION_ID_PATTERN.test(value.slice(4));
export const apiWorkerMemberId = (connectionId: string): ApiWorkerMemberId => `api:${connectionId}`;
export const connectionIdOf = (member: ApiWorkerMemberId): string => member.slice(4);

/** Identificadores admitidos en plantillas guardadas, incluida la de fábrica.
 * La disponibilidad efectiva de cada rol se comprueba con canTakeTeamRole. */
export const READONLY_TEAM_AGENTS = ['antigravity', 'claude-code', 'codex'] as const;
export type ReadonlyTeamAgent = typeof READONLY_TEAM_AGENTS[number];
export const isReadonlyTeamAgent = (value: unknown): value is ReadonlyTeamAgent =>
  (READONLY_TEAM_AGENTS as readonly unknown[]).includes(value);

export type MemberRef =
  | { kind: 'cli-agent'; agentId: Exclude<PolicyAgentId, 'forja'>; model: string }
  | { kind: 'api-worker'; connectionId: string; model: string };

export interface SeatBudget { maxOutputTokens: number; maxCalls: number; maxConcurrent: number }
export const DEFAULT_SEAT_BUDGET: Readonly<SeatBudget> = Object.freeze({ maxOutputTokens: 8192, maxCalls: 4, maxConcurrent: 2 });

export interface TeamSeat {
  id: string;
  label: string;
  member: MemberRef;
  /** Definido por el usuario; vacío por defecto. */
  fallback: MemberRef[];
  access: 'read-only' | 'propose-write';
  budget: SeatBudget;
}

export type TeamLevelRole = 'orchestration' | 'supervision' | 'workers';
export interface TeamLevel { id: string; name: string; role: TeamLevelRole; seats: TeamSeat[] }

export const TEAM_LIMITS = Object.freeze({
  maxLevels: 4,
  maxSupervisionLevels: 2,
  maxSeatsPerSupervisionLevel: 4,
  maxWorkerSeats: 8,
  maxFallbacks: 4,
  maxTemplates: 24,
  maxRunTokenCap: 10_000_000,
});

export interface TeamTemplate {
  schemaVersion: 1;
  id: string;
  name: string;
  builtin: boolean;
  /** 1 de orquestación, 0–2 de supervisión y 1 de frentes (2–8 puestos), en ese orden. */
  levels: TeamLevel[];
  /** Obligatorio: agente CLI con solo lectura verificada. */
  verifier: TeamSeat;
  /** Opcional y no vinculante; puede ser un obrero por API. */
  secondOpinion: TeamSeat | null;
  runTokenCap: number | null;
  revision: number;
  updatedAt: string;
}

export interface TeamTemplatesSnapshot { templates: TeamTemplate[]; defaultTemplateId: string }
export interface SaveTeamTemplateInput { template: Omit<TeamTemplate, 'builtin' | 'revision' | 'updatedAt' | 'schemaVersion'> & { revision?: number } }
export interface TeamTemplateRef { id: string }

export interface TeamTemplatesApi {
  getSnapshot(): Promise<TeamTemplatesSnapshot>;
  save(input: SaveTeamTemplateInput): Promise<TeamTemplatesSnapshot>;
  remove(input: TeamTemplateRef): Promise<TeamTemplatesSnapshot>;
  setDefault(input: TeamTemplateRef): Promise<TeamTemplatesSnapshot>;
  duplicate(input: TeamTemplateRef): Promise<TeamTemplatesSnapshot>;
}

export const BASE_TEAM_TEMPLATE_ID = 'builtin-equipo-base';

const cli = (agentId: ReadonlyTeamAgent, model: string): MemberRef => ({ kind: 'cli-agent', agentId, model });
const seat = (id: string, label: string, member: MemberRef, fallback: MemberRef[] = []): TeamSeat =>
  ({ id, label, member, fallback, access: 'read-only', budget: { ...DEFAULT_SEAT_BUDGET } });

/** Ejemplo de fábrica. Coincide con el reparto que buildProposedTeamRun prepara sin plantilla propia.
 * Antigravity puede ocupar estos puestos en una copia; de fábrica no se asigna ni entra como respaldo. */
export const BASE_TEAM_TEMPLATE: TeamTemplate = Object.freeze({
  schemaVersion: 1,
  id: BASE_TEAM_TEMPLATE_ID,
  name: 'Equipo base',
  builtin: true,
  levels: [
    { id: 'orquestacion', name: 'Orquestación', role: 'orchestration', seats: [
      seat('orquestador', 'Orquestador', cli('claude-code', 'claude-opus-5-5')),
    ] },
    { id: 'frentes', name: 'Frentes', role: 'workers', seats: [
      seat('ws-1', 'Línea 1', cli('codex', 'gpt-6.2-astra')),
      seat('ws-2', 'Línea 2', cli('codex', 'gpt-6.2-astra')),
    ] },
  ],
  verifier: seat('verificador', 'Verificación', cli('claude-code', 'claude-opus-5-5')),
  secondOpinion: null,
  runTokenCap: null,
  revision: 0,
  updatedAt: '2026-11-28T00:00:00.000Z',
}) as TeamTemplate;

export const memberIdOf = (member: MemberRef): TeamMemberId =>
  member.kind === 'cli-agent' ? member.agentId : apiWorkerMemberId(member.connectionId);

/** Principio 5: un agente CLI es el mismo con cualquier modelo; un obrero, por conexión y modelo. */
export function sameMember(a: MemberRef, b: MemberRef): boolean {
  if (a.kind === 'cli-agent' && b.kind === 'cli-agent') return a.agentId === b.agentId;
  if (a.kind === 'api-worker' && b.kind === 'api-worker') return a.connectionId === b.connectionId && a.model === b.model;
  return false;
}

export interface TeamAvailabilityProbe {
  /** Agente CLI instalado, con solo lectura y cuota no agotada. */
  cliAvailable(agentId: PolicyAgentId, role: TeamRole): boolean;
  /** Conexión con llave y modelo habilitado. */
  apiAvailable(connectionId: string, model: string): boolean;
}

export interface ResolvedSeat {
  seatId: string;
  label: string;
  levelRole: TeamLevelRole;
  member: MemberRef;
  /** true cuando entró un respaldo o hubo desplazamiento. */
  substituted: boolean;
  reason: string | null;
}

export interface ResolvedTeamPlan {
  templateId: string;
  templateRevision: number;
  orchestrator: ResolvedSeat;
  supervision: ResolvedSeat[];
  fronts: ResolvedSeat[];
  verifier: ResolvedSeat;
  secondOpinion: ResolvedSeat | null;
  /** Mensajes para el usuario cuando el principio 5 no se pudo garantizar. */
  blockers: string[];
}

function isAvailable(member: MemberRef, probe: TeamAvailabilityProbe, role: TeamRole) {
  return member.kind === 'cli-agent' ? probe.cliAvailable(member.agentId, role) : probe.apiAvailable(member.connectionId, member.model);
}

/**
 * Resuelve una plantilla contra la disponibilidad actual.
 * Regla de desplazamiento: si un relevo lleva a un miembro a la orquestación, el puesto que ocupaba
 * pasa a su respaldo. Después se comprueba el principio 5 entre frentes y verificador.
 */
export function resolveTeamPlan(template: TeamTemplate, probe: TeamAvailabilityProbe): ResolvedTeamPlan {
  const blockers: string[] = [];
  const pick = (s: TeamSeat, role: TeamLevelRole, exclude: MemberRef[] = [],
    task: TeamRole = role === 'workers' ? 'researcher' : 'reviewer'): ResolvedSeat => {
    const chain = [s.member, ...s.fallback];
    const index = chain.findIndex(m => isAvailable(m, probe, task) && !exclude.some(x => sameMember(x, m)));
    if (index < 0) {
      blockers.push(`El puesto «${s.label}» no tiene un miembro disponible.`);
      return { seatId: s.id, label: s.label, levelRole: role, member: s.member, substituted: false, reason: 'Sin miembro disponible.' };
    }
    const member = chain[index]!;
    const reason = index === 0 ? null
      : exclude.some(x => sameMember(x, s.member)) ? (task === 'verifier'
        ? 'Entra el respaldo para que quien verifica sea independiente de quienes investigan.'
        : 'Desplazado: su titular asumió la orquestación.')
        : 'Titular no disponible; entra el respaldo.';
    return { seatId: s.id, label: s.label, levelRole: role, member, substituted: index > 0, reason };
  };
  const orchestrationSeat = template.levels.find(l => l.role === 'orchestration')?.seats[0];
  if (!orchestrationSeat) throw new Error('[team:invalid-template] La plantilla no tiene orquestación.');
  const orchestrator = pick(orchestrationSeat, 'orchestration');
  const promoted = orchestrator.substituted ? [orchestrator.member] : [];
  const supervision = template.levels.filter(l => l.role === 'supervision')
    .flatMap(l => l.seats.map(s => pick(s, 'supervision', promoted)));
  const fronts = (template.levels.find(l => l.role === 'workers')?.seats ?? []).map(s => pick(s, 'workers', promoted));
  const verifier = pick(template.verifier, 'orchestration', fronts.map(f => f.member), 'verifier');
  if (fronts.some(f => sameMember(f.member, verifier.member))) {
    blockers.push('El verificador coincide con el autor de un frente.');
  }
  if (verifier.member.kind !== 'cli-agent' || !isReadonlyTeamAgent(verifier.member.agentId)) {
    blockers.push('Elige un verificador de solo lectura compatible, como Claude Code o Codex.');
  }
  const secondOpinion = template.secondOpinion ? pick(template.secondOpinion, 'supervision') : null;
  return {
    templateId: template.id,
    templateRevision: template.revision,
    orchestrator,
    supervision,
    fronts,
    verifier: { ...verifier, levelRole: 'orchestration' },
    secondOpinion,
    blockers,
  };
}

const TEMPLATE_ID = /^(?:builtin-[a-z0-9-]{1,40}|tpl-[0-9a-f]{12})$/;
const SEAT_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

function validMember(value: unknown, path: string, errors: string[]): value is MemberRef {
  if (!value || typeof value !== 'object') { errors.push(`${path}: miembro inválido.`); return false; }
  const m = value as Record<string, unknown>;
  if (typeof m.model !== 'string' || !API_MODEL_ID_PATTERN.test(m.model)) errors.push(`${path}: modelo inválido.`);
  if (m.kind === 'cli-agent') {
    if (typeof m.agentId !== 'string' || !['antigravity', 'codex', 'claude-code', 'opencode', 'kimi', 'deepseek'].includes(m.agentId)) {
      errors.push(`${path}: agente desconocido.`);
    }
  } else if (m.kind === 'api-worker') {
    if (typeof m.connectionId !== 'string' || !API_CONNECTION_ID_PATTERN.test(m.connectionId)) errors.push(`${path}: conexión inválida.`);
  } else errors.push(`${path}: tipo de miembro desconocido.`);
  const keys = Object.keys(m).sort().join(',');
  if (keys !== (m.kind === 'cli-agent' ? 'agentId,kind,model' : 'connectionId,kind,model')) errors.push(`${path}: campos no admitidos.`);
  return true;
}

function validSeat(value: unknown, path: string, errors: string[]): value is TeamSeat {
  if (!value || typeof value !== 'object') { errors.push(`${path}: puesto inválido.`); return false; }
  const s = value as Record<string, unknown>;
  if (typeof s.id !== 'string' || !SEAT_ID.test(s.id)) errors.push(`${path}: identificador de puesto inválido.`);
  if (typeof s.label !== 'string' || !s.label.trim() || s.label.length > 60) errors.push(`${path}: nombre de puesto inválido (1–60).`);
  validMember(s.member, `${path}.member`, errors);
  if (!Array.isArray(s.fallback) || s.fallback.length > TEAM_LIMITS.maxFallbacks) errors.push(`${path}: hasta ${TEAM_LIMITS.maxFallbacks} respaldos.`);
  else s.fallback.forEach((m, i) => validMember(m, `${path}.fallback[${i}]`, errors));
  if (s.access !== 'read-only' && s.access !== 'propose-write') errors.push(`${path}: acceso inválido.`);
  const b = s.budget as Record<string, unknown> | undefined;
  const int = (v: unknown, min: number, max: number) => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
  if (!b || !int(b.maxOutputTokens, 256, 131_072) || !int(b.maxCalls, 1, 64) || !int(b.maxConcurrent, 1, 4)) {
    errors.push(`${path}: presupuesto inválido (salida 256–131072, llamadas 1–64, simultáneas 1–4).`);
  }
  return true;
}

/** Valida forma y reglas de la sección 3. Devuelve la lista de errores (vacía si es válida). */
export function validateTeamTemplate(value: unknown): string[] {
  const errors: string[] = [];
  if (!value || typeof value !== 'object') return ['Plantilla inválida.'];
  const t = value as Record<string, unknown>;
  if (typeof t.id !== 'string' || !TEMPLATE_ID.test(t.id)) errors.push('Identificador de plantilla inválido.');
  if (typeof t.name !== 'string' || !t.name.trim() || t.name.length > 80) errors.push('Nombre de plantilla inválido (1–80).');
  if (t.runTokenCap !== null && !(Number.isInteger(t.runTokenCap) && (t.runTokenCap as number) >= 1000 && (t.runTokenCap as number) <= TEAM_LIMITS.maxRunTokenCap)) {
    errors.push('Tope de tokens por ejecución inválido.');
  }
  const levels = Array.isArray(t.levels) ? t.levels as Record<string, unknown>[] : [];
  if (!levels.length || levels.length > TEAM_LIMITS.maxLevels) errors.push(`La plantilla admite de 2 a ${TEAM_LIMITS.maxLevels} niveles.`);
  const roles = levels.map(l => l?.role);
  const supervisionCount = roles.filter(r => r === 'supervision').length;
  if (roles[0] !== 'orchestration' || roles.filter(r => r === 'orchestration').length !== 1) errors.push('El primer nivel es la orquestación, y solo hay uno.');
  if (roles[roles.length - 1] !== 'workers' || roles.filter(r => r === 'workers').length !== 1) errors.push('El último nivel son los frentes, y solo hay uno.');
  if (supervisionCount > TEAM_LIMITS.maxSupervisionLevels) errors.push(`Hasta ${TEAM_LIMITS.maxSupervisionLevels} niveles de supervisión.`);
  if (roles.slice(1, -1).some(r => r !== 'supervision')) errors.push('Los niveles intermedios solo pueden ser de supervisión.');
  const seatIds = new Set<string>();
  levels.forEach((level, li) => {
    if (typeof level?.id !== 'string' || !SEAT_ID.test(level.id)) errors.push(`Nivel ${li + 1}: identificador inválido.`);
    if (typeof level?.name !== 'string' || !level.name.trim() || level.name.length > 60) errors.push(`Nivel ${li + 1}: nombre inválido (1–60).`);
    const seats = Array.isArray(level?.seats) ? level.seats as unknown[] : [];
    const max = level?.role === 'orchestration' ? 1 : level?.role === 'supervision' ? TEAM_LIMITS.maxSeatsPerSupervisionLevel : TEAM_LIMITS.maxWorkerSeats;
    const min = level?.role === "workers" ? 2 : 1;
    if (seats.length < min || seats.length > max) errors.push(`Nivel «${String(level?.name ?? li + 1)}»: de ${min} a ${max} puestos.`);
    seats.forEach((s, si) => {
      validSeat(s, `Nivel ${li + 1}, puesto ${si + 1}`, errors);
      const seatId = (s as TeamSeat)?.id;
      if (typeof seatId === 'string') { if (seatIds.has(seatId)) errors.push(`Puesto repetido: ${seatId}.`); seatIds.add(seatId); }
      // Frentes y supervisores leen las fuentes del proyecto: un agente CLI necesita solo lectura verificada.
      if (level?.role === 'workers' || level?.role === 'supervision') {
        for (const m of [(s as TeamSeat)?.member, ...((s as TeamSeat)?.fallback ?? [])]) {
          if (m?.kind === 'cli-agent' && !isReadonlyTeamAgent(m.agentId)) {
            errors.push(`Puesto ${seatId}: para el ${level.role === 'workers' ? 'frente' : 'supervisor'} CLI elige un cliente de solo lectura compatible, como Claude Code o Codex.`);
          }
        }
      }
    });
  });
  if (validSeat(t.verifier, 'Verificación', errors)) {
    const v = t.verifier as TeamSeat;
    for (const m of [v.member, ...(v.fallback ?? [])]) {
      if (m?.kind !== 'cli-agent' || !isReadonlyTeamAgent(m.agentId)) errors.push('El verificador y sus respaldos requieren un cliente compatible, como Claude Code o Codex.');
    }
    const fronts = (levels.find(l => l?.role === 'workers')?.seats ?? []) as TeamSeat[];
    if (fronts.some(f => f?.member && v.member && sameMember(f.member, v.member))) errors.push('El verificador no puede ser titular de un frente.');
  }
  if (t.secondOpinion !== null && validSeat(t.secondOpinion, 'Segunda opinión', errors)) {
    const so = t.secondOpinion as TeamSeat;
    for (const m of [so.member, ...(so.fallback ?? [])]) {
      if (m?.kind === 'cli-agent' && !isReadonlyTeamAgent(m.agentId)) errors.push('Para la segunda opinión CLI, elige un cliente de solo lectura compatible, como Claude Code o Codex.');
    }
  }
  return [...new Set(errors)];
}

/** Elimina bloques `<think>...</think>` y cualquier bloque `<think>` abierto sin cierre por truncamiento. */
export function stripReasoningBlocks(text: string): string {
  // Una sola pasada. La versión con `<think\b[^>]*>[\s\S]*?</think>` recorría el texto
  // entero por cada apertura sin cierre: una respuesta con miles de `<think>` sueltos
  // dejaba la aplicación sin responder.
  const open = /<think\b/gi;
  const close = /<\/think>/gi;
  let kept = '';
  let cursor = 0;
  let unclosedAt = -1;
  for (;;) {
    const match = open.exec(text);
    if (!match) break;
    const tagEnd = text.indexOf('>', open.lastIndex);
    if (tagEnd < 0) break; // «<think» sin «>» no es una etiqueta; tampoco lo será nada posterior.
    close.lastIndex = tagEnd + 1;
    if (!close.exec(text)) {
      unclosedAt = match.index;
      break;
    }
    kept += text.slice(cursor, match.index);
    cursor = close.lastIndex;
    open.lastIndex = cursor;
  }
  if (unclosedAt < 0) return (kept + text.slice(cursor)).trimStart();
  // Bloque abierto sin cierre (respuesta truncada): se descarta desde la apertura.
  return (kept + text.slice(cursor, unclosedAt)).trim();
}
