import type { CapabilityInspection } from './capability.ts';
import type { AgentEvent } from './event.ts';
import type { ApprovalResponse, PermissionGrantRef } from './permission.ts';
export type { ApprovalResponse } from './permission.ts';

export const DELEGATION_AGENT_IDS = ['antigravity', 'codex', 'claude-code', 'opencode', 'kimi', 'deepseek'] as const;
export const AGENT_IDS = [...DELEGATION_AGENT_IDS, 'forja'] as const;
export const POLICY_CAPABILITIES = ['file-read', 'file-write', 'child-process', 'network'] as const;

/** Put the preferred agents first, keeping catalog order for the remaining choices. */
export function orderAgentIds<T extends typeof AGENT_IDS[number]>(agents: readonly T[], first: readonly NoInfer<T>[]): T[] {
  return [...first, ...agents.filter(agent => !first.includes(agent))];
}

export type ProviderId = 'codex' | 'claude' | 'gemini' | 'grok';

export interface RuntimeProfile {
  schemaVersion: 1;
  id: string;
  provider: ProviderId;
  hostId: string;
  environment: 'windows' | 'wsl' | 'remote';
  executablePath: string;
  version: string;
  accountRef?: string;
  preferredModel?: string;
}

export interface RuntimeInspection {
  schemaVersion: 1;
  profile: RuntimeProfile;
  capabilities: readonly CapabilityInspection[];
}

export interface ImportedSession {
  schemaVersion: 1;
  profileId: string;
  nativeSessionId: string;
  sourceVersion: string;
  messages: readonly { nativeEventId: string; role: string; text: string }[];
}

export interface SessionPage {
  schemaVersion: 1;
  nativeSessionIds: readonly string[];
  nextCursor?: string;
}

interface RunRequestFields {
  schemaVersion: 1;
  taskId: string;
  workspaceId: string;
  profileId: string;
  contextBundleId: string;
  model?: string;
  criteria: readonly string[];
  limits: { timeoutMs: number; maxTurns?: number; maxRepairCycles?: number };
}

export type StartRunRequest = RunRequestFields & (
  | { permissions: readonly PermissionGrantRef[]; permissionRefs?: never }
  | { permissionRefs: readonly PermissionGrantRef[]; permissions?: never }
);

/** Context travels by opaque ID; callers cannot embed a provider credential or a raw context object. */
export function validateStartRunRequest(request: StartRunRequest): readonly PermissionGrantRef[] {
  if (!request || typeof request !== 'object' || Array.isArray(request)) throw new Error('invalid agent run request');
  const keys = ['schemaVersion', 'taskId', 'workspaceId', 'profileId', 'contextBundleId',
    'model', 'criteria', 'limits', 'permissions', 'permissionRefs', 'nativeSessionId'];
  const grants = request.permissionRefs ?? request.permissions;
  const ref = (value: unknown, max = 512) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
  if (request.schemaVersion !== 1 || Object.keys(request).some(key => !keys.includes(key)) ||
      ![request.taskId, request.workspaceId, request.profileId, request.contextBundleId].every(id => ref(id)) ||
      (request.model !== undefined && !ref(request.model)) ||
      ('nativeSessionId' in request && !ref(request.nativeSessionId)) ||
      !Array.isArray(request.criteria) || !request.criteria.every(c => ref(c, 2048)) ||
      (request.permissionRefs !== undefined && request.permissions !== undefined) ||
      !Array.isArray(grants) || !grants.every(grant => grant?.schemaVersion === 1 &&
        ref(grant.id) && ref(grant.projectId) && Object.keys(grant).every(k => ['id', 'schemaVersion', 'projectId'].includes(k))) ||
      !request.limits || typeof request.limits !== 'object' || Array.isArray(request.limits) ||
      Object.keys(request.limits).some(key => !['timeoutMs', 'maxTurns', 'maxRepairCycles'].includes(key)) ||
      !Number.isSafeInteger(request.limits.timeoutMs) || request.limits.timeoutMs < 1 ||
      (request.limits.maxTurns !== undefined && (!Number.isSafeInteger(request.limits.maxTurns) || request.limits.maxTurns < 1)) ||
      (request.limits.maxRepairCycles !== undefined && (!Number.isSafeInteger(request.limits.maxRepairCycles) || request.limits.maxRepairCycles < 0))) {
    throw new Error('invalid agent run request');
  }
  return grants;
}

export type ResumeRunRequest = StartRunRequest & {
  nativeSessionId: string;
};

export interface RunHandle {
  schemaVersion: 1;
  runId: string;
  nativeSessionId: string;
}

export interface AgentAdapter {
  inspect(profileId: string): Promise<RuntimeInspection>;
  listSessions(profileId: string, cursor?: string): Promise<SessionPage>;
  readSession(profileId: string, nativeSessionId: string): Promise<ImportedSession>;
  start(request: StartRunRequest): Promise<RunHandle>;
  resume(request: ResumeRunRequest): Promise<RunHandle>;
  interrupt(runId: string): Promise<void>;
  respondApproval(request: ApprovalResponse): Promise<void>;
  events(runId: string): AsyncIterable<AgentEvent>;
}
