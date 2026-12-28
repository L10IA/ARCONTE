import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import electron, { type IpcMain, type IpcMainInvokeEvent } from 'electron';
import type {
  LienzoApi,
  LienzoChangeEvent,
  LienzoExportTarget,
  LienzoFfmpegRenderInput,
  LienzoRetouchImageNodeInput,
  LienzoStartOAuthPkceInput,
  OpenLienzoIsolatedPreviewInput,
} from '../../../../../packages/contracts/src/lienzo.ts';
import { renderLienzoVideoWithFfmpeg } from '../../../../../packages/core/src/forge-ffmpeg-service.ts';
import { compileLienzoDocument } from '../../../../../packages/core/src/lienzo-codegen.ts';
import type { LienzoConnectorVault } from '../../../../../packages/core/src/lienzo-connectors-vault.ts';
import type { LienzoService } from '../../../../../packages/core/src/lienzo-service.ts';
import { desktopChannels } from '../../desktop-api.ts';
import { openIsolatedPreviewWindow } from '../isolated-preview.ts';
import { resolvePrototype, verifyNewPrototypeAssets, type PrototypeMedia } from './lienzo-prototype-assets.ts';
import { openPrototypePreview, renderPrototypeThumbnail } from './lienzo-prototype-preview.ts';
import { createLienzoHandler, sanitizeLienzoIpcError, toLienzoChangePayload, type LienzoConnectorAssetStore } from './lienzo-handler.ts';
import { type AssertSender, rejectUnsafeIpcInput } from './ipc-input.ts';
import type { createLienzoBlenderConnector } from './lienzo-blender.ts';
import type { createLienzoLiveMcpManager, LienzoLiveAgentActor } from './lienzo-mcp-session.ts';
import type { createLienzoOAuthManager } from './lienzo-oauth-session.ts';
import type { createLienzoRetouchRunner } from './lienzo-retouch-ipc.ts';

const { ipcMain } = electron;

export { createLienzoHandler, toLienzoChangePayload };

export interface LienzoDesktopExtras {
  dataRoot?: string;
  prototypeGallery?: PrototypeMedia['gallery'];
  getProjectRoot?: (projectId: string) => string | null;
  /** Publica en la galería del proyecto las imágenes que traen los conectores. */
  registerImage?: LienzoConnectorAssetStore['registerImage'];
  liveMcp?: ReturnType<typeof createLienzoLiveMcpManager>;
  retouchImageNode?: ReturnType<typeof createLienzoRetouchRunner>;
  oauthManager?: ReturnType<typeof createLienzoOAuthManager>;
}

