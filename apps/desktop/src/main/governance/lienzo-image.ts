import { basename } from 'node:path';
import { BrowserWindow, dialog, type IpcMainInvokeEvent } from 'electron';
import type { LienzoApi } from '../../../../../packages/contracts/src/lienzo.ts';
import { visualStudioLimits, type VisualStudioApi } from '../../../../../packages/contracts/src/visual-studio.ts';
import { inspectImageBuffer } from '../../../../../packages/core/src/image-capability.ts';
import { hashAndReadBoundedFileByFd } from '../../../../../packages/core/src/security-primitives.ts';
import { saveProjectAssetByContent } from './lienzo-connector-assets.ts';

export async function publishLienzoImage(
  project: { id: string; root: string },
  visual: Pick<VisualStudioApi, 'registerImageVersion'>,
  image: { content: Buffer; sha256: string; format: ReturnType<typeof inspectImageBuffer>['format'] },
  name: string,
  provenance: string,
) {
  const { content, sha256, format } = image;
  const relativePath = `assets/lienzo/${sha256}.${format}`;
  try {
    // Una importación repetida reutiliza la copia por contenido.
    saveProjectAssetByContent(project.root, relativePath, content, sha256);
    const { asset } = await visual.registerImageVersion({ projectId: project.id, relativePath, provenance, notes: name.slice(0, 120) });
    return { asset, name };
  } catch {
    throw new Error('La imagen es válida, pero no se pudo guardar en la galería. Revisa la carpeta del proyecto y sus permisos.');
  }
}

export function createLienzoImagePicker(
  knownProjects: () => readonly { id: string; root: string | null }[],
  visual: Pick<VisualStudioApi, 'registerImageVersion'>,
) {
  let dialogOpen = false;
  return async (event: IpcMainInvokeEvent, projectId: unknown): ReturnType<LienzoApi['pickImage']> => {
    if (dialogOpen) throw new Error('Ya hay un selector de imágenes abierto. Ciérralo antes de abrir otro.');
    const project = knownProjects().find(item => item.id === projectId);
    if (!project?.root) throw new Error('Selecciona un proyecto con carpeta para insertar imágenes.');
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (!owner) throw new Error('No se pudo abrir el selector de imágenes.');
    let selection: Awaited<ReturnType<typeof dialog.showOpenDialog>>;
    dialogOpen = true;
    try {
      selection = await dialog.showOpenDialog(owner, {
        title: 'Insertar imagen en Maqueta',
        defaultPath: project.root,
        properties: ['openFile'],
        filters: [{ name: 'Imágenes', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
      });
    } finally {
      dialogOpen = false;
    }
    const source = selection.canceled ? undefined : selection.filePaths[0];
    if (!source) return null;
    const currentProject = knownProjects().find(item => item.id === project.id);
    if (currentProject?.root !== project.root) throw new Error('El proyecto cambió mientras se elegía la imagen.');

    const limit = visualStudioLimits.maxImageBytes;
    const name = basename(source);
    let image;
    try {
      const read = hashAndReadBoundedFileByFd(source, limit);
      image = { ...read, format: inspectImageBuffer(read.content, name).format };
    } catch {
      throw new Error('No se pudo leer el archivo. Elige una imagen PNG, JPEG o WebP válida de hasta 40 MB.');
    }
    return publishLienzoImage({ id: project.id, root: project.root }, visual, image, name, 'Importación desde Maqueta de LIENZO');
  };
}
