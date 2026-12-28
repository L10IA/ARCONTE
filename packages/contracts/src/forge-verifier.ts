import type {
  CapabilityLicensing,
  CapabilityPermissionsSpec,
  CapabilityProvenance,
  CapabilityQaEvidenceRef,
  CapabilityReleaseRecord,
  PackageDigestResult,
} from './capability.ts';
import type { ForgeAcquisitionStrategy } from './forge-acquisition.ts';

export type ForgeVerifierErrorCode =
  | 'invalid-signature'
  | 'expired-attestation'
  | 'hash-mismatch'
  | 'scope-mismatch'
  | 'author-conflict'
  | 'unsafe-path'
  | 'incompatible-store'
  | 'invalid-input'
  | 'approval-invalidated'
  | 'not-found';

export class ForgeVerifierError extends Error {
  readonly code: ForgeVerifierErrorCode;

  constructor(code: ForgeVerifierErrorCode, message: string) {
    super(message);
    this.name = 'ForgeVerifierError';
    this.code = code;
  }
}

export type ForgePackageDiffChange = 'added' | 'modified' | 'removed';

export interface ForgePackageDiffEntry {
  path: string;
  change: ForgePackageDiffChange;
  previousSha256: string | null;
  nextSha256: string | null;
}

export interface ForgeVerifierAttestationPayload {
  schemaVersion: 1;
  attestationId: string;
  verifierId: string;
  keyId: string;
  authorAgentId: string;
  acquisitionId: string;
  capabilityId: string;
  version: string;
  packageSha256: string;
  fileSha256s: Record<string, string>;
  qaRunId: string;
  qaPassed: true;
  mandatoryChecksPassed: true;
  effectivePermissions: CapabilityPermissionsSpec;
  diffEntries: ForgePackageDiffEntry[];
  issuedAt: string;
  expiresAt: string;
}

export interface SignedForgeAttestation {
  payload: ForgeVerifierAttestationPayload;
  signatureAlgorithm: 'ed25519';
  signatureBase64: string;
  payloadSha256: string;
}

export interface HumanActivationApproval {
  approvalId: string;
  approvedBy: string;
  approvedAt: string;
  capabilityId: string;
  version: string;
  packageSha256: string;
  attestationId: string;
  attestationPayloadSha256: string;
  effectivePermissionsSha256: string;
  rollbackPlanConfirmed: boolean;
  note: string | null;
}

export interface RecordHumanApprovalInput {
  attestationId: string;
  approvedBy: string;
  rollbackPlanConfirmed: boolean;
  note?: string | null;
}

export interface ForgeActivationReviewPacket {
  acquisitionId: string;
  capabilityId: string;
  version: string;
  strategy: ForgeAcquisitionStrategy;
  origin: CapabilityProvenance;
  licensing: CapabilityLicensing;
  diffEntries: ForgePackageDiffEntry[];
  effectivePermissions: CapabilityPermissionsSpec;
  qaSummary: CapabilityQaEvidenceRef;
  digests: PackageDigestResult;
  rollbackStrategy: string;
  disableStrategy: string;
  previousSafeVersion: string | null;
  attestation: SignedForgeAttestation | null;
  approval: HumanActivationApproval | null;
  /** La firma, los permisos y la propuesta coinciden antes de pedir aprobación. */
  approvalReady?: boolean;
  activationReady: boolean;
  blockingReasons: string[];
}

export interface ForgeActivationAuditEntry {
  activationId: string;
  capabilityId: string;
  version: string;
  packageSha256: string;
  attestationId: string;
  attestationPayloadSha256: string;
  approvalId: string;
  approvedBy: string;
  verifierId: string;
  activatedAt: string;
}

export interface ForgeActivationGateSnapshot {
  schemaVersion: 1;
  statePath: string;
  updatedAt: string | null;
  attestations: SignedForgeAttestation[];
  approvals: HumanActivationApproval[];
  activations: ForgeActivationAuditEntry[];
}

export type TrustedPublicKeyMap = Readonly<Record<string, string>>;

export interface VerifyAndActivateResult {
  release: CapabilityReleaseRecord;
  reviewPacket: ForgeActivationReviewPacket;
}
