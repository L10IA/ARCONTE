import type { StartForgeAcquisitionInput } from './forge-acquisition.ts';
import type { CapabilityPermissionsSpec } from './capability.ts';

export const forgeSuggestionsSchemaVersion = 1 as const;
export const forgeSuggestionMinRecurrences = 3 as const;
export const forgeSuggestionDetectionLevels = ['glue-code', 'repetitive-friction', 'qa-gap', 'lineage-reuse'] as const;
export const forgeSuggestionStatuses = ['pending', 'queued-for-forge', 'postponed', 'dismissed'] as const;
export const forgeSuggestionActions = ['create-in-forge', 'postpone', 'dismiss-here'] as const;
export const forgeSuggestionStrategies = ['adopt-oss', 'adapt-wrapper', 'build-new', 'reuse-existing'] as const;

export type ForgeSuggestionDetectionLevel = typeof forgeSuggestionDetectionLevels[number];
export type ForgeSuggestionStatus = typeof forgeSuggestionStatuses[number];
export type ForgeSuggestionAction = typeof forgeSuggestionActions[number];
export type ForgeSuggestionStrategy = typeof forgeSuggestionStrategies[number];

export interface ForgeObservationScope {
  authorizedProjectIds: string[];
  authorizedSessionIds?: string[];
  allowImportedSessions?: boolean;
  allowQaFailures?: boolean;
  allowArtifactReuse?: boolean;
}

export interface ForgeGlueCodeObservation {
  id: string;
  projectId: string;
  sessionId?: string;
  imported?: boolean;
  patternKey: string;
  title: string;
  summary: string;
  fileRefs?: string[];
  estimatedStepsSaved?: number;
  estimatedTokensSaved?: number;
  observedAt?: string;
}

export interface ForgeFrictionObservation {
  id: string;
  projectId: string;
  sessionId?: string;
  imported?: boolean;
  workflowKey: string;
  title: string;
  summary: string;
  artifactRefs?: string[];
  suggestedStrategy?: ForgeSuggestionStrategy;
  proposedOrigin?: string;
  proposedLicense?: string;
  estimatedStepsSaved?: number;
  estimatedTokensSaved?: number;
  observedAt?: string;
}

export interface ForgeQaFailureObservation {
  id: string;
  projectId: string;
  sessionId?: string;
  imported?: boolean;
  failureKey: string;
  title: string;
  summary: string;
  runId?: string;
  artifactSha256s?: string[];
  blocking?: boolean;
  observedAt?: string;
}

export interface ForgeArtifactLineageObservation {
  id: string;
  projectId: string;
  sessionId?: string;
  imported?: boolean;
  capabilityKey: string;
  title: string;
  summary: string;
  artifactSha256: string;
  stack?: string;
  license?: string;
  existingCapabilityId?: string;
  observedAt?: string;
}

export interface ForgeObservationInputs {
  glueCodeObservations?: ForgeGlueCodeObservation[];
  frictionSequences?: ForgeFrictionObservation[];
  qaFailureObservations?: ForgeQaFailureObservation[];
  artifactLineageObservations?: ForgeArtifactLineageObservation[];
}

export interface ForgeSuggestionMinimalPermissions extends CapabilityPermissionsSpec {
  injectsIntoPrivilegedRenderer: false;
}

export interface ForgeSuggestionProposedCapability {
  suggestedId: string;
  name: string;
  strategy: ForgeSuggestionStrategy;
  origin: string;
  expectedLicense: string;
  minimalPermissions: ForgeSuggestionMinimalPermissions;
  acquisitionDraft?: Partial<StartForgeAcquisitionInput>;
}

export interface ForgeSuggestionBenefit {
  summary: string;
  determinismGain: boolean;
  reproducibilityGain: boolean;
  stepsSaved: number;
  tokensSaved: number;
  blockingResolved: boolean;
}

export interface ForgeSuggestionCard {
  summary: string;
  estimatedBenefit: ForgeSuggestionBenefit;
  proposedCapability: ForgeSuggestionProposedCapability;
  evidenceRefs: string[];
}

export interface ForgeSilenceRule {
  ruleId: string;
  patternFingerprint: string;
  projectId: string | null;
  scope: 'project' | 'global';
  level: ForgeSuggestionDetectionLevel;
  reason: string | null;
  createdAt: string;
}

export interface ForgeSuggestionRecord {
  suggestionId: string;
  patternFingerprint: string;
  projectId: string;
  level: ForgeSuggestionDetectionLevel;
  status: ForgeSuggestionStatus;
  occurrences: number;
  blockingIssue: boolean;
  card: ForgeSuggestionCard;
  createdAt: string;
  updatedAt: string;
  postponedUntil: string | null;
  decisionNote: string | null;
  requiresHumanForgeApproval: true;
  requiresIndependentAttestationBeforeActivation: true;
  readOnlyOrigin: true;
}

export interface ForgeSuggestionsSnapshot {
  schemaVersion: typeof forgeSuggestionsSchemaVersion;
  statePath: string;
  updatedAt: string;
  pendingCount: number;
  totalCount: number;
  suggestions: ForgeSuggestionRecord[];
  silenceRules: ForgeSilenceRule[];
}

export interface DecideForgeSuggestionInput {
  suggestionId: string;
  action: ForgeSuggestionAction;
  postponeHours?: number;
  silenceScope?: 'project' | 'global';
  note?: string;
}

export interface ForgeSuggestionDecisionResult {
  suggestion: ForgeSuggestionRecord;
  silenceRule: ForgeSilenceRule | null;
  snapshot: ForgeSuggestionsSnapshot;
}

export type ForgeSuggestionsErrorCode = 'invalid-input' | 'not-found' | 'unsafe-state' | 'incompatible-store';

export class ForgeSuggestionsError extends Error {
  readonly code: ForgeSuggestionsErrorCode;

  constructor(code: ForgeSuggestionsErrorCode, message: string) {
    super(message);
    this.name = 'ForgeSuggestionsError';
    this.code = code;
  }
}

export interface ForgeSuggestionsApi {
  getSnapshot(now?: string): ForgeSuggestionsSnapshot;
  listPending(projectId?: string, now?: string): ForgeSuggestionRecord[];
  evaluate(scope: ForgeObservationScope, inputs: ForgeObservationInputs, now?: string): ForgeSuggestionsSnapshot;
  decide(input: DecideForgeSuggestionInput, now?: string): ForgeSuggestionDecisionResult;
  unsilence(ruleId: string, now?: string): ForgeSuggestionsSnapshot;
}