import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import type { ImageFormat } from '../../contracts/src/forge.ts';
import {
  visualStudioLimits,
  VisualStudioError,
  type GetAssetThumbnailInput,
  type GetAssetThumbnailResult,
  type RegisterImageVersionInput,
  type RegisterImageVersionResult,
  type ScanProjectImagesInput,
  type ScanProjectImagesResult,
  type VisualImageAsset,
  type VisualImageVersion,
  type VisualStudioSnapshot,
} from '../../contracts/src/visual-studio.ts';
import {
  bufferToDataUrl,
  computeTargetDimensions,
  createDefaultNodeImageProcessor,
  inspectImageBuffer,
  mimeTypeForImageFormat,
} from './image-capability.ts';
import {
  IMAGE_EXT_SET,
  normalizeLookupKey,
  requireNonEmptyText,
  resolveSafeProjectFile,
  toPosixRelative,
  walkProjectFiles,
} from './visual-studio-paths.ts';
import type { PersistedVisualStudioState } from './visual-studio-state.ts';

export const MAX_THUMBNAIL_FALLBACK_BYTES = 2 * 1024 * 1024;
export const DEFAULT_THUMBNAIL_DIMENSION = 320;

export type RenderThumbnailFn = (input: {
  buffer: Buffer;
  format: ImageFormat;
  width: number;
  height: number;
  maxDimension: number;
}) => Promise<{
  dataUrl: string;
  width: number;
  height: number;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
}>;

export function upsertImageAsset(
  state: PersistedVisualStudioState,
  params: {
    projectId: string;
    relPath: string;
    assetKey: string;
    buffer: Buffer;
    absPath: string;
    provenance: string;
    notes: string | null;
    parentVersionOverride?: number;
    nowIso: string;
  },
): {
  asset: VisualImageAsset;
  version: VisualImageVersion;
  status: 'created' | 'new-version' | 'unchanged';
} {
  let inspected;
  try {
    inspected = inspectImageBuffer(params.buffer, params.absPath);
  } catch (error) {
    throw new VisualStudioError(
      'unsupported-format',
      error instanceof Error ? error.message : 'Archivo de imagen inválido.',
    );
  }

  const normRel = normalizeLookupKey(params.relPath);
  const existing = state.assets.find(
    a =>
      a.projectId === params.projectId &&
      (a.assetKey === params.assetKey || normalizeLookupKey(a.relativePath) === normRel),
  );

  if (!existing) {
    const v1: VisualImageVersion = {
      version: 1,
      sha256: inspected.sha256,
      sizeBytes: inspected.sizeBytes,
      format: inspected.format,
      width: inspected.width,
      height: inspected.height,
      hasAlpha: inspected.hasAlpha,
      parentVersion: null,
      parentSha256: null,
      provenance: params.provenance,
      notes: params.notes,
      recordedAt: params.nowIso,
    };
    const asset: VisualImageAsset = {
      id: `img-${Date.now()}-${randomUUID().slice(0, 6)}`,
      projectId: params.projectId,
      assetKey: params.assetKey,
      relativePath: params.relPath,
      currentVersion: 1,
      currentSha256: inspected.sha256,
      format: inspected.format,
      width: inspected.width,
      height: inspected.height,
      sizeBytes: inspected.sizeBytes,
      hasAlpha: inspected.hasAlpha,
      versions: [v1],
      createdAt: params.nowIso,
      updatedAt: params.nowIso,
    };
    state.assets.push(asset);
    return { asset, version: v1, status: 'created' };
  }

  if (existing.currentSha256 === inspected.sha256) {
    existing.relativePath = params.relPath;
    const currentVer = existing.versions.find(v => v.version === existing.currentVersion) ?? existing.versions.at(-1)!;
    return { asset: existing, version: currentVer, status: 'unchanged' };
  }

  let parentVerObj: VisualImageVersion | undefined;
  if (params.parentVersionOverride !== undefined) {
    parentVerObj = existing.versions.find(v => v.version === params.parentVersionOverride);
    if (!parentVerObj) {
      throw new VisualStudioError(
        'not-found',
        `La versión padre v${params.parentVersionOverride} no existe para "${existing.relativePath}".`,
      );
    }
  } else {
    parentVerObj = existing.versions.find(v => v.version === existing.currentVersion) ?? existing.versions.at(-1);
  }

  const nextVersionNumber = existing.currentVersion + 1;
  const nextVersion: VisualImageVersion = {
    version: nextVersionNumber,
    sha256: inspected.sha256,
    sizeBytes: inspected.sizeBytes,
    format: inspected.format,
    width: inspected.width,
    height: inspected.height,
    hasAlpha: inspected.hasAlpha,
    parentVersion: parentVerObj?.version ?? null,
    parentSha256: parentVerObj?.sha256 ?? null,
    provenance: params.provenance,
    notes: params.notes,
    recordedAt: params.nowIso,
  };

  existing.relativePath = params.relPath;
  existing.currentVersion = nextVersionNumber;
  existing.currentSha256 = inspected.sha256;
  existing.format = inspected.format;
  existing.width = inspected.width;
  existing.height = inspected.height;
  existing.sizeBytes = inspected.sizeBytes;
  existing.hasAlpha = inspected.hasAlpha;
  existing.versions.push(nextVersion);
  existing.updatedAt = params.nowIso;

  return { asset: existing, version: nextVersion, status: 'new-version' };
}

