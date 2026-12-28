import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ImageFormat } from '../../contracts/src/forge.ts';
import {
  computeWcagContrastRatio,
  visualStudioLimits,
  VisualStudioError,
  type AddVisualAnnotationInput,
  type DelegatedImageGenerationStatus,
  type GenerateApiImageInput,
  type GenerateApiImageResult,
  type GenerateAutoImageInput,
  type GenerateAutoImageResult,
  type GenerateCodexImageInput,
  type GenerateCodexImageResult,
  type GetAssetThumbnailInput,
  type GetAssetThumbnailResult,
  type RegisterImageVersionInput,
  type RegisterImageVersionResult,
  type ReopenVisualAnnotationInput,
  type ResolveVisualAnnotationInput,
  type RunVisualA11yAuditInput,
  type ScanProjectImagesInput,
  type ScanProjectImagesResult,
  type VisualA11yAuditReport,
  type VisualAnnotation,
  type VisualAnnotationSeverity,
  type VisualAnnotationTargetKind,
  type VisualStudioApi,
  type VisualStudioSnapshot,
} from '../../contracts/src/visual-studio.ts';
import type { ApiConnectionService } from './api-connection-service.ts';
import { sha256Buffer } from './forge-paths.ts';
import { QuotaOperationTracker, workItem } from './quota-work.ts';
import { isLocalAbsolutePath } from './security-primitives.ts';
import { AUDIT_EXT_SET, executeVisualA11yAudit } from './visual-studio-a11y-audit.ts';
import {
  getAssetThumbnailInStudio,
  registerImageVersionInStudio,
  scanProjectImagesInStudio,
} from './visual-studio-assets.ts';
import {
  executeApiImage,
  executeAutoImage,
  executeCodexImage,
  getDelegatedGenerationStatus,
  type CodexGeneratedImagePayload,
  type VisualGenerationControl,
  type VisualGenerationDeps,
} from './visual-studio-generation.ts';
import {
  IMAGE_EXT_SET,
  normalizeLookupKey,
  requireNonEmptyText,
  resolveAuthorizedProjectRoot,
  resolveSafeProjectFile,
} from './visual-studio-paths.ts';
import {
  AsyncMutex,
  HEX_SHA256_PATTERN,
  loadVisualStudioState,
  refreshAllStaleFlags,
  saveVisualStudioState,
  SEVERITY_SET,
  TARGET_KIND_SET,
  toVisualStudioSnapshot,
  type PersistedVisualStudioState,
} from './visual-studio-state.ts';
import type { WorkflowProjectInfo } from './workflow-studio-service.ts';

export { computeWcagContrastRatio };
export type { CodexGeneratedImagePayload, VisualGenerationControl };

