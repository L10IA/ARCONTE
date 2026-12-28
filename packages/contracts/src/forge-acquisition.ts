import type { CapabilityActionSpec, CapabilityLifecycleSpec, CapabilityLicensing, CapabilityManifest, CapabilityPermissionsSpec, CapabilityProvenance, CapabilityReleaseStatus, CapabilityRuntimeSpec, CapabilityUiSpec, LicenseEvaluationResult, PackageDigestResult } from './capability.ts';
import type { QaEvidenceRecord, QaOutcome } from './qa.ts';

export interface ForgeAcquisitionCriterion { id: string; title: string; mandatory: boolean; verificationMethod: string }
export interface ForgeAcquisitionSource extends Omit<CapabilityProvenance, 'adaptationMethod'> {
  adaptationMethod?: string;
  licensing: CapabilityLicensing;
  runtime: CapabilityRuntimeSpec;
  actions: CapabilityActionSpec[];
  permissions: CapabilityPermissionsSpec;
  uiExtensions: CapabilityUiSpec;
  lifecycle: CapabilityLifecycleSpec;
  sourceDir?: string;
  sourceFiles?: string[];
}
export interface StartForgeAcquisitionInput {
  capabilityId: string; version: string; name: string; goal: string; examples: string[];
  acceptanceCriteria: ForgeAcquisitionCriterion[]; source: ForgeAcquisitionSource; overwriteDraft?: boolean;
}
export type ForgeAcquisitionStrategy = 'reuse-existing' | 'adopt-oss' | 'adapt-wrapper' | 'build-new';
export type ForgeAcquisitionStatus = 'running' | 'blocked' | 'qa-blocked' | 'reused' | 'proposed';
export interface ActivationProposal {
  acquisitionId: string; capabilityId: string; version: string; origin: CapabilityProvenance;
  licensing: CapabilityLicensing; effectivePermissions: CapabilityPermissionsSpec;
  digests: PackageDigestResult; qaEvidence: QaEvidenceRecord[]; runId: string;
  rollbackStrategy: string; disableStrategy: string; previousSafeVersion: string | null;
  strategy: ForgeAcquisitionStrategy; manifest: CapabilityManifest; releaseStatus: CapabilityReleaseStatus;
}
export interface ForgeAcquisitionRecord {
  id: string; status: ForgeAcquisitionStatus; request: StartForgeAcquisitionInput;
  duplicateCheck: { found: boolean; version: string | null; status: CapabilityReleaseStatus | null };
  strategy: ForgeAcquisitionStrategy | null; strategyJustification: string | null;
  licenseEvaluation: LicenseEvaluationResult | null; workspaceDir: string | null;
  qaEvidence: QaEvidenceRecord[]; proposal: ActivationProposal | null; error: string | null;
  createdAt: string; updatedAt: string;
}
export interface ForgeAcquisitionSnapshot { schemaVersion: 1; statePath: string; updatedAt: string; acquisitions: ForgeAcquisitionRecord[]; runnersAvailable?: boolean }
export interface ForgePrototypeResult { packageFiles: string[] }
export interface ForgeQaResult { runId: string; evidence: QaEvidenceRecord[] }
export interface ForgeRunnerContext { acquisitionId: string; workspaceDir: string; request: StartForgeAcquisitionInput }
export type ForgePrototypeRunner = (context: ForgeRunnerContext) => ForgePrototypeResult | Promise<ForgePrototypeResult>;
export type ForgeQaRunner = (context: ForgeRunnerContext & { packageFiles: string[]; digests: PackageDigestResult }) => ForgeQaResult | Promise<ForgeQaResult>;
export type ForgeCriterionOutcome = { criterionId: string; outcome: QaOutcome };
