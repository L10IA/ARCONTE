import type { PolicyAgentId } from './policy-broker.ts';

export const qaOutcomes = ['passed', 'failed', 'blocked', 'skipped', 'flaky', 'inconclusive'] as const;
export type QaOutcome = typeof qaOutcomes[number];

export interface QaEvidence {
  schemaVersion: 1;
  runId: string;
  caseId: string;
  snapshot: string;
  outcome: QaOutcome;
  artifactIds: readonly string[];
}

export interface QaCriterionInput {
  id?: string;
  title: string;
  verificationMethod: string;
  requiredCommand?: string;
  mandatory?: boolean;
  commandArgs?: readonly string[];
  watchedFiles?: readonly string[];
  targetRevision?: string | null;
  targetVersion?: string | null;
  targetFingerprintSha256?: string | null;
}

export interface QaCriterion {
  id: string;
  title: string;
  verificationMethod: string;
  requiredCommand: string | null;
  satisfied: boolean;
  latestOutcome: QaOutcome | null;
  latestRunId: string | null;
  evidenceCount: number;
  updatedAt: string | null;
  mandatory?: boolean;
  commandArgs?: readonly string[];
  watchedFiles?: readonly string[];
  targetRevision?: string | null;
  targetVersion?: string | null;
  targetFingerprintSha256?: string | null;
  stale?: boolean;
  staleReason?: string | null;
}

export interface QaEvidenceRecord extends QaEvidence {
  id: string;
  planId: string;
  criterionId: string;
  command: string | null;
  outputExcerpt: string | null;
  artifactSha256s: Record<string, string>;
  recordedAt: string;
  satisfiesCriterion: boolean;
  targetRevision?: string | null;
  targetVersion?: string | null;
  targetFingerprintSha256?: string | null;
  watchedFileSha256s?: Record<string, string>;
  stale?: boolean;
  staleReason?: string | null;
  durationMs?: number | null;
  exitCode?: number | null;
  commandArgs?: readonly string[];
  timeoutMs?: number;
}

