import { handleDesktopIpc } from './quota-checkpoint-admission.ts';
import { randomUUID as quotaJobId } from 'node:crypto';
import { QuotaOperationTracker, quotaPauseReason, quotaProvider, workItem } from '../../../../packages/core/src/quota-work.ts';
import { app, BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { existsSync, realpathSync } from 'node:fs';
import { markSessionHardened } from './web-security-policy.ts';
import type { TrustedPublicKeyMap } from '../../../../packages/contracts/src/forge-verifier.ts';
import type {
  ForgeApproveInput,
  ForgeCapabilityId,
  ForgePickPathsInput,
  ForgeRequestInput,
  ForgeRollbackInput,
  ForgeToggleInput,
  ImageOptimizeRequest,
  PdfComposeRequest,
} from '../../../../packages/contracts/src/forge.ts';
import { ForgeService } from '../../../../packages/core/src/forge-service.ts';
import { forgeRequestPaths, normalizeComparisonPath } from '../../../../packages/core/src/forge-paths.ts';
import { forgetOnDestroyed, PickedPathRegistry } from '../../../../packages/core/src/picked-path-registry.ts';
import { assertNoSymlinkSegments, isLocalAbsolutePath, isUncOrDevicePath } from '../../../../packages/core/src/security-primitives.ts';
import {
  bufferToDataUrl,
  createDefaultNodeImageProcessor,
  mimeTypeForImageFormat,
  type ImageProcessor,
  type ImageTransformPayload,
} from '../../../../packages/core/src/image-capability.ts';
import { readAcpWorkspaceSources } from '../../../../packages/storage/src/acp-workspace-store.ts';
import type { PairedCodex } from '../../../../packages/core/src/codex-pairing.ts';
import { createForgeIsolation } from './forge-isolation.ts';
import { createForgeExternal, externalMethods } from './forge-external.ts';
import { forgeAgentInvocationEnabled } from '../../../../packages/contracts/src/forge.ts';

const FORGE_CHANNEL = 'arconte:forge';
const UNSCOPED_PATH_MESSAGE =
  'Sin proyecto, FORJA solo usa archivos elegidos con «Elegir…». Elige el archivo o el destino con el botón, o selecciona un proyecto registrado.';

const FORGE_METHODS = new Set([
  'snapshot',
  'request',
  'sandbox',
  'approve',
  'disable',
  'rollback',
  'inspectPdf',
  'composePdf',
  'inspectImage',
  'previewImage',
  'optimizeImage',
  'pickPaths',
  'runIsolatedPackage',
  'preparePackage',
  'cancelIsolatedPackage',
  ...externalMethods,
]);

const FORGE_CANVAS_PARTITION = 'arconte-forge-canvas';
const FORGE_CANVAS_HTML =
  'data:text/html;charset=utf-8,' +
  encodeURIComponent(
    '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; script-src \'none\'"></head><body></body></html>',
  );

function createElectronCanvasImageProcessor(): { processor: ImageProcessor; close(): void } {
  const fallback = createDefaultNodeImageProcessor();
  let helperWindow: BrowserWindow | undefined;
  let helperReady: Promise<void> | undefined;

  const ensureWindow = async (): Promise<BrowserWindow> => {
    if (!helperWindow || helperWindow.isDestroyed()) {
      helperWindow = new BrowserWindow({
        show: false,
        width: 32,
        height: 32,
        webPreferences: {
          partition: FORGE_CANVAS_PARTITION,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          backgroundThrottling: false,
          spellcheck: false,
          webSecurity: true,
        },
      });
      const helperSession = helperWindow.webContents.session;
      helperSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
      helperSession.setPermissionCheckHandler(() => false);
      helperSession.setDevicePermissionHandler(() => false);
      markSessionHardened(helperSession);
      helperWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      helperWindow.webContents.on('will-navigate', event => event.preventDefault());
      helperWindow.webContents.on('will-redirect', event => event.preventDefault());
      helperWindow.webContents.on('will-frame-navigate', event => event.preventDefault());
      helperWindow.webContents.on('will-attach-webview', event => event.preventDefault());
      helperReady = undefined;
    }
    const current = helperWindow;
    const ready = helperReady ??= current.loadURL(FORGE_CANVAS_HTML);
    try {
      await ready;
    } catch (error) {
      if (helperReady === ready) helperReady = undefined;
      throw error;
    }
    return current;
  };

  const processor: ImageProcessor = {
    async transform(payload: ImageTransformPayload) {
      if (!app.isPackaged && process.env.ARCONTE_FORGE_NODE_CODEC === '1') {
        return fallback.transform(payload);
      }

      try {
        const win = await ensureWindow();
        const dataUrl = bufferToDataUrl(payload.inputBuffer, payload.inputFormat);
        const targetMime = mimeTypeForImageFormat(payload.targetFormat);
        const flattenAlpha = payload.targetFormat === 'jpeg';
        const script = `
          (async () => {
            const img = new Image();
            await new Promise((resolve, reject) => {
              img.onload = () => resolve();
              img.onerror = () => reject(new Error('No se pudo decodificar la imagen en Chromium.'));
              img.src = ${JSON.stringify(dataUrl)};
            });
            const canvas = document.createElement('canvas');
            canvas.width = ${Math.trunc(payload.targetWidth)};
            canvas.height = ${Math.trunc(payload.targetHeight)};
            const ctx = canvas.getContext('2d');
            if (!ctx) throw new Error('Contexto 2D no disponible.');
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            if (${JSON.stringify(flattenAlpha)}) {
              ctx.fillStyle = ${JSON.stringify(payload.backgroundHex)};
              ctx.fillRect(0, 0, canvas.width, canvas.height);
            }
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            return canvas.toDataURL(${JSON.stringify(targetMime)}, ${Math.max(0.01, Math.min(1, payload.quality / 100))});
          })();
        `;
        const encodedDataUrl = (await win.webContents.executeJavaScript(script, true)) as string;
        const commaIndex = encodedDataUrl.indexOf(',');
        if (commaIndex < 0 || !encodedDataUrl.startsWith(`data:${targetMime}`)) {
          return fallback.transform(payload);
        }
        const outputBuffer = Buffer.from(encodedDataUrl.slice(commaIndex + 1), 'base64');
        return { outputBuffer, previewDataUrl: encodedDataUrl };
      } catch {
        return fallback.transform(payload);
      }
    },
  };

  return {
    processor,
    close() {
      if (helperWindow && !helperWindow.isDestroyed()) {
        helperWindow.destroy();
      }
      helperWindow = undefined;
      helperReady = undefined;
    },
  };
}

async function handlePickPaths(event: IpcMainInvokeEvent, input: ForgePickPathsInput): Promise<string[]> {
  const owner = BrowserWindow.fromWebContents(event.sender);
  if (input.kind === 'save-pdf' || input.kind === 'save-image') {
    const isPdf = input.kind === 'save-pdf';
    const options: Electron.SaveDialogOptions = {
      title: isPdf ? 'Guardar PDF compuesto' : 'Guardar imagen optimizada',
      defaultPath: input.defaultName,
      filters: isPdf
        ? [{ name: 'Documentos PDF', extensions: ['pdf'] }]
        : [{ name: 'Imágenes', extensions: ['webp', 'jpg', 'jpeg', 'png'] }],
    };
    const result = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options);
    return result.canceled || !result.filePath ? [] : [result.filePath];
  }

  const isPdf = input.kind === 'pdf';
  const options: Electron.OpenDialogOptions = {
    title: isPdf ? 'Elegir archivos PDF' : 'Elegir imagen',
    properties: isPdf ? ['openFile', 'multiSelections'] : ['openFile'],
    filters: isPdf
      ? [{ name: 'Documentos PDF', extensions: ['pdf'] }]
      : [{ name: 'Imágenes soportadas', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
  };
  const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
  return result.canceled ? [] : result.filePaths;
}

function asObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Los datos de entrada para FORJA no son válidos. Revísalos e inténtalo de nuevo.');
  }
  return value as Record<string, unknown>;
}

