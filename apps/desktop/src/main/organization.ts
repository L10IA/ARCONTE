import { handleDesktopIpc } from './quota-checkpoint-admission.ts';
import { diagnosticFailure } from '../../../../packages/core/src/diagnostic-metadata.ts';
import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { OrganizationError, type OrganizationSources, type CreateOrganizationEntity, type UpdateOrganizationEntity,
  type ArchiveOrganizationEntity, type OrganizationRelationInput, type CreateProjectTask } from '../../../../packages/contracts/src/organization.ts';
import type { CreateTaskInput, Task } from '../../../../packages/contracts/src/task.ts';
import { OrganizationService } from '../../../../packages/core/src/organization-service.ts';
import { OrganizationStore } from '../../../../packages/storage/src/organization-store.ts';
import { desktopChannels } from '../desktop-api.ts';

/** Reads complete source snapshots without creating ACP services or connecting agents. */
export function registerOrganization(dataRoot: string, assertSender: (event: IpcMainInvokeEvent) => void,
  getSources: () => OrganizationSources, saveTask: (input: CreateTaskInput) => Task) {
  let service: OrganizationService | undefined;
  const current = () => service ??= new OrganizationService(new OrganizationStore(dataRoot));
  handleDesktopIpc(ipcMain, desktopChannels.organization, assertSender, (event, method: unknown, input: unknown) => {
    let readingSources = false;
    let syncingSources = false;
    try {
      if (typeof method !== 'string' || !['snapshot', 'create', 'update', 'setArchived', 'relate', 'unrelate', 'createProjectTask'].includes(method)) {
        throw new OrganizationError('invalid-input', 'Operación de organización desconocida.');
      }
      if (method !== 'snapshot' && (!input || typeof input !== 'object' || Array.isArray(input))) {
        throw new OrganizationError('invalid-input', 'Revisa los datos del elemento.');
      }
      // Fail closed if either source cannot be read: never mark a partial snapshot absent.
      readingSources = true;
      const sources = getSources();
      readingSources = false;
      const catalog = current();
      syncingSources = true;
      const snapshot = catalog.syncSources(sources);
      syncingSources = false;
      switch (method) {
        case 'snapshot': return snapshot;
        case 'create': return catalog.create(input as CreateOrganizationEntity);
        case 'update': return catalog.update(input as UpdateOrganizationEntity);
        case 'setArchived': return catalog.setArchived(input as ArchiveOrganizationEntity);
        case 'relate': return catalog.relate(input as OrganizationRelationInput);
        case 'unrelate': return catalog.unrelate(input as OrganizationRelationInput);
        case 'createProjectTask': return catalog.createProjectTask(input as CreateProjectTask, saveTask);
      }
    } catch (error) {
      if (readingSources || (syncingSources && error instanceof OrganizationError && error.code === 'invalid-input')) {
        console.error('Organization source read:', diagnosticFailure(error));
        throw new Error('[organization:source-unavailable] No se pudieron leer las tareas o los proyectos de origen.');
      }
      if (error instanceof OrganizationError) throw new Error(`[organization:${error.code}] ${error.message}`);
      console.error('Organization operation:', diagnosticFailure(error));
      throw new Error('[organization:unavailable] No se pudo leer o guardar la organización.');
    }
  });
  return {
    snapshot: () => current().syncSources(getSources()),
    setProjectArchived: (projectId: string, archived: boolean) => current().setSourceProjectArchived(projectId, archived),
    close() { service?.close(); },
  };
}