export async function scanProjectImagesInStudio(deps: {
  input: ScanProjectImagesInput;
  resolveProjectRoot: (projectIdInput: unknown, rawInput?: unknown) => Promise<{ projectId: string; projectRoot: string }>;
  loadState: () => PersistedVisualStudioState;
  refreshAllStaleFlags: (state: PersistedVisualStudioState, projectIdFilter?: string) => Promise<void>;
  saveState: (state: PersistedVisualStudioState, projectIdFilter?: string) => VisualStudioSnapshot;
  nowIso: () => string;
}): Promise<ScanProjectImagesResult> {
  const { input } = deps;
  const { projectId, projectRoot } = await deps.resolveProjectRoot(input.projectId, input);
  const maxFiles =
    input.maxFiles === undefined
      ? visualStudioLimits.maxScanImagesDefault
      : typeof input.maxFiles === 'number' && Number.isFinite(input.maxFiles) && input.maxFiles >= 1
        ? Math.min(Math.floor(input.maxFiles), 500)
        : (() => {
            throw new VisualStudioError('invalid-input', 'maxFiles debe ser un entero positivo.');
          })();

  const { files, truncated, skippedFiles } = walkProjectFiles(projectRoot, IMAGE_EXT_SET, maxFiles);
  const state = deps.loadState();
  const nowIso = deps.nowIso();

  let newAssets = 0;
  let newVersions = 0;
  let unchangedAssets = 0;
  const touchedAssets: VisualImageAsset[] = [];

  for (const absPath of files) {
    const relPath = toPosixRelative(projectRoot, absPath);
    let stat;
    try {
      stat = lstatSync(absPath);
    } catch {
      skippedFiles.push({ relativePath: relPath, reason: 'Inaccesible al inspeccionar.' });
      continue;
    }
    if (stat.size > visualStudioLimits.maxImageBytes) {
      skippedFiles.push({
        relativePath: relPath,
        reason: `Supera el límite máximo de ${Math.round(visualStudioLimits.maxImageBytes / (1024 * 1024))} MB.`,
      });
      continue;
    }

    let buffer: Buffer;
    try {
      buffer = readFileSync(absPath);
    } catch {
      skippedFiles.push({ relativePath: relPath, reason: 'Error de lectura en disco.' });
      continue;
    }

    try {
      const outcome = upsertImageAsset(state, {
        projectId,
        relPath,
        assetKey: normalizeLookupKey(relPath),
        buffer,
        absPath,
        provenance: 'scan:workspace',
        notes: null,
        nowIso,
      });
      touchedAssets.push(outcome.asset);
      if (outcome.status === 'created') newAssets += 1;
      else if (outcome.status === 'new-version') newVersions += 1;
      else unchangedAssets += 1;
    } catch (error) {
      skippedFiles.push({
        relativePath: relPath,
        reason: error instanceof Error ? error.message : 'Imagen no válida.',
      });
    }
  }

  if (truncated) {
    skippedFiles.push({
      relativePath: '*',
      reason: `Se alcanzó el límite de escaneo (${maxFiles} imágenes); quedaron archivos sin inspeccionar.`,
    });
  }

  await deps.refreshAllStaleFlags(state, projectId);
  const snapshot = deps.saveState(state, projectId);
  return {
    projectId,
    scannedFiles: files.length,
    newAssets,
    newVersions,
    unchangedAssets,
    skippedFiles,
    assets: snapshot.assets.filter(a => touchedAssets.some(t => t.id === a.id)),
    snapshot,
  };
}