// El actor «agent» solo se acepta en el mismo modo de laboratorio que habilita la invocación
// desde agentes (sin empaquetar y con ARCONTE_FORGE_AGENT_LAB=1); en cualquier otro caso es «user».
function resolveForgeActor(payload: Record<string, unknown>): 'user' | 'agent' {
  if (!forgeAgentInvocationEnabled(app.isPackaged, process.env.ARCONTE_FORGE_AGENT_LAB)) return 'user';
  return payload.actor === 'agent' ? 'agent' : 'user';
}

function resolveAuthorizedForgeRoot(
  dataRoot: string,
  payload: Record<string, unknown>,
  actor: 'user' | 'agent',
): string | undefined {
  const rawRoot = typeof payload.projectRoot === 'string' ? payload.projectRoot.trim() : '';
  if (rawRoot && (isUncOrDevicePath(rawRoot) || !isLocalAbsolutePath(rawRoot))) {
    throw new Error('FORJA requiere una ruta de proyecto local.');
  }
  const { projects } = readAcpWorkspaceSources(dataRoot);
  const projectId = typeof payload.projectId === 'string' ? payload.projectId.trim() : '';
  if (projectId) {
    const byId = projects.find(item => item.id === projectId);
    if (!byId || isUncOrDevicePath(byId.root)) {
      throw new Error('Este proyecto no está autorizado en FORJA. Elige un proyecto registrado e inténtalo de nuevo.');
    }
    return byId.root;
  }
  if (rawRoot) {
    assertNoSymlinkSegments(rawRoot);
    const normInput = existsSync(rawRoot) ? normalizeComparisonPath(realpathSync.native(rawRoot)) : normalizeComparisonPath(rawRoot);
    const matched = projects.find(item => {
      if (isUncOrDevicePath(item.root)) return false;
      const normItem = existsSync(item.root) ? normalizeComparisonPath(realpathSync.native(item.root)) : normalizeComparisonPath(item.root);
      return normItem === normInput;
    });
    if (!matched) {
      throw new Error('La carpeta elegida no pertenece a un proyecto autorizado en FORJA.');
    }
    return matched.root;
  }
  if (actor === 'agent') {
    throw new Error('Las ejecuciones de agente en FORJA requieren un proyecto registrado autorizado.');
  }
  return undefined;
}


