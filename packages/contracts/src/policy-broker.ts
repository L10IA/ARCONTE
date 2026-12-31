import type { AGENT_IDS, POLICY_CAPABILITIES } from './agent.ts';

export type PolicyAgentId = typeof AGENT_IDS[number];
export type PolicyCapability = typeof POLICY_CAPABILITIES[number];

export interface PolicyGrant {
  id: string;
  projectId: string;
  agentId: PolicyAgentId;
  capability: PolicyCapability;
  pathScope: string | null;
  status: 'active' | 'revoked';
  grantedAt: string;
  grantedBy: string;
  reason: string;
  revokedAt: string | null;
  revokedReason: string | null;
  delegation?: { accountKey: string; projectRoot: string; rootIdentity?: string; operation?: DelegationOperation; bundle?: DelegationBundle; model?: string; effort?: import('./model-effort.ts').ModelEffort; sessionId?: string; destination?: string };
}

export type DelegationOperation = 'project-prompt' | 'project-image-prompt' | 'cli-prompt' | 'acp-session' | 'acp-resume' | 'acp-prompt' | 'acp-read' | 'egm-stage' | 'team-step';

export interface DelegationBundle { sha256: string; bytes: number; label: string }

export interface ProjectDelegationScope {
  effort?: import('./model-effort.ts').ModelEffort;
  projectId: string;
  agentId: Exclude<PolicyAgentId, 'forja'>;
  operation?: DelegationOperation;
  bundle?: DelegationBundle;
  model?: string;
  sessionId?: string;
  destination?: string;
  projectRoot: string;
  rootIdentity?: string;
  targetPath: string | null;
  accountKey: string | null;
}

export type DelegationDecision = 'deny' | 'allow-once' | 'allow-session' | 'allow-always';

export interface PolicyEvaluateInput {
  projectId: string;
  agentId: PolicyAgentId;
  capability: PolicyCapability;
  targetPath?: string;
  authority?: string;
}

export interface PolicyEvaluateResult {
  allowed: boolean;
  grantId: string | null;
  reason: string;
}

export type WorkflowStage = 'plan' | 'implementation' | 'review' | 'approved' | 'invalidated';

export type WorkflowWaitReason = 'none' | 'permission' | 'user-input' | 'quota' | 'connection';

export interface WorkflowTrackedFile {
  path: string;
  sha256AtImplementation: string;
}

export type WorkflowVerdict =
  | 'pending'
  | 'approved'
  | 'changes-requested'
  | 'invalidated-by-external-change';

