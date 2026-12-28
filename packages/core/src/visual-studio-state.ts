import { existsSync, lstatSync, mkdirSync, readFileSync } from 'node:fs';
import {
  visualAnnotationSeverities,
  visualAnnotationTargetKinds,
  visualAuditExtensions,
  visualStudioLimits,
  visualStudioSchemaVersion,
  VisualStudioError,
  type DelegatedImageGenerationStatus,
  type VisualA11yAuditReport,
  type VisualAnnotation,
  type VisualImageAsset,
  type VisualImageVersion,
  type VisualStudioSnapshot,
} from '../../contracts/src/visual-studio.ts';
import { assertPlainDirectory, assertPlainFile, writeProjectState } from '../../storage/src/acp-workspace-store.ts';
import { sha256Buffer } from './forge-paths.ts';
import { IMAGE_EXT_SET, normalizeLookupKey, resolveSafeProjectFile } from './visual-studio-paths.ts';

export const STATE_FORMAT = 'arconte-visual-studio' as const;
export const TARGET_KIND_SET = new Set<string>(visualAnnotationTargetKinds);
export const SEVERITY_SET = new Set<string>(visualAnnotationSeverities);
export const HEX_SHA256_PATTERN = /^[0-9a-f]{64}$/i;
export const MAX_STORED_AUDITS = 60;

const STATE_AUDIT_EXT_SET = new Set<string>(visualAuditExtensions);

export interface PersistedVisualStudioState {
  format: typeof STATE_FORMAT;
  version: 1;
  updatedAt: string | null;
  assets: VisualImageAsset[];
  annotations: VisualAnnotation[];
  audits: VisualA11yAuditReport[];
}

export class AsyncMutex {
  private queue: Promise<void> = Promise.resolve();

