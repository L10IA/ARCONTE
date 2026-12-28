import type { PolicyAgentId } from './policy-broker.ts';

export type HandoffStatus =
  | 'draft'
  | 'blocked-uncertain-write'
  | 'dispatched'
  | 'cancelled';

export interface HandoffLinkedSession {
  agentId: PolicyAgentId;
  sessionId: string;
  role: 'origin' | 'continuation';
  linkedAt: string;
}

export interface HandoffRecord {
  id: string;
  projectId: string;
  taskId: string;
  fromAgentId: PolicyAgentId;
  toAgentId: PolicyAgentId;
  reason: string;
  objective: string;
  acceptanceCriteria: string[];
  gitCommit: string | null;
  localChanges: string[];
  testsSummary: string;
  pendingOperations: string[];
  nextStep: string;
  uncertainWritePending: boolean;
  uncertainWriteDetail: string | null;
  reconciledAt: string | null;
  reconciledBy: string | null;
  reconciliationNote: string | null;
  status: HandoffStatus;
  linkedSessions: HandoffLinkedSession[];
  createdAt: string;
  updatedAt: string;
  dispatchedAt: string | null;
}

export interface PrepareHandoffInput {
  projectId: string;
  taskId: string;
  fromAgentId: PolicyAgentId;
  toAgentId: PolicyAgentId;
  fromSessionId?: string | null;
  reason: string;
  objective: string;
  acceptanceCriteria?: string[];
  testsSummary?: string;
  pendingOperations?: string[];
  nextStep: string;
  uncertainWritePending?: boolean;
  uncertainWriteDetail?: string | null;
  authority?: string;
}

export interface ReconcileHandoffWriteInput {
  handoffId: string;
  resolvedBy?: string;
  resolutionNote: string;
  authority?: string;
}

export interface ConfirmHandoffInput {
  handoffId: string;
  toSessionId?: string | null;
  confirmedBy?: string;
  authority?: string;
}

export type DecisionInboxKind =
  | 'workflow-gate'
  | 'egm-approval'
  | 'parallel-comparison'
  | 'handoff-confirm'
  | 'team-report';

export type DecisionInboxAction = 'approve' | 'reject' | 'choose-A' | 'choose-B';

export interface DecisionEvidenceRef {
  label: string;
  path: string;
  sha256: string | null;
}

export interface DecisionInboxItem {
  id: string;
  kind: DecisionInboxKind;
  projectId: string;
  projectName: string;
  title: string;
  summary: string;
  reviewedVersionTag: string;
  createdAt: string;
  evidenceRefs: DecisionEvidenceRef[];
  dependentSteps: string[];
  allowedActions: DecisionInboxAction[];
  stepId?: string;
}

export interface DecisionReceipt {
  id: string;
  itemId: string;
  kind: DecisionInboxKind;
  projectId: string;
  action: DecisionInboxAction;
  decidedBy: string;
  note: string | null;
  reviewedVersionTag: string;
  decidedAt: string;
}

export interface ResolveDecisionInput {
  itemId: string;
  kind: DecisionInboxKind;
  action: DecisionInboxAction;
  expectedVersionTag: string;
  decidedBy?: string;
  note?: string;
  authority?: string;
}

export interface McpBridgePingCheck {
  serverId: 'codex-local' | 'claude-code-local' | 'antigravity-local';
  scriptPath: string;
  exists: boolean;
  pingOk: boolean;
  version: string | null;
  tools: string[];
  error: string | null;
}

export interface McpBridgeInspection {
  bridgesDir: string;
  policyModulePresent: boolean;
  requiredModulesPresent: boolean;
  missingFiles: string[];
  servers: McpBridgePingCheck[];
  snippets: {
    pingOnlyJson: string;
    readOnlyProjectJson: string;
    readWriteMailboxJson: string;
  };
}

export interface CollaborationSnapshot {
  statePath: string;
  updatedAt: string;
  handoffs: HandoffRecord[];
  pendingDecisions: DecisionInboxItem[];
  decisionHistory: DecisionReceipt[];
}

export interface CollaborationApi {
  getSnapshot(): Promise<CollaborationSnapshot>;
  prepareHandoff(input: PrepareHandoffInput): Promise<{ snapshot: CollaborationSnapshot; handoff: HandoffRecord }>;
  reconcileHandoffWrite(input: ReconcileHandoffWriteInput): Promise<{ snapshot: CollaborationSnapshot; handoff: HandoffRecord }>;
  confirmHandoff(input: ConfirmHandoffInput): Promise<{ snapshot: CollaborationSnapshot; handoff: HandoffRecord }>;
  resolveDecision(input: ResolveDecisionInput): Promise<{ snapshot: CollaborationSnapshot; receipt: DecisionReceipt }>;
  inspectMcpBridges(projectRoot?: string): Promise<McpBridgeInspection>;
}
