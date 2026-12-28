import { QuotaOperationTracker, workItem } from '../../../../../packages/core/src/quota-work.ts';
import { createHash, randomUUID } from 'node:crypto';
import { BrowserWindow, dialog, nativeImage, type IpcMainInvokeEvent, type WebContents } from 'electron';
import type { LienzoBlenderFrame, LienzoBlenderSceneRef } from '../../../../../packages/contracts/src/lienzo.ts';
import type { VisualStudioApi } from '../../../../../packages/contracts/src/visual-studio.ts';
import type { ForgeBlenderScene, ForgeBlenderService } from '../../../../../packages/core/src/forge-blender-service.ts';
import { publishLienzoImage } from './lienzo-image.ts';

interface BlenderSelection {
  id: string;
  senderId: number;
  projectId: string;
  root: string;
  scene: ForgeBlenderScene;
  unwatch(): void;
  result?: { id: string; frame: number; content: Buffer };
}

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

function watchRenderer(sender: WebContents, dispose: () => void) {
  const navigate = ({ isMainFrame, isSameDocument }: { isMainFrame: boolean; isSameDocument: boolean }) => {
    if (isMainFrame && !isSameDocument) dispose();
  };
  sender.on('did-start-navigation', navigate);
  sender.on('render-process-gone', dispose);
  sender.on('destroyed', dispose);
  return () => {
    sender.removeListener('did-start-navigation', navigate);
    sender.removeListener('render-process-gone', dispose);
    sender.removeListener('destroyed', dispose);
  };
}

function requireSceneRef(input: unknown, extra?: 'frame' | 'frameId'): LienzoBlenderSceneRef & Record<string, unknown> {
  if (!input || typeof input !== 'object' || Object.getPrototypeOf(input) !== Object.prototype) throw new Error('Escena inválida.');
  const ref = input as Record<string, unknown>;
  if (Object.keys(ref).some(key => key !== 'projectId' && key !== 'sceneId' && key !== extra)
    || typeof ref.projectId !== 'string' || typeof ref.sceneId !== 'string' || !uuid.test(ref.sceneId)) {
    throw new Error('Escena inválida.');
  }
  return { ...ref, projectId: ref.projectId, sceneId: ref.sceneId };
}