  async run<T>(work: () => Promise<T> | T): Promise<T> {
    const previous = this.queue;
    let release!: () => void;
    this.queue = new Promise<void>(resolveLock => {
      release = resolveLock;
    });
    await previous;
    try {
      return await work();
    } finally {
      release();
    }
  }
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function isValidImageVersionRecord(value: unknown): value is VisualImageVersion {
  if (!isPlainObject(value)) return false;
  return (
    typeof value.version === 'number' &&
    Number.isInteger(value.version) &&
    value.version >= 1 &&
    typeof value.sha256 === 'string' &&
    HEX_SHA256_PATTERN.test(value.sha256) &&
    typeof value.sizeBytes === 'number' &&
    Number.isFinite(value.sizeBytes) &&
    value.sizeBytes >= 0 &&
    typeof value.format === 'string' &&
    ['png', 'jpeg', 'webp'].includes(value.format) &&
    typeof value.width === 'number' &&
    Number.isFinite(value.width) &&
    value.width >= 1 &&
    typeof value.height === 'number' &&
    Number.isFinite(value.height) &&
    value.height >= 1 &&
    typeof value.hasAlpha === 'boolean' &&
    (value.parentVersion === null ||
      (typeof value.parentVersion === 'number' && Number.isInteger(value.parentVersion) && value.parentVersion >= 1)) &&
    (value.parentSha256 === null || (typeof value.parentSha256 === 'string' && HEX_SHA256_PATTERN.test(value.parentSha256))) &&
    typeof value.provenance === 'string' &&
    (value.notes === null || typeof value.notes === 'string') &&
    typeof value.recordedAt === 'string'
  );
}

export function isValidImageAssetRecord(value: unknown): value is VisualImageAsset {
  if (!isPlainObject(value)) return false;
  return (
    isNonEmptyString(value.id) &&
    isNonEmptyString(value.projectId) &&
    isNonEmptyString(value.assetKey) &&
    isNonEmptyString(value.relativePath) &&
    typeof value.currentVersion === 'number' &&
    Number.isInteger(value.currentVersion) &&
    value.currentVersion >= 1 &&
    typeof value.currentSha256 === 'string' &&
    HEX_SHA256_PATTERN.test(value.currentSha256) &&
    typeof value.format === 'string' &&
    ['png', 'jpeg', 'webp'].includes(value.format) &&
    typeof value.width === 'number' &&
    Number.isFinite(value.width) &&
    value.width >= 1 &&
    typeof value.height === 'number' &&
    Number.isFinite(value.height) &&
    value.height >= 1 &&
    typeof value.sizeBytes === 'number' &&
    Number.isFinite(value.sizeBytes) &&
    value.sizeBytes >= 0 &&
    typeof value.hasAlpha === 'boolean' &&
    Array.isArray(value.versions) &&
    value.versions.length >= 1 &&
    value.versions.every(isValidImageVersionRecord) &&
    typeof value.createdAt === 'string' &&
    typeof value.updatedAt === 'string'
  );
}

export function isValidAnnotationRecord(value: unknown): value is VisualAnnotation {
  if (!isPlainObject(value)) return false;
  return (
    isNonEmptyString(value.id) &&
    isNonEmptyString(value.projectId) &&
    typeof value.targetKind === 'string' &&
    TARGET_KIND_SET.has(value.targetKind) &&
    isNonEmptyString(value.targetRef) &&
    typeof value.assetSha256 === 'string' &&
    HEX_SHA256_PATTERN.test(value.assetSha256) &&
    typeof value.xPct === 'number' &&
    Number.isFinite(value.xPct) &&
    value.xPct >= 0 &&
    value.xPct <= 100 &&
    typeof value.yPct === 'number' &&
    Number.isFinite(value.yPct) &&
    value.yPct >= 0 &&
    value.yPct <= 100 &&
    isNonEmptyString(value.author) &&
    isNonEmptyString(value.comment) &&
    typeof value.severity === 'string' &&
    SEVERITY_SET.has(value.severity) &&
    (value.status === 'open' || value.status === 'resolved') &&
    typeof value.stale === 'boolean' &&
    typeof value.createdAt === 'string' &&
    (value.resolvedAt === null || typeof value.resolvedAt === 'string') &&
    (value.resolvedBy === null || typeof value.resolvedBy === 'string') &&
    (value.resolutionNote === null || typeof value.resolutionNote === 'string')
  );
}

export function isValidAuditReportRecord(value: unknown): value is VisualA11yAuditReport {
  if (!isPlainObject(value)) return false;
  if (
    !isNonEmptyString(value.id) ||
    !isNonEmptyString(value.projectId) ||
    typeof value.auditedAt !== 'string' ||
    typeof value.filesAnalyzed !== 'number' ||
    typeof value.imagesChecked !== 'number' ||
    typeof value.colorPairsChecked !== 'number' ||
    !['pass', 'needs-fixes', 'undeterminable', 'no-targets'].includes(String(value.status)) ||
    !isPlainObject(value.counts) ||
    !Array.isArray(value.findings) ||
    !Array.isArray(value.contrastResults) ||
    typeof value.summary !== 'string'
  ) {
    return false;
  }
  const c = value.counts;
  return (
    typeof c.errors === 'number' &&
    typeof c.warnings === 'number' &&
    typeof c.info === 'number' &&
    typeof c.undeterminable === 'number' &&
    typeof c.passedChecks === 'number' &&
    value.findings.every(
      f =>
        isPlainObject(f) &&
        isNonEmptyString(f.id) &&
        typeof f.file === 'string' &&
        typeof f.line === 'number' &&
        typeof f.ruleId === 'string' &&
        typeof f.severity === 'string' &&
        typeof f.message === 'string',
    ) &&
    value.contrastResults.every(isPlainObject)
  );
}

export function createDefaultVisualStudioState(): PersistedVisualStudioState {
  return {
    format: STATE_FORMAT,
    version: 1,
    updatedAt: null,
    assets: [],
    annotations: [],
    audits: [],
  };
}

export function loadVisualStudioState(
  dataRoot: string,
  studioDir: string,
  statePath: string,
): PersistedVisualStudioState {
  assertPlainDirectory(dataRoot);
  if (!existsSync(studioDir)) return createDefaultVisualStudioState();
  assertPlainDirectory(studioDir);
  if (!existsSync(statePath)) return createDefaultVisualStudioState();
  assertPlainFile(statePath);

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(statePath, 'utf8'));
  } catch (error) {
    throw new VisualStudioError(
      'incompatible-store',
      `Estado de VisualStudio ilegible: ${error instanceof Error ? error.message : 'JSON inválido'}.`,
    );
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new VisualStudioError('incompatible-store', 'Estado de VisualStudio incompatible.');
  }
  const candidate = parsed as Partial<PersistedVisualStudioState>;
  if (
    candidate.format !== STATE_FORMAT ||
    candidate.version !== 1 ||
    (candidate.updatedAt !== null && candidate.updatedAt !== undefined && typeof candidate.updatedAt !== 'string') ||
    !Array.isArray(candidate.assets) ||
    !Array.isArray(candidate.annotations) ||
    !Array.isArray(candidate.audits) ||
    !candidate.assets.every(isValidImageAssetRecord) ||
    !candidate.annotations.every(isValidAnnotationRecord) ||
    !candidate.audits.every(isValidAuditReportRecord)
  ) {
    throw new VisualStudioError('incompatible-store', 'Formato de estado de VisualStudio incompatible.');
  }
  return {
    format: STATE_FORMAT,
    version: 1,
    updatedAt: typeof candidate.updatedAt === 'string' ? candidate.updatedAt : null,
    assets: candidate.assets,
    annotations: candidate.annotations,
    audits: candidate.audits,
  };
}