export interface QaPlan {
  id: string;
  projectId: string;
  taskId: string | null;
  objective: string;
  criteria: QaCriterion[];
  overallStatus: 'pending' | 'satisfied' | 'failing' | 'incomplete';
  satisfiedCount: number;
  totalCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ExpectedDeliverableFile {
  relativePath: string;
  expectedSha256?: string;
  expectedVersion?: string;
}

export type DeliverableCoherenceIssueKind =
  | 'missing-file'
  | 'hash-drift'
  | 'broken-markdown-link'
  | 'version-divergence';

export interface DeliverableCoherenceIssue {
  kind: DeliverableCoherenceIssueKind;
  severity: 'high' | 'medium';
  relativePath: string;
  detail: string;
  targetRef?: string;
  declaredVersion?: string;
}

export interface DeliverableCoherenceReport {
  id: string;
  projectId: string;
  projectRoot: string;
  checkedAt: string;
  checkedFiles: number;
  coherent: boolean;
  declaredVersions: Record<string, string>;
  issues: DeliverableCoherenceIssue[];
}

export interface DisagreementClaim {
  agentId: PolicyAgentId;
  statement: string;
}

export type DisagreementVerdict = 'A' | 'B' | 'both-refuted' | 'inconclusive';

export interface QaDisagreement {
  id: string;
  projectId: string;
  topic: string;
  claimA: DisagreementClaim;
  claimB: DisagreementClaim;
  verificationRule: string;
  status: 'open' | 'resolved';
  evidenceRunId: string | null;
  /** Resoluciones anteriores a la selección por registro solo conservan la ejecución. */
  evidenceId?: string | null;
  verifiedWinner: DisagreementVerdict | null;
  resolutionSummary: string | null;
  openedAt: string;
  resolvedAt: string | null;
}

export interface CreateQaPlanInput {
  projectId: string;
  taskId?: string | null;
  objective: string;
  criteria: QaCriterionInput[];
}

export interface RecordQaEvidenceInput {
  planId: string;
  criterionId: string;
  runId: string;
  snapshot: string;
  outcome: QaOutcome;
  command?: string;
  outputExcerpt?: string;
  artifactSha256s?: Record<string, string>;
  artifactIds?: string[];
}

export interface QaCheckExecutionContext {
  planId: string;
  projectId: string;
  runId: string;
  criterion: QaCriterion;
  projectRoot: string | null;
  command: string | null;
  commandArgs: readonly string[];
  targetRevision: string | null;
  targetVersion: string | null;
  targetFingerprintSha256: string | null;
  watchedFileSha256s: Record<string, string>;
  timeoutMs: number;
  isRepairAttempt: boolean;
  repairAttemptNumber?: 1 | 2;
}

export interface QaCheckExecutorResult {
  outcome: QaOutcome;
  exitCode?: number | null;
  durationMs?: number;
  outputExcerpt?: string | null;
  artifactIds?: readonly string[];
  artifactSha256s?: Record<string, string>;
}

export type QaCheckExecutor = (
  context: QaCheckExecutionContext,
) => Promise<QaCheckExecutorResult> | QaCheckExecutorResult;

export interface QaExecutionCaseInput {
  criterionId: string;
  command?: string;
  commandArgs?: readonly string[];
  watchedFiles?: readonly string[];
  targetRevision?: string | null;
  targetVersion?: string | null;
  targetFingerprintSha256?: string | null;
  timeoutMs?: number;
  forceOutcome?: 'skipped';
  skipReason?: string;
  artifactIds?: readonly string[];
  artifactSha256s?: Record<string, string>;
}

export interface ExecuteQaPlanInput {
  planId: string;
  runId?: string;
  projectRoot?: string;
  snapshot?: string;
  cases?: QaExecutionCaseInput[];
  watchedFiles?: readonly string[];
  targetRevision?: string | null;
  targetVersion?: string | null;
  targetFingerprintSha256?: string | null;
  timeoutMs?: number;
  checkExecutor?: QaCheckExecutor;
}

export interface EvaluateQaAcceptanceGateInput {
  planId: string;
  projectRoot?: string;
  targetRevision?: string | null;
  targetVersion?: string | null;
  targetFingerprintSha256?: string | null;
  watchedFiles?: readonly string[];
}

export interface QaCaseExecutionResult {
  criterionId: string;
  mandatory: boolean;
  outcome: QaOutcome;
  satisfiesCriterion: boolean;
  stale: boolean;
  staleReason: string | null;
  command: string | null;
  exitCode: number | null;
  durationMs: number;
  outputExcerpt: string | null;
  targetRevision?: string | null;
  targetVersion: string | null;
  targetFingerprintSha256: string | null;
  watchedFileSha256s: Record<string, string>;
  evidence: QaEvidenceRecord;
}

export interface QaRunRecord {
  id: string;
  schemaVersion: 1;
  planId: string;
  projectId: string;
  runId: string;
  snapshot: string;
  targetRevision?: string | null;
  targetVersion: string | null;
  targetFingerprintSha256: string | null;
  watchedFileSha256s: Record<string, string>;
  startedAt: string;
  finishedAt: string;
  overallOutcome: 'passed' | 'failed' | 'incomplete';
  cases: QaCaseExecutionResult[];
}

export interface QaAcceptanceGateCriterionStatus {
  criterionId: string;
  mandatory: boolean;
  satisfied: boolean;
  stale: boolean;
  staleReason: string | null;
  latestOutcome: QaOutcome | null;
  latestRunId: string | null;
  blockedReason: string | null;
  targetRevision?: string | null;
}

export interface QaAcceptanceGateResult {
  planId: string;
  accepted: boolean;
  blockedReasons: string[];
  staleEvidenceIds: string[];
  invalidatedCriterionIds: string[];
  targetRevision?: string | null;
  targetVersion: string | null;
  currentFingerprintSha256: string | null;
  checkedAt: string;
  criteria: QaAcceptanceGateCriterionStatus[];
}

export type QaRepairCycleStatus = 'open' | 'resolved' | 'escalated-to-human';

export interface QaRepairAttempt {
  attemptNumber: 1 | 2;
  repairTaskId: string;
  repairRunId: string;
  outcome: QaOutcome;
  summary: string;
  verificationEvidenceId: string | null;
  targetRevision?: string | null;
  recordedAt: string;
}

export interface QaRepairCycle {
  id: string;
  schemaVersion: 1;
  planId: string;
  criterionId: string;
  originalFailureEvidenceId: string;
  originalFailureRunId: string;
  originalOutcome: QaOutcome;
  maxAutomaticAttempts: 2;
  attemptCount: number;
  status: QaRepairCycleStatus;
  escalatedReason: string | null;
  attempts: QaRepairAttempt[];
  openedAt: string;
  updatedAt: string;
  closedAt: string | null;
}

export interface OpenQaRepairCycleInput {
  planId: string;
  criterionId: string;
  failureEvidenceId?: string;
}

export interface RecordQaRepairAttemptInput {
  cycleId: string;
  repairTaskId?: string;
  repairRunId?: string;
  /** Compatibility with manual callers. The runner determines the actual outcome. */
  outcome?: QaOutcome;
  summary: string;
  snapshot?: string;
  command?: string;
  outputExcerpt?: string;
  artifactSha256s?: Record<string, string>;
  artifactIds?: string[];
  targetRevision?: string | null;
  targetVersion?: string | null;
  targetFingerprintSha256?: string | null;
  watchedFiles?: readonly string[];
  checkExecutor?: QaCheckExecutor;
}

export interface QaRepairTask {
  id: string;
  cycleId: string;
  planId: string;
  criterionId: string;
  attemptNumber: 1 | 2;
  repairRunId: string;
  summary: string;
  status: 'verifying' | 'verified' | 'interrupted';
  createdAt: string;
  verificationEvidenceId: string | null;
  targetRevision?: string | null;
}

export interface RunQaRepairCycleApplyContext {
  cycle: QaRepairCycle;
  attemptNumber: 1 | 2;
  criterionId: string;
  originalFailure: QaEvidenceRecord;
}

export interface RunQaRepairCycleApplyResult {
  summary?: string;
  targetRevision?: string | null;
  targetVersion?: string | null;
  targetFingerprintSha256?: string | null;
  watchedFiles?: readonly string[];
}

export interface RunQaRepairCycleInput {
  planId: string;
  criterionId?: string;
  criterionIds?: readonly string[];
  failureEvidenceId?: string;
  summary: string;
  repairTaskId?: string;
  repairRunId?: string;
  snapshot?: string;
  targetRevision?: string | null;
  targetVersion?: string | null;
  targetFingerprintSha256?: string | null;
  watchedFiles?: readonly string[];
  projectRoot?: string;
  checkExecutor?: QaCheckExecutor;
  applyRepair?: (
    context: RunQaRepairCycleApplyContext,
  ) => Promise<RunQaRepairCycleApplyResult | void> | RunQaRepairCycleApplyResult | void;
}

export interface RunQaRepairCycleResult {
  snapshot: QaFactorySnapshot;
  cycle: QaRepairCycle;
  cycles: QaRepairCycle[];
  repairTask: QaRepairTask;
  run: QaRunRecord;
  plan: QaPlan;
  reExecutedCriterionIds: string[];
}

export interface CheckDeliverableCoherenceInput {
  projectId: string;
  projectRoot?: string;
  expectedFiles: ExpectedDeliverableFile[];
}

export interface OpenDisagreementInput {
  projectId: string;
  topic: string;
  claimA: DisagreementClaim;
  claimB: DisagreementClaim;
  verificationRule: string;
}

export interface ResolveDisagreementInput {
  disagreementId: string;
  evidenceRunId: string;
  /** Se admite omitirlo únicamente si la ejecución identifica un registro único. */
  evidenceId?: string;
  verifiedWinner: DisagreementVerdict;
  summary: string;
}

export interface QaFactorySnapshot {
  statePath: string;
  updatedAt: string;
  plans: QaPlan[];
  evidence: QaEvidenceRecord[];
  coherenceReports: DeliverableCoherenceReport[];
  disagreements: QaDisagreement[];
  runs?: QaRunRecord[];
  repairCycles?: QaRepairCycle[];
  repairTasks?: QaRepairTask[];
}

export interface QaFactoryApi {
  getSnapshot(projectId?: string): Promise<QaFactorySnapshot>;
  createQaPlan(input: CreateQaPlanInput): Promise<{ snapshot: QaFactorySnapshot; plan: QaPlan }>;
  recordQaEvidence(
    input: RecordQaEvidenceInput,
  ): Promise<{ snapshot: QaFactorySnapshot; evidence: QaEvidenceRecord; plan: QaPlan }>;
  checkDeliverableCoherence(
    input: CheckDeliverableCoherenceInput,
  ): Promise<{ snapshot: QaFactorySnapshot; report: DeliverableCoherenceReport }>;
  openDisagreement(
    input: OpenDisagreementInput,
  ): Promise<{ snapshot: QaFactorySnapshot; disagreement: QaDisagreement }>;
  resolveDisagreementWithEvidence(
    input: ResolveDisagreementInput,
  ): Promise<{ snapshot: QaFactorySnapshot; disagreement: QaDisagreement }>;
  executeQaPlan?(input: ExecuteQaPlanInput): Promise<{ snapshot: QaFactorySnapshot; run: QaRunRecord; plan: QaPlan }>;
  evaluateAcceptanceGate?(
    input: EvaluateQaAcceptanceGateInput,
  ): Promise<{ snapshot: QaFactorySnapshot; gate: QaAcceptanceGateResult; plan: QaPlan }>;
  openRepairCycle?(input: OpenQaRepairCycleInput): Promise<{ snapshot: QaFactorySnapshot; cycle: QaRepairCycle }>;
  recordRepairAttempt?(
    input: RecordQaRepairAttemptInput,
  ): Promise<{ snapshot: QaFactorySnapshot; cycle: QaRepairCycle; plan: QaPlan }>;
  runRepairCycle?(input: RunQaRepairCycleInput): Promise<RunQaRepairCycleResult>;
}