export function createLienzoBlenderConnector(
  getProjectRoot: (id: string) => string | null,
  forge: Pick<ForgeBlenderService, 'openScene' | 'renderFrame'>,
  visual: Pick<VisualStudioApi, 'registerImageVersion'>,
) {
  let selection: BlenderSelection | undefined;
  const quotaWork = new QuotaOperationTracker();
  let dialogOpen = false;
  let activeRender: { owner: BlenderSelection; controller: AbortController } | undefined;

  function clearSelection() {
    if (activeRender && activeRender.owner === selection) activeRender.controller.abort();
    selection?.unwatch();
    selection = undefined;
  }

  function project(id: unknown) {
    if (typeof id !== 'string' || !id || id.length > 1000) throw new Error('Selecciona un proyecto válido.');
    const root = getProjectRoot(id);
    if (!root) throw new Error('Selecciona un proyecto con carpeta para usar Blender.');
    return { id, root };
  }

  function owned(event: IpcMainInvokeEvent, ref: LienzoBlenderSceneRef) {
    if (selection?.id !== ref.sceneId || selection.senderId !== event.sender.id || selection.projectId !== ref.projectId) {
      throw new Error('Vuelve a abrir la escena de Blender en este proyecto.');
    }
    return selection;
  }

  function ensureCurrent(owner: BlenderSelection) {
    if (selection !== owner || project(owner.projectId).root !== owner.root) {
      throw new Error('La escena o el proyecto cambió. Vuelve a abrir la escena.');
    }
  }

  return {
    quotaWork,
    async openScene(event: IpcMainInvokeEvent, projectId: unknown) {
      if (dialogOpen || activeRender) throw new Error('Espera a que termine la selección o el render.');
      const { id, root } = project(projectId);
      const owner = BrowserWindow.fromWebContents(event.sender);
      if (!owner) throw new Error('No se pudo abrir el selector de escenas.');
      dialogOpen = true;
      let navigated = false;
      let opened: BlenderSelection | undefined;
      const unwatch = watchRenderer(event.sender, () => {
        navigated = true;
        if (opened && selection === opened) clearSelection();
      });
      try {
        const choice = await dialog.showOpenDialog(owner, {
          title: 'Abrir escena de Blender', defaultPath: root, properties: ['openFile'],
          filters: [{ name: 'Escena de Blender', extensions: ['blend'] }],
        });
        if (navigated || choice.canceled || !choice.filePaths[0]) return null;
        if (project(id).root !== root) throw new Error('El proyecto cambió mientras se elegía la escena.');
        const scene = forge.openScene(choice.filePaths[0]);
        const sceneId = randomUUID();
        clearSelection();
        opened = { id: sceneId, senderId: event.sender.id, projectId: id, root, scene, unwatch };
        selection = opened;
        return { id: sceneId, name: scene.name };
      } finally {
        if (!opened) unwatch();
        dialogOpen = false;
      }
    },
    async renderFrame(event: IpcMainInvokeEvent, input: unknown): Promise<LienzoBlenderFrame> {
      const ref = requireSceneRef(input, 'frame');
      const owner = owned(event, ref);
      ensureCurrent(owner);
      const frame = ref.frame;
      if (typeof frame !== 'number' || !Number.isInteger(frame)) throw new Error('Introduce un número de fotograma válido.');
      if (activeRender || dialogOpen) throw new Error('Ya hay un render o selección de Blender en curso.');
      const controller = new AbortController();
      activeRender = { owner, controller };
      owner.result = undefined;
      try {
        const item = workItem('lienzo-blender', owner.id, 'rendering', { projectId: owner.projectId, cursor: String(frame) });
        const content = await quotaWork.run(item, signal => forge.renderFrame(owner.scene, frame, signal), controller.signal);
        ensureCurrent(owner);
        const image = nativeImage.createFromBuffer(content);
        if (image.isEmpty()) throw new Error('No se pudo previsualizar el resultado de Blender.');
        const { width, height } = image.getSize();
        const preview = Math.max(width, height) <= 640 ? image : image.resize(width >= height ? { width: 640 } : { height: 640 });
        const id = randomUUID();
        owner.result = { id, frame, content };
        return { id, frame, width, height, previewUrl: preview.toDataURL() };
      } finally {
        activeRender = undefined;
      }
    },
    cancelRender(event: IpcMainInvokeEvent, input: unknown) {
      const owner = owned(event, requireSceneRef(input));
      if (activeRender?.owner === owner) activeRender.controller.abort();
    },
    closeScene(event: IpcMainInvokeEvent, input: unknown) {
      const ref = requireSceneRef(input);
      if (selection?.id === ref.sceneId && selection.senderId === event.sender.id && selection.projectId === ref.projectId) {
        clearSelection();
      }
    },
    async importFrame(event: IpcMainInvokeEvent, input: unknown) {
      const ref = requireSceneRef(input, 'frameId');
      const owner = owned(event, ref);
      ensureCurrent(owner);
      const result = owner.result;
      if (!result || result.id !== ref.frameId) throw new Error('Renderiza el fotograma antes de importarlo.');
      const sha256 = createHash('sha256').update(result.content).digest('hex');
      const name = `${owner.scene.name.replace(/\.blend$/i, '').slice(0, 96)} · ${result.frame}.png`;
      return publishLienzoImage({ id: owner.projectId, root: owner.root }, visual,
        { format: 'png', sha256, content: result.content }, name, 'Render de Blender vía FORJA');
    },
    dispose() {
      clearSelection();
    },
  };
}
