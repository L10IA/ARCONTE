export const authorizedSavingsSchemaVersion = 1 as const;

export const savingsTechniqueIds = [
  'prompt-deduplication',
  'verified-resume-summary',
  'demonstration-replay',
  'context-window-trim',
  'worker-offload-routing',
] as const;
export type SavingsTechniqueId = typeof savingsTechniqueIds[number];

export const savingsPermissionStatuses = ['revoked', 'authorized'] as const;
export type SavingsPermissionStatus = typeof savingsPermissionStatuses[number];

export const functionalOutcomes = ['passed', 'degraded', 'failed'] as const;
export type FunctionalOutcome = typeof functionalOutcomes[number];

export interface SavingsTechniqueDefinition {
  id: SavingsTechniqueId;
  name: string;
  description: string;
  riskLevel: 'low' | 'medium';
  reversible: true;
  requiresExplicitAuthorization: true;
}

export interface SavingsAuthorizationRecord {
  authorizationId: string;
  projectId: string;
  techniqueId: SavingsTechniqueId;
  status: SavingsPermissionStatus;
  grantedBy: string;
  grantedAt: string;
  revokedAt: string | null;
  revokeReason: string | null;
  maxContextTrimRatio: number | null;
}

export interface SavingsRunMeasurement {
  runId: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens?: number;
  durationMs: number;
  functionalOutcome: FunctionalOutcome;
  evidenceRef?: string | null;
}

export interface SavingsObservedRunSource {
  runId: string;
  projectId: string;
  inputTokens: number;
  outputTokens: number;
  evidenceRef: string;
}

export interface SavingsParityEvaluationSource {
  evaluationRef: string;
  suiteId: string;
  projectId: string;
  runId: string;
  outcome: FunctionalOutcome;
  contaminated?: boolean;
}

export interface SavingsComparisonRecord {
  comparisonId: string;
  projectId: string;
  techniqueId: SavingsTechniqueId;
  authorizationId: string;
  evaluationSuiteId: string;
  baseline: SavingsRunMeasurement;
  optimized: SavingsRunMeasurement;
  totalTokensBaseline: number;
  totalTokensOptimized: number;
  tokensSaved: number;
  tokenSavingsPct: number;
  durationDeltaMs: number;
  functionalParityPreserved: boolean;
  recordedAt: string;
  notes: string;
}

export interface GrantSavingsAuthorizationInput {
  projectId: string;
  techniqueId: SavingsTechniqueId;
  grantedBy?: string;
  maxContextTrimRatio?: number;
}

export interface RevokeSavingsAuthorizationInput {
  projectId: string;
  techniqueId: SavingsTechniqueId;
  reason?: string;
}

export interface RecordSavingsComparisonInput {
  projectId: string;
  techniqueId: SavingsTechniqueId;
  evaluationSuiteId: string;
  baseline: SavingsRunMeasurement;
  optimized: SavingsRunMeasurement;
  notes?: string;
}

export interface SavingsTechniqueSummary {
  techniqueId: SavingsTechniqueId;
  comparisonCount: number;
  verifiedParityCount: number;
  degradedOrFailedCount: number;
  tokensSavedTotal: number;
  tokensSavedWithParity: number;
}

export interface SavingsSummaryReport {
  projectId: string;
  totalComparisons: number;
  verifiedParityCount: number;
  degradedOrFailedCount: number;
  tokensSavedTotal: number;
  tokensSavedWithParity: number;
  averageTokenSavingsPct: number;
  totalDurationDeltaMs: number;
  byTechnique: SavingsTechniqueSummary[];
}

export interface AuthorizedSavingsSnapshot {
  schemaVersion: typeof authorizedSavingsSchemaVersion;
  statePath: string;
  updatedAt: string;
  techniques: SavingsTechniqueDefinition[];
  authorizations: SavingsAuthorizationRecord[];
  comparisons: SavingsComparisonRecord[];
}

export type AuthorizedSavingsErrorCode =
  | 'invalid-input'
  | 'not-authorized'
  | 'not-found'
  | 'unsafe-state'
  | 'incompatible-store';

export class AuthorizedSavingsError extends Error {
  readonly code: AuthorizedSavingsErrorCode;
  constructor(code: AuthorizedSavingsErrorCode, message: string) {
    super(message);
    this.name = 'AuthorizedSavingsError';
    this.code = code;
  }
}

export interface AuthorizedSavingsApi {
  listTechniques(): Promise<SavingsTechniqueDefinition[]>;
  getSnapshot(projectId?: string): Promise<AuthorizedSavingsSnapshot>;
  isAuthorized(projectId: string, techniqueId: SavingsTechniqueId): Promise<boolean>;
  grantAuthorization(input: GrantSavingsAuthorizationInput): Promise<SavingsAuthorizationRecord>;
  revokeAuthorization(input: RevokeSavingsAuthorizationInput): Promise<SavingsAuthorizationRecord>;
  recordComparison(input: RecordSavingsComparisonInput): Promise<SavingsComparisonRecord>;
  getProjectSummary(projectId: string): Promise<SavingsSummaryReport>;
}