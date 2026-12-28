import type { BackupManifest, BackupRestoreResult } from './continuity-backup.ts';

export type UpdateChannel = 'stable' | 'beta' | 'rc' | 'canary' | 'offline';

export type VerifiedUpdaterErrorCode =
  | 'invalid-manifest'
  | 'invalid-public-key'
  | 'invalid-signature'
  | 'invalid-timestamp'
  | 'expired-manifest'
  | 'downgrade-blocked'
  | 'invalid-rollback-authorization'
  | 'unsafe-path'
  | 'hash-mismatch'
  | 'size-mismatch'
  | 'unsafe-state'
  | 'backup-failed'
  | 'apply-failed'
  | 'rollback-failed';

export class VerifiedUpdaterError extends Error {
  readonly code: VerifiedUpdaterErrorCode;

  constructor(code: VerifiedUpdaterErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'VerifiedUpdaterError';
    this.code = code;
  }
}

export interface UpdateManifestPayload {
  version: string;
  publishedAt: string;
  expiresAt: string;
  artifactName: string;
  artifactSha256: string;
  artifactSizeBytes: number;
  channel: UpdateChannel;
  releaseNotes: string;
}

export interface SignedUpdateManifest extends UpdateManifestPayload {
  signatureBase64: string;
}

export interface RollbackAuthorizationPayload {
  targetVersion: string;
  currentVersion: string;
  artifactSha256: string;
  reason: string;
  authorizedBy: string;
  issuedAt: string;
  expiresAt: string;
}

export interface SignedRollbackAuthorization extends RollbackAuthorizationPayload {
  signatureBase64: string;
}

export interface ManifestVerificationResult {
  valid: true;
  version: string;
  channel: UpdateChannel;
  publishedAt: string;
  expiresAt: string;
  manifestSha256: string;
  artifactName: string;
  artifactSha256: string;
  artifactSizeBytes: number;
  downgradeBypassAuthorized: boolean;
  verifiedAt: string;
}

export interface SafePointCheckResult {
  safe: boolean;
  reason?: string;
}

export interface StagingReceipt {
  stagingId: string;
  version: string;
  channel: UpdateChannel;
  artifactName: string;
  sourcePath: string;
  stagedPath: string;
  artifactSha256: string;
  artifactSizeBytes: number;
  manifestSha256: string;
  stagedAt: string;
}

export interface RollbackResult {
  attempted: boolean;
  succeeded: boolean;
  backupId: string | null;
  restoreResult: BackupRestoreResult | null;
  rolledBackAt: string | null;
  error: string | null;
}

export interface VerifiedUpdateApplyResult {
  status: 'applied' | 'deferred' | 'rolled-back';
  applied: boolean;
  verification: ManifestVerificationResult;
  safePoint: SafePointCheckResult;
  stagingReceipt: StagingReceipt | null;
  backupManifest: BackupManifest | null;
  rollback: RollbackResult | null;
  failureReason: string | null;
  completedAt: string;
}
