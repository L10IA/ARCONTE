import type { DelegationOperation, PolicyAgentId } from './policy-broker.ts';

/**
 * Límite de cada adaptador de escritorio. Una capacidad no otorga permisos sobre un
 * proyecto. El broker y el adaptador todavía deben comprobar el alcance y la vigencia.
 * Los roles no conceden por sí mismos acceso a archivos, red ni procesos.
 */
export const teamRoles = Object.freeze(['researcher', 'reviewer', 'verifier'] as const);
export type TeamRole = typeof teamRoles[number];
export type AgentCapability =
  | 'project-text' | 'image-bridge' | 'independent-text'
  | 'supervised-session' | 'supervised-resume' | 'supervised-read'
  | 'approved-context' | 'workflow-stage' | TeamRole;

const textTeam = ['approved-context', 'workflow-stage', ...teamRoles] as const;
const capabilities: Record<PolicyAgentId, readonly AgentCapability[]> = {
  codex: ['project-text', ...textTeam],
  'claude-code': ['project-text', 'image-bridge', ...textTeam],
  antigravity: ['supervised-session', 'supervised-resume', 'supervised-read', ...textTeam],
  opencode: ['independent-text', 'workflow-stage'],
  kimi: ['independent-text', 'workflow-stage'],
  deepseek: ['independent-text', 'workflow-stage'],
  forja: [], // El ejecutor de paquetes tiene sus propios permisos y atestaciones.
};
const required: Record<DelegationOperation, readonly AgentCapability[]> = {
  'project-prompt': ['project-text'],
  'project-image-prompt': ['project-text', 'image-bridge'],
  'cli-prompt': ['independent-text'],
  'acp-session': ['supervised-session'],
  'acp-resume': ['supervised-session', 'supervised-resume'],
  'acp-prompt': ['supervised-session'],
  'acp-read': ['supervised-session', 'supervised-read'],
  'egm-stage': ['workflow-stage'],
  'team-step': ['approved-context'],
};
const none: readonly AgentCapability[] = Object.freeze([]);
for (const list of Object.values(capabilities)) Object.freeze(list);

export function agentCapabilities(agentId: PolicyAgentId): readonly AgentCapability[] {
  return typeof agentId === 'string' && Object.hasOwn(capabilities, agentId) ? capabilities[agentId] : none;
}

export function canDelegate(agentId: PolicyAgentId, operation: DelegationOperation): boolean {
  return typeof operation === 'string' && Object.hasOwn(required, operation) &&
    required[operation].every(capability => agentCapabilities(agentId).includes(capability));
}

export function canTakeTeamRole(agentId: PolicyAgentId, role: TeamRole): boolean {
  return teamRoles.includes(role) &&
    canDelegate(agentId, 'team-step') && agentCapabilities(agentId).includes(role);
}

export function teamRoleForScope(role: string): TeamRole | null {
  if (role === 'verifier') return 'verifier';
  if (role === 'second-opinion' || /^review:.+/.test(role)) return 'reviewer';
  return /^ws-[1-9]\d*$/.test(role) ? 'researcher' : null;
}

export const supervisedAccessNote =
  'Antigravity usa la carpeta del proyecto y puede leer archivos con los permisos de su proceso. ' +
  'Supervisa el chat. En Equipos y Revisión EGM ejecuta turnos aislados limitados al texto que apruebas.';
