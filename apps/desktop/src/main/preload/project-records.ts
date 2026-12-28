import { ipcRenderer } from 'electron';
import { desktopChannels } from '../../desktop-api.ts';
import type { ProjectRecordsApi } from '../../desktop-api/project-records.ts';

export const projectRecordsApi = {
  localExtensions: {
    list: () => ipcRenderer.invoke(desktopChannels.localExtensions, 'list'),
    create: input => ipcRenderer.invoke(desktopChannels.localExtensions, 'create', input),
    scan: kind => ipcRenderer.invoke(desktopChannels.localExtensions, 'scan', kind),
    chooseFolder: kind => ipcRenderer.invoke(desktopChannels.localExtensions, 'chooseFolder', kind),
    read: input => ipcRenderer.invoke(desktopChannels.localExtensions, 'read', input),
    importItems: items => ipcRenderer.invoke(desktopChannels.localExtensions, 'import', items),
    saveCopy: input => ipcRenderer.invoke(desktopChannels.localExtensions, 'saveCopy', input),
    manage: input => ipcRenderer.invoke(desktopChannels.localExtensions, 'manage', input),
  },
  quotaCheckpoint: {
    getSnapshot: () => ipcRenderer.invoke(desktopChannels.quotaCheckpoint, 'getSnapshot'),
    setCoverage: input => ipcRenderer.invoke(desktopChannels.quotaCheckpoint, 'setCoverage', input),
    resume: () => ipcRenderer.invoke(desktopChannels.quotaCheckpoint, 'resume'),
    retry: () => ipcRenderer.invoke(desktopChannels.quotaCheckpoint, 'retry'),
  },
  continuity: {
    getSnapshot: () => ipcRenderer.invoke(desktopChannels.continuity, 'getSnapshot'),
    createBackup: input => ipcRenderer.invoke(desktopChannels.continuity, 'createBackup', input),
    verifyBackup: backupId => ipcRenderer.invoke(desktopChannels.continuity, 'verifyBackup', { backupId }),
    restoreBackup: backupId => ipcRenderer.invoke(desktopChannels.continuity, 'restoreBackup', { backupId }),
  },
  contextMemory: {
    getSnapshot: () => ipcRenderer.invoke(desktopChannels.contextMemory, 'getSnapshot'),
    importIncremental: input => ipcRenderer.invoke(desktopChannels.contextMemory, 'importIncremental', input),
    importFromPicker: provider => ipcRenderer.invoke(desktopChannels.contextMemory, 'importFromPicker', provider),
    periodicStatus: () => ipcRenderer.invoke(desktopChannels.contextMemory, 'periodicStatus'),
    addPeriodicFiles: provider => ipcRenderer.invoke(desktopChannels.contextMemory, 'addPeriodicFiles', provider),
    stopPeriodic: () => ipcRenderer.invoke(desktopChannels.contextMemory, 'stopPeriodic'),
    search: query => ipcRenderer.invoke(desktopChannels.contextMemory, 'search', query),
    reassignConversation: input => ipcRenderer.invoke(desktopChannels.contextMemory, 'reassignConversation', input),
    listProjectDecisions: (projectId, options) =>
      ipcRenderer.invoke(desktopChannels.contextMemory, 'listProjectDecisions', {
        projectId,
        ...(options?.verify !== undefined ? { verify: options.verify } : {}),
      }),
    getResumeSummary: (projectId, offset) => ipcRenderer.invoke(desktopChannels.contextMemory, 'getResumeSummary', { projectId, offset }),
  },
  deliverables: {
    listProjectSummaries: projectId => ipcRenderer.invoke(desktopChannels.deliverables, 'listProjectSummaries', { projectId }),
    getSnapshot: projectId => ipcRenderer.invoke(desktopChannels.deliverables, 'getSnapshot', { projectId }),
    createDeliverable: input => ipcRenderer.invoke(desktopChannels.deliverables, 'createDeliverable', input),
    readDeliverableContent: deliverableId => ipcRenderer.invoke(desktopChannels.deliverables, 'readDeliverableContent', { deliverableId }),
    saveBoundedEdit: input => ipcRenderer.invoke(desktopChannels.deliverables, 'saveBoundedEdit', input),
    getVersionContent: (deliverableId, version) => ipcRenderer.invoke(desktopChannels.deliverables, 'getVersionContent', { deliverableId, version }),
    compareVersions: (deliverableId, fromVersion, toVersion) => ipcRenderer.invoke(desktopChannels.deliverables, 'compareVersions', { deliverableId, fromVersion, toVersion }),
    restoreVersion: input => ipcRenderer.invoke(desktopChannels.deliverables, 'restoreVersion', input),
    linkWatchedSource: input => ipcRenderer.invoke(desktopChannels.deliverables, 'linkWatchedSource', input),
    checkWatchedSources: input => ipcRenderer.invoke(desktopChannels.deliverables, 'checkWatchedSources', input),
    recordOutcome: input => ipcRenderer.invoke(desktopChannels.deliverables, 'recordOutcome', input),
  },
  collaboration: {
    getSnapshot: () => ipcRenderer.invoke(desktopChannels.collaboration, 'getSnapshot'),
    prepareHandoff: input => ipcRenderer.invoke(desktopChannels.collaboration, 'prepareHandoff', input),
    reconcileHandoffWrite: input => ipcRenderer.invoke(desktopChannels.collaboration, 'reconcileHandoffWrite', input),
    confirmHandoff: input => ipcRenderer.invoke(desktopChannels.collaboration, 'confirmHandoff', input),
    resolveDecision: input => ipcRenderer.invoke(desktopChannels.collaboration, 'resolveDecision', input),
    inspectMcpBridges: projectRoot => ipcRenderer.invoke(desktopChannels.collaboration, 'inspectMcpBridges', projectRoot),
  },
  sideChat: {
    getSnapshot: () => ipcRenderer.invoke(desktopChannels.sideChat, 'getSnapshot'),
    inspectSelection: input => ipcRenderer.invoke(desktopChannels.sideChat, 'inspectSelection', input),
    querySelection: input => ipcRenderer.invoke(desktopChannels.sideChat, 'querySelection', input),
    checkSelectionFreshness: threadId => ipcRenderer.invoke(desktopChannels.sideChat, 'checkSelectionFreshness', { threadId }),
    promoteToTask: input => ipcRenderer.invoke(desktopChannels.sideChat, 'promoteToTask', input),
  },
} satisfies Partial<ProjectRecordsApi>;