export interface VisualStudioServiceOptions {
  getProjects?: () => readonly WorkflowProjectInfo[] | Promise<readonly WorkflowProjectInfo[]>;
  apiConnections?: Pick<ApiConnectionService, 'generateImage' | 'seal' | 'getSnapshot'>;
  generateCodexImage?: (input: {
    projectRoot: string;
    prompt: string;
    model?: string;
    signal?: AbortSignal;
  }) => Promise<CodexGeneratedImagePayload>;
  checkCodexAvailability?: () => boolean;
  renderThumbnail?: (input: {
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
  now?: () => Date;
}

export class VisualStudioService implements VisualStudioApi {
  readonly quotaWork = new QuotaOperationTracker();
  readonly dataRoot: string;
  readonly studioDir: string;
  readonly statePath: string;
  private readonly options: VisualStudioServiceOptions;
  private readonly stateMutex = new AsyncMutex();
  private readonly generationMutex = new AsyncMutex();

  constructor(dataRoot: string, options: VisualStudioServiceOptions = {}) {
    if (!isLocalAbsolutePath(dataRoot)) {
      throw new VisualStudioError('invalid-input', 'VisualStudioService requiere una ruta dataRoot absoluta local.');
    }
    this.dataRoot = resolve(dataRoot);
    this.studioDir = join(this.dataRoot, 'visual-studio');
    this.statePath = join(this.studioDir, 'visual-studio-v1.json');
    this.options = options;
  }

  private nowDate = (): Date => {
    return this.options.now ? this.options.now() : new Date();
  };

  private nowIso = (): string => {
    return this.nowDate().toISOString();
  };

  private withLock = <T>(work: () => Promise<T> | T): Promise<T> => {
    return this.stateMutex.run(work);
  };

  private withGenerationLock = <T>(work: () => Promise<T> | T): Promise<T> => {
    return this.generationMutex.run(work);
  };

  private loadState = (): PersistedVisualStudioState => {
    return loadVisualStudioState(this.dataRoot, this.studioDir, this.statePath);
  };

  private getDelegatedStatus = (): DelegatedImageGenerationStatus => {
    return getDelegatedGenerationStatus(this.options.checkCodexAvailability);
  };

  private refreshAllStaleFlags = (
    state: PersistedVisualStudioState,
    projectIdFilter?: string,
  ): Promise<void> => {
    return refreshAllStaleFlags({
      state,
      projectIdFilter,
      resolveProjectRoot: projectId => this.resolveProjectRoot(projectId),
    });
  };

  private toSnapshot(state: PersistedVisualStudioState, projectIdFilter?: string): VisualStudioSnapshot {
    return toVisualStudioSnapshot({
      state,
      statePath: this.statePath,
      delegatedImageGenerationStatus: this.getDelegatedStatus(),
      projectIdFilter,
    });
  }

  private saveState = (state: PersistedVisualStudioState, projectIdFilter?: string): VisualStudioSnapshot => {
    // El sondeo de disponibilidad se consulta después de escribir, como antes de dividir el
    // servicio: si falla, el estado ya quedó guardado. La instantánea devuelta es una copia propia.
    const snapshot = saveVisualStudioState({
      dataRoot: this.dataRoot,
      studioDir: this.studioDir,
      statePath: this.statePath,
      state,
      nowIso: this.nowIso(),
      delegatedImageGenerationStatus: { status: 'unavailable', reason: '', usesBilledApi: false },
      projectIdFilter,
    });
    snapshot.delegatedImageGenerationStatus = this.getDelegatedStatus();
    return snapshot;
  };

  private resolveProjectRoot = (
    projectIdInput: unknown,
    rawInput?: unknown,
  ): Promise<{ projectId: string; projectRoot: string }> => {
    return resolveAuthorizedProjectRoot({
      dataRoot: this.dataRoot,
      getProjects: this.options.getProjects,
      projectIdInput,
      rawInput,
    });
  };

  private buildGenerationDeps(): VisualGenerationDeps {
    return {
      apiConnections: this.options.apiConnections,
      generateCodexImage: this.options.generateCodexImage,
      getDelegatedStatus: this.getDelegatedStatus,
      now: this.nowDate,
      withLock: this.withLock,
      withGenerationLock: this.withGenerationLock,
      resolveProjectRoot: this.resolveProjectRoot,
      loadState: this.loadState,
      refreshAllStaleFlags: this.refreshAllStaleFlags,
      saveState: this.saveState,
    };
  }

  async getSnapshot(projectId?: string): Promise<VisualStudioSnapshot> {
    return this.withLock(async () => {
      const state = this.loadState();
      await this.refreshAllStaleFlags(state, projectId);
      return this.toSnapshot(state, projectId);
    });
  }

  async scanProjectImages(input: ScanProjectImagesInput): Promise<ScanProjectImagesResult> {
    return this.withLock(() =>
      scanProjectImagesInStudio({
        input,
        resolveProjectRoot: this.resolveProjectRoot,
        loadState: this.loadState,
        refreshAllStaleFlags: this.refreshAllStaleFlags,
        saveState: this.saveState,
        nowIso: this.nowIso,
      }),
    );
  }

  async registerImageVersion(input: RegisterImageVersionInput): Promise<RegisterImageVersionResult> {
    return this.withLock(() =>
      registerImageVersionInStudio({
        input,
        resolveProjectRoot: this.resolveProjectRoot,
        loadState: this.loadState,
        refreshAllStaleFlags: this.refreshAllStaleFlags,
        saveState: this.saveState,
        nowIso: this.nowIso,
      }),
    );
  }

  async getAssetThumbnail(input: GetAssetThumbnailInput): Promise<GetAssetThumbnailResult> {
    return this.withLock(() =>
      getAssetThumbnailInStudio({
        input,
        resolveProjectRoot: this.resolveProjectRoot,
        loadState: this.loadState,
        renderThumbnail: this.options.renderThumbnail,
      }),
    );
  }

  async addAnnotation(input: AddVisualAnnotationInput): Promise<VisualStudioSnapshot> {
    return this.withLock(async () => {
      const { projectId, projectRoot } = await this.resolveProjectRoot(input.projectId, input);
      if (typeof input.targetKind !== 'string' || !TARGET_KIND_SET.has(input.targetKind)) {
        throw new VisualStudioError('invalid-input', `targetKind inválido: ${String(input.targetKind)}.`);
      }
      if (typeof input.severity !== 'string' || !SEVERITY_SET.has(input.severity)) {
        throw new VisualStudioError('invalid-input', `severity inválido: ${String(input.severity)}.`);
      }
      const targetKind = input.targetKind as VisualAnnotationTargetKind;
      const severity = input.severity as VisualAnnotationSeverity;
      const author = requireNonEmptyText(input.author, 120, 'author');
      const comment = requireNonEmptyText(input.comment, visualStudioLimits.maxCommentChars, 'comment');

      if (typeof input.xPct !== 'number' || !Number.isFinite(input.xPct) || input.xPct < 0 || input.xPct > 100) {
        throw new VisualStudioError('invalid-input', 'xPct debe ser un número finito entre 0 y 100.');
      }
      if (typeof input.yPct !== 'number' || !Number.isFinite(input.yPct) || input.yPct < 0 || input.yPct > 100) {
        throw new VisualStudioError('invalid-input', 'yPct debe ser un número finito entre 0 y 100.');
      }

      const state = this.loadState();
      const projectAnnotationCount = state.annotations.filter(a => a.projectId === projectId).length;
      if (projectAnnotationCount >= visualStudioLimits.maxAnnotationsPerProject) {
        throw new VisualStudioError(
          'limit-exceeded',
          `Se alcanzó el límite máximo de ${visualStudioLimits.maxAnnotationsPerProject} anotaciones por proyecto.`,
        );
      }

      const allowedExts = targetKind === 'image' ? IMAGE_EXT_SET : AUDIT_EXT_SET;
      const { absPath, relPath } = resolveSafeProjectFile(projectRoot, input.targetRef, allowedExts);
      const stat = lstatSync(absPath);
      const maxBytes =
        targetKind === 'image' ? visualStudioLimits.maxImageBytes : visualStudioLimits.maxAuditFileBytes;
      if (stat.size > maxBytes) {
        throw new VisualStudioError('payload-too-large', `El objetivo "${relPath}" supera el tamaño permitido.`);
      }

      const diskSha256 = sha256Buffer(readFileSync(absPath));
      let providedSha: string | null = null;
      if (input.assetSha256 !== undefined && input.assetSha256 !== null && input.assetSha256 !== '') {
        if (typeof input.assetSha256 !== 'string' || !HEX_SHA256_PATTERN.test(input.assetSha256.trim())) {
          throw new VisualStudioError('invalid-input', 'assetSha256 debe ser un hash SHA-256 hexadecimal válido.');
        }
        providedSha = input.assetSha256.trim().toLowerCase();
      }

      let anchoredSha: string;
      let stale = false;
      if (targetKind === 'page') {
        if (providedSha && providedSha !== diskSha256) {
          throw new VisualStudioError(
            'integrity-mismatch',
            `La página "${relPath}" cambió en disco (${diskSha256.slice(0, 12)}) respecto a assetSha256 (${providedSha.slice(0, 12)}).`,
          );
        }
        anchoredSha = providedSha ?? diskSha256;
      } else {
        anchoredSha = providedSha ?? diskSha256;
        const normRel = normalizeLookupKey(relPath);
        const matchingAsset = state.assets.find(
          a => a.projectId === projectId && normalizeLookupKey(a.relativePath) === normRel,
        );
        const matchesDisk = anchoredSha === diskSha256;
        const matchesHistorical = Boolean(matchingAsset?.versions.some(v => v.sha256 === anchoredSha));
        if (!matchesDisk && !matchesHistorical) {
          throw new VisualStudioError(
            'integrity-mismatch',
            `El assetSha256 indicado no coincide con "${relPath}" en disco ni con ninguna versión registrada.`,
          );
        }
        stale = !matchesDisk;
      }

      const annotation: VisualAnnotation = {
        id: `vann-${Date.now()}-${randomUUID().slice(0, 6)}`,
        projectId,
        targetKind,
        targetRef: relPath,
        assetSha256: anchoredSha,
        xPct: Number(input.xPct.toFixed(2)),
        yPct: Number(input.yPct.toFixed(2)),
        author,
        comment,
        severity,
        status: 'open',
        stale,
        createdAt: this.nowIso(),
        resolvedAt: null,
        resolvedBy: null,
        resolutionNote: null,
      };

      state.annotations.push(annotation);
      await this.refreshAllStaleFlags(state, projectId);
      return this.saveState(state, projectId);
    });
  }

  async resolveAnnotation(input: ResolveVisualAnnotationInput): Promise<VisualStudioSnapshot> {
    return this.withLock(async () => {
      const annotationId = requireNonEmptyText(input.annotationId, 120, 'annotationId');
      const resolvedBy = requireNonEmptyText(input.resolvedBy, 120, 'resolvedBy');
      const resolutionNote =
        typeof input.resolutionNote === 'string' && input.resolutionNote.trim()
          ? input.resolutionNote.trim().slice(0, visualStudioLimits.maxCommentChars)
          : null;

      const state = this.loadState();
      const ann = state.annotations.find(a => a.id === annotationId);
      if (!ann) {
        throw new VisualStudioError('not-found', `Anotación visual no encontrada: ${annotationId}`);
      }
      ann.status = 'resolved';
      ann.resolvedAt = this.nowIso();
      ann.resolvedBy = resolvedBy;
      ann.resolutionNote = resolutionNote;
      await this.refreshAllStaleFlags(state, ann.projectId);
      return this.saveState(state, ann.projectId);
    });
  }

  async reopenAnnotation(input: ReopenVisualAnnotationInput): Promise<VisualStudioSnapshot> {
    return this.withLock(async () => {
      const annotationId = requireNonEmptyText(input.annotationId, 120, 'annotationId');
      const state = this.loadState();
      const ann = state.annotations.find(a => a.id === annotationId);
      if (!ann) {
        throw new VisualStudioError('not-found', `Anotación visual no encontrada: ${annotationId}`);
      }
      ann.status = 'open';
      ann.resolvedAt = null;
      ann.resolvedBy = null;
      ann.resolutionNote = null;
      await this.refreshAllStaleFlags(state, ann.projectId);
      return this.saveState(state, ann.projectId);
    });
  }

  async runVisualA11yAudit(input: RunVisualA11yAuditInput): Promise<VisualA11yAuditReport> {
    return this.withLock(() =>
      executeVisualA11yAudit({
        input,
        resolveProjectRoot: this.resolveProjectRoot,
        loadState: this.loadState,
        refreshAllStaleFlags: this.refreshAllStaleFlags,
        saveState: this.saveState,
        nowIso: this.nowIso,
      }),
    );
  }

  async generateImageViaApi(
    input: GenerateApiImageInput,
    control: VisualGenerationControl = {},
  ): Promise<GenerateApiImageResult> {
    const item = workItem('visual-api', randomUUID(), 'generating', {
      projectId: input?.projectId,
      provider: 'other',
    });
    return this.quotaWork.run(
      item,
      signal => executeApiImage(this.buildGenerationDeps(), input, { ...control, signal }),
      control.signal,
    );
  }

  async generateImageViaCodex(
    input: GenerateCodexImageInput,
    control: VisualGenerationControl = {},
  ): Promise<GenerateCodexImageResult> {
    const item = workItem('visual-codex', randomUUID(), 'generating', {
      projectId: input?.projectId,
      provider: 'codex',
    });
    return this.quotaWork.run(
      item,
      signal => executeCodexImage(this.buildGenerationDeps(), input, { ...control, signal }),
      control.signal,
    );
  }

  /**
   * Genera una imagen eligiendo la mejor ruta disponible sin facturación silenciosa (ADR-0008).
   * Orden por defecto: suscripción de Codex → conexión API elegida por el usuario (o local sin salida de datos).
   * Una API externa solo se usa con doble consentimiento explícito. Cada intento delega en
   * `generateImageViaCodex`/`generateImageViaApi`, que toman el mutex por su cuenta: este método
   * NO debe envolverse en `withLock` (el mutex no es reentrante).
   */
  async generateImageAuto(
    input: GenerateAutoImageInput,
    control: Pick<VisualGenerationControl, 'signal'> = {},
  ): Promise<GenerateAutoImageResult> {
    const item = workItem('visual-auto', randomUUID(), 'selecting-route', {
      projectId: input?.projectId,
    });
    return this.quotaWork.run(
      item,
      signal =>
        executeAutoImage(
          {
            ...this.buildGenerationDeps(),
            generateViaApi: (apiInput, apiControl) => this.generateImageViaApi(apiInput, apiControl),
            generateViaCodex: (codexInput, codexControl) => this.generateImageViaCodex(codexInput, codexControl),
          },
          input,
          { signal },
        ),
      control.signal,
    );
  }
}
