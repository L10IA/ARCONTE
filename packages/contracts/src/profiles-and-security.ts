import type { PolicyAgentId, ProviderQuotaStatus } from './policy-broker.ts';

/**
 * E10 + E11 — Perfiles configurables, demostraciones observadas, eficiencia real de tokens
 * y auditoría determinista de cadena de suministro, licencias, secretos y preparación NSIS.
 */
export const profilesSecuritySchemaVersion = 1 as const;

export const optimizationProfiles = ['general', 'business', 'science', 'ai-engineering'] as const;
export type OptimizationProfileId = typeof optimizationProfiles[number];

export const profileRuleCategories = ['context', 'verification', 'privacy', 'cost-efficiency'] as const;
export type ProfileRuleCategory = typeof profileRuleCategories[number];

export const observedStepKinds = [
  'context-query',
  'file-transform',
  'forge-capability',
  'workflow-handoff',
  'review-check',
] as const;
export type ObservedStepKind = typeof observedStepKinds[number];

export const efficiencySuggestionKinds = [
  'deduplicate-prompt',
  'use-resume-summary',
  'reuse-demonstration',
  'trim-inline-context',
  'missing-telemetry',
] as const;
export type EfficiencySuggestionKind = typeof efficiencySuggestionKinds[number];

export interface ProfileRule {
  id: string;
  title: string;
  description: string;
  enforcement: 'advisory' | 'required';
  category: ProfileRuleCategory;
}

export interface WorkProfileDefinition {
  id: OptimizationProfileId;
  label: string;
  summary: string;
  baseRules: readonly ProfileRule[];
  preferredPlanner: PolicyAgentId;
  preferredImplementer: PolicyAgentId;
  preferredReviewer: PolicyAgentId;
  maxInlineContextChars: number;
}

export interface ProjectProfileAssignment {
  projectId: string;
  profileId: OptimizationProfileId;
  customRules: string[];
  updatedAt: string;
  updatedBy: string;
}

export interface AssignProfileInput {
  projectId: string;
  profileId: OptimizationProfileId;
  customRules?: readonly string[];
  updatedBy?: string;
}

export interface ObservedStepInput {
  kind: ObservedStepKind;
  summary: string;
  targetRef?: string | null;
  inputSha256?: string | null;
  outputSha256?: string | null;
}

export interface ObservedStep {
  order: number;
  kind: ObservedStepKind;
  summary: string;
  targetRef: string | null;
  inputSha256: string | null;
  outputSha256: string | null;
}

export interface RecordDemonstrationInput {
  projectId: string;
  profileId?: OptimizationProfileId;
  title: string;
  provenance: string;
  reusableTemplate?: boolean;
  steps: readonly ObservedStepInput[];
}

export interface ObservedDemonstration {
  id: string;
  projectId: string;
  profileId: OptimizationProfileId;
  title: string;
  provenance: string;
  steps: ObservedStep[];
  stepCount: number;
  reusableTemplate: boolean;
  requiresExplicitReplayApproval: true;
  observedAt: string;
  payloadSha256: string;
}

export interface RecordDemonstrationResult {
  demonstration: ObservedDemonstration;
  snapshot: ProfilesAndSecuritySnapshot;
}

export interface EfficiencyRunSample {
  id: string;
  projectId: string;
  provider: PolicyAgentId;
  promptText?: string;
  promptChars?: number;
  outputChars?: number;
  inputTokens?: number | null;
  outputTokens?: number | null;
  provenance?: string | null;
}

export interface AnalyzeEfficiencyInput {
  projectId?: string;
  runs?: readonly EfficiencyRunSample[];
}

export interface ProviderTelemetrySummary {
  provider: PolicyAgentId;
  state: ProviderQuotaStatus['state'];
  telemetryStatus: 'reported' | 'unreported';
  reportedInputTokens: number | null;
  reportedOutputTokens: number | null;
  provenance: string | null;
  observedAt: string | null;
}

export interface EfficiencySuggestion {
  id: string;
  kind: EfficiencySuggestionKind;
  projectId: string | null;
  title: string;
  evidence: string;
  provenance: string;
  measuredCharsSaved: number | null;
  measuredTokensSaved: number | null;
  actionableHint: string;
}

