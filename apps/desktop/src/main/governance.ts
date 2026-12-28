import { ForgeActivationGateService } from '../../../../packages/core/src/forge-independent-verifier.ts';
import { ForgeManifestRegistry } from '../../../../packages/core/src/forge-manifest-registry.ts';
import type { TrustedPublicKeyMap } from '../../../../packages/contracts/src/forge-verifier.ts';
import { registerForgeVerifier } from './governance/forge-verifier.ts';
import { AuthorizedSavingsService } from '../../../../packages/core/src/authorized-savings-service.ts';
import { registerAuthorizedSavings } from './governance/authorized-savings.ts';
import { ForgeAcquisitionService } from '../../../../packages/core/src/forge-acquisition-service.ts';
import { ForgeBlenderService } from '../../../../packages/core/src/forge-blender-service.ts';
import { registerForgeAcquisition } from './governance/forge-acquisition.ts';
import { ResearchExperimentService } from '../../../../packages/core/src/research-experiment-service.ts';
import { registerResearchExperiment } from './governance/research-experiment.ts';
import { ForgeSuggestionsService } from '../../../../packages/core/src/forge-suggestions-service.ts';
import { createGovernanceForgeSuggestionsCollector, registerForgeSuggestions } from './governance/forge-suggestions.ts';
import { ProjectEditorService } from '../../../../packages/core/src/project-editor-service.ts';
import { createHarnessLeaseChecker, registerProjectEditor } from './governance/project-editor.ts';
import { CoordinatedReleaseService } from '../../../../packages/core/src/coordinated-release-service.ts';
import { QaEvaluationService } from '../../../../packages/core/src/qa-evaluation-service.ts';
import { ArtifactRegistryService } from '../../../../packages/core/src/artifact-registry-service.ts';
import { registerCoordinatedRelease } from './governance/coordinated-release.ts';
import { registerQaEvaluation } from './governance/qa-evaluation.ts';
import { registerArtifactRegistry } from './governance/artifact-registry.ts';
import electron, { type IpcMainInvokeEvent } from 'electron';
import type { ExecuteAuthorizedRepairActionInput } from '../../../../packages/contracts/src/diagnostics-portable.ts';
import type { GlobalShortcutStatus } from '../../../../packages/contracts/src/diagnostics-portable.ts';
import { SupportBundleService } from '../../../../packages/core/src/support-bundle-service.ts';
import type { CollaborationService } from '../../../../packages/core/src/collaboration-service.ts';
import type { ContinuityBackupService, DesktopRestoreGate } from '../../../../packages/core/src/continuity-backup-service.ts';
import {
  DeliverablesService,
  type DeliverablesServiceOptions,
} from '../../../../packages/core/src/deliverables-service.ts';
import { DiagnosticsPortableService } from '../../../../packages/core/src/diagnostics-portable-service.ts';
import { SideChatService } from '../../../../packages/core/src/side-chat-service.ts';
import type { TaskService } from '../../../../packages/core/src/task-service.ts';
import type { ArconteHubService } from '../../../../packages/core/src/arconte-hub-service.ts';
import type { PairedCodex } from '../../../../packages/core/src/codex-pairing.ts';
import type { PolicyBrokerService } from '../../../../packages/core/src/policy-broker-service.ts';
import type { AuthorizeProjectDispatch } from '../../../../packages/core/src/project-dispatch-broker.ts';
import type { ShutdownAdapter } from '../../../../packages/contracts/src/power-e9.ts';
import { PowerAndAlertsService } from '../../../../packages/core/src/power-service.ts';
import { ShutdownCoordinator, type WorkInventoryProvider } from '../../../../packages/core/src/shutdown-coordinator.ts';
import { PreferencesService } from '../../../../packages/core/src/preferences-service.ts';
import { createDesktopShutdownAdapter, type ShutdownConfirmationRequest } from './desktop-shutdown-collectors.ts';
import { ProfilesAndSecurityService } from '../../../../packages/core/src/profiles-and-security-service.ts';
import { QaFactoryService } from '../../../../packages/core/src/qa-factory-service.ts';
import type { VisualStudioService } from '../../../../packages/core/src/visual-studio-service.ts';
import { WorkQueueService } from '../../../../packages/core/src/work-queue-service.ts';
import { WorkflowStudioService } from '../../../../packages/core/src/workflow-studio-service.ts';
import type { TeamExecutionService } from '../../../../packages/core/src/team-execution-service.ts';
import { createCollaborationService, registerCollaboration } from './governance/collaboration.ts';
import { registerContinuity } from './governance/continuity.ts';
import { registerDeliverables } from './governance/deliverables.ts';
import { registerDiagnosticsPortable } from './governance/diagnostics-portable.ts';
import { registerSideChat } from './governance/side-chat.ts';
import { registerSupportBundle } from './governance/support-bundle.ts';
import { createDesktopEgmStageExecutor } from './governance/egm-executor.ts';
import { registerGlobalShortcutStatus } from './governance/global-shortcut-status.ts';
import { createArconteHubService, createArconteHubTransport, registerArconteHub } from './governance/arconte-hub.ts';
import { registerPolicy } from './governance/policy.ts';
import { registerPower } from './governance/power.ts';
import { registerPreferences } from './governance/preferences.ts';
import { registerProfilesSecurity, resolveObservedRuns } from './governance/profiles-security.ts';
import { resolveKnownProjects, resolveDefaultRepoRoot } from './governance/project-sources.ts';
import { registerQaFactory } from './governance/qa-factory.ts';
import { createTeamExecutionService, registerTeamExecution } from './governance/team-execution.ts';
import { createApiWorkerServices, electronSecretCipher, registerApiWorkers } from './governance/api-workers.ts';
import { createVisualStudioService, registerVisualStudio } from './governance/visual-studio.ts';
import { LienzoService } from '../../../../packages/core/src/lienzo-service.ts';
import { LienzoConnectorVault } from '../../../../packages/core/src/lienzo-connectors-vault.ts';
import { LIENZO_OAUTH_PROVIDERS } from '../../../../packages/core/src/lienzo-oauth-pkce.ts';
import { bridgeLienzoChanges, registerLienzo } from './governance/lienzo.ts';
import { createLienzoImagePicker, publishLienzoImage } from './governance/lienzo-image.ts';
import { createLienzoBlenderConnector } from './governance/lienzo-blender.ts';
import { createLienzoLiveMcpManager } from './governance/lienzo-mcp-session.ts';
import { resolveMcpRelay } from './mcp-relay.ts';
import { createLienzoOAuthManager } from './governance/lienzo-oauth-session.ts';
import { createLienzoRetouchRunner } from './governance/lienzo-retouch-ipc.ts';
import { registerLienzo11 } from './governance/lienzo-11.ts';
import { registerWorkQueue } from './governance/work-queue.ts';
import { registerWorkflowStudio } from './governance/workflow-studio.ts';
import { bindWorkflowProjects } from './governance/workflow-delegation.ts';

