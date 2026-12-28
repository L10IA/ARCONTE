/**
 * Contratos de E4-9: Registro único de artefactos direccionado por huella SHA-256 (§6.2, §20).
 */
export const artifactSchemaVersion = 1 as const;

export const artifactKinds = [
  'log',
  'trace',
  'screenshot',
  'video',
  'document',
  'report',
  'package',
  'diff',
  'dataset',
  'binary',
  'other',
] as const;

export type ArtifactKind = typeof artifactKinds[number];

export interface ArtifactRecord {
  id: string;
  sha256: string;
  byteSize: number;
  mimeType: string;
  kind: ArtifactKind;
  originalName: string;
  blobRelativePath: string;
  projectId: string | null;
  taskId: string | null;
  runId: string | null;
  sourceTag: string | null;
  createdAt: string;
  metadata?: Record<string, unknown>;
}

export interface StoreArtifactFromFileInput {
  filePath: string;
  kind: ArtifactKind;
  mimeType?: string;
  originalName?: string;
  projectId?: string | null;
  taskId?: string | null;
  runId?: string | null;
  sourceTag?: string | null;
  metadata?: Record<string, unknown>;
}

export interface StoreArtifactFromBytesInput {
  bytes: Uint8Array | Buffer;
  originalName: string;
  kind: ArtifactKind;
  mimeType?: string;
  projectId?: string | null;
  taskId?: string | null;
  runId?: string | null;
  sourceTag?: string | null;
  metadata?: Record<string, unknown>;
}

export interface StoreArtifactResult {
  artifact: ArtifactRecord;
  deduplicatedBlob: boolean;
}

export interface ArtifactQueryFilter {
  /** null selecciona solo registros sin proyecto. Omitir el campo consulta todos. */
  projectId?: string | null;
  taskId?: string;
  runId?: string;
  kind?: ArtifactKind;
  sha256?: string;
}

export interface ArtifactVerificationResult {
  id: string;
  valid: boolean;
  exists: boolean;
  expectedSha256: string;
  actualSha256: string | null;
  byteSize: number;
  actualByteSize: number | null;
  detail: string;
}

export interface ArtifactDeleteResult {
  deletedId: string;
  removedBlob: boolean;
  remainingBlobRefs: number;
}

export interface ArtifactPruneResult {
  scannedBlobs: number;
  removedOrphanBlobs: string[];
  reclaimedBytes: number;
}

export interface ArtifactRegistrySnapshot {
  schemaVersion: typeof artifactSchemaVersion;
  registryPath: string;
  updatedAt: string | null;
  totalRecords: number;
  uniqueBlobs: number;
  artifacts: ArtifactRecord[];
}

export type ArtifactErrorCode =
  | 'invalid-input'
  | 'not-found'
  | 'unsafe-path'
  | 'too-large'
  | 'integrity-mismatch'
  | 'incompatible-store';

export class ArtifactError extends Error {
  readonly code: ArtifactErrorCode;

  constructor(code: ArtifactErrorCode, message: string) {
    super(message);
    this.name = 'ArtifactError';
    this.code = code;
  }
}

export interface ArtifactRegistryApi {
  getSnapshot(): Promise<ArtifactRegistrySnapshot>;
  storeFromFile(input: StoreArtifactFromFileInput): Promise<StoreArtifactResult>;
  storeFromBytes(input: StoreArtifactFromBytesInput): Promise<StoreArtifactResult>;
  getArtifact(id: string): Promise<ArtifactRecord>;
  listArtifacts(filter?: ArtifactQueryFilter): Promise<ArtifactRecord[]>;
  readArtifactBytes(id: string): Promise<Buffer>;
  verifyArtifact(id: string): Promise<ArtifactVerificationResult>;
  deleteArtifact(id: string): Promise<ArtifactDeleteResult>;
  pruneOrphanBlobs(): Promise<ArtifactPruneResult>;
}

export interface DesktopStoreProjectArtifactInput extends Omit<StoreArtifactFromFileInput, 'filePath' | 'projectId'> { projectId: string; relativePath: string }
export interface DesktopArtifactRegistryApi {
  countByProject(projectId: string): Promise<{ projectId: string; count: number }>;
  getSnapshot(): Promise<ArtifactRegistrySnapshot>;
  listArtifacts(filter?: ArtifactQueryFilter): Promise<ArtifactRecord[]>;
  getArtifact(id: string): Promise<ArtifactRecord>;
  storeProjectFile(input: DesktopStoreProjectArtifactInput): Promise<StoreArtifactResult>;
  verifyArtifact(id: string): Promise<ArtifactVerificationResult>;
  deleteArtifact(id: string): Promise<ArtifactDeleteResult>;
  pruneOrphanBlobs(): Promise<ArtifactPruneResult>;
}