export function registerLienzo(
  assertSender: AssertSender,
  service: Parameters<typeof createLienzoHandler>[0],
  getKnownProjectIds?: () => readonly string[],
  ipc: Pick<IpcMain, 'handle'> = ipcMain,
  pickImage?: (event: IpcMainInvokeEvent, projectId: unknown) => ReturnType<LienzoApi['pickImage']>,
  blender?: ReturnType<typeof createLienzoBlenderConnector>,
  connectorVault?: Pick<LienzoConnectorVault, 'listConnectors' | 'getConnectorMeta' | 'setSecret' | 'getSecret' | 'deleteSecret'>,
  extras?: LienzoDesktopExtras,
): void {
  const getProjectRoot = extras?.getProjectRoot;
  const handle = createLienzoHandler(
    service,
    getKnownProjectIds,
    connectorVault,
    getProjectRoot ? { getProjectRoot, registerImage: extras?.registerImage } : undefined,
  );
  const media: PrototypeMedia | undefined = getProjectRoot && extras?.prototypeGallery
    ? { root: getProjectRoot, gallery: extras.prototypeGallery, thumbnail: renderPrototypeThumbnail }
    : undefined;
  const readStudio = (id: string) => handle('getPrototypeStudio', id) as ReturnType<LienzoApi['getPrototypeStudio']>;
  handleDesktopIpc(ipc, desktopChannels.lienzo, assertSender, async (event, method: unknown, input: unknown) => {
    try {
      rejectUnsafeIpcInput(input, [], {
        onError: msg => new Error(`${msg} (propiedad no permitida)`),
      });
      if (method === 'pickImage' && pickImage) return await pickImage(event, input);
      if (method === 'savePrototypeStudio') await verifyNewPrototypeAssets(input, readStudio, media);
      if (method === 'getPrototypeAssets') return (await resolvePrototype(input, false, readStudio, media)).assets;
      if (method === 'openPrototypePreview') return await openPrototypePreview(resolvePrototype(input, true, readStudio, media));
      if (method === 'openIsolatedPreview') {
        if (!input || typeof input !== 'object' || Array.isArray(input)) {
          throw new Error('Entrada inválida para abrir vista previa aislada.');
        }
        const req = input as OpenLienzoIsolatedPreviewInput;
        const target: LienzoExportTarget = req.target === 'react-tailwind' ? 'react-tailwind' : 'html-css';
        const compiled = await handle('compileDocument', {
          projectId: req.projectId,
          documentId: req.documentId,
          target,
          ...(req.frameId !== undefined ? { frameId: req.frameId } : {}),
        }) as ReturnType<typeof compileLienzoDocument>;
        const cssFile = compiled.files.find(f => f.path === 'styles.css')?.content ?? '';
        const tokensFile = compiled.files.find(f => f.path === 'tokens.css')?.content ?? '';
        const htmlFile = compiled.files.find(f => f.path === 'index.html')?.content ?? '';
        const bodyMatch = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(htmlFile);
        const htmlBody = bodyMatch ? bodyMatch[1]! : compiled.previewHtml;
        return await openIsolatedPreviewWindow({
          title: compiled.documentName,
          htmlBody,
          css: `${tokensFile}\n${cssFile}`,
          width: typeof req.width === 'number' && Number.isFinite(req.width) ? req.width : undefined,
          height: typeof req.height === 'number' && Number.isFinite(req.height) ? req.height : undefined,
        });
      }
      if (blender) {
        switch (method) {
          case 'openBlenderScene': return await blender.openScene(event, input);
          case 'renderBlenderFrame': return await blender.renderFrame(event, input);
          case 'cancelBlenderRender': return await blender.cancelRender(event, input);
          case 'closeBlenderScene': return await blender.closeScene(event, input);
          case 'importBlenderFrame': return await blender.importFrame(event, input);
        }
      }
      if (method === 'startLiveMcpSession') {
        if (!extras?.liveMcp) throw new Error('Sesión MCP en vivo no disponible.');
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Entrada inválida para sesión MCP en vivo.');
        const req = input as { projectId: string; actor: LienzoLiveAgentActor };
        // Igual que el resto de operaciones de LIENZO: solo proyectos registrados.
        const known = getKnownProjectIds?.();
        if (known && known.length > 0 && !known.includes(req.projectId)) {
          throw new Error('El proyecto seleccionado no está registrado en ARCONTE.');
        }
        return await extras.liveMcp.startSession({ projectId: req.projectId, actor: req.actor });
      }
      if (method === 'listLiveMcpSessions') {
        if (!extras?.liveMcp) return [];
        return extras.liveMcp.listActiveSessions(typeof input === 'string' ? input : undefined);
      }
      if (method === 'stopLiveMcpSession') {
        if (!extras?.liveMcp) return { stopped: false, sessionId: String(input ?? '') };
        if (typeof input !== 'string' || !input.trim()) throw new Error('sessionId inválido.');
        return await extras.liveMcp.stopSession(input.trim());
      }
      if (method === 'retouchImageNode') {
        if (!extras?.retouchImageNode) throw new Error('Motor de retoque por máscara no disponible.');
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Entrada inválida para retoque de imagen.');
        return await extras.retouchImageNode(input as LienzoRetouchImageNodeInput);
      }
      if (method === 'startOAuthPkce') {
        if (!extras?.oauthManager) throw new Error('Gestor OAuth PKCE no disponible.');
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Entrada inválida para OAuth PKCE.');
        return await extras.oauthManager.startOAuthPkceFlow(input as LienzoStartOAuthPkceInput);
      }
      if (method === 'renderVideoFfmpeg') {
        if (!extras?.dataRoot || !extras?.getProjectRoot) throw new Error('Exportador FFmpeg LGPL no disponible.');
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Entrada inválida para renderizar video.');
        const req = input as LienzoFfmpegRenderInput;
        const projectRoot = extras.getProjectRoot(req.projectId);
        if (!projectRoot) throw new Error('Selecciona un proyecto con carpeta local para exportar video.');
        const doc = await service.getDocument(req.projectId, req.documentId);
        return await renderLienzoVideoWithFfmpeg({
          dataRoot: extras.dataRoot,
          projectRoot,
          doc,
          format: req.format === 'webm' ? 'webm' : 'mp4',
          width: req.width,
          height: req.height,
          fps: req.fps,
        });
      }
      return await handle(method, input);
    } catch (error) {
      throw sanitizeLienzoIpcError(error);
    }
  });
}

/**
 * Reenvía los avisos de cambio de LIENZO a la ventana principal. `send` debe
 * entregar solo a la ventana principal verificada (lo decide `index.ts`); aquí
 * se garantiza que el contenido enviado sean metadatos acotados, nunca el documento.
 */
export function bridgeLienzoChanges(
  service: Pick<LienzoService, 'subscribe'>,
  send: (channel: string, event: LienzoChangeEvent) => void,
): () => void {
  return service.subscribe(event => {
    const payload = toLienzoChangePayload(event);
    if (!payload) return;
    try {
      send(desktopChannels.lienzoChanged, payload);
    } catch {
      /* Si la ventana se cerró, el aviso se descarta; el documento ya está guardado. */
    }
  });
}
