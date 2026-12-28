export type SelfPatchFileAction = 'create' | 'update' | 'delete';

export type SelfPatchStatus = 'proposed' | 'approved' | 'applied' | 'rolled-back' | 'rejected';

export class SelfPatchError extends Error {
  readonly code:
    | 'invalid-input'
    | 'unsafe-path'
    | 'not-found'
    | 'hash-mismatch'
    | 'invalid-state'
    | 'drift-detected'
    | 'verification-failed';

  constructor(code: SelfPatchError['code'], message: string) {
    super(message);
    this.name = 'SelfPatchError';
    this.code = code;
  }
}

export interface SelfPatchFileChange {
  relativePath: string;
  action: SelfPatchFileAction;
  content?: string;
}

export interface SelfPatchFileRecord {
  relativePath: string;
  action: SelfPatchFileAction;
  beforeSha256: string | null;
  afterSha256: string | null;
  backupRelativePath: string | null;
  diffPreview: string;
}

export interface SelfPatchVerificationResult {
  ok: boolean;
  detail: string;
}

export interface SelfPatchRollbackEvidence {
  triggeredBy: 'automatic-verification-failure' | 'manual';
  reason: string;
  restoredAllMatchingBeforeSha256: boolean;
  restoredAt: string;
}

export interface SelfPatchProposal {
  proposalId: string;
  projectRoot: string;
  title: string;
  rationale: string;
  status: SelfPatchStatus;
  changes: SelfPatchFileRecord[];
  proposalSha256: string;
  approvedBy: string | null;
  approvedAt: string | null;
  appliedAt: string | null;
  verification: SelfPatchVerificationResult | null;
  rollback: SelfPatchRollbackEvidence | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProposeSelfPatchInput {
  projectRoot: string;
  title: string;
  rationale: string;
  changes: SelfPatchFileChange[];
}

export interface ApproveSelfPatchInput {
  proposalId: string;
  expectedProposalSha256: string;
  approvedBy: string;
  explicitUserApproval: boolean;
}

export interface ApplySelfPatchInput {
  proposalId: string;
  expectedProposalSha256: string;
  verify: (proposal: SelfPatchProposal) => Promise<SelfPatchVerificationResult> | SelfPatchVerificationResult;
}

export interface RollbackSelfPatchInput {
  proposalId: string;
  expectedProposalSha256: string;
  reason: string;
}

export interface SelfPatchApplyResult {
  proposal: SelfPatchProposal;
  applied: boolean;
  rolledBack: boolean;
}

export interface SelfPatchRollbackResult {
  proposal: SelfPatchProposal;
  restoredFiles: number;
}