export function registerGovernance(
  dataRoot: string,
  appVersion: string,
  assertSender: (event: IpcMainInvokeEvent) => void,
  getGlobalShortcutStatus: () => GlobalShortcutStatus | Promise<GlobalShortcutStatus>,
  deps: {
    policy: PolicyBrokerService;
    restore: DesktopRestoreGate;
    authorizeDispatch: AuthorizeProjectDispatch;
    taskService?: Pick<TaskService, 'createTask'>;
    createDraftTask?: DeliverablesServiceOptions['createDraftTask'];
    shutdownInventory?: WorkInventoryProvider;
    shutdownAdapter?: ShutdownAdapter;
    /** Confirmación nativa para armar el apagado. Sin ella, no se arma. */
    authorizeShutdown?: (request: ShutdownConfirmationRequest) => Promise<boolean>;
    authorizeRepair?: (input: ExecuteAuthorizedRepairActionInput) => Promise<boolean> | boolean;
    supportBundle?: SupportBundleService;
    /** Cierra y vuelve a abrir ARCONTE. Devuelve false si se cancela. */
    restart?: () => boolean;
    getForgeVerifierTrustedKeys?: () => TrustedPublicKeyMap;
    pairing: PairedCodex;
    /** Entrega avisos de LIENZO solo a la ventana principal verificada. `false` si no hay ninguna. */
    sendToMainWindow?: (channel: string, event: unknown) => boolean;
  },
): {
  authorizedSavings: AuthorizedSavingsService;
  forgeAcquisition: ForgeAcquisitionService;
  forgeVerifier: ForgeActivationGateService;
  researchExperiment: ResearchExperimentService;
  forgeSuggestions: ForgeSuggestionsService;
  projectEditor: ProjectEditorService;
  policy: PolicyBrokerService;
  collaboration: CollaborationService;
  continuity: ContinuityBackupService;
  arconteHub: ArconteHubService;
  power: PowerAndAlertsService;
  preferences: PreferencesService;
  workflowStudio: WorkflowStudioService;
  deliverables: DeliverablesService;
  profilesSecurity: ProfilesAndSecurityService;
  qaFactory: QaFactoryService;
  workQueue: WorkQueueService;
  teamExecution: TeamExecutionService;
  diagnosticsPortable: DiagnosticsPortableService;
  sideChat: SideChatService;
  supportBundle: SupportBundleService;
  visualStudio: VisualStudioService;
  lienzo: LienzoService;
  lienzoBlender: Pick<ReturnType<typeof createLienzoBlenderConnector>, 'quotaWork'>;
  lienzoLiveMcp: ReturnType<typeof createLienzoLiveMcpManager>;
  lienzo11: Pick<ReturnType<typeof registerLienzo11>, 'live' | 'quotaWork' | 'hasActiveWork' | 'isOpen' | 'prepareExit' | 'cancelExit'>;
  close(): void;
} {
  const { policy, authorizeDispatch, pairing } = deps;
  const continuity = deps.restore.service;
  const getProjects = () => resolveKnownProjects(dataRoot, { cipher: electronSecretCipher });
  const resolveProjectRoot = (id: string) => getProjects().find(p => p.id === id)?.root ?? null;
  const authorizedSavings = new AuthorizedSavingsService(dataRoot);
  const forgeVerifier = new ForgeActivationGateService(dataRoot);
  const getTrustedKeys = deps.getForgeVerifierTrustedKeys ?? (() => ({}));
  const forgeRegistry = new ForgeManifestRegistry(dataRoot, { verification: { gate: forgeVerifier, getTrustedKeys } });
  const forgeAcquisition = new ForgeAcquisitionService(dataRoot, { registry: forgeRegistry });
  const researchExperiment = new ResearchExperimentService(dataRoot, { resolveProjectRoot });
  const projectEditor = new ProjectEditorService(dataRoot, { resolveProjectRoot });
  const hasActiveWorkspaceLease = createHarnessLeaseChecker(dataRoot);
  const coordinatedRelease = new CoordinatedReleaseService(dataRoot);
  const qaEvaluation = new QaEvaluationService(dataRoot);
  const artifactRegistry = new ArtifactRegistryService(dataRoot);
  const authorizeWorkflow = bindWorkflowProjects(authorizeDispatch, getProjects);
  const arconteHub = createArconteHubService(dataRoot,
    () => resolveKnownProjects(dataRoot, { cipher: electronSecretCipher, includeRegistry: true }), policy);
  const arconteHubTransport = createArconteHubTransport(dataRoot, arconteHub);
  const drainCoordinator = deps.shutdownInventory
    ? new ShutdownCoordinator(dataRoot, {
        adapter: deps.shutdownAdapter ?? createDesktopShutdownAdapter(),
        inventory: deps.shutdownInventory,
      })
    : undefined;
  const power = new PowerAndAlertsService(dataRoot, { drainCoordinator });
  const preferences = new PreferencesService(dataRoot);
  const deliverables = new DeliverablesService(dataRoot, {
    policyBroker: policy,
    getProjects,
    createDraftTask: deps.createDraftTask,
  });
  const workflowStudio = new WorkflowStudioService(dataRoot, {
    policyBroker: policy,
    getProjects,
    deliverables,
    egmStageExecutor: createDesktopEgmStageExecutor(dataRoot, appVersion, authorizeWorkflow, pairing),
  });
  const profilesSecurity = new ProfilesAndSecurityService(dataRoot, {
    policyBroker: policy,
    getObservedRuns: () => resolveObservedRuns(dataRoot),
    defaultRepoRoot: resolveDefaultRepoRoot(),
  });
  const qaFactory = new QaFactoryService(dataRoot, { getProjects });
  const forgeSuggestions = new ForgeSuggestionsService(dataRoot);
  const collector = createGovernanceForgeSuggestionsCollector({ profilesSecurity, qaFactory, artifactRegistry });
  const workQueue = new WorkQueueService(dataRoot, { getProjects });
  const { apiConnections, teamTemplates } = createApiWorkerServices(dataRoot);
  const teamExecution = createTeamExecutionService(dataRoot, appVersion, policy, getProjects, authorizeWorkflow, pairing, { apiWorkers: apiConnections, templates: teamTemplates });
  const collaboration = createCollaborationService(dataRoot, getProjects, workflowStudio, workQueue, teamExecution);
  const diagnosticsPortable = new DiagnosticsPortableService(dataRoot, {
    defaultRepoRoot: resolveDefaultRepoRoot(),
    getGlobalShortcutStatus,
    authorizeRepair: deps.authorizeRepair,
    cipher: electronSecretCipher,
  });
  const supportBundle = deps.supportBundle ?? new SupportBundleService(dataRoot);
  const sideChat = new SideChatService(dataRoot, {
    taskService: deps.taskService,
    resolveProjectRoot: id => getProjects().find(p => p.id === id)?.root ?? null,
    cipher: electronSecretCipher,
  });
  const visualStudio = createVisualStudioService(dataRoot, getProjects, apiConnections, appVersion, pairing);
  const lienzo = new LienzoService(dataRoot);
  const lienzoBlender = createLienzoBlenderConnector(resolveProjectRoot, new ForgeBlenderService(dataRoot), visualStudio);

  registerAuthorizedSavings(assertSender, authorizedSavings, () => getProjects().map(p => p.id));
  registerForgeAcquisition(assertSender, forgeAcquisition);
  registerForgeVerifier(assertSender, forgeVerifier, { acquisition: forgeAcquisition, registry: forgeRegistry, getTrustedKeys });
  registerResearchExperiment(assertSender, researchExperiment, () => getProjects().map(p => p.id));
  registerForgeSuggestions(assertSender, forgeSuggestions, () => getProjects().map(p => p.id), collector);
  registerProjectEditor(assertSender, projectEditor, resolveProjectRoot, hasActiveWorkspaceLease);
  registerCoordinatedRelease(assertSender, coordinatedRelease, resolveProjectRoot);
  registerQaEvaluation(assertSender, qaEvaluation);
  registerArtifactRegistry(assertSender, artifactRegistry, resolveProjectRoot);
  registerPolicy(assertSender, policy);
  registerContinuity(assertSender, deps.restore);
  registerArconteHub(assertSender, arconteHub, arconteHubTransport);
  registerPower(assertSender, power, undefined, deps.authorizeShutdown);
  registerPreferences(assertSender, preferences, dataRoot, deps.restart);
  registerWorkflowStudio(assertSender, workflowStudio);
  registerDeliverables(assertSender, deliverables, collaboration);
  registerProfilesSecurity(assertSender, profilesSecurity);
  registerQaFactory(assertSender, qaFactory);
  registerWorkQueue(assertSender, workQueue);
  registerDiagnosticsPortable(assertSender, diagnosticsPortable);
  registerSideChat(assertSender, sideChat);
  registerSupportBundle(assertSender, supportBundle);
  registerVisualStudio(assertSender, visualStudio);
  const lienzoConnectorVault = new LienzoConnectorVault(dataRoot, electronSecretCipher);
  const lienzoLiveMcp = createLienzoLiveMcpManager(lienzo, resolveMcpRelay);
  const lienzoRetouch = createLienzoRetouchRunner(lienzo, resolveProjectRoot, visualStudio);
  const ALLOWED_OAUTH_EXTERNAL_HOSTS = new Set<string>(
    Object.values(LIENZO_OAUTH_PROVIDERS).flatMap(provider => provider.allowedHosts),
  );
  const lienzoOAuth = createLienzoOAuthManager(lienzoConnectorVault, async url => {
    const parsed = new URL(url);
    if (
      parsed.protocol !== 'https:' ||
      parsed.username ||
      parsed.password ||
      !ALLOWED_OAUTH_EXTERNAL_HOSTS.has(parsed.hostname)
    ) {
      throw new Error('URL externa bloqueada fuera de la lista blanca OAuth HTTPS.');
    }
    await electron.shell.openExternal(parsed.toString());
  });
  registerLienzo(
    assertSender,
    lienzo,
    () => getProjects().map(p => p.id),
    undefined,
    createLienzoImagePicker(getProjects, visualStudio),
    lienzoBlender,
    lienzoConnectorVault,
    {
      dataRoot,
      getProjectRoot: resolveProjectRoot,
      prototypeGallery: async projectId => (await visualStudio.getSnapshot(projectId)).assets,
      registerImage: (project, image, name, provenance) => publishLienzoImage(project, visualStudio, image, name, provenance),
      liveMcp: lienzoLiveMcp,
      retouchImageNode: lienzoRetouch,
      oauthManager: lienzoOAuth,
    },
  );
  const lienzo11 = registerLienzo11(assertSender, dataRoot, getProjects, authorizeWorkflow, projectEditor, pairing, deps.sendToMainWindow);
  const unbridgeLienzo = deps.sendToMainWindow ? bridgeLienzoChanges(lienzo, deps.sendToMainWindow) : undefined;
  registerCollaboration(assertSender, collaboration);
  registerTeamExecution(assertSender, teamExecution, getProjects);
  registerApiWorkers(assertSender, apiConnections, teamTemplates);
  registerGlobalShortcutStatus(assertSender, getGlobalShortcutStatus);

  return {
    authorizedSavings,
    forgeAcquisition,
    forgeVerifier,
    researchExperiment,
    forgeSuggestions,
    projectEditor,
    policy,
    collaboration,
    continuity,
    arconteHub,
    power,
    preferences,
    workflowStudio,
    deliverables,
    profilesSecurity,
    qaFactory,
    workQueue,
    teamExecution,
    diagnosticsPortable,
    sideChat,
    supportBundle,
    visualStudio,
    lienzo, lienzoBlender, lienzoLiveMcp, lienzo11,
    // Se espera a que las sesiones MCP en vivo y el OAuth pendiente se cierren de verdad: antes se
    // lanzaban sin esperar y el proceso podía terminar con un broker en loopback a medio cerrar.
    async close() {
      unbridgeLienzo?.();
      lienzoBlender.dispose();
      power.getDrainCoordinator()?.dispose();
      const results = await Promise.allSettled([lienzoLiveMcp.closeAll(), lienzoOAuth.cancelActive(), lienzo11.close()]);
      const failed = results.find(result => result.status === 'rejected');
      if (failed) throw failed.reason;
    },
  };
}