export async function registerImageVersionInStudio(deps: {
  input: RegisterImageVersionInput;
  resolveProjectRoot: (projectIdInput: unknown, rawInput?: unknown) => Promise<{ projectId: string; projectRoot: string }>;
  loadState: () => PersistedVisualStudioState;
  refreshAllStaleFlags: (state: PersistedVisualStudioState, projectIdFilter?: string) => Promise<void>;
  saveState: (state: PersistedVisualStudioState, projectIdFilter?: string) => VisualStudioSnapshot;
  nowIso: () => string;
}): Promise<RegisterImageVersionResult> {
  const { input } = deps;
  const { projectId, projectRoot } = await deps.resolveProjectRoot(input.projectId, input);
  const provenance = requireNonEmptyText(input.provenance, 500, 'provenance');
  const notes =
    typeof input.notes === 'string' && input.notes.trim()
      ? input.notes.trim().slice(0, visualStudioLimits.maxCommentChars)
      : null;
  if (
    input.parentVersion !== undefined &&
    (typeof input.parentVersion !== 'number' || !Number.isInteger(input.parentVersion) || input.parentVersion < 1)
  ) {
    throw new VisualStudioError('invalid-input', 'parentVersion debe ser un entero positivo.');
  }

  const { absPath, relPath } = resolveSafeProjectFile(projectRoot, input.relativePath, IMAGE_EXT_SET);
  const stat = lstatSync(absPath);
  if (stat.size > visualStudioLimits.maxImageBytes) {
    throw new VisualStudioError(
      'payload-too-large',
      `La imagen supera el límite seguro de ${Math.round(visualStudioLimits.maxImageBytes / (1024 * 1024))} MB.`,
    );
  }

  const buffer = readFileSync(absPath);
  const assetKey =
    typeof input.assetKey === 'string' && input.assetKey.trim()
      ? input.assetKey.trim().slice(0, 240)
      : normalizeLookupKey(relPath);

  const state = deps.loadState();
  const outcome = upsertImageAsset(state, {
    projectId,
    relPath,
    assetKey,
    buffer,
    absPath,
    provenance,
    notes,
    parentVersionOverride: input.parentVersion,
    nowIso: deps.nowIso(),
  });

  await deps.refreshAllStaleFlags(state, projectId);
  const snapshot = deps.saveState(state, projectId);
  const savedAsset = snapshot.assets.find(a => a.id === outcome.asset.id)!;
  const savedVersion = savedAsset.versions.find(v => v.version === outcome.version.version)!;
  return {
    asset: savedAsset,
    version: savedVersion,
    deduplicated: outcome.status === 'unchanged',
    snapshot,
  };
}

export async function getAssetThumbnailInStudio(deps: {
  input: GetAssetThumbnailInput;
  resolveProjectRoot: (projectIdInput: unknown, rawInput?: unknown) => Promise<{ projectId: string; projectRoot: string }>;
  loadState: () => PersistedVisualStudioState;
  renderThumbnail?: RenderThumbnailFn;
}): Promise<GetAssetThumbnailResult> {
  const { input } = deps;
  const { projectId, projectRoot } = await deps.resolveProjectRoot(input.projectId, input);
  const assetId = requireNonEmptyText(input.assetId, 200, 'assetId');
  const maxDimension =
    input.maxDimension === undefined
      ? DEFAULT_THUMBNAIL_DIMENSION
      : typeof input.maxDimension === 'number' &&
          Number.isFinite(input.maxDimension) &&
          input.maxDimension >= 1 &&
          input.maxDimension <= 4096
        ? Math.round(input.maxDimension)
        : (() => {
            throw new VisualStudioError(
              'invalid-input',
              'maxDimension debe ser un número finito entre 1 y 4096.',
            );
          })();

  const state = deps.loadState();
  const asset = state.assets.find(a => a.projectId === projectId && a.id === assetId);
  if (!asset) {
    throw new VisualStudioError('not-found', `Activo visual no encontrado: ${assetId}`);
  }

  const { absPath } = resolveSafeProjectFile(projectRoot, asset.relativePath, IMAGE_EXT_SET);
  const stat = lstatSync(absPath);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new VisualStudioError('unsafe-source', `La imagen debe ser un archivo regular: ${asset.relativePath}`);
  }
  if (stat.size > visualStudioLimits.maxImageBytes) {
    throw new VisualStudioError(
      'payload-too-large',
      `La imagen supera el límite seguro de ${Math.round(visualStudioLimits.maxImageBytes / (1024 * 1024))} MB.`,
    );
  }

  const buffer = readFileSync(absPath);
  let inspected;
  try {
    inspected = inspectImageBuffer(buffer, absPath);
  } catch (error) {
    throw new VisualStudioError(
      'unsupported-format',
      error instanceof Error ? error.message : 'Imagen no soportada o corrupta.',
    );
  }

  const target = computeTargetDimensions(inspected.width, inspected.height, maxDimension, maxDimension);

  if (deps.renderThumbnail) {
    const rendered = await deps.renderThumbnail({
      buffer,
      format: inspected.format,
      width: inspected.width,
      height: inspected.height,
      maxDimension,
    });
    if (!rendered || typeof rendered.dataUrl !== 'string' || !rendered.dataUrl.startsWith('data:image/')) {
      throw new VisualStudioError(
        'unsupported-format',
        'La miniatura devuelta no tiene un dataUrl de imagen válido.',
      );
    }
    return {
      assetId: asset.id,
      dataUrl: rendered.dataUrl,
      width: rendered.width,
      height: rendered.height,
      mimeType: rendered.mimeType,
    };
  }

  if (inspected.format === 'png') {
    try {
      const processor = createDefaultNodeImageProcessor();
      const targetFormat: ImageFormat = inspected.hasAlpha ? 'png' : 'jpeg';
      const transformed = await processor.transform({
        inputBuffer: buffer,
        inputFormat: 'png',
        sourceWidth: inspected.width,
        sourceHeight: inspected.height,
        targetFormat,
        targetWidth: target.width,
        targetHeight: target.height,
        quality: 82,
        backgroundHex: '#faf9f5',
        hasAlpha: inspected.hasAlpha,
      });
      const dataUrl = transformed.previewDataUrl ?? bufferToDataUrl(transformed.outputBuffer, targetFormat);
      if (!dataUrl.startsWith('data:image/')) {
        throw new VisualStudioError('unsupported-format', 'La miniatura generada no es una data URL válida.');
      }
      return {
        assetId: asset.id,
        dataUrl,
        width: target.width,
        height: target.height,
        mimeType: mimeTypeForImageFormat(targetFormat) as GetAssetThumbnailResult['mimeType'],
      };
    } catch (error) {
      if (error instanceof VisualStudioError) throw error;
      if (buffer.length > MAX_THUMBNAIL_FALLBACK_BYTES) {
        throw new VisualStudioError(
          'payload-too-large',
          error instanceof Error ? error.message : 'No se pudo generar miniatura en modo headless.',
        );
      }
    }
  }

  if (buffer.length > MAX_THUMBNAIL_FALLBACK_BYTES) {
    throw new VisualStudioError(
      'payload-too-large',
      'La imagen supera 2 MB y requiere renderizador nativo para generar miniatura.',
    );
  }

  const dataUrl = bufferToDataUrl(buffer, inspected.format);
  if (!dataUrl.startsWith('data:image/')) {
    throw new VisualStudioError('unsupported-format', 'No se pudo construir data URL de imagen válida.');
  }
  return {
    assetId: asset.id,
    dataUrl,
    width: inspected.width,
    height: inspected.height,
    mimeType: mimeTypeForImageFormat(inspected.format) as GetAssetThumbnailResult['mimeType'],
  };
}
