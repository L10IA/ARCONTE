/**
 * Contratos de E7-4 (entregas coordinadas multi-repositorio) y E7-6
 * (coherencia ampliada sobre código, contenido, documentos, imágenes e instrucciones).
 */
export const coordinatedReleaseSchemaVersion = 1 as const;

export interface CoordinatedRepoSpec {
  repoId: string;
  repoPath: string;
  expectedBranch?: string;
  expectedCommitSha?: string;
  requiredClean?: boolean;
  artifactPaths?: string[];
  contractVersion?: string;
  dependsOnContracts?: Record<string, string>;
}

export interface CreateCoordinatedDeliverySetInput {
  releaseId: string;
  name: string;
  version: string;
  repos: CoordinatedRepoSpec[];
  notes?: string;
}

export interface CoordinatedRepoPin {
  repoId: string;
  repoPath: string;
  branch: string;
  commitSha: string;
  dirty: boolean;
  artifactSha256s: Record<string, string>;
  contractVersion: string | null;
  dependsOnContracts: Record<string, string>;
  capturedAt: string;
}

export interface CoordinatedCompatibilityConflict {
  kind:
    | 'dirty-repo'
    | 'commit-moved'
    | 'branch-mismatch'
    | 'missing-artifact'
    | 'artifact-mismatch'
    | 'contract-incompatible'
    | 'unsafe-repo';
  repoId: string;
  detail: string;
}

export interface CoordinatedCompatibilityResult {
  releaseId: string;
  version: string;
  compatible: boolean;
  verifiedAt: string;
  conflicts: CoordinatedCompatibilityConflict[];
  summary: string;
}

export interface CoordinatedDeliverySet {
  schemaVersion: typeof coordinatedReleaseSchemaVersion;
  id: string;
  name: string;
  version: string;
  createdAt: string;
  updatedAt: string;
  repos: CoordinatedRepoPin[];
  lastCompatibility: CoordinatedCompatibilityResult | null;
  notes: string | null;
}

export type ExtendedCoherenceAssetKind =
  | 'code'
  | 'content'
  | 'document'
  | 'image'
  | 'instruction';

export interface ExtendedCoherenceAsset {
  id: string;
  kind: ExtendedCoherenceAssetKind;
  relativePath: string;
  expectedVersion?: string;
  expectedMinWidth?: number;
  expectedMinHeight?: number;
  referencedIds?: string[];
}

export interface EvaluateExtendedCoherenceInput {
  scopeId: string;
  rootDir: string;
  expectedVersion?: string;
  assets: ExtendedCoherenceAsset[];
}

export interface ExtendedCoherenceDivergence {
  kind:
    | 'missing-asset'
    | 'unsafe-asset'
    | 'corrupt-image'
    | 'image-bounds'
    | 'version-mismatch'
    | 'broken-reference';
  assetId: string;
  assetKind: ExtendedCoherenceAssetKind;
  detail: string;
}

export interface ExtendedCoherenceReport {
  schemaVersion: typeof coordinatedReleaseSchemaVersion;
  id: string;
  scopeId: string;
  evaluatedAt: string;
  rootDir: string;
  coherent: boolean;
  assetCount: number;
  assetSha256s: Record<string, string>;
  divergences: ExtendedCoherenceDivergence[];
  summary: string;
}

export interface CoordinatedReleaseSnapshot {
  schemaVersion: typeof coordinatedReleaseSchemaVersion;
  statePath: string;
  updatedAt: string;
  deliverySets: CoordinatedDeliverySet[];
  coherenceReports: ExtendedCoherenceReport[];
}

export type CoordinatedReleaseErrorCode =
  | 'invalid-input'
  | 'unsafe-path'
  | 'not-found'
  | 'git-error'
  | 'incompatible-store';

export class CoordinatedReleaseError extends Error {
  readonly code: CoordinatedReleaseErrorCode;

  constructor(code: CoordinatedReleaseErrorCode, message: string) {
    super(message);
    this.name = 'CoordinatedReleaseError';
    this.code = code;
  }
}
export interface DesktopCoordinatedRepoSpec extends Omit<CoordinatedRepoSpec, 'repoPath'> { projectId: string }
export interface DesktopCreateCoordinatedDeliverySetInput extends Omit<CreateCoordinatedDeliverySetInput, 'repos'> { repos: DesktopCoordinatedRepoSpec[] }
export interface DesktopEvaluateExtendedCoherenceInput extends Omit<EvaluateExtendedCoherenceInput, 'rootDir'> { projectId: string }
export interface CoordinatedReleaseApi {
  getSnapshot(): Promise<CoordinatedReleaseSnapshot>;
  createCoordinatedDeliverySet(input: DesktopCreateCoordinatedDeliverySetInput): Promise<CoordinatedDeliverySet>;
  verifyCoordinatedCompatibility(releaseId: string): Promise<CoordinatedCompatibilityResult>;
  evaluateExtendedCoherence(input: DesktopEvaluateExtendedCoherenceInput): Promise<ExtendedCoherenceReport>;
}
