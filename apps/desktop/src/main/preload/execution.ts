import { ipcRenderer } from 'electron';
import { desktopChannels } from '../../desktop-api.ts';
import type { ExecutionApi } from '../../desktop-api/execution.ts';

export const executionApi = {
  teamExecution: {
    getSnapshot: projectId => ipcRenderer.invoke(desktopChannels.teamExecution, 'getSnapshot', { projectId }),
    proposeTeamRun: input => ipcRenderer.invoke(desktopChannels.teamExecution, 'proposeTeamRun', input),
    confirmAndLaunchTeamRun: input => ipcRenderer.invoke(desktopChannels.teamExecution, 'confirmAndLaunchTeamRun', input),
    planWithOrchestrator: input => ipcRenderer.invoke(desktopChannels.teamExecution, 'planWithOrchestrator', input),
    cancelTeamRun: input => ipcRenderer.invoke(desktopChannels.teamExecution, 'cancelTeamRun', input),
    reconcileAndRetryWorkstream: input =>
      ipcRenderer.invoke(desktopChannels.teamExecution, 'reconcileAndRetryWorkstream', input),
    setCoordinatorAvailability: input =>
      ipcRenderer.invoke(desktopChannels.teamExecution, 'setCoordinatorAvailability', input),
    runTeamVerification: input => ipcRenderer.invoke(desktopChannels.teamExecution, 'runTeamVerification', input),
    acceptTeamReport: input => ipcRenderer.invoke(desktopChannels.teamExecution, 'acceptTeamReport', input),
  },
  visualStudio: {
    getSnapshot: projectId => ipcRenderer.invoke(desktopChannels.visualStudio, 'getSnapshot', projectId),
    getAssetThumbnail: input => ipcRenderer.invoke(desktopChannels.visualStudio, 'getAssetThumbnail', input),
    scanProjectImages: input => ipcRenderer.invoke(desktopChannels.visualStudio, 'scanProjectImages', input),
    registerImageVersion: input => ipcRenderer.invoke(desktopChannels.visualStudio, 'registerImageVersion', input),
    generateImageViaApi: input => ipcRenderer.invoke(desktopChannels.visualStudio, 'generateImageViaApi', input),
    generateImageViaCodex: input => ipcRenderer.invoke(desktopChannels.visualStudio, 'generateImageViaCodex', input),
    addAnnotation: input => ipcRenderer.invoke(desktopChannels.visualStudio, 'addAnnotation', input),
    resolveAnnotation: input => ipcRenderer.invoke(desktopChannels.visualStudio, 'resolveAnnotation', input),
    reopenAnnotation: input => ipcRenderer.invoke(desktopChannels.visualStudio, 'reopenAnnotation', input),
    runVisualA11yAudit: input => ipcRenderer.invoke(desktopChannels.visualStudio, 'runVisualA11yAudit', input),
  },
  workQueue: {
    getSnapshot: projectId => ipcRenderer.invoke(desktopChannels.workQueue, 'getSnapshot', projectId),
    enqueueTask: input => ipcRenderer.invoke(desktopChannels.workQueue, 'enqueueTask', input),
    claimNextReady: input => ipcRenderer.invoke(desktopChannels.workQueue, 'claimNextReady', input),
    updateTaskStatus: input => ipcRenderer.invoke(desktopChannels.workQueue, 'updateTaskStatus', input),
    createTaskRestorePoint: input => ipcRenderer.invoke(desktopChannels.workQueue, 'createTaskRestorePoint', input),
    restoreTaskPoint: input => ipcRenderer.invoke(desktopChannels.workQueue, 'restoreTaskPoint', input),
  },
} satisfies Partial<ExecutionApi>;

export const workflowApi = {
  workflowStudio: {
    getSnapshot: () => ipcRenderer.invoke(desktopChannels.workflowStudio, 'getSnapshot'),
    createTemplate: input => ipcRenderer.invoke(desktopChannels.workflowStudio, 'createTemplate', input),
    instantiateWorkflow: input => ipcRenderer.invoke(desktopChannels.workflowStudio, 'instantiateWorkflow', input),
    startStep: input => ipcRenderer.invoke(desktopChannels.workflowStudio, 'startStep', input),
    completeStep: input => ipcRenderer.invoke(desktopChannels.workflowStudio, 'completeStep', input),
    approveStepGate: input => ipcRenderer.invoke(desktopChannels.workflowStudio, 'approveStepGate', input),
    runParallelComparison: input => ipcRenderer.invoke(desktopChannels.workflowStudio, 'runParallelComparison', input),
    chooseComparisonBranch: input => ipcRenderer.invoke(desktopChannels.workflowStudio, 'chooseComparisonBranch', input),
    analyzeFileImpact: input => ipcRenderer.invoke(desktopChannels.workflowStudio, 'analyzeFileImpact', input),
    saveEgmConfig: input => ipcRenderer.invoke(desktopChannels.workflowStudio, 'saveEgmConfig', input),
    runEgmWorkflow: input => ipcRenderer.invoke(desktopChannels.workflowStudio, 'runEgmWorkflow', input),
    decideEgmRun: input => ipcRenderer.invoke(desktopChannels.workflowStudio, 'decideEgmRun', input),
    createImplementationFromEgm: input => ipcRenderer.invoke(desktopChannels.workflowStudio, 'createImplementationFromEgm', input),
  },
} satisfies Partial<ExecutionApi>;
