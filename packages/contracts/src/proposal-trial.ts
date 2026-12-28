import type {
  QaAcceptanceGateResult,
  QaCheckExecutor,
  QaCriterionInput,
  QaExecutionCaseInput,
  QaPlan,
  QaRunRecord,
} from './qa.ts';

export const proposalEditActions = ['create', 'modify', 'delete'] as const;
export type ProposalEditAction = typeof proposalEditActions[number];

export const proposalTrialStatuses = [
  'trial-passed',
  'trial-failed',
  'applied',
  'apply-blocked',
] as const;
export type ProposalTrialStatus = typeof proposalTrialStatuses[number];

export interface ProposalFileEdit {
  action: ProposalEditAction;
  relativePath: string;
  content?: string;
}

export interface ProposalTrialRequest {
  trialId?: string;
  projectId: string;
  projectRoot?: string;
  taskId?: string | null;
  objective?: string;
  edits: ProposalFileEdit[];
  qaCriteria: QaCriterionInput[];
  qaCases?: QaExecutionCaseInput[];
  targetRevision?: string | null;
  targetVersion?: string | null;
  timeoutMs?: number;
  checkExecutor?: QaCheckExecutor;
}

export interface ProposalTrialRecord {
  schemaVersion: 1;
  trialId: string;
  projectId: string;
  projectRoot: string;
  taskId: string | null;
  objective: string;
  edits: ProposalFileEdit[];
  proposalSha256: string;
  baseFileHashes: Record<string, string | null>;
  qaPlanId: string;
  qaRunId: string | null;
  qaAccepted: boolean;
  qaBlockedReasons: string[];
  qaRunOutcome: QaRunRecord['overallOutcome'] | null;
  status: ProposalTrialStatus;
  trialCleanedUp: boolean;
  appliedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProposalTrialRunResult {
  record: ProposalTrialRecord;
  qaPlan: QaPlan;
  qaRun: QaRunRecord;
  qaGate: QaAcceptanceGateResult;
}

export interface ApplyProposalTrialInput {
  trialId: string;
  approvedProposalSha256: string;
  /** Must be strictly true to authorize applying the verified trial edits to projectRoot. */
  approvedByUser: boolean;
}

export interface ApplyProposalTrialResult {
  record: ProposalTrialRecord;
  appliedPaths: string[];
}

export type ProposalTrialErrorCode =
  | 'invalid-input'
  | 'unsafe-path'
  | 'project-not-found'
  | 'trial-not-found'
  | 'qa-gate-blocked'
  | 'approval-rejected'
  | 'base-drift'
  | 'already-applied'
  | 'conflict';

export class ProposalTrialError extends Error {
  readonly code: ProposalTrialErrorCode;

  constructor(code: ProposalTrialErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ProposalTrialError';
    this.code = code;
  }
}
