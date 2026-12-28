export type QaParticipantRole = 'specialist' | 'reviewer';

export type QaReproductionOutcome = 'reproduced' | 'not-reproduced' | 'inconclusive';

export type QaDeterminismStatus = 'consistent-failure' | 'flaky' | 'clean' | 'unverified';

export type QaReviewerVerdict = 'approved' | 'rejected' | 'needs-work';

export class QaSessionError extends Error {
  readonly code:
    | 'invalid-input'
    | 'unsafe-command'
    | 'not-found'
    | 'role-violation'
    | 'gate-blocked';

  constructor(code: QaSessionError['code'], message: string) {
    super(message);
    this.name = 'QaSessionError';
    this.code = code;
  }
}

export interface QaSessionParticipant {
  actorId: string;
  role: QaParticipantRole;
  specialty: string;
}

export interface QaReproductionAttempt {
  attemptId: string;
  reproCaseId: string;
  actorId: string;
  revision: string;
  command: string;
  args: string[];
  cwd: string;
  exitCode: number | null;
  durationMs: number;
  outcome: QaReproductionOutcome;
  determinism: QaDeterminismStatus;
  outputExcerpt: string;
  evidenceSha256: string;
  executedAt: string;
}

export interface QaSpecialistDiagnosis {
  diagnosisId: string;
  reproCaseId: string;
  authorId: string;
  attemptIds: string[];
  rootCause: string;
  proposedFix: string;
  createdAt: string;
}

export interface QaReviewerSignOff {
  reviewerId: string;
  verdict: QaReviewerVerdict;
  verifiedRevision: string;
  notes: string;
  decidedAt: string;
}

export interface QaSessionRecord {
  sessionId: string;
  projectRoot: string;
  targetRevision: string;
  title: string;
  participants: QaSessionParticipant[];
  attempts: QaReproductionAttempt[];
  diagnoses: QaSpecialistDiagnosis[];
  signOff: QaReviewerSignOff | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateQaSessionInput {
  projectRoot: string;
  targetRevision: string;
  title: string;
  participants: QaSessionParticipant[];
}

export interface QaReproductionCommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs?: number;
}

export type QaReproductionExecutor = (input: {
  command: string;
  args: string[];
  cwd: string;
}) => Promise<QaReproductionCommandResult> | QaReproductionCommandResult;

export interface RunQaReproductionInput {
  sessionId: string;
  reproCaseId: string;
  actorId: string;
  revision: string;
  command: string;
  args: string[];
  cwd?: string;
  expectFailure?: boolean;
  expectedErrorPattern?: string;
}

export interface SubmitQaDiagnosisInput {
  sessionId: string;
  reproCaseId: string;
  authorId: string;
  attemptIds: string[];
  rootCause: string;
  proposedFix: string;
}

export interface SubmitQaReviewerSignOffInput {
  sessionId: string;
  reviewerId: string;
  verdict: QaReviewerVerdict;
  verifiedRevision: string;
  notes: string;
}