export async function refreshAllStaleFlags(params: {
  state: PersistedVisualStudioState;
  projectIdFilter?: string;
  resolveProjectRoot: (projectId: string) => Promise<{ projectId: string; projectRoot: string }>;
}): Promise<void> {
  const { state, projectIdFilter, resolveProjectRoot } = params;
  const filter = typeof projectIdFilter === 'string' && projectIdFilter.trim() ? projectIdFilter.trim() : null;
  const annotations = state.annotations.filter(ann => !filter || ann.projectId === filter);
  if (annotations.length === 0) return;

  const rootByProject = new Map<string, string | null>();
  const diskShaByTarget = new Map<string, string | null>();
  for (const ann of annotations) {
    if (!rootByProject.has(ann.projectId)) {
      try {
        const resolved = await resolveProjectRoot(ann.projectId);
        rootByProject.set(ann.projectId, resolved.projectRoot);
      } catch {
        rootByProject.set(ann.projectId, null);
      }
    }
    const projectRoot = rootByProject.get(ann.projectId);
    if (!projectRoot) {
      ann.stale = true;
      continue;
    }
    const cacheKey = `${ann.projectId}\0${ann.targetKind}\0${normalizeLookupKey(ann.targetRef)}`;
    let diskSha = diskShaByTarget.get(cacheKey);
    if (diskSha === undefined) {
      const allowedExts = ann.targetKind === 'image' ? IMAGE_EXT_SET : STATE_AUDIT_EXT_SET;
      const maxBytes =
        ann.targetKind === 'image' ? visualStudioLimits.maxImageBytes : visualStudioLimits.maxAuditFileBytes;
      try {
        const { absPath } = resolveSafeProjectFile(projectRoot, ann.targetRef, allowedExts);
        const stat = lstatSync(absPath);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes) {
          diskSha = null;
        } else {
          diskSha = sha256Buffer(readFileSync(absPath));
        }
      } catch {
        diskSha = null;
      }
      diskShaByTarget.set(cacheKey, diskSha);
    }
    ann.stale = diskSha === null || diskSha !== ann.assetSha256;
  }
}

export function toVisualStudioSnapshot(params: {
  state: PersistedVisualStudioState;
  statePath: string;
  delegatedImageGenerationStatus: DelegatedImageGenerationStatus;
  projectIdFilter?: string;
}): VisualStudioSnapshot {
  const { state, statePath, delegatedImageGenerationStatus, projectIdFilter } = params;
  const filter = typeof projectIdFilter === 'string' && projectIdFilter.trim() ? projectIdFilter.trim() : null;
  return structuredClone({
    schemaVersion: visualStudioSchemaVersion,
    statePath,
    updatedAt: state.updatedAt,
    delegatedImageGenerationStatus,
    assets: filter ? state.assets.filter(a => a.projectId === filter) : state.assets,
    annotations: filter ? state.annotations.filter(a => a.projectId === filter) : state.annotations,
    audits: filter ? state.audits.filter(a => a.projectId === filter) : state.audits,
  });
}

export function saveVisualStudioState(params: {
  dataRoot: string;
  studioDir: string;
  statePath: string;
  state: PersistedVisualStudioState;
  nowIso: string;
  delegatedImageGenerationStatus: DelegatedImageGenerationStatus;
  projectIdFilter?: string;
}): VisualStudioSnapshot {
  const { dataRoot, studioDir, statePath, state, nowIso, delegatedImageGenerationStatus, projectIdFilter } = params;
  assertPlainDirectory(dataRoot);
  mkdirSync(studioDir, { recursive: true });
  assertPlainDirectory(studioDir);
  assertPlainFile(statePath);
  if (state.audits.length > MAX_STORED_AUDITS) {
    state.audits = state.audits.slice(state.audits.length - MAX_STORED_AUDITS);
  }
  state.updatedAt = nowIso;
  writeProjectState(statePath, state);
  return toVisualStudioSnapshot({
    state,
    statePath,
    delegatedImageGenerationStatus,
    projectIdFilter,
  });
}
