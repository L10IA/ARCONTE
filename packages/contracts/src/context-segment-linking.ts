export class ContextSegmentError extends Error {
  readonly code:
    | 'invalid-input'
    | 'overlap-conflict'
    | 'not-found'
    | 'ambiguous-project'
    | 'invalid-state';

  constructor(code: ContextSegmentError['code'], message: string) {
    super(message);
    this.name = 'ContextSegmentError';
    this.code = code;
  }
}

export interface ConversationSegmentLink {
  segmentId: string;
  conversationId: string;
  startMessageIndex: number;
  endMessageIndex: number;
  projectId: string;
  reason: string;
  linkedBy: string;
  createdAt: string;
  updatedAt: string;
}

export type ReassignmentScope = 'conversation' | 'segment';

export type ReassignmentProposalStatus = 'pending' | 'confirmed' | 'cancelled';

export interface KnownProjectOption {
  id: string;
  name: string;
}

export interface NaturalLanguageReassignmentProposal {
  proposalId: string;
  conversationId: string;
  scope: ReassignmentScope;
  startMessageIndex: number | null;
  endMessageIndex: number | null;
  previousProjectId: string | null;
  targetProjectId: string;
  targetProjectName: string;
  reason: string;
  rawInstruction: string;
  status: ReassignmentProposalStatus;
  createdAt: string;
  resolvedAt: string | null;
}

export interface ReassignmentAuditEntry {
  auditId: string;
  proposalId: string;
  conversationId: string;
  scope: ReassignmentScope;
  startMessageIndex: number | null;
  endMessageIndex: number | null;
  previousProjectId: string | null;
  newProjectId: string;
  reason: string;
  confirmedBy: string;
  confirmedAt: string;
}

export interface LinkSegmentInput {
  conversationId: string;
  startMessageIndex: number;
  endMessageIndex: number;
  projectId: string;
  reason: string;
  linkedBy: string;
  allowOverride?: boolean;
}

export interface ProposeNaturalLanguageReassignmentInput {
  conversationId: string;
  instruction: string;
  knownProjects: KnownProjectOption[];
  currentProjectId?: string | null;
}

export interface ConfirmNaturalLanguageReassignmentInput {
  proposalId: string;
  confirmedBy: string;
  explicitConfirmation: boolean;
}
