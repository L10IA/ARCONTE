import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import { ipcMain, nativeImage } from 'electron';
import { basename } from 'node:path';
import { generateImageWithCodexSubscription } from '../../../../../packages/agents/src/codex-app-server.ts';
import {
  VisualStudioError,
  type AddVisualAnnotationInput,
  type GetAssetThumbnailInput,
  type RegisterImageVersionInput,
  type ReopenVisualAnnotationInput,
  type ResolveVisualAnnotationInput,
  type RunVisualA11yAuditInput,
  type ScanProjectImagesInput,
} from '../../../../../packages/contracts/src/visual-studio.ts';
import type { ApiConnectionService } from '../../../../../packages/core/src/api-connection-service.ts';
import type { PairedCodex } from '../../../../../packages/core/src/codex-pairing.ts';
import { bufferToDataUrl, computeTargetDimensions } from '../../../../../packages/core/src/image-capability.ts';
import { resolveCodexExecutable } from '../../../../../packages/core/src/security-primitives.ts';
import { VisualStudioService } from '../../../../../packages/core/src/visual-studio-service.ts';
import type { WorkflowProjectInfo } from '../../../../../packages/core/src/workflow-studio-service.ts';
import { desktopChannels } from '../../desktop-api.ts';
import { type AssertSender, asRecord, optionalProjectId, rejectIpcProjectRoot } from './ipc-input.ts';
import {
  rejectUnsafeVisualStudioIpcInput,
  sanitizeVisualStudioIpcError,
  validateGenerateApiImageIpcInput,
  validateGenerateCodexImageIpcInput,
} from './visual-studio-validation.ts';

export { validateGenerateApiImageIpcInput, validateGenerateCodexImageIpcInput };

const VISUAL_STUDIO_METHODS = new Set([
  'getSnapshot',
  'getAssetThumbnail',
  'scanProjectImages',
  'registerImageVersion',
  'generateImageViaApi',
  'generateImageViaCodex',
  'addAnnotation',
  'resolveAnnotation',
  'reopenAnnotation',
  'runVisualA11yAudit',
]);

export function createVisualStudioService(
  dataRoot: string,
  getProjects: () => WorkflowProjectInfo[],
  apiConnections?: Pick<ApiConnectionService, 'generateImage' | 'seal' | 'getSnapshot'>,
  appVersion = '1.0.0',
  pairing?: PairedCodex,
): VisualStudioService {
  const MAX_THUMBNAIL_FALLBACK_BYTES = 2 * 1024 * 1024;
  return new VisualStudioService(dataRoot, {
    getProjects,
    apiConnections,
    generateCodexImage: async ({ projectRoot, prompt, model, signal }) => {
      const executable = resolveCodexExecutable({ requireExisting: true });
      if (!executable) {
        throw new VisualStudioError(
          'not-configured',
          'No se encontró Codex CLI local. Inicia sesión en Codex Desktop para generar imágenes sin API.',
        );
      }
      const timeoutSignal = AbortSignal.timeout(240_000);
      const effectiveSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
      return generateImageWithCodexSubscription({
        pairing: pairing?.bindOutsideChat(),
        executable,
        cwd: projectRoot,
        clientVersion: appVersion,
        prompt,
        requestedModel: model,
        signal: effectiveSignal,
      });
    },
    renderThumbnail: async ({ buffer, format, width, height, maxDimension }) => {
      const safeMax = Number.isFinite(maxDimension) && maxDimension > 0 ? Math.min(maxDimension, 1024) : 320;
      const target = computeTargetDimensions(width, height, safeMax, safeMax);
      const img = nativeImage.createFromBuffer(buffer);
      if (!img.isEmpty()) {
        const resized =
          target.width < width || target.height < height
            ? img.resize({ width: target.width, height: target.height, quality: 'good' })
            : img;
        const size = resized.getSize();
        return {
          dataUrl: resized.toDataURL(),
          width: size.width || target.width,
          height: size.height || target.height,
          mimeType: 'image/png' as const,
        };
      }
      if (buffer.length > MAX_THUMBNAIL_FALLBACK_BYTES) {
        throw new VisualStudioError(
          'payload-too-large',
          'La imagen supera 2 MB y no pudo decodificarse nativamente para miniatura.',
        );
      }
      return {
        dataUrl: bufferToDataUrl(buffer, format),
        width,
        height,
        mimeType:
          format === 'jpeg'
            ? ('image/jpeg' as const)
            : format === 'webp'
              ? ('image/webp' as const)
              : ('image/png' as const),
      };
    },
  });
}

