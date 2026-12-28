import { ipcRenderer } from 'electron';
import { desktopChannels } from '../../desktop-api.ts';
import type { WorkbenchApi } from '../../desktop-api/workbench.ts';

export const workbenchApi = {
  forge: {
    getSnapshot: () => ipcRenderer.invoke(desktopChannels.forge, 'snapshot'),
    requestCapability: input => ipcRenderer.invoke(desktopChannels.forge, 'request', input),
    runSandboxTests: capabilityId => ipcRenderer.invoke(desktopChannels.forge, 'sandbox', { capabilityId }),
    approveAndActivate: input => ipcRenderer.invoke(desktopChannels.forge, 'approve', input),
    disableCapability: input => ipcRenderer.invoke(desktopChannels.forge, 'disable', input),
    rollbackCapability: input => ipcRenderer.invoke(desktopChannels.forge, 'rollback', input),
    inspectPdf: input => ipcRenderer.invoke(desktopChannels.forge, 'inspectPdf', input),
    composePdf: input => ipcRenderer.invoke(desktopChannels.forge, 'composePdf', input),
    inspectImage: input => ipcRenderer.invoke(desktopChannels.forge, 'inspectImage', input),
    previewImage: input => ipcRenderer.invoke(desktopChannels.forge, 'previewImage', input),
    optimizeImage: input => ipcRenderer.invoke(desktopChannels.forge, 'optimizeImage', input),
    pickPaths: input => ipcRenderer.invoke(desktopChannels.forge, 'pickPaths', input),
    preparePackage: input => ipcRenderer.invoke(desktopChannels.forge, 'preparePackage', input),
    runIsolatedPackage: (projectId, includeInput, receiptId) => ipcRenderer.invoke(desktopChannels.forge, 'runIsolatedPackage', { projectId, includeInput, receiptId }),
    cancelIsolatedPackage: () => ipcRenderer.invoke(desktopChannels.forge, 'cancelIsolatedPackage'),
    reviewExternal: projectId => ipcRenderer.invoke(desktopChannels.forge, 'reviewExternal', { projectId }),
    qualifyExternal: projectId => ipcRenderer.invoke(desktopChannels.forge, 'qualifyExternal', { projectId }),
    activateExternal: (projectId, expectedHash) => ipcRenderer.invoke(desktopChannels.forge, 'activateExternal', { projectId, expectedHash }),
    rollbackExternal: (projectId, rollbackId) => ipcRenderer.invoke(desktopChannels.forge, 'rollbackExternal', { projectId, rollbackId }),
    invokeExternal: (projectId, activationId, provider, text) =>
      ipcRenderer.invoke(desktopChannels.forge, 'invokeExternal', { projectId, activationId, provider, text }),
    cancelExternal: projectId => ipcRenderer.invoke(desktopChannels.forge, 'cancelExternal', { projectId }),
  },
  arconteHub: {
    getSnapshot: () => ipcRenderer.invoke(desktopChannels.arconteHub, 'getSnapshot'),
    setConnectorEnabled: enabled => ipcRenderer.invoke(desktopChannels.arconteHub, 'setConnectorEnabled', { enabled }),
    previewTextTransfer: input => ipcRenderer.invoke(desktopChannels.arconteHub, 'previewTextTransfer', input),
    cancelTransfer: requestId => ipcRenderer.invoke(desktopChannels.arconteHub, 'cancelTransfer', { requestId }),
    receiveTextTransfer: input => ipcRenderer.invoke(desktopChannels.arconteHub, 'receiveTextTransfer', input),
    receiveFileTransfer: input => ipcRenderer.invoke(desktopChannels.arconteHub, 'receiveFileTransfer', input),
    queryFromHub: input => ipcRenderer.invoke(desktopChannels.arconteHub, 'queryFromHub', input),
    pickSourceFile: () => ipcRenderer.invoke(desktopChannels.arconteHub, 'pickSourceFile'),
  },
  organization: {
    snapshot: () => ipcRenderer.invoke(desktopChannels.organization, 'snapshot'),
    create: input => ipcRenderer.invoke(desktopChannels.organization, 'create', input),
    update: input => ipcRenderer.invoke(desktopChannels.organization, 'update', input),
    setArchived: input => ipcRenderer.invoke(desktopChannels.organization, 'setArchived', input),
    relate: input => ipcRenderer.invoke(desktopChannels.organization, 'relate', input),
    unrelate: input => ipcRenderer.invoke(desktopChannels.organization, 'unrelate', input),
    createProjectTask: input => ipcRenderer.invoke(desktopChannels.organization, 'createProjectTask', input),
  },
} satisfies WorkbenchApi;