export interface WorkflowChain {
  id: string;
  projectId: string;
  title: string;
  plannerAgent: PolicyAgentId;
  implementerAgent: PolicyAgentId;
  reviewerAgent: PolicyAgentId;
  stage: WorkflowStage;
  waitReason: WorkflowWaitReason;
  trackedFiles: WorkflowTrackedFile[];
  reviewVerdict: WorkflowVerdict;
  notes: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ProviderQuotaStatus {
  provider: PolicyAgentId;
  state: 'active' | 'exhausted' | 'unreported';
  provenance: string;
  observedAt: string;
  sessionId: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  resetNote: string | null;
}

export interface PolicyAuditEntry {
  id: string;
  at: string;
  action: string;
  detail: string;
  delegation?: { scope: ProjectDelegationScope; decision: DelegationDecision };
}

export interface PolicyAccessRequestRecord {
  id: string;
  at: string;
  projectId: string;
  agentId: PolicyAgentId;
  capability: PolicyCapability;
  targetPath: string | null;
  allowed: boolean;
  grantId: string | null;
  reason: string;
}

export interface PolicySimulationDiff {
  requestId: string;
  at: string;
  agentId: PolicyAgentId;
  capability: PolicyCapability;
  targetPath: string | null;
  previousAllowed: boolean;
  simulatedAllowed: boolean;
  previousReason: string;
  simulatedReason: string;
  change: 'newly-allowed' | 'newly-denied';
}

export interface SimulatePolicyChangeInput {
  projectId: string;
  operation: 'grant' | 'revoke';
  grantId?: string;
  agentId?: PolicyAgentId;
  capability?: PolicyCapability;
  pathScope?: string | null;
}

export interface PolicySimulationResult {
  projectId: string;
  operation: 'grant' | 'revoke';
  dryRun: true;
  ruleApplied: false;
  evaluatedCount: number;
  changedCount: number;
  unchangedCount: number;
  newlyAllowed: PolicySimulationDiff[];
  newlyDenied: PolicySimulationDiff[];
  summary: string;
}

/** Only active, revocable consents. The renderer cannot grant a chat exemption. */
export interface ChatTextGrant {
  id: string;
  projectId: string | null;
  agent: 'codex' | 'claude-code';
  /** Solo en los permisos de ARCONTE 1.0.1 y anteriores, que valían para un modelo y un modo. */
  model?: string;
  effort?: string;
  mode?: 'direct' | 'individual' | 'mentions' | 'auto';
  accountHint: string;
  grantedAt: string;
}

export interface PolicyBrokerSnapshot {
  chatGrants?: ChatTextGrant[];
  statePath: string;
  updatedAt: string;
  grants: PolicyGrant[];
  workflows: WorkflowChain[];
  quotas: ProviderQuotaStatus[];
  auditLog: PolicyAuditEntry[];
  requestHistory: PolicyAccessRequestRecord[];
}

export interface GrantPermissionInput {
  projectId: string;
  agentId: PolicyAgentId;
  capability: PolicyCapability;
  pathScope?: string;
  reason?: string;
  grantedBy?: string;
}

export interface RevokePermissionInput {
  grantId: string;
  reason?: string;
}

export interface CreateWorkflowInput {
  projectId: string;
  title: string;
  plannerAgent: PolicyAgentId;
  implementerAgent: PolicyAgentId;
  reviewerAgent: PolicyAgentId;
}

export interface RecordImplementationInput {
  workflowId: string;
  trackedFilePaths: string[];
  note?: string;
}

export interface VerifyReviewWorkflowInput {
  workflowId: string;
  verdict: 'approved' | 'changes-requested';
  note?: string;
}

export interface VerifyReviewWorkflowResult {
  snapshot: PolicyBrokerSnapshot;
  invalidatedByExternalChange: boolean;
  changedFiles: string[];
}

export interface SetWorkflowWaitInput {
  workflowId: string;
  waitReason: WorkflowWaitReason;
  note?: string;
}

export interface RecordQuotaInput {
  provider: PolicyAgentId;
  state: 'active' | 'exhausted' | 'unreported';
  provenance: string;
  sessionId?: string;
  inputTokens?: number;
  outputTokens?: number;
  resetNote?: string;
}

export interface PolicyBrokerApi {
  getSnapshot(): Promise<PolicyBrokerSnapshot>;
  grantPermission(input: GrantPermissionInput): Promise<PolicyBrokerSnapshot>;
  revokePermission(input: RevokePermissionInput): Promise<PolicyBrokerSnapshot>;
  evaluateAccess(input: PolicyEvaluateInput): Promise<PolicyEvaluateResult>;
  simulatePolicyChange(input: SimulatePolicyChangeInput): Promise<PolicySimulationResult>;
  createWorkflow(input: CreateWorkflowInput): Promise<PolicyBrokerSnapshot>;
  recordImplementation(input: RecordImplementationInput): Promise<PolicyBrokerSnapshot>;
  verifyAndReviewWorkflow(input: VerifyReviewWorkflowInput): Promise<VerifyReviewWorkflowResult>;
  setWorkflowWaitState(input: SetWorkflowWaitInput): Promise<PolicyBrokerSnapshot>;
  recordQuotaObservation(input: RecordQuotaInput): Promise<PolicyBrokerSnapshot>;
}
