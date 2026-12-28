export type CapabilityAvailability =
  | 'verified'
  | 'available-unverified'
  | 'unavailable'
  | 'needs-user-login'
  | 'unsupported';

export interface CapabilityInspection {
  schemaVersion: 1;
  id: string;
  availability: CapabilityAvailability;
  detail: string;
}

export const capabilityUiExtensionPoints = [
  'document-action',
  'panel',
  'command',
  'viewer',
  'editor',
  'workflow-tool',
] as const;

export type CapabilityUiExtensionPoint = typeof capabilityUiExtensionPoints[number];

export type CapabilitySourceOriginKind =
  | 'local-workspace'
  | 'git-repository'
  | 'archive-file'
  | 'built-in-forge'
  | 'imported-untrusted';

export interface CapabilityIdentity {
  id: string;
  version: string;
  arconteContractVersion: string;
  name?: string;
}

export interface CapabilityProvenance {
  sourceKind: CapabilitySourceOriginKind;
  location: string;
  commitOrHash: string;
  adaptationMethod: string;
  authors: string[];
  binaryAnalysisOnly?: boolean;
}

export interface CapabilityDependencyLicense {
  name: string;
  version: string;
  license: string;
  sha256?: string;
}

export interface CapabilityLicensing {
  spdxExpression: string;
  notices: string[];
  attributionPreserved: boolean;
  dependencies: CapabilityDependencyLicense[];
  compatibilityResolved: boolean;
  compatibilityNotes?: string;
}

export interface CapabilityRuntimeSpec {
  entrypoint: string;
  engine: 'node' | 'powershell' | 'cscript' | 'python' | 'native' | 'wasm';
  platforms: string[];
  runtimeVersionRange: string;
  compatibleDependencies: Record<string, string>;
}

export type CapabilityActionEffect =
  | 'read-project-files'
  | 'write-declared-output'
  | 'process-execution'
  | 'network-allowlisted'
  | 'ui-extension';

export interface CapabilityActionSpec {
  id: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  effects: CapabilityActionEffect[];
}

export interface CapabilityPermissionsSpec {
  files: string[];
  processes: string[];
  network: string[];
  accounts: string[];
  allowPrivilegeEscalation: false;
  allowPowerControl: false;
}

export interface CapabilityUiSpec {
  extensionPoints: CapabilityUiExtensionPoint[];
  associatedDocuments: string[];
  injectsIntoPrivilegedRenderer: false;
}

export interface CapabilityQaEvidenceRef {
  examinedVersion: string;
  examinedPackageSha256: string;
  runId: string;
  passed: boolean;
  mandatoryChecksPassed: boolean;
  artifactSha256s: Record<string, string>;
  notes?: string;
}

export interface CapabilityLifecycleSpec {
  migrations: string[];
  disableStrategy: string;
  rollbackStrategy: string;
  previousSafeVersion: string | null;
}

export interface CapabilityDistributionSpec {
  updatePolicy: 'manual-approval' | 'pinned-release' | 'disabled';
  packageFiles: string[];
  packageSha256: string;
  fileSha256s: Record<string, string>;
}

/** Esquema mínimo obligatorio de manifiesto de capacidad (§13.5, 10 bloques). */
export interface CapabilityManifest {
  schemaVersion: 1;
  identity: CapabilityIdentity;
  provenance: CapabilityProvenance;
  licensing: CapabilityLicensing;
  runtime: CapabilityRuntimeSpec;
  actions: CapabilityActionSpec[];
  permissions: CapabilityPermissionsSpec;
  uiExtensions: CapabilityUiSpec;
  qaEvidence: CapabilityQaEvidenceRef;
  lifecycle: CapabilityLifecycleSpec;
  distribution: CapabilityDistributionSpec;
}

export type LicenseClassification =
  | 'permissive'
  | 'copyleft'
  | 'missing'
  | 'unknown'
  | 'proprietary-or-restricted';

export type LicenseIssueKind =
  | 'missing-license'
  | 'copyleft-unresolved'
  | 'unknown-license'
  | 'proprietary-or-restricted'
  | 'dependency-license-blocked'
  | 'missing-attribution'
  | 'missing-provenance'
  | 'binary-analysis-not-license';

export interface LicenseEvaluationIssue {
  kind: LicenseIssueKind;
  target: string;
  detail: string;
}

export interface LicenseEvaluationResult {
  canResearch: boolean;
  canDistribute: boolean;
  distributionBlocked: boolean;
  classification: LicenseClassification;
  issues: LicenseEvaluationIssue[];
  preservedNotices: string[];
}

export type CapabilityReleaseStatus =
  | 'research-only'
  | 'draft'
  | 'verified'
  | 'active'
  | 'disabled'
  | 'revoked';

export interface CapabilityReleaseRecord {
  manifest: CapabilityManifest;
  registeredPackageDir: string;
  status: CapabilityReleaseStatus;
  licenseEvaluation: LicenseEvaluationResult;
  registeredAt: string;
  updatedAt: string;
  approvedBy: string | null;
  approvedAt: string | null;
  /** Sello de la configuración de ejecución aprobado en la activación. */
  activationSha256?: string;
  /** Vincula la activación con la aprobación humana exacta registrada en E6-6. */
  verification?: { approvalId: string; approvalSha256: string };
  statusReason: string | null;
}

export interface CapabilityEntrySummary {
  id: string;
  name: string;
  activeVersion: string | null;
  previousActiveVersion: string | null;
  status: CapabilityReleaseStatus;
  releases: CapabilityReleaseRecord[];
  /** Registros persistidos que no validan y quedan excluidos de la ejecución. */
  invalidReleases?: Array<{ version: string | null; statusReason: string }>;
}

export interface CapabilityRegistrySnapshot {
  schemaVersion: 1;
  statePath: string;
  updatedAt: string;
  capabilities: CapabilityEntrySummary[];
}

export interface PackageDigestResult {
  packageSha256: string;
  fileSha256s: Record<string, string>;
  totalBytes: number;
}

export interface DiskVerificationResult {
  intact: boolean;
  expectedSha256: string;
  actualSha256: string | null;
  mismatchedFiles: string[];
  missingFiles: string[];
}

export type CapabilityManifestErrorCode =
  | 'invalid-manifest'
  | 'unsafe-path'
  | 'hash-mismatch'
  | 'license-blocked'
  | 'qa-required'
  | 'not-found'
  | 'invalid-transition'
  | 'incompatible-store';

export class CapabilityManifestError extends Error {
  readonly code: CapabilityManifestErrorCode;

  constructor(code: CapabilityManifestErrorCode, message: string) {
    super(message);
    this.name = 'CapabilityManifestError';
    this.code = code;
  }
}
