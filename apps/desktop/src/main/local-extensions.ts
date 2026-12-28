import { dialog, ipcMain, type BrowserWindow, type OpenDialogOptions } from 'electron';
import type { ExtensionGuard } from '../../../../packages/core/src/extension-review.ts';
import { chatAdmission, type ChatHost } from './governance/chat-work.ts';
import type { OrganizationSnapshot } from '../../../../packages/contracts/src/organization.ts';
import type { ExtensionCreation, ExtensionEdit, ExtensionImportSelection, ExtensionManagement, ExtensionRead } from '../../../../packages/contracts/src/local-extensions.ts';
import { extensionLocations } from '../../../../packages/core/src/local-extension-discovery.ts';
import { LocalExtensionLibrary } from '../../../../packages/core/src/local-extension-library.ts';
import { desktopChannels } from '../desktop-api.ts';
import { handleDesktopIpc } from './quota-checkpoint-admission.ts';

export function registerLocalExtensions(host: ChatHost, guard: ExtensionGuard, organization: () => OrganizationSnapshot,
  registeredProjects: () => readonly { id: string; root: string }[], getWindow: () => BrowserWindow | null) {
  const {dataRoot,assertSender}=host;
  const library = new LocalExtensionLibrary(dataRoot, () => {
    // A location entered in Organización is descriptive. Only an ACP-registered workspace or a
    // directory granted by the native picker authorizes discovery below a project root.
    try {
      const registered = new Map(registeredProjects().map(project => [project.id, project.root]));
      const projects = organization().entities.flatMap(entity => {
        const root = entity.source?.provider === 'acp-v1' && entity.source.kind === 'project' && registered.get(entity.source.nativeId);
        return root && entity.kind === 'project' && !entity.archivedAt ? [{ id: entity.id, name: entity.name, root }] : [];
      });
      return extensionLocations(projects);
    } catch {
      return { locations: extensionLocations([]), warnings: ['No se pudieron revisar las carpetas de los proyectos registrados.'] };
    }
  }, organization);
  handleDesktopIpc(ipcMain, desktopChannels.localExtensions, assertSender, async (_event, method: unknown, input: unknown) => {
    const admission=chatAdmission(host);
    const verify=()=>{ admission(); assertSender(_event); };
    switch (method) {
      case 'list': return library.list();
      case 'create': return guard.run(()=>library.create(input as ExtensionCreation),verify);
      case 'scan':
        if (input !== 'skill' && input !== 'plugin') throw new Error('Selecciona skills o plugins.');
        return library.scan(input);
      case 'chooseFolder': {
        if (input !== 'skill' && input !== 'plugin') throw new Error('Selecciona skills o plugins.');
        const owner = getWindow();
        const options: OpenDialogOptions = { properties: ['openDirectory'], title: input === 'skill' ? 'Añadir carpeta de skills' : 'Añadir carpeta de plugins' };
        const choice = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
        return choice.canceled || !choice.filePaths[0] ? null : library.addFolder(input, choice.filePaths[0]);
      }
      case 'import': return guard.run(()=>library.importItems(input as ExtensionImportSelection[]),verify);
      case 'read': return library.read(input as ExtensionRead);
      case 'saveCopy': return guard.run(()=>library.saveCopy(input as ExtensionEdit),verify);
      case 'manage': return guard.run(()=>library.manage(input as ExtensionManagement),verify);
      default: throw new Error('Operación de extensiones desconocida.');
    }
  });
}
