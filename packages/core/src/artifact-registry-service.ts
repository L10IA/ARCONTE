import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, renameSync, unlinkSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import {
  ArtifactError,
  artifactKinds,
  artifactSchemaVersion,
  type ArtifactDeleteResult,
  type ArtifactKind,
  type ArtifactPruneResult,
  type ArtifactQueryFilter,
  type ArtifactRecord,
  type ArtifactRegistryApi,
  type ArtifactRegistrySnapshot,
  type ArtifactVerificationResult,
  type StoreArtifactFromBytesInput,
  type StoreArtifactFromFileInput,
  type StoreArtifactResult,
} from '../../contracts/src/artifact.ts';
import { assertPlainDirectory, maxProjectStateBytes, writeProjectState } from '../../storage/src/acp-workspace-store.ts';
import {
  assertNoSymlinkSegments,
  copyFileAtomicByFd,
  ensurePlainDirectory,
  hashAndReadBoundedFileByFd,
  hashBoundedFileByFd,
  isLocalAbsolutePath,
  isPathWithinRoot,
  readBoundedFileByFd,
  writeBytesAtomic,
} from './security-primitives.ts';

const STATE_FORMAT = 'arconte-artifact-registry' as const;
const MAX_ARTIFACT_BYTES = 128 * 1024 * 1024;
const SHA256_RE = /^[0-9a-f]{64}$/;
const KIND_SET = new Set<string>(artifactKinds);

interface PersistedArtifactRegistry {
  format: typeof STATE_FORMAT;
  version: 1;
  updatedAt: string | null;
  artifacts: ArtifactRecord[];
}

