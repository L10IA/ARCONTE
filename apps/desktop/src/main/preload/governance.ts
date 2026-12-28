import { ipcRenderer, type IpcRendererEvent } from 'electron';
import type { LienzoChangeEvent } from '../../../../../packages/contracts/src/lienzo.ts';
import type { Lienzo11Ask } from '../../../../../packages/contracts/src/lienzo-11.ts';
import { desktopChannels } from '../../desktop-api.ts';
import type { GovernanceApi } from '../../desktop-api/governance.ts';

/** El proceso principal responde con un texto ya revisado para la persona, sin rutas ni detalles internos. */
async function studio11(action: 'start' | 'stop' | 'call' | 'refuse', input: object) {
  const reply = await ipcRenderer.invoke(desktopChannels.lienzo11, action, input) as { ok: true; value: never } | { ok: false; error: string };
  if (!reply.ok) throw new Error(reply.error);
  return reply.value;
}

export const governanceApi = {
  authorizedSavings: {
    listTechniques: () => ipcRenderer.invoke(desktopChannels.authorizedSavings, 'listTechniques'),
    getSnapshot: projectId => ipcRenderer.invoke(desktopChannels.authorizedSavings, 'getSnapshot', projectId),
    isAuthorized: (projectId, techniqueId) => ipcRenderer.invoke(desktopChannels.authorizedSavings, 'isAuthorized', { projectId, techniqueId }),
    grantAuthorization: input => ipcRenderer.invoke(desktopChannels.authorizedSavings, 'grantAuthorization', input),
    revokeAuthorization: input => ipcRenderer.invoke(desktopChannels.authorizedSavings, 'revokeAuthorization', input),
    recordComparison: input => ipcRenderer.invoke(desktopChannels.authorizedSavings, 'recordComparison', input),
    getProjectSummary: projectId => ipcRenderer.invoke(desktopChannels.authorizedSavings, 'getProjectSummary', projectId),
  },
  forgeAcquisition: {
    getSnapshot: () => ipcRenderer.invoke(desktopChannels.forgeAcquisition, 'getSnapshot'),
    startAcquisition: input => ipcRenderer.invoke(desktopChannels.forgeAcquisition, 'startAcquisition', input),
  },
  forgeVerifier: {
    getSnapshot: () => ipcRenderer.invoke(desktopChannels.forgeVerifier, 'getSnapshot'),
    recordAttestation: input => ipcRenderer.invoke(desktopChannels.forgeVerifier, 'recordAttestation', input),
    recordHumanApproval: input => ipcRenderer.invoke(desktopChannels.forgeVerifier, 'recordHumanApproval', input),
    buildReviewPacket: input => ipcRenderer.invoke(desktopChannels.forgeVerifier, 'buildReviewPacket', input),
    verifyAndActivate: input => ipcRenderer.invoke(desktopChannels.forgeVerifier, 'verifyAndActivate', input),
  },
  researchExperiment: {
    getSnapshot: projectId => ipcRenderer.invoke(desktopChannels.researchExperiment, 'getSnapshot', projectId),
    getExperiment: experimentId => ipcRenderer.invoke(desktopChannels.researchExperiment, 'getExperiment', experimentId),
    createExperiment: input => ipcRenderer.invoke(desktopChannels.researchExperiment, 'createExperiment', input),
    registerDataset: input => ipcRenderer.invoke(desktopChannels.researchExperiment, 'registerDataset', input),
    recordTransformation: input => ipcRenderer.invoke(desktopChannels.researchExperiment, 'recordTransformation', input),
    recordResult: input => ipcRenderer.invoke(desktopChannels.researchExperiment, 'recordResult', input),
    verifyDatasetsIntegrity: experimentId => ipcRenderer.invoke(desktopChannels.researchExperiment, 'verifyDatasetsIntegrity', experimentId),
    compareExperiments: (experimentIdA, experimentIdB) => ipcRenderer.invoke(desktopChannels.researchExperiment, 'compareExperiments', { experimentIdA, experimentIdB }),
    exportNotebookMarkdown: experimentId => ipcRenderer.invoke(desktopChannels.researchExperiment, 'exportNotebookMarkdown', experimentId),
  },
  forgeSuggestions: {
    getSnapshot: () => ipcRenderer.invoke(desktopChannels.forgeSuggestions, 'getSnapshot'),
    listPending: projectId => ipcRenderer.invoke(desktopChannels.forgeSuggestions, 'listPending', projectId),
    evaluateAuthorized: scope => ipcRenderer.invoke(desktopChannels.forgeSuggestions, 'evaluateAuthorized', scope),
    decide: input => ipcRenderer.invoke(desktopChannels.forgeSuggestions, 'decide', input),
    unsilence: ruleId => ipcRenderer.invoke(desktopChannels.forgeSuggestions, 'unsilence', ruleId),
  },
  projectEditor: {
    openDocument: input => ipcRenderer.invoke(desktopChannels.projectEditor, 'openDocument', input),
    validateContent: input => ipcRenderer.invoke(desktopChannels.projectEditor, 'validateContent', input),
    diffContent: input => ipcRenderer.invoke(desktopChannels.projectEditor, 'diffContent', input),
    saveDocument: input => ipcRenderer.invoke(desktopChannels.projectEditor, 'saveDocument', input),
    listHistory: input => ipcRenderer.invoke(desktopChannels.projectEditor, 'listHistory', input),
    restoreVersion: input => ipcRenderer.invoke(desktopChannels.projectEditor, 'restoreVersion', input),
    searchProject: input => ipcRenderer.invoke(desktopChannels.projectEditor, 'searchProject', input),
  },
  coordinatedRelease: {
    getSnapshot: () => ipcRenderer.invoke(desktopChannels.coordinatedRelease, 'getSnapshot'),
    createCoordinatedDeliverySet: input => ipcRenderer.invoke(desktopChannels.coordinatedRelease, 'createCoordinatedDeliverySet', input),
    verifyCoordinatedCompatibility: releaseId => ipcRenderer.invoke(desktopChannels.coordinatedRelease, 'verifyCoordinatedCompatibility', releaseId),
    evaluateExtendedCoherence: input => ipcRenderer.invoke(desktopChannels.coordinatedRelease, 'evaluateExtendedCoherence', input),
  },
  qaEvaluation: {
    getSnapshot: () => ipcRenderer.invoke(desktopChannels.qaEvaluation, 'getSnapshot'),
    registerRubric: input => ipcRenderer.invoke(desktopChannels.qaEvaluation, 'registerRubric', input),
    registerDataset: input => ipcRenderer.invoke(desktopChannels.qaEvaluation, 'registerDataset', input),
    recordEvalRun: input => ipcRenderer.invoke(desktopChannels.qaEvaluation, 'recordEvalRun', input),
    compareVariants: input => ipcRenderer.invoke(desktopChannels.qaEvaluation, 'compareVariants', input),
  },
  artifactRegistry: {
    countByProject: projectId => ipcRenderer.invoke(desktopChannels.artifactRegistry, 'countByProject', { projectId }),
    getSnapshot: () => ipcRenderer.invoke(desktopChannels.artifactRegistry, 'getSnapshot'),
    listArtifacts: filter => ipcRenderer.invoke(desktopChannels.artifactRegistry, 'listArtifacts', filter),
    getArtifact: id => ipcRenderer.invoke(desktopChannels.artifactRegistry, 'getArtifact', id),
    storeProjectFile: input => ipcRenderer.invoke(desktopChannels.artifactRegistry, 'storeProjectFile', input),
    verifyArtifact: id => ipcRenderer.invoke(desktopChannels.artifactRegistry, 'verifyArtifact', id),
    deleteArtifact: id => ipcRenderer.invoke(desktopChannels.artifactRegistry, 'deleteArtifact', id),
    pruneOrphanBlobs: () => ipcRenderer.invoke(desktopChannels.artifactRegistry, 'pruneOrphanBlobs'),
  },
  apiConnections: {
    getSnapshot: () => ipcRenderer.invoke(desktopChannels.apiConnections, 'getSnapshot'),
    create: input => ipcRenderer.invoke(desktopChannels.apiConnections, 'create', input),
    update: input => ipcRenderer.invoke(desktopChannels.apiConnections, 'update', input),
    setKey: input => ipcRenderer.invoke(desktopChannels.apiConnections, 'setKey', input),
    forgetKey: input => ipcRenderer.invoke(desktopChannels.apiConnections, 'forgetKey', input),
    remove: input => ipcRenderer.invoke(desktopChannels.apiConnections, 'remove', input),
    test: input => ipcRenderer.invoke(desktopChannels.apiConnections, 'test', input),
    discoverModels: input => ipcRenderer.invoke(desktopChannels.apiConnections, 'discoverModels', input),
    setEnabledModels: input => ipcRenderer.invoke(desktopChannels.apiConnections, 'setEnabledModels', input),
  },
  teamTemplates: {
    getSnapshot: () => ipcRenderer.invoke(desktopChannels.teamTemplates, 'getSnapshot'),
    save: input => ipcRenderer.invoke(desktopChannels.teamTemplates, 'save', input),
    remove: input => ipcRenderer.invoke(desktopChannels.teamTemplates, 'remove', input),
    setDefault: input => ipcRenderer.invoke(desktopChannels.teamTemplates, 'setDefault', input),
    duplicate: input => ipcRenderer.invoke(desktopChannels.teamTemplates, 'duplicate', input),
  },
  lienzo11: {
    onBeforeClose: flush => {
      const request = (event: IpcRendererEvent) => {
        const port = event.ports[0];
        if (!port) return;
        // Solo viaja el resultado. Ni el puerto ni el evento se exponen a la página.
        void Promise.resolve().then(flush).catch(() => false).then(ok => {
          try { port.postMessage(ok === true); } finally { port.close(); }
        });
      };
      ipcRenderer.on(desktopChannels.lienzo11, request);
      return () => { ipcRenderer.removeListener(desktopChannels.lienzo11, request); };
    },
    start: projectId => studio11('start', { projectId }),
    stop: session => studio11('stop', { session }),
    call: (session, method, args) => studio11('call', { session, method, args }),
    onAsk: listener => {
      const wrapped = (_event: IpcRendererEvent, ask: Lienzo11Ask) => listener(ask);
      ipcRenderer.on(desktopChannels.lienzo11Ask, wrapped);
      return () => { ipcRenderer.removeListener(desktopChannels.lienzo11Ask, wrapped); };
    },
    refuse: (projectId, reason) => studio11('refuse', { projectId, reason }),
  },
  lienzo: {
    getPrototypeStudio: projectId => ipcRenderer.invoke(desktopChannels.lienzo, 'getPrototypeStudio', projectId),
    savePrototypeStudio: input => ipcRenderer.invoke(desktopChannels.lienzo, 'savePrototypeStudio', input),
    undoPrototypeStudio: input => ipcRenderer.invoke(desktopChannels.lienzo, 'undoPrototypeStudio', input),
    redoPrototypeStudio: input => ipcRenderer.invoke(desktopChannels.lienzo, 'redoPrototypeStudio', input),
    getPrototypeAssets: input => ipcRenderer.invoke(desktopChannels.lienzo, 'getPrototypeAssets', input),
    openPrototypePreview: input => ipcRenderer.invoke(desktopChannels.lienzo, 'openPrototypePreview', input),
    listDocuments: projectId => ipcRenderer.invoke(desktopChannels.lienzo, 'listDocuments', projectId),
    createDocument: input => ipcRenderer.invoke(desktopChannels.lienzo, 'createDocument', input),
    getDocument: input => ipcRenderer.invoke(desktopChannels.lienzo, 'getDocument', input),
    applyOperations: input => ipcRenderer.invoke(desktopChannels.lienzo, 'applyOperations', input),
    undo: input => ipcRenderer.invoke(desktopChannels.lienzo, 'undo', input),
    redo: input => ipcRenderer.invoke(desktopChannels.lienzo, 'redo', input),
    deleteDocument: input => ipcRenderer.invoke(desktopChannels.lienzo, 'deleteDocument', input),
    compileDocument: input => ipcRenderer.invoke(desktopChannels.lienzo, 'compileDocument', input),
    openIsolatedPreview: input => ipcRenderer.invoke(desktopChannels.lienzo, 'openIsolatedPreview', input),
    pickImage: projectId => ipcRenderer.invoke(desktopChannels.lienzo, 'pickImage', projectId),
    openBlenderScene: projectId => ipcRenderer.invoke(desktopChannels.lienzo, 'openBlenderScene', projectId),
    renderBlenderFrame: input => ipcRenderer.invoke(desktopChannels.lienzo, 'renderBlenderFrame', input),
    cancelBlenderRender: input => ipcRenderer.invoke(desktopChannels.lienzo, 'cancelBlenderRender', input),
    closeBlenderScene: input => ipcRenderer.invoke(desktopChannels.lienzo, 'closeBlenderScene', input),
    importBlenderFrame: input => ipcRenderer.invoke(desktopChannels.lienzo, 'importBlenderFrame', input),
    listConnectors: () => ipcRenderer.invoke(desktopChannels.lienzo, 'listConnectors'),
    setConnectorSecret: input => ipcRenderer.invoke(desktopChannels.lienzo, 'setConnectorSecret', input),
    deleteConnectorSecret: provider => ipcRenderer.invoke(desktopChannels.lienzo, 'deleteConnectorSecret', provider),
    synthesizeElevenLabsSpeech: input => ipcRenderer.invoke(desktopChannels.lienzo, 'synthesizeElevenLabsSpeech', input),
    generateElevenLabsSfx: input => ipcRenderer.invoke(desktopChannels.lienzo, 'generateElevenLabsSfx', input),
    submitHiggsfieldVideoJob: input => ipcRenderer.invoke(desktopChannels.lienzo, 'submitHiggsfieldVideoJob', input),
    pollHiggsfieldVideoJob: input => ipcRenderer.invoke(desktopChannels.lienzo, 'pollHiggsfieldVideoJob', input),
    importFigmaFrame: input => ipcRenderer.invoke(desktopChannels.lienzo, 'importFigmaFrame', input),
    importCanvaDesign: input => ipcRenderer.invoke(desktopChannels.lienzo, 'importCanvaDesign', input),
    startOAuthPkce: input => ipcRenderer.invoke(desktopChannels.lienzo, 'startOAuthPkce', input),
    startLiveMcpSession: input => ipcRenderer.invoke(desktopChannels.lienzo, 'startLiveMcpSession', input),
    listLiveMcpSessions: projectId => ipcRenderer.invoke(desktopChannels.lienzo, 'listLiveMcpSessions', projectId),
    stopLiveMcpSession: sessionId => ipcRenderer.invoke(desktopChannels.lienzo, 'stopLiveMcpSession', sessionId),
    retouchImageNode: input => ipcRenderer.invoke(desktopChannels.lienzo, 'retouchImageNode', input),
    renderVideoFfmpeg: input => ipcRenderer.invoke(desktopChannels.lienzo, 'renderVideoFfmpeg', input),
    onChanged: listener => {
      // No se expone el IpcRendererEvent: el renderer solo recibe los metadatos del aviso.
      const wrapped = (_event: IpcRendererEvent, payload: LienzoChangeEvent) => listener(payload);
      ipcRenderer.on(desktopChannels.lienzoChanged, wrapped);
      return () => {
        ipcRenderer.removeListener(desktopChannels.lienzoChanged, wrapped);
      };
    },
  },
  policy: {
    getSnapshot: () => ipcRenderer.invoke(desktopChannels.policy, 'getSnapshot'),
    grantPermission: input => ipcRenderer.invoke(desktopChannels.policy, 'grantPermission', input),
    revokePermission: input => ipcRenderer.invoke(desktopChannels.policy, 'revokePermission', input),
    evaluateAccess: input => ipcRenderer.invoke(desktopChannels.policy, 'evaluateAccess', input),
    simulatePolicyChange: input => ipcRenderer.invoke(desktopChannels.policy, 'simulatePolicyChange', input),
    createWorkflow: input => ipcRenderer.invoke(desktopChannels.policy, 'createWorkflow', input),
    recordImplementation: input => ipcRenderer.invoke(desktopChannels.policy, 'recordImplementation', input),
    verifyAndReviewWorkflow: input => ipcRenderer.invoke(desktopChannels.policy, 'verifyAndReviewWorkflow', input),
    setWorkflowWaitState: input => ipcRenderer.invoke(desktopChannels.policy, 'setWorkflowWaitState', input),
    recordQuotaObservation: input => ipcRenderer.invoke(desktopChannels.policy, 'recordQuotaObservation', input),
  },
  power: {
    getSnapshot: () => ipcRenderer.invoke(desktopChannels.power, 'getSnapshot'),
    armShutdown: input => ipcRenderer.invoke(desktopChannels.power, 'armShutdown', input),
    advanceShutdown: input => ipcRenderer.invoke(desktopChannels.power, 'advanceShutdown', input),
    cancelShutdown: input =>
      ipcRenderer.invoke(
        desktopChannels.power,
        'cancelShutdown',
        typeof input === 'string' ? { reason: input } : input,
      ),
    sendVerifiedAlert: input => ipcRenderer.invoke(desktopChannels.power, 'sendVerifiedAlert', input),
    getDrainSnapshot: () => ipcRenderer.invoke(desktopChannels.power, 'getDrainSnapshot'),
    armDrainShutdown: input => ipcRenderer.invoke(desktopChannels.power, 'armDrainShutdown', input),
    refreshDrainShutdown: () => ipcRenderer.invoke(desktopChannels.power, 'refreshDrainShutdown'),
    cancelDrainShutdown: input =>
      ipcRenderer.invoke(
        desktopChannels.power,
        'cancelDrainShutdown',
        typeof input === 'string' ? { reason: input } : input,
      ),
  },
  preferences: {
    get: () => ipcRenderer.invoke(desktopChannels.preferences, 'get'),
    update: patch => ipcRenderer.invoke(desktopChannels.preferences, 'update', patch),
    openDataRoot: () => ipcRenderer.invoke(desktopChannels.preferences, 'openDataRoot'),
    restart: () => ipcRenderer.invoke(desktopChannels.preferences, 'restart'),
  },
  profilesSecurity: {
    getSnapshot: () => ipcRenderer.invoke(desktopChannels.profilesSecurity, 'getSnapshot'),
    assignProfile: input => ipcRenderer.invoke(desktopChannels.profilesSecurity, 'assignProfile', input),
    recordDemonstration: input => ipcRenderer.invoke(desktopChannels.profilesSecurity, 'recordDemonstration', input),
    analyzeTokenEfficiency: input => ipcRenderer.invoke(desktopChannels.profilesSecurity, 'analyzeTokenEfficiency', input),
    runSupplyChainAudit: input => ipcRenderer.invoke(desktopChannels.profilesSecurity, 'runSupplyChainAudit', input),
  },
  qaFactory: {
    getSnapshot: projectId => ipcRenderer.invoke(desktopChannels.qaFactory, 'getSnapshot', projectId),
    createQaPlan: input => ipcRenderer.invoke(desktopChannels.qaFactory, 'createQaPlan', input),
    recordQaEvidence: input => ipcRenderer.invoke(desktopChannels.qaFactory, 'recordQaEvidence', input),
    checkDeliverableCoherence: input => ipcRenderer.invoke(desktopChannels.qaFactory, 'checkDeliverableCoherence', input),
    openDisagreement: input => ipcRenderer.invoke(desktopChannels.qaFactory, 'openDisagreement', input),
    resolveDisagreementWithEvidence: input => ipcRenderer.invoke(desktopChannels.qaFactory, 'resolveDisagreementWithEvidence', input),
  },
} satisfies GovernanceApi;