export function registerVisualStudio(assertSender: AssertSender, visualStudio: VisualStudioService): void {
  handleDesktopIpc(ipcMain, desktopChannels.visualStudio, assertSender, async (event, method: unknown, input: unknown) => {
    if (typeof method !== 'string' || !VISUAL_STUDIO_METHODS.has(method)) {
      throw new Error(`Operación de estudio visual desconocida: ${String(method)}`);
    }
    try {
      rejectUnsafeVisualStudioIpcInput(input);
      switch (method) {
        case 'getSnapshot': {
          const snap = await visualStudio.getSnapshot(optionalProjectId(input));
          return { ...snap, statePath: basename(snap.statePath) };
        }
        case 'getAssetThumbnail': {
          const payload = rejectIpcProjectRoot(asRecord(input), 'visual-studio:unsafe-project-root');
          return await visualStudio.getAssetThumbnail(payload as unknown as GetAssetThumbnailInput);
        }
        case 'scanProjectImages': {
          const payload = rejectIpcProjectRoot(asRecord(input), 'visual-studio:unsafe-project-root');
          const result = await visualStudio.scanProjectImages(payload as unknown as ScanProjectImagesInput);
          return { ...result, snapshot: { ...result.snapshot, statePath: basename(result.snapshot.statePath) } };
        }
        case 'registerImageVersion': {
          const payload = rejectIpcProjectRoot(asRecord(input), 'visual-studio:unsafe-project-root');
          const result = await visualStudio.registerImageVersion(payload as unknown as RegisterImageVersionInput);
          return { ...result, snapshot: { ...result.snapshot, statePath: basename(result.snapshot.statePath) } };
        }
        case 'generateImageViaApi': {
          const payload = validateGenerateApiImageIpcInput(input);
          const result = await visualStudio.generateImageViaApi(payload);
          return { ...result, snapshot: { ...result.snapshot, statePath: basename(result.snapshot.statePath) } };
        }
        case 'generateImageViaCodex': {
          const payload = validateGenerateCodexImageIpcInput(input);
          const result = await visualStudio.generateImageViaCodex(payload);
          return { ...result, snapshot: { ...result.snapshot, statePath: basename(result.snapshot.statePath) } };
        }
        case 'addAnnotation': {
          const payload = rejectIpcProjectRoot(asRecord(input), 'visual-studio:unsafe-project-root');
          const snap = await visualStudio.addAnnotation(payload as unknown as AddVisualAnnotationInput);
          return { ...snap, statePath: basename(snap.statePath) };
        }
        case 'resolveAnnotation': {
          const payload = rejectIpcProjectRoot(asRecord(input), 'visual-studio:unsafe-project-root');
          const snap = await visualStudio.resolveAnnotation(payload as unknown as ResolveVisualAnnotationInput);
          return { ...snap, statePath: basename(snap.statePath) };
        }
        case 'reopenAnnotation': {
          const payload = rejectIpcProjectRoot(asRecord(input), 'visual-studio:unsafe-project-root');
          const snap = await visualStudio.reopenAnnotation(payload as unknown as ReopenVisualAnnotationInput);
          return { ...snap, statePath: basename(snap.statePath) };
        }
        case 'runVisualA11yAudit': {
          const payload = rejectIpcProjectRoot(asRecord(input), 'visual-studio:unsafe-project-root');
          return await visualStudio.runVisualA11yAudit(payload as unknown as RunVisualA11yAuditInput);
        }
      }
    } catch (error) {
      throw sanitizeVisualStudioIpcError(error);
    }
  });
}