export interface ArtifactRegistryServiceOptions {
  now?: () => Date;
  maxArtifactBytes?: number;
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

function normalizeRelPosix(relPath: string): string {
  return relPath.replace(/\\/g, '/');
}

function pathKey(relPath: string): string {
  const norm = normalizeRelPosix(relPath);
  return process.platform === 'win32' ? norm.toLowerCase() : norm;
}

function isValidOptionalTag(value: unknown): value is string | null | undefined {
  return value === undefined || value === null || (typeof value === 'string' && !/[\0\r\n]/.test(value));
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertSafeDir(dirPath: string): void {
  try {
    assertNoSymlinkSegments(dirPath, { allowMissingSuffix: false });
    assertPlainDirectory(dirPath);
  } catch (error) {
    throw new ArtifactError(
      'unsafe-path',
      error instanceof Error ? error.message : 'Directorio de artefactos inseguro.',
    );
  }
}

export class ArtifactRegistryService implements ArtifactRegistryApi {
  readonly dataRoot: string;
  readonly artifactsRoot: string;
  readonly blobsDir: string;
  readonly registryPath: string;

  private readonly now: () => Date;
  private readonly maxArtifactBytes: number;

  constructor(dataRoot: string, options: ArtifactRegistryServiceOptions = {}) {
    if (
      typeof dataRoot !== 'string' ||
      !isLocalAbsolutePath(dataRoot.trim()) ||
      /[\0\r\n]/.test(dataRoot) ||
      dataRoot.trim().split(/[/\\]+/).includes('..')
    ) {
      throw new ArtifactError('unsafe-path', 'ArtifactRegistryService requiere una ruta dataRoot local y absoluta.');
    }
    const rawRoot = dataRoot.trim();
    const resolvedRoot = resolve(rawRoot);
    try {
      assertNoSymlinkSegments(rawRoot, { allowMissingSuffix: true });
      assertNoSymlinkSegments(resolvedRoot, { allowMissingSuffix: true });
      ensurePlainDirectory(resolvedRoot);
    } catch (error) {
      throw new ArtifactError(
        'unsafe-path',
        `dataRoot inseguro: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (
      options.maxArtifactBytes !== undefined &&
      (!Number.isInteger(options.maxArtifactBytes) || options.maxArtifactBytes < 1 || options.maxArtifactBytes > MAX_ARTIFACT_BYTES)
    ) {
      throw new ArtifactError('invalid-input', 'maxArtifactBytes debe ser un entero positivo dentro del límite.');
    }

    this.dataRoot = resolvedRoot;
    this.now = options.now ?? (() => new Date());
    this.maxArtifactBytes = options.maxArtifactBytes ?? MAX_ARTIFACT_BYTES;
    this.artifactsRoot = join(this.dataRoot, 'artifacts');
    this.blobsDir = join(this.artifactsRoot, 'blobs');
    this.registryPath = join(this.artifactsRoot, 'registry-v1.json');

    try {
      ensurePlainDirectory(this.artifactsRoot);
      ensurePlainDirectory(this.blobsDir);
    } catch (error) {
      throw new ArtifactError(
        'unsafe-path',
        `No se pudieron preparar los directorios de artefactos: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private defaultState(): PersistedArtifactRegistry {
    return {
      format: STATE_FORMAT,
      version: 1,
      updatedAt: null,
      artifacts: [],
    };
  }

  private resolveBlobPath(blobRelativePath: string): string {
    if (
      typeof blobRelativePath !== 'string' ||
      !blobRelativePath.trim() ||
      /[\0\r\n:]/.test(blobRelativePath) ||
      isAbsolute(blobRelativePath) ||
      blobRelativePath.split(/[/\\]+/).includes('..')
    ) {
      throw new ArtifactError('incompatible-store', 'blobRelativePath inválido.');
    }
    const candidate = resolve(this.blobsDir, blobRelativePath);
    if (!isPathWithinRoot(this.blobsDir, candidate, { allowRoot: false })) {
      throw new ArtifactError('unsafe-path', 'blobRelativePath escapa de blobsDir.');
    }
    return candidate;
  }

  private isValidStoredRecord(entry: unknown): entry is ArtifactRecord {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
    const rec = entry as Partial<ArtifactRecord>;
    if (
      typeof rec.id !== 'string' ||
      rec.id.trim().length === 0 ||
      typeof rec.sha256 !== 'string' ||
      !SHA256_RE.test(rec.sha256) ||
      typeof rec.byteSize !== 'number' ||
      !Number.isInteger(rec.byteSize) ||
      rec.byteSize < 0 ||
      typeof rec.mimeType !== 'string' ||
      rec.mimeType.trim().length === 0 ||
      /[\0\r\n]/.test(rec.mimeType) ||
      typeof rec.kind !== 'string' ||
      !KIND_SET.has(rec.kind) ||
      typeof rec.originalName !== 'string' ||
      rec.originalName.trim().length === 0 ||
      typeof rec.blobRelativePath !== 'string' ||
      rec.blobRelativePath !== `${rec.sha256.slice(0, 2)}/${rec.sha256}.blob` ||
      typeof rec.createdAt !== 'string' ||
      rec.createdAt.trim().length === 0 ||
      !Number.isFinite(Date.parse(rec.createdAt)) ||
      !isValidOptionalTag(rec.projectId) ||
      !isValidOptionalTag(rec.taskId) ||
      !isValidOptionalTag(rec.runId) ||
      !isValidOptionalTag(rec.sourceTag) ||
      (rec.metadata !== undefined && !isPlainRecord(rec.metadata))
    ) {
      return false;
    }
    try {
      this.resolveBlobPath(rec.blobRelativePath);
      return true;
    } catch {
      return false;
    }
  }

  private ensureDirs(): void {
    assertSafeDir(this.dataRoot);
    assertSafeDir(this.artifactsRoot);
    assertSafeDir(this.blobsDir);
  }

  private loadState(): PersistedArtifactRegistry {
    this.ensureDirs();
    let rawBuffer: Buffer;
    try {
      rawBuffer = readBoundedFileByFd(this.registryPath, maxProjectStateBytes, {
        projectRoot: this.artifactsRoot,
      });
    } catch (error) {
      const code = errorCode(error);
      if (code === 'ENOENT') {
        return this.defaultState();
      }
      if (code === 'ERR_FILE_TOO_LARGE') {
        throw new ArtifactError('incompatible-store', 'El índice de artefactos excede el tamaño máximo permitido.');
      }
      throw new ArtifactError(
        'unsafe-path',
        `Índice de artefactos inseguro: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBuffer.toString('utf8'));
    } catch (error) {
      throw new ArtifactError(
        'incompatible-store',
        `Registro de artefactos ilegible: ${error instanceof Error ? error.message : 'JSON inválido'}.`,
      );
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new ArtifactError('incompatible-store', 'Registro de artefactos incompatible.');
    }
    const candidate = parsed as Partial<PersistedArtifactRegistry>;
    if (
      candidate.format !== STATE_FORMAT ||
      candidate.version !== 1 ||
      !Array.isArray(candidate.artifacts) ||
      (candidate.updatedAt !== null && (typeof candidate.updatedAt !== 'string' || !Number.isFinite(Date.parse(candidate.updatedAt))))
    ) {
      throw new ArtifactError('incompatible-store', 'Formato de registro de artefactos incompatible.');
    }
    const seenIds = new Set<string>();
    for (const item of candidate.artifacts) {
      if (!this.isValidStoredRecord(item) || seenIds.has(item.id)) {
        throw new ArtifactError('incompatible-store', 'Registro de artefacto inválido o duplicado en registry-v1.json.');
      }
      seenIds.add(item.id);
    }
    return {
      format: STATE_FORMAT,
      version: 1,
      updatedAt: candidate.updatedAt ?? null,
      artifacts: candidate.artifacts,
    };
  }

  private saveState(state: PersistedArtifactRegistry): void {
    this.ensureDirs();
    state.updatedAt = this.nowIso();
    writeProjectState(this.registryPath, state);
  }

  private validateCommonInput(
    input: {
      kind: ArtifactKind;
      mimeType?: string;
      projectId?: string | null;
      taskId?: string | null;
      runId?: string | null;
      sourceTag?: string | null;
      metadata?: Record<string, unknown>;
    },
  ): string {
    if (typeof input.kind !== 'string' || !KIND_SET.has(input.kind)) {
      throw new ArtifactError('invalid-input', `Tipo de artefacto inválido: ${String(input.kind)}.`);
    }
    const mime = input.mimeType === undefined ? 'application/octet-stream' : typeof input.mimeType === 'string' ? input.mimeType.trim() : '';
    if (!mime || /[\0\r\n]/.test(mime)) {
      throw new ArtifactError('invalid-input', 'mimeType inválido.');
    }
    if (
      !isValidOptionalTag(input.projectId) ||
      !isValidOptionalTag(input.taskId) ||
      !isValidOptionalTag(input.runId) ||
      !isValidOptionalTag(input.sourceTag)
    ) {
      throw new ArtifactError('invalid-input', 'Identificadores opcionales inválidos en metadatos del artefacto.');
    }
    if (input.metadata !== undefined && !isPlainRecord(input.metadata)) {
      throw new ArtifactError('invalid-input', 'metadata debe ser un objeto plano.');
    }
    return mime;
  }

  private sanitizeOriginalName(name: string): string {
    if (typeof name !== 'string' || !name.trim() || /[\0\r\n]/.test(name)) {
      throw new ArtifactError('invalid-input', 'originalName es obligatorio y no admite caracteres de control.');
    }
    const clean = basename(name.trim());
    if (!clean || clean === '.' || clean === '..') {
      throw new ArtifactError('invalid-input', 'originalName inválido.');
    }
    return clean;
  }

  private blobLocationForHash(sha256: string): { blobRelativePath: string; blobAbsPath: string } {
    const shard = sha256.slice(0, 2);
    const blobRelativePath = `${shard}/${sha256}.blob`;
    const blobAbsPath = this.resolveBlobPath(blobRelativePath);
    return { blobRelativePath, blobAbsPath };
  }

  private existingBlobMatches(blobAbsPath: string, expectedSha256: string, expectedBytes: number): boolean {
    if (!existsSync(blobAbsPath)) return false;
    try {
      assertNoSymlinkSegments(blobAbsPath);
      const st = lstatSync(blobAbsPath);
      if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size !== expectedBytes) {
        return false;
      }
      const { sha256, size } = hashBoundedFileByFd(blobAbsPath, this.maxArtifactBytes, {
        projectRoot: this.blobsDir,
      });
      return sha256 === expectedSha256 && size === expectedBytes;
    } catch {
      return false;
    }
  }

  async getSnapshot(): Promise<ArtifactRegistrySnapshot> {
    const state = this.loadState();
    const uniqueHashes = new Set(state.artifacts.map(a => a.sha256));
    return {
      schemaVersion: artifactSchemaVersion,
      registryPath: this.registryPath,
      updatedAt: state.updatedAt,
      totalRecords: state.artifacts.length,
      uniqueBlobs: uniqueHashes.size,
      artifacts: structuredClone(state.artifacts),
    };
  }

  async storeFromFile(input: StoreArtifactFromFileInput): Promise<StoreArtifactResult> {
    if (!input || typeof input !== 'object') {
      throw new ArtifactError('invalid-input', 'Entrada obligatoria en storeFromFile.');
    }
    const mimeType = this.validateCommonInput(input);
    if (
      typeof input.filePath !== 'string' ||
      !isLocalAbsolutePath(input.filePath.trim()) ||
      /[\0\r\n]/.test(input.filePath) ||
      input.filePath.trim().split(/[/\\]+/).includes('..')
    ) {
      throw new ArtifactError('unsafe-path', 'filePath debe ser una ruta local absoluta válida sin traversal ni UNC.');
    }
    const resolvedSrc = resolve(input.filePath.trim());
    let stat: ReturnType<typeof lstatSync>;
    try {
      assertNoSymlinkSegments(resolvedSrc);
      stat = lstatSync(resolvedSrc);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        throw new ArtifactError('not-found', `Archivo origen no encontrado: ${resolvedSrc}`);
      }
      throw new ArtifactError(
        'unsafe-path',
        `Ruta origen insegura: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
      throw new ArtifactError('unsafe-path', 'El archivo origen debe ser un archivo regular único sin enlaces.');
    }

    let size: number;
    let sha256: string;
    try {
      const hashed = hashBoundedFileByFd(resolvedSrc, this.maxArtifactBytes);
      size = hashed.size;
      sha256 = hashed.sha256;
    } catch (error) {
      const code = errorCode(error);
      if (code === 'ERR_FILE_TOO_LARGE') {
        throw new ArtifactError('too-large', `El artefacto excede el límite de ${this.maxArtifactBytes} bytes.`);
      }
      if (code === 'ENOENT') {
        throw new ArtifactError('not-found', `Archivo origen no encontrado: ${resolvedSrc}`);
      }
      throw new ArtifactError(
        'unsafe-path',
        error instanceof Error ? error.message : 'No se pudo leer el archivo origen de forma segura.',
      );
    }

    const originalName = this.sanitizeOriginalName(input.originalName ?? basename(resolvedSrc));
    const state = this.loadState();
    const { blobRelativePath, blobAbsPath } = this.blobLocationForHash(sha256);
    try {
      ensurePlainDirectory(dirname(blobAbsPath));
    } catch (error) {
      throw new ArtifactError(
        'unsafe-path',
        `Subdirectorio de blob inseguro: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    let deduplicatedBlob = false;
    if (this.existingBlobMatches(blobAbsPath, sha256, size)) {
      deduplicatedBlob = true;
    } else {
      const tmpPath = `${blobAbsPath}.stage-${randomUUID()}`;
      try {
        copyFileAtomicByFd(resolvedSrc, tmpPath, this.maxArtifactBytes);
        const verified = hashBoundedFileByFd(tmpPath, this.maxArtifactBytes, {
          projectRoot: this.blobsDir,
        });
        if (verified.sha256 !== sha256 || verified.size !== size) {
          throw new ArtifactError('integrity-mismatch', 'El archivo origen cambió durante el almacenamiento del blob.');
        }
        assertNoSymlinkSegments(dirname(blobAbsPath));
        if (existsSync(blobAbsPath)) {
          assertNoSymlinkSegments(blobAbsPath);
          const existingStat = lstatSync(blobAbsPath);
          if (!existingStat.isFile() || existingStat.isSymbolicLink() || existingStat.nlink !== 1) {
            throw new ArtifactError('unsafe-path', 'El destino del blob existente no es un archivo regular único.');
          }
        }
        renameSync(tmpPath, blobAbsPath);
      } catch (error) {
        try {
          if (existsSync(tmpPath)) unlinkSync(tmpPath);
        } catch {
          // ignore cleanup failure
        }
        if (error instanceof ArtifactError) {
          throw error;
        }
        if (errorCode(error) === 'ERR_FILE_TOO_LARGE') {
          throw new ArtifactError('too-large', `El artefacto creció por encima de ${this.maxArtifactBytes} bytes.`);
        }
        throw new ArtifactError(
          'unsafe-path',
          error instanceof Error ? error.message : 'Error copiando el blob del artefacto.',
        );
      }
    }

    const record: ArtifactRecord = {
      id: `art-${randomUUID()}`,
      sha256,
      byteSize: size,
      mimeType,
      kind: input.kind,
      originalName,
      blobRelativePath,
      projectId: input.projectId ?? null,
      taskId: input.taskId ?? null,
      runId: input.runId ?? null,
      sourceTag: input.sourceTag ?? null,
      createdAt: this.nowIso(),
      ...(input.metadata ? { metadata: structuredClone(input.metadata) } : {}),
    };

    state.artifacts.push(record);
    this.saveState(state);
    return { artifact: structuredClone(record), deduplicatedBlob };
  }

  async storeFromBytes(input: StoreArtifactFromBytesInput): Promise<StoreArtifactResult> {
    if (!input || typeof input !== 'object' || !(input.bytes instanceof Uint8Array)) {
      throw new ArtifactError('invalid-input', 'storeFromBytes requiere bytes (Uint8Array o Buffer).');
    }
    const mimeType = this.validateCommonInput(input);
    const originalName = this.sanitizeOriginalName(input.originalName);
    const buf = Buffer.isBuffer(input.bytes) ? input.bytes : Buffer.from(input.bytes);
    if (buf.length > this.maxArtifactBytes) {
      throw new ArtifactError('too-large', `El artefacto excede el límite de ${this.maxArtifactBytes} bytes.`);
    }

    const sha256 = createHash('sha256').update(buf).digest('hex');
    const state = this.loadState();
    const { blobRelativePath, blobAbsPath } = this.blobLocationForHash(sha256);
    try {
      ensurePlainDirectory(dirname(blobAbsPath));
    } catch (error) {
      throw new ArtifactError(
        'unsafe-path',
        `Subdirectorio de blob inseguro: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    let deduplicatedBlob = false;
    if (this.existingBlobMatches(blobAbsPath, sha256, buf.length)) {
      deduplicatedBlob = true;
    } else {
      try {
        writeBytesAtomic(blobAbsPath, buf);
      } catch (error) {
        throw new ArtifactError(
          'unsafe-path',
          error instanceof Error ? error.message : 'Error escribiendo el blob del artefacto.',
        );
      }
    }

    const record: ArtifactRecord = {
      id: `art-${randomUUID()}`,
      sha256,
      byteSize: buf.length,
      mimeType,
      kind: input.kind,
      originalName,
      blobRelativePath,
      projectId: input.projectId ?? null,
      taskId: input.taskId ?? null,
      runId: input.runId ?? null,
      sourceTag: input.sourceTag ?? null,
      createdAt: this.nowIso(),
      ...(input.metadata ? { metadata: structuredClone(input.metadata) } : {}),
    };

    state.artifacts.push(record);
    this.saveState(state);
    return { artifact: structuredClone(record), deduplicatedBlob };
  }

  async getArtifact(id: string): Promise<ArtifactRecord> {
    if (typeof id !== 'string' || !id.trim()) {
      throw new ArtifactError('invalid-input', 'id de artefacto inválido.');
    }
    const state = this.loadState();
    const found = state.artifacts.find(item => item.id === id);
    if (!found) {
      throw new ArtifactError('not-found', `Artefacto no encontrado: ${id}`);
    }
    return structuredClone(found);
  }

  async countByProject(projectId: string): Promise<{ projectId: string; count: number }> {
    if (typeof projectId !== 'string' || !projectId || projectId.trim() !== projectId) {
      throw new ArtifactError('invalid-input', 'Selecciona un proyecto válido para consultar el recuento.');
    }
    const count = this.loadState().artifacts.reduce((n, row) => n + Number(row.projectId === projectId), 0);
    return { projectId, count };
  }

  async listArtifacts(filter: ArtifactQueryFilter = {}): Promise<ArtifactRecord[]> {
    const state = this.loadState();
    const filtered = state.artifacts.filter(item => {
      if (filter.projectId !== undefined && item.projectId !== filter.projectId) return false;
      if (filter.taskId !== undefined && item.taskId !== filter.taskId) return false;
      if (filter.runId !== undefined && item.runId !== filter.runId) return false;
      if (filter.kind !== undefined && item.kind !== filter.kind) return false;
      if (filter.sha256 !== undefined && item.sha256.toLowerCase() !== filter.sha256.toLowerCase()) return false;
      return true;
    });
    filtered.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    return structuredClone(filtered);
  }

  async verifyArtifact(id: string): Promise<ArtifactVerificationResult> {
    const record = await this.getArtifact(id);
    const absBlob = this.resolveBlobPath(record.blobRelativePath);

    try {
      assertNoSymlinkSegments(absBlob);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        return {
          id: record.id,
          valid: false,
          exists: false,
          expectedSha256: record.sha256,
          actualSha256: null,
          byteSize: record.byteSize,
          actualByteSize: null,
          detail: 'El blob del artefacto no existe en almacenamiento.',
        };
      }
      return {
        id: record.id,
        valid: false,
        exists: true,
        expectedSha256: record.sha256,
        actualSha256: null,
        byteSize: record.byteSize,
        actualByteSize: null,
        detail: `Blob inseguro: ${error instanceof Error ? error.message : String(error)}`,
      };
    }

    try {
      const st = lstatSync(absBlob);
      if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1) {
        return {
          id: record.id,
          valid: false,
          exists: true,
          expectedSha256: record.sha256,
          actualSha256: null,
          byteSize: record.byteSize,
          actualByteSize: null,
          detail: 'El blob no es un archivo regular único.',
        };
      }
      const { size, sha256 } = hashBoundedFileByFd(absBlob, this.maxArtifactBytes, {
        projectRoot: this.blobsDir,
      });
      const valid = sha256 === record.sha256 && size === record.byteSize;
      return {
        id: record.id,
        valid,
        exists: true,
        expectedSha256: record.sha256,
        actualSha256: sha256,
        byteSize: record.byteSize,
        actualByteSize: size,
        detail: valid
          ? `Integridad SHA-256 verificada (${sha256.slice(0, 12)}...).`
          : 'Desajuste de SHA-256 o tamaño respecto al índice de artefactos.',
      };
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        return {
          id: record.id,
          valid: false,
          exists: false,
          expectedSha256: record.sha256,
          actualSha256: null,
          byteSize: record.byteSize,
          actualByteSize: null,
          detail: 'El blob del artefacto no existe en almacenamiento.',
        };
      }
      return {
        id: record.id,
        valid: false,
        exists: true,
        expectedSha256: record.sha256,
        actualSha256: null,
        byteSize: record.byteSize,
        actualByteSize: null,
        detail: `No se pudo verificar el blob: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  async readArtifactBytes(id: string): Promise<Buffer> {
    const record = await this.getArtifact(id);
    const absBlob = this.resolveBlobPath(record.blobRelativePath);

    let st: ReturnType<typeof lstatSync>;
    try {
      assertNoSymlinkSegments(absBlob);
      st = lstatSync(absBlob);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        throw new ArtifactError('not-found', `Blob del artefacto ausente: ${record.id}`);
      }
      throw new ArtifactError(
        'unsafe-path',
        `Ruta de blob insegura: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1) {
      throw new ArtifactError('unsafe-path', 'El blob debe ser un archivo regular único sin enlaces.');
    }

    let content: Buffer;
    let sha256: string;
    try {
      const res = hashAndReadBoundedFileByFd(absBlob, this.maxArtifactBytes, {
        projectRoot: this.blobsDir,
      });
      content = res.content;
      sha256 = res.sha256;
    } catch (error) {
      if (errorCode(error) === 'ERR_FILE_TOO_LARGE') {
        throw new ArtifactError('too-large', 'El blob supera el tamaño máximo permitido.');
      }
      if (errorCode(error) === 'ENOENT') {
        throw new ArtifactError('not-found', `Blob del artefacto ausente: ${record.id}`);
      }
      throw new ArtifactError(
        'unsafe-path',
        error instanceof Error ? error.message : 'No se pudo leer el blob del artefacto.',
      );
    }

    if (sha256 !== record.sha256 || content.length !== record.byteSize) {
      throw new ArtifactError(
        'integrity-mismatch',
        `Integridad comprometida en artefacto ${record.id}: esperado ${record.sha256}, obtenido ${sha256}.`,
      );
    }
    return content;
  }

  async deleteArtifact(id: string): Promise<ArtifactDeleteResult> {
    if (typeof id !== 'string' || !id.trim()) {
      throw new ArtifactError('invalid-input', 'id de artefacto inválido.');
    }
    const state = this.loadState();
    const idx = state.artifacts.findIndex(item => item.id === id);
    if (idx === -1) {
      throw new ArtifactError('not-found', `Artefacto no encontrado: ${id}`);
    }
    const [removed] = state.artifacts.splice(idx, 1);
    const targetHash = removed!.sha256;
    const remainingBlobRefs = state.artifacts.filter(item => item.sha256 === targetHash).length;
    this.saveState(state);

    let removedBlob = false;
    if (remainingBlobRefs === 0) {
      const absBlob = this.resolveBlobPath(removed!.blobRelativePath);
      if (existsSync(absBlob)) {
        let st: ReturnType<typeof lstatSync>;
        try {
          assertNoSymlinkSegments(absBlob);
          st = lstatSync(absBlob);
        } catch (error) {
          if (errorCode(error) === 'ENOENT') {
            return {
              deletedId: id,
              removedBlob: false,
              remainingBlobRefs,
            };
          }
          throw new ArtifactError(
            'unsafe-path',
            `Blob huérfano inseguro: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1) {
          throw new ArtifactError('unsafe-path', 'El blob huérfano no es un archivo regular único.');
        }
        unlinkSync(absBlob);
        removedBlob = true;
      }
    }
    return {
      deletedId: id,
      removedBlob,
      remainingBlobRefs,
    };
  }

  async pruneOrphanBlobs(): Promise<ArtifactPruneResult> {
    const state = this.loadState();
    const referencedRelPaths = new Set(state.artifacts.map(item => pathKey(item.blobRelativePath)));
    let scannedBlobs = 0;
    let reclaimedBytes = 0;
    const removedOrphanBlobs: string[] = [];

    const walk = (dir: string) => {
      if (!existsSync(dir)) return;
      try {
        assertNoSymlinkSegments(dir);
      } catch (error) {
        throw new ArtifactError(
          'unsafe-path',
          `Subdirectorio inseguro dentro de blobs: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isSymbolicLink()) {
          throw new ArtifactError('unsafe-path', `Enlace simbólico detectado dentro de blobs: ${full}`);
        }
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (!entry.isFile()) continue;
        scannedBlobs += 1;
        let st: ReturnType<typeof lstatSync>;
        try {
          st = lstatSync(full);
        } catch (error) {
          throw new ArtifactError(
            'unsafe-path',
            `No se pudo inspeccionar el blob ${full}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1) {
          throw new ArtifactError('unsafe-path', `El blob ${full} no es un archivo regular único.`);
        }
        const rel = normalizeRelPosix(relative(this.blobsDir, full));
        if (!referencedRelPaths.has(pathKey(rel))) {
          unlinkSync(full);
          removedOrphanBlobs.push(rel);
          reclaimedBytes += st.size;
        }
      }
    };

    walk(this.blobsDir);
    return {
      scannedBlobs,
      removedOrphanBlobs,
      reclaimedBytes,
    };
  }
}