export function registerForge(
  dataRoot: string,
  assertSender: (event: IpcMainInvokeEvent) => void,
  getForgeVerifierTrustedKeys: () => TrustedPublicKeyMap = () => ({}),
  pairing?: PairedCodex,
) {
  const imageRuntime = createElectronCanvasImageProcessor();
  const service = new ForgeService({ dataRoot, imageProcessor: imageRuntime.processor });
  const isolation = createForgeIsolation(dataRoot, getForgeVerifierTrustedKeys);
  const external = createForgeExternal(dataRoot, getForgeVerifierTrustedKeys, pairing);
  const pickedPaths = new PickedPathRegistry();
  const trackedSenders = new WeakSet<object>();

  // Sin proyecto registrado, FORJA solo toca archivos que el usuario eligió en el diálogo
  // nativo de esta misma ventana; una ruta escrita a mano desde el renderer no basta.
  function authorizedRootOrPickedPaths(
    event: IpcMainInvokeEvent,
    method: string,
    payload: Record<string, unknown>,
    actor: 'user' | 'agent',
  ): string | undefined {
    const projectRoot = resolveAuthorizedForgeRoot(dataRoot, payload, actor);
    if (projectRoot === undefined) {
      pickedPaths.assertPicked(event.sender, forgeRequestPaths(method, payload), UNSCOPED_PATH_MESSAGE);
      if ((method === 'composePdf' || method === 'optimizeImage') && typeof payload.outputPath === 'string' && payload.outputPath.trim()) {
        if (!pickedPaths.consumeIfPresent(event.sender, payload.outputPath)) {
          throw new Error(UNSCOPED_PATH_MESSAGE);
        }
      }
    }
    return projectRoot;
  }

  let pendingOperations = 0;
  const quotaWork = new QuotaOperationTracker();
  async function invoke(event: IpcMainInvokeEvent, method: unknown, input: unknown) {
    if (typeof method !== 'string' || !FORGE_METHODS.has(method)) {
      throw new Error(`No se reconoce esa operación en FORJA: ${String(method)}.`);
    }

    if (externalMethods.has(method)) return external.handle(event, method, asObject(input));
    switch (method) {
      case 'snapshot':
        return service.getSnapshot();
      case 'request':
        return service.requestCapability(asObject(input) as unknown as ForgeRequestInput);
      case 'sandbox': {
        const payload = asObject(input);
        return service.runSandboxTests(payload.capabilityId as ForgeCapabilityId);
      }
      case 'approve':
        return service.approveAndActivate(asObject(input) as unknown as ForgeApproveInput);
      case 'disable':
        return service.disableCapability(asObject(input) as unknown as ForgeToggleInput);
      case 'rollback':
        return service.rollbackCapability(asObject(input) as unknown as ForgeRollbackInput);
      case 'inspectPdf': {
        const payload = asObject(input);
        const actor = resolveForgeActor(payload);
        return service.inspectPdf({
          path: String(payload.path ?? ''),
          projectRoot: authorizedRootOrPickedPaths(event, method, payload, actor),
          actor,
        });
      }
      case 'composePdf': {
        const payload = asObject(input);
        const actor = resolveForgeActor(payload);
        return service.composePdf({
          ...(payload as unknown as PdfComposeRequest),
          projectRoot: authorizedRootOrPickedPaths(event, method, payload, actor),
          actor,
        });
      }
      case 'inspectImage': {
        const payload = asObject(input);
        const actor = resolveForgeActor(payload);
        return service.inspectImage({
          path: String(payload.path ?? ''),
          projectRoot: authorizedRootOrPickedPaths(event, method, payload, actor),
          actor,
        });
      }
      case 'previewImage': {
        const payload = asObject(input);
        const actor = resolveForgeActor(payload);
        return service.previewImage({
          ...(payload as unknown as ImageOptimizeRequest),
          projectRoot: authorizedRootOrPickedPaths(event, method, payload, actor),
          actor,
        });
      }
      case 'optimizeImage': {
        const payload = asObject(input);
        const actor = resolveForgeActor(payload);
        return service.optimizeImage({
          ...(payload as unknown as ImageOptimizeRequest),
          projectRoot: authorizedRootOrPickedPaths(event, method, payload, actor),
          actor,
        });
      }
      case 'pickPaths': {
        const picked = await handlePickPaths(event, asObject(input) as unknown as ForgePickPathsInput);
        pickedPaths.remember(event.sender, picked);
        forgetOnDestroyed(pickedPaths, event.sender, trackedSenders);
        return picked;
      }
      case 'runIsolatedPackage':
        return isolation.run(event, asObject(input), () => assertSender(event));
      case 'preparePackage':
        return isolation.prepare(event, asObject(input), () => assertSender(event));
      case 'cancelIsolatedPackage':
        return isolation.cancel(event.sender.id);
    }
  }
  handleDesktopIpc(ipcMain, FORGE_CHANNEL, assertSender, async (event, method: unknown, input: unknown) => {
    pendingOperations++;
    try {
      const id = quotaJobId();
      const projectId = input && typeof input === 'object' && 'projectId' in input && typeof input.projectId === 'string' ? input.projectId : undefined;
      const operation = typeof method === 'string' && FORGE_METHODS.has(method) ? method : 'unknown';
      const actor = operation === 'invokeExternal' && input && typeof input === 'object' && 'provider' in input ? input.provider : undefined;
      const provider = actor && actor !== 'desktop' ? quotaProvider(actor) : undefined;
      return await quotaWork.run(workItem('forge', id, operation, { projectId, provider }), () => invoke(event, method, input));
    } finally { pendingOperations--; }
  });

  return {
    service,
    get hasActiveWork() { return pendingOperations > 0 || isolation.hasActiveWork; },
    activeQuotaProviders: () => quotaWork.activeQuotaProviders(),
    collectQuotaWork: () => quotaWork.collectQuotaWork(),
    async stopQuotaWork() {
      const [receipt, isolated, externalJobs] = await Promise.allSettled([
        quotaWork.stopQuotaWork(), isolation.close(), external.stopActive(quotaPauseReason),
      ]);
      const rows = receipt.status === 'fulfilled' ? receipt.value : [];
      if ([isolated, externalJobs].some(result => result.status === 'rejected')) {
        rows.push(workItem('forge', 'cleanup', 'unconfirmed', { outcome: 'unconfirmed', detail: 'Comprueba el estado de la operación aislada.' }));
      }
      return rows;
    },
    async close() {
      imageRuntime.close();
      const results = await Promise.allSettled([isolation.close(), external.close()]);
      for (const result of results) if (result.status === 'rejected') throw result.reason;
    },
  };
}