export interface TokenEfficiencyReport {
  schemaVersion: typeof profilesSecuritySchemaVersion;
  generatedAt: string;
  projectId: string | null;
  profileId: OptimizationProfileId;
  telemetryByProvider: ProviderTelemetrySummary[];
  totals: {
    runsInspected: number;
    reportedInputTokens: number | null;
    reportedOutputTokens: number | null;
    measuredPromptChars: number;
    measurableRedundantChars: number;
  };
  suggestions: EfficiencySuggestion[];
  honestyNotice: string;
}

export interface RunSupplyChainAuditInput {
  repoRoot?: string;
}

export interface DependencyAuditSummary {
  packageJsonPresent: boolean;
  lockfilePresent: boolean;
  lockfileVersion: number | null;
  totalPackages: number;
  devPackages: number;
  prodPackages: number;
  missingLicenseCount: number;
  missingLicensePackages: string[];
  licenseCounts: Record<string, number>;
  copyleftPackages: { name: string; version: string | null; license: string }[];
  nonNpmRegistryUrls: { name: string; resolved: string }[];
  missingIntegrityPackages: string[];
  installScriptPackages: { name: string; version: string | null; dev: boolean }[];
  declaredOverrides: Record<string, string>;
  overrideFindings: {
    packageName: string;
    path: string;
    version: string | null;
    outsideOverrideRange: boolean;
  }[];
}

export interface NsisReadinessFinding {
  configPresent: boolean;
  configPath: string | null;
  target: string | null;
  signExecutable: boolean | null;
  allowElevation: boolean | null;
  packElevateHelper: boolean | null;
  perMachine: boolean | null;
  publish: string | null;
  hasAfterPackHook: boolean;
  hasAfterSignHook: boolean;
  hasAfterAllArtifactBuildHook: boolean;
  hasLicenseFile: boolean;
  hasSecurityMd: boolean;
  hasReadme: boolean;
  hasThirdPartyNotices: boolean;
  readyForPublicRelease: boolean;
  blockers: string[];
  warnings: string[];
}

export interface SecretScanHit {
  relativePath: string;
  line: number;
  kind: string;
}

export interface SecretScanSummary {
  filesScanned: number;
  hits: SecretScanHit[];
  clean: boolean;
  /** El recorrido se detuvo en un tope de entradas o de profundidad; entonces `clean` es false. */
  truncated?: true;
}

export interface SupplyChainAuditReport {
  schemaVersion: typeof profilesSecuritySchemaVersion;
  auditedAt: string;
  repoRoot: string;
  readOnly: true;
  dependencies: DependencyAuditSummary;
  nsisReadiness: NsisReadinessFinding;
  secrets: SecretScanSummary;
  passed: boolean;
  summary: string;
}

export interface ProfilesAndSecuritySnapshot {
  schemaVersion: typeof profilesSecuritySchemaVersion;
  statePath: string;
  updatedAt: string | null;
  profiles: readonly WorkProfileDefinition[];
  assignments: ProjectProfileAssignment[];
  demonstrations: ObservedDemonstration[];
  lastEfficiencyReport: TokenEfficiencyReport | null;
  lastSupplyChainAudit: SupplyChainAuditReport | null;
}

export interface ProfilesAndSecurityApi {
  getSnapshot(): Promise<ProfilesAndSecuritySnapshot>;
  assignProfile(input: AssignProfileInput): Promise<ProfilesAndSecuritySnapshot>;
  recordDemonstration(input: RecordDemonstrationInput): Promise<RecordDemonstrationResult>;
  analyzeTokenEfficiency(input?: AnalyzeEfficiencyInput): Promise<TokenEfficiencyReport>;
  runSupplyChainAudit(input?: RunSupplyChainAuditInput): Promise<SupplyChainAuditReport>;
}

export type ProfilesSecurityErrorCode =
  | 'invalid-input'
  | 'unsafe-source'
  | 'not-found'
  | 'incompatible-store';

export class ProfilesSecurityError extends Error {
  readonly code: ProfilesSecurityErrorCode;
  constructor(code: ProfilesSecurityErrorCode, message: string) {
    super(message);
    this.name = 'ProfilesSecurityError';
    this.code = code;
  }
}