export const diagnosticsApi = {
  diagnosticsPortable: {
    getSnapshot: () => ipcRenderer.invoke(desktopChannels.diagnosticsPortable, 'getSnapshot'),
    runIntegrationDiagnostics: input => ipcRenderer.invoke(desktopChannels.diagnosticsPortable, 'runIntegrationDiagnostics', input),
    exportPortableBundle: input => ipcRenderer.invoke(desktopChannels.diagnosticsPortable, 'exportPortableBundle', input),
    exportEncryptedPortableBundle: input => ipcRenderer.invoke(desktopChannels.diagnosticsPortable, 'exportEncryptedPortableBundle', input),
    verifyPortableBundle: (bundlePath, options) =>
      ipcRenderer.invoke(desktopChannels.diagnosticsPortable, 'verifyPortableBundle', { bundlePath, options }),
    previewPortableImport: (bundlePath, options) =>
      ipcRenderer.invoke(desktopChannels.diagnosticsPortable, 'previewPortableImport', { bundlePath, options }),
    importPortableBundle: input => ipcRenderer.invoke(desktopChannels.diagnosticsPortable, 'importPortableBundle', input),
    executeAuthorizedRepairAction: input =>
      ipcRenderer.invoke(desktopChannels.diagnosticsPortable, 'executeAuthorizedRepairAction', input),
  },
  supportBundle: {
    applyRetention: policy => ipcRenderer.invoke(desktopChannels.supportBundle, 'applyRetention', policy),
    previewSupportBundle: input => ipcRenderer.invoke(desktopChannels.supportBundle, 'previewSupportBundle', input),
    exportSupportBundle: input => ipcRenderer.invoke(desktopChannels.supportBundle, 'exportSupportBundle', input),
  },
} satisfies Partial<ProjectRecordsApi>;
