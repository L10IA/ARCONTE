import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { QuotaOperationTracker, workItem } from './quota-work.ts';
import {
  assertNoSymlinkSegments as checkSegments,
  hashBoundedFileByFd,
  isPathWithinRoot,
  readBoundedFileByFd,
} from './security-primitives.ts';
import type { WorkflowTrackedFile } from '../../contracts/src/policy-broker.ts';
import type {
  AnalyzeFileImpactInput,
  ApproveStepGateInput,
  ChooseComparisonBranchInput,
  CompleteWorkflowStepInput,
  CreateImplementationFromEgmInput,
  CreateWorkflowTemplateInput,
  DecideEgmRunInput,
  EgmProjectWorkflowConfig,
  EgmWorkflowRun,
  FileImpactMap,
  InstantiateWorkflowRunInput,
  ParallelComparisonResult,
  RunEgmWorkflowInput,
  RunParallelComparisonInput,
  SaveEgmConfigInput,
  StartWorkflowStepInput,
  WorkflowRun,
  WorkflowRunStep,
  WorkflowStudioApi,
  WorkflowStudioSnapshot,
  WorkflowTemplate,
} from '../../contracts/src/workflow-studio.ts';
import {
  assertLocalProjectPath,
  assertPlainDirectory,
  assertPlainFile,
  maxProjectStateBytes,
  readAcpWorkspaceSources,
  writeProjectState,
} from '../../storage/src/acp-workspace-store.ts';
import type { DeliverablesService } from './deliverables-service.ts';
import {
  EGM_BUILTIN_TEMPLATE_ID,
  getEgmPackMetadata,
  validateAndNormalizeEgmConfig,
} from './egm-factory-pack.ts';
import { sha256Buffer } from './forge-paths.ts';
import type { PolicyBrokerService } from './policy-broker-service.ts';
import { computeStructuredTextDiff } from './workflow-studio-diff.ts';
import {
  assertNoSymlinkSegments,
  collectTrackedFiles,
  comparisonVersionTag,
  egmVersionTag,
  gateTrackedFiles,
  gateVersionTag,
  readBoundedProjectFile,
  readGateArchive,
  readSealedEvidence,
} from './workflow-studio-evidence.ts';
import {
  buildBuiltinTemplates,
  recomputeRunReadiness,
  validateTemplateSteps,
} from './workflow-studio-templates.ts';
import {
  computeFileImpactMap,
  resolveImpactProjectRoot,
} from './workflow-studio-impact.ts';
import {
  executeParallelComparison,
  type WorkflowAgentExecutor,
  type WorkflowExecutorResult,
} from './workflow-studio-comparison.ts';
import {
  executeCreateImplementationFromEgm,
  executeEgmWorkflow,
  verifyEgmStageDeliverable,
  type EgmServiceContext,
  type EgmStageExecutionInput,
  type EgmStageExecutionResult,
  type EgmStageExecutor,
} from './workflow-studio-egm.ts';

export {
  assertNoSymlinkSegments,
  comparisonVersionTag,
  computeStructuredTextDiff,
  egmVersionTag,
  gateTrackedFiles,
  gateVersionTag,
  readBoundedProjectFile,
  readGateArchive,
  readSealedEvidence,
};
export type {
  EgmStageExecutionInput,
  EgmStageExecutionResult,
  EgmStageExecutor,
  WorkflowAgentExecutor,
  WorkflowExecutorResult,
};

export interface WorkflowProjectInfo {
  id: string;
  name: string;
  root: string | null;
}

export interface WorkflowStudioServiceOptions {
  policyBroker?: PolicyBrokerService;
  getProjects?: () => readonly WorkflowProjectInfo[];
  deliverables?: DeliverablesService;
  executor?: WorkflowAgentExecutor;
  egmStageExecutor?: EgmStageExecutor;
  now?: () => Date;
}

interface PersistedWorkflowStudioState {
  version: 1;
  updatedAt: string;
  templates: WorkflowTemplate[];
  runs: WorkflowRun[];
  comparisons: ParallelComparisonResult[];
  lastImpactMap: FileImpactMap | null;
  egmConfigs: Record<string, EgmProjectWorkflowConfig>;
  egmRuns: EgmWorkflowRun[];
}

export class WorkflowStudioService implements WorkflowStudioApi {
  readonly dataRoot: string;
  readonly statePath: string;
  private readonly options: WorkflowStudioServiceOptions;
  private readonly now: () => Date;
  private stateLock: Promise<void> | undefined;
  get hasActiveWork(): boolean { return this.stateLock !== undefined || this.activeEgmRunIds.size > 0; }
  private readonly activeEgmRunIds = new Set<string>();
  readonly quotaWork = new QuotaOperationTracker();

  constructor(dataRoot: string, options: WorkflowStudioServiceOptions = {}) {
    if (!dataRoot || !isAbsolute(dataRoot)) {
      throw new Error('WorkflowStudioService requiere una ruta dataRoot absoluta.');
    }
    this.dataRoot = dataRoot;
    this.options = options;
    this.now = options.now ?? (() => new Date());
    this.statePath = join(dataRoot, 'workflows', 'workflow-studio-v1.json');
  }

  private async withStateLock<T>(work: () => Promise<T> | T): Promise<T> {
    const prev = this.stateLock;
    let release!: () => void;
    const lock = new Promise<void>(resolveLock => {
      release = resolveLock;
    });
    this.stateLock = lock;
    await prev;
    try {
      return await work();
    } finally {
      release();
      if (this.stateLock === lock) this.stateLock = undefined;
    }
  }

  private loadState(): PersistedWorkflowStudioState {
    assertPlainDirectory(this.dataRoot);
    const dir = join(this.dataRoot, 'workflows');
    checkSegments(this.statePath, { allowMissingSuffix: true });
    if (existsSync(dir)) assertPlainDirectory(dir);
    assertPlainFile(this.statePath);

    if (!existsSync(this.statePath)) {
      const nowIso = this.now().toISOString();
      const empty: PersistedWorkflowStudioState = {
        version: 1,
        updatedAt: nowIso,
        templates: buildBuiltinTemplates(nowIso),
        runs: [],
        comparisons: [],
        lastImpactMap: null,
        egmConfigs: {},
        egmRuns: [],
      };
      mkdirSync(dir, { recursive: true });
      writeProjectState(this.statePath, empty);
      return empty;
    }

    const stored = readBoundedFileByFd(this.statePath, maxProjectStateBytes, { projectRoot: this.dataRoot });
    const parsed = JSON.parse(stored.toString('utf8')) as Partial<PersistedWorkflowStudioState>;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.templates) || !Array.isArray(parsed.runs)) {
      throw new Error('El estado de flujos E7 guardado es incompatible; se conserva sin modificar.');
    }

    const builtins = buildBuiltinTemplates(this.now().toISOString());
    const existingIds = new Set(parsed.templates.map(t => t.id));
    const templates = [...parsed.templates];
    for (const tpl of builtins) {
      if (!existingIds.has(tpl.id)) templates.push(tpl);
    }

    const egmConfigs: Record<string, EgmProjectWorkflowConfig> =
      parsed.egmConfigs && typeof parsed.egmConfigs === 'object' && !Array.isArray(parsed.egmConfigs)
        ? parsed.egmConfigs
        : {};
    const egmRuns: EgmWorkflowRun[] = Array.isArray(parsed.egmRuns)
      ? parsed.egmRuns.map(run => ({
          ...run,
          implementationRunId: run.implementationRunId ?? null,
          decisionNote: run.decisionNote ?? null,
        }))
      : [];

    return {
      version: 1,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : this.now().toISOString(),
      templates,
      runs: parsed.runs,
      comparisons: Array.isArray(parsed.comparisons)
        ? parsed.comparisons.map(cmp => ({ ...cmp, executorKind: cmp.executorKind ?? 'unverified' }))
        : [],
      lastImpactMap: parsed.lastImpactMap ?? null,
      egmConfigs,
      egmRuns,
    };
  }

  private toSnapshot(state: PersistedWorkflowStudioState): WorkflowStudioSnapshot {
    const snapshot: WorkflowStudioSnapshot = structuredClone({
      statePath: this.statePath,
      updatedAt: state.updatedAt,
      templates: state.templates,
      runs: state.runs,
      comparisons: state.comparisons,
      lastImpactMap: state.lastImpactMap,
      egmPack: getEgmPackMetadata(this.now().toISOString()),
      egmConfigs: state.egmConfigs,
      egmRuns: state.egmRuns,
    });
    // Derivar la versión de los datos que se entregan. Nunca fiarse de una etiqueta leída del disco.
    for (const run of snapshot.runs) {
      run.steps = run.steps.map(({ reviewVersionTag: _discard, ...step }) =>
        run.templateId !== EGM_BUILTIN_TEMPLATE_ID && step.status === 'completed' &&
          step.gateRequiresApproval && !step.gateApproved
          ? { ...step, reviewVersionTag: gateVersionTag(run, step) }
          : step);
    }
    return snapshot;
  }

  private saveState(state: PersistedWorkflowStudioState): WorkflowStudioSnapshot {
    state.updatedAt = this.now().toISOString();
    const dir = join(this.dataRoot, 'workflows');
    mkdirSync(dir, { recursive: true });
    assertPlainDirectory(dir);
    writeProjectState(this.statePath, state);
    return this.toSnapshot(state);
  }

  private resolveProjectRoot(projectId: string): string | null {
    const custom = this.options.getProjects?.() ?? [];
    const fromCustom = custom.find(p => p.id === projectId && p.root);
    if (fromCustom?.root) {
      assertLocalProjectPath(fromCustom.root);
      return resolve(fromCustom.root);
    }
    try {
      const acp = readAcpWorkspaceSources(this.dataRoot).projects.find(p => p.id === projectId);
      if (acp?.root) {
        assertLocalProjectPath(acp.root);
        return resolve(acp.root);
      }
    } catch {
      /* Ignore unreadable ACP workspace when custom projects or explicit root are used. */
    }
    return null;
  }

  private assertNotUntrusted(authority?: string): void {
    if (authority === 'imported-untrusted') {
      throw new Error(
        '[workflow-studio:untrusted-authority] El historial importado (imported-untrusted) no autoriza la ejecución ni modificación de flujos.',
      );
    }
  }

  private async verifyStepPermissions(
    run: WorkflowRun,
    step: WorkflowRunStep,
    projectRoot: string | null,
    authority?: string,
  ): Promise<void> {
    this.assertNotUntrusted(authority);
    if (!this.options.policyBroker) return;
    for (const capability of step.requiredCapabilities) {
      const targetNeeded = capability === 'file-read' || capability === 'file-write';
      const decision = await this.options.policyBroker.evaluateAccess({
        projectId: run.projectId,
        agentId: step.agentId,
        capability,
        ...(targetNeeded && projectRoot ? { targetPath: projectRoot } : {}),
        authority,
      });
      if (!decision.allowed) {
        step.waitReason = 'permission';
        throw new Error(
          `[workflow-studio:permission-denied] Paso "${step.title}" (${step.agentId}/${capability}) bloqueado: ${decision.reason}`,
        );
      }
    }
  }

  private egmContext(): EgmServiceContext<PersistedWorkflowStudioState> {
    return {
      dataRoot: this.dataRoot,
      policyBroker: this.options.policyBroker,
      deliverables: this.options.deliverables,
      egmStageExecutor: this.options.egmStageExecutor,
      now: this.now,
      activeEgmRunIds: this.activeEgmRunIds,
      withStateLock: work => this.withStateLock(work),
      loadState: () => this.loadState(),
      saveState: state => this.saveState(state),
      resolveProjectRoot: projectId => this.resolveProjectRoot(projectId),
      assertNotUntrusted: authority => this.assertNotUntrusted(authority),
    };
  }

  async getSnapshot(): Promise<WorkflowStudioSnapshot> {
    return this.toSnapshot(this.loadState());
  }

  async createTemplate(input: CreateWorkflowTemplateInput): Promise<WorkflowStudioSnapshot> {
    const name = input.name?.trim();
    if (!name || name.length > 160) {
      throw new Error('Indica un nombre válido (1–160 caracteres) para la plantilla.');
    }
    const id = input.id?.trim() || `tpl-${randomUUID().slice(0, 8)}`;
    if (!/^[a-zA-Z0-9._-]+$/.test(id) || id.length > 100) {
      throw new Error('El identificador de la plantilla contiene caracteres inválidos.');
    }
    const steps = validateTemplateSteps(input.steps);
    // Bajo el candado de estado: un método hermano que espera entre su lectura y su guardado
    // ya no puede sobrescribir este cambio con una copia anterior.
    return this.withStateLock(() => {
      const state = this.loadState();
      const nowIso = this.now().toISOString();
      const existingIdx = state.templates.findIndex(t => t.id === id);
      if (existingIdx >= 0 && state.templates[existingIdx]!.builtIn) {
        throw new Error('Las plantillas integradas no pueden sobrescribirse; usa otro identificador.');
      }
      const template: WorkflowTemplate = {
        id,
        name,
        description: input.description?.trim() || 'Flujo multi-agente configurable con dependencias.',
        version: existingIdx >= 0 ? state.templates[existingIdx]!.version + 1 : 1,
        builtIn: false,
        steps,
        createdAt: existingIdx >= 0 ? state.templates[existingIdx]!.createdAt : nowIso,
        updatedAt: nowIso,
      };
      if (existingIdx >= 0) state.templates[existingIdx] = template;
      else state.templates.push(template);

      return this.saveState(state);
    });
  }

  async instantiateWorkflow(
    input: InstantiateWorkflowRunInput,
  ): Promise<{ snapshot: WorkflowStudioSnapshot; run: WorkflowRun }> {
    const projectId = input.projectId?.trim();
    const title = input.title?.trim();
    if (!projectId || !title || title.length > 200) {
      throw new Error('Indica un proyecto y un título válido (1–200 caracteres) para instanciar el flujo.');
    }
    return this.withStateLock(() => {
      const state = this.loadState();
      const template = state.templates.find(t => t.id === input.templateId);
      if (!template) {
        throw new Error(`Plantilla de flujo no encontrada: ${input.templateId}`);
      }

      const nowIso = this.now().toISOString();
      const steps: WorkflowRunStep[] = template.steps.map(step => ({
        ...structuredClone(step),
        status: step.dependsOn.length === 0 ? 'ready' : 'blocked',
        waitReason: 'none',
        gateApproved: false,
        startedAt: null,
        finishedAt: null,
        outputExcerpt: null,
        trackedFiles: [],
        verdict: null,
        provenance: null,
      }));

      const run: WorkflowRun = {
        id: `wfrun-${Date.now()}-${randomUUID().slice(0, 6)}`,
        templateId: template.id,
        templateVersion: template.version,
        projectId,
        taskId: input.taskId?.trim() || null,
        title,
        steps,
        stage: 'plan',
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      recomputeRunReadiness(run);
      state.runs.unshift(run);
      const snapshot = this.saveState(state);
      return { snapshot, run: structuredClone(run) };
    });
  }

  async startStep(input: StartWorkflowStepInput): Promise<WorkflowStudioSnapshot> {
    this.assertNotUntrusted(input.authority);
    return this.withStateLock(async () => {
      const state = this.loadState();
      const run = state.runs.find(r => r.id === input.runId);
      if (!run) throw new Error(`Ejecución de flujo no encontrada: ${input.runId}`);
      if (run.templateId === EGM_BUILTIN_TEMPLATE_ID) {
        throw new Error(
          '[workflow-studio:egm-managed] Las ejecuciones EGM se gestionan desde el flujo EGM y no por pasos manuales DAG.',
        );
      }
      const step = run.steps.find(s => s.id === input.stepId);
      if (!step) throw new Error(`Paso no encontrado: ${input.stepId}`);
      if (step.status !== 'ready') {
        throw new Error(`El paso "${step.title}" no está listo para iniciar (estado actual: ${step.status}).`);
      }

      const projectRoot = this.resolveProjectRoot(run.projectId);
      try {
        await this.verifyStepPermissions(run, step, projectRoot, input.authority);
      } catch (error) {
        this.saveState(state);
        throw error;
      }

      const nowIso = this.now().toISOString();
      step.status = 'running';
      step.waitReason = 'none';
      step.startedAt = nowIso;
      run.updatedAt = nowIso;
      recomputeRunReadiness(run);
      return this.saveState(state);
    });
  }

  async completeStep(input: CompleteWorkflowStepInput): Promise<WorkflowStudioSnapshot> {
    this.assertNotUntrusted(input.authority);
    return this.withStateLock(async () => {
      const state = this.loadState();
      const run = state.runs.find(r => r.id === input.runId);
      if (!run) throw new Error(`Ejecución de flujo no encontrada: ${input.runId}`);
      if (run.templateId === EGM_BUILTIN_TEMPLATE_ID) {
        throw new Error(
          '[workflow-studio:egm-managed] Las ejecuciones EGM se gestionan desde el flujo EGM y no por pasos manuales DAG.',
        );
      }
      const step = run.steps.find(s => s.id === input.stepId);
      if (!step) throw new Error(`Paso no encontrado: ${input.stepId}`);
      if (step.status !== 'ready' && step.status !== 'running') {
        throw new Error(`El paso "${step.title}" no puede completarse desde el estado ${step.status}.`);
      }

      const projectRoot = this.resolveProjectRoot(run.projectId);
      try {
        await this.verifyStepPermissions(run, step, projectRoot, input.authority);
      } catch (error) {
        this.saveState(state);
        throw error;
      }

      const nowIso = this.now().toISOString();
      if (!step.startedAt) step.startedAt = nowIso;

      if (step.kind === 'plan' && step.gateRequiresApproval) {
        const text = input.outputExcerpt;
        if (text !== undefined && (typeof text !== 'string' || text.length > 8000)) {
          throw new Error('[workflow-studio:plan-length] El plan debe tener como máximo 8000 caracteres. Acórtalo antes de completar la etapa.');
        }
        if (!text?.trim() && !(Array.isArray(input.trackedFilePaths) && input.trackedFilePaths.length)) {
          throw new Error('[workflow-studio:plan-required] Escribe un plan o adjunta una evidencia antes de completar esta etapa.');
        }
      }
      if (Array.isArray(input.trackedFilePaths) && input.trackedFilePaths.length > 0) {
        if (step.kind === 'review' || step.kind === 'verification') {
          throw new Error(
            `[workflow-studio:review-cannot-seal] Un paso de tipo "${step.kind}" no puede re-sellar archivos; debe verificar los sellos heredados de implementación.`,
          );
        }
        const sealed: WorkflowTrackedFile[] = [];
        for (const rawPath of input.trackedFilePaths) {
          const trimmed = rawPath.trim();
          if (!trimmed || trimmed.includes('\0')) {
            throw new Error(`Ruta de archivo sellado inválida: ${rawPath}`);
          }
          const resolvedPath = isAbsolute(trimmed)
            ? resolve(trimmed)
            : projectRoot
              ? resolve(projectRoot, trimmed)
              : (() => {
                  throw new Error(`La ruta relativa "${rawPath}" requiere carpeta de proyecto conocida.`);
                })();
          if (projectRoot && !isPathWithinRoot(projectRoot, resolvedPath)) {
            throw new Error(`El archivo sellado "${rawPath}" queda fuera del proyecto.`);
          }
          assertNoSymlinkSegments(resolvedPath);
          if (!existsSync(resolvedPath)) {
            throw new Error(`El archivo sellado no existe en disco: ${resolvedPath}`);
          }
          const stat = lstatSync(resolvedPath);
          if (!stat.isFile() || stat.isSymbolicLink()) {
            throw new Error(`El archivo sellado debe ser un archivo regular (sin symlinks): ${resolvedPath}`);
          }
          let sha256: string;
          if (run.steps.some(s => s.gateRequiresApproval)) {
            if (!projectRoot) throw new Error('Se requiere un proyecto registrado para sellar la evidencia de compuerta.');
            const bytes = readBoundedProjectFile(projectRoot, resolvedPath, 2 * 1024 * 1024);
            sha256 = sha256Buffer(bytes);
            const directory = join(this.dataRoot, 'workflows', 'evidence');
            assertPlainDirectory(dirname(directory));
            mkdirSync(directory, { recursive: true });
            assertPlainDirectory(directory);
            if (readGateArchive(this.dataRoot, sha256) === null) {
              writeProjectState(join(directory, sha256 + '.json'), bytes.toString('base64'));
            }
          } else {
            sha256 = hashBoundedFileByFd(resolvedPath, stat.size, { projectRoot: projectRoot ?? undefined }).sha256;
          }
          sealed.push({ path: resolvedPath, sha256AtImplementation: sha256 });
        }
        step.trackedFiles = sealed;
      }

      if (step.kind === 'review' || step.kind === 'verification') {
        const dependencyTracked = collectTrackedFiles(run, step);
        const changedFiles: string[] = [];
        for (const file of dependencyTracked) {
          try {
            assertNoSymlinkSegments(file.path);
            if (!existsSync(file.path)) {
              changedFiles.push(file.path);
              continue;
            }
            const stat = lstatSync(file.path);
            if (!stat.isFile() || stat.isSymbolicLink()) {
              changedFiles.push(file.path);
              continue;
            }
            if (hashBoundedFileByFd(file.path, stat.size, { projectRoot: projectRoot ?? undefined }).sha256 !== file.sha256AtImplementation) {
              changedFiles.push(file.path);
            }
          } catch {
            changedFiles.push(file.path);
          }
        }

        if (changedFiles.length > 0) {
          step.status = 'invalidated';
          step.verdict = 'invalidated-by-external-change';
          step.finishedAt = nowIso;
          step.outputExcerpt = `Invalidado por cambios externos en: ${changedFiles.join(', ')}`.slice(0, 8000);
          step.provenance = input.provenance?.trim() || `${step.agentId}:sha256-check`;
          run.stage = 'invalidated';
          run.updatedAt = nowIso;
          return this.saveState(state);
        }

        const verdict = input.verdict ?? 'approved';
        step.verdict = verdict;
        step.status = verdict === 'approved' ? 'completed' : 'failed';
      } else {
        step.status = 'completed';
      }

      step.waitReason = 'none';
      step.finishedAt = nowIso;
      if (input.outputExcerpt !== undefined) {
        step.outputExcerpt = input.outputExcerpt.trim().slice(0, 8000) || null;
      }
      step.provenance = input.provenance?.trim() || `${step.agentId}:step-completed`;
      run.updatedAt = nowIso;
      recomputeRunReadiness(run);
      return this.saveState(state);
    });
  }

  async approveStepGate(input: ApproveStepGateInput): Promise<WorkflowStudioSnapshot> {
    this.assertNotUntrusted(input.authority);
    return this.withStateLock(() => {
      const state = this.loadState();
      const run = state.runs.find(r => r.id === input.runId);
      if (!run) throw new Error(`Ejecución de flujo no encontrada: ${input.runId}`);
      if (run.templateId === EGM_BUILTIN_TEMPLATE_ID) {
        throw new Error(
          '[workflow-studio:egm-managed] Aprueba o rechaza la propuesta directamente desde la ejecución EGM correspondiente.',
        );
      }
      const step = run.steps.find(s => s.id === input.stepId);
      if (!step) throw new Error(`Paso no encontrado: ${input.stepId}`);
      if (step.status !== 'completed') {
        throw new Error(`El paso "${step.title}" debe completarse antes de aprobar su compuerta.`);
      }
      if (!step.gateRequiresApproval || step.gateApproved) throw new Error('La compuerta no está pendiente.');
      const tracked = gateTrackedFiles(run, step);
      if (typeof input.expectedVersionTag !== 'string' || input.expectedVersionTag !== gateVersionTag(run, step)) {
        throw new Error('[decisions:stale-version] La versión revisada ya no coincide. Pulsa Actualizar y revisa la etapa de nuevo.');
      }
      if (step.kind === 'plan' && !tracked.length && !step.outputExcerpt?.trim()) {
        throw new Error('[workflow-studio:plan-required] Esta etapa no contiene un plan ni evidencia. Crea otro flujo para registrar el plan.');
      }
      const root = this.resolveProjectRoot(run.projectId);
      for (const file of tracked) readSealedEvidence(root, file.path, file.sha256AtImplementation);
      step.gateApproved = true;
      if (input.approvedBy?.trim()) {
        step.provenance = `${step.provenance ?? step.agentId} · aprobado por ${input.approvedBy.trim()}`;
      }
      run.updatedAt = this.now().toISOString();
      recomputeRunReadiness(run);
      return this.saveState(state);
    });
  }

  async runParallelComparison(
    input: RunParallelComparisonInput,
  ): Promise<{ snapshot: WorkflowStudioSnapshot; comparison: ParallelComparisonResult }> {
    const comparison = await executeParallelComparison(
      {
        policyBroker: this.options.policyBroker,
        executor: this.options.executor,
        resolveProjectRoot: projectId => this.resolveProjectRoot(projectId),
        assertNotUntrusted: authority => this.assertNotUntrusted(authority),
        now: this.now,
      },
      input,
    );
    // El trabajo lento ya terminó: solo la relectura, la aplicación y el guardado van bajo el candado.
    return this.withStateLock(() => {
      const state = this.loadState();
      state.comparisons.unshift(comparison);
      const snapshot = this.saveState(state);
      return { snapshot, comparison: structuredClone(comparison) };
    });
  }

  async chooseComparisonBranch(input: ChooseComparisonBranchInput & { expectedVersionTag?: string }): Promise<WorkflowStudioSnapshot> {
    if (input.chosenSlot !== 'A' && input.chosenSlot !== 'B') {
      throw new Error('Selecciona la rama ganadora "A" o "B".');
    }
    return this.withStateLock(() => {
      const state = this.loadState();
      const cmp = state.comparisons.find(c => c.id === input.comparisonId);
      if (!cmp) throw new Error(`Comparación no encontrada: ${input.comparisonId}`);
      if (input.expectedVersionTag && (cmp.chosenSlot !== null || input.expectedVersionTag !== comparisonVersionTag(cmp))) {
        throw new Error('[decisions:stale-version] Cambió la comparación revisada.');
      }
      if ([cmp.left, cmp.right].some(branch => sha256Buffer(Buffer.from(branch.outputText)) !== branch.outputSha256)) {
        throw new Error('[decisions:stale-version] La respuesta de una rama difiere de su sello.');
      }
      cmp.chosenSlot = input.chosenSlot;
      cmp.decisionNote = input.decisionNote?.trim() || `Rama ${input.chosenSlot} seleccionada por el usuario.`;
      return this.saveState(state);
    });
  }

  async analyzeFileImpact(
    input: AnalyzeFileImpactInput,
  ): Promise<{ snapshot: WorkflowStudioSnapshot; impactMap: FileImpactMap }> {
    const projectId = input.projectId?.trim();
    if (!projectId) throw new Error('Indica un proyecto para analizar el mapa de impacto.');
    const registeredRoot = this.resolveProjectRoot(projectId);
    const projectRoot = resolveImpactProjectRoot(registeredRoot, input.projectRoot);
    // El cálculo es síncrono: hacerlo bajo el candado no retiene a otros más de lo que ya bloquea el hilo.
    return this.withStateLock(() => {
      const state = this.loadState();
      const impactMap = computeFileImpactMap({
        projectId,
        projectRoot,
        input,
        runs: state.runs,
        comparisons: state.comparisons,
        nowIso: this.now().toISOString(),
      });
      state.lastImpactMap = impactMap;
      const snapshot = this.saveState(state);
      return { snapshot, impactMap: structuredClone(impactMap) };
    });
  }

  async saveEgmConfig(input: SaveEgmConfigInput): Promise<WorkflowStudioSnapshot> {
    this.assertNotUntrusted(input.authority);
    const nowIso = this.now().toISOString();
    const normalized = validateAndNormalizeEgmConfig({
      projectId: input.projectId,
      standardId: input.standardId,
      personas: input.personas,
      stages: input.stages,
      updatedAt: nowIso,
    });
    return this.withStateLock(() => {
      const state = this.loadState();
      state.egmConfigs[normalized.projectId] = normalized;
      return this.saveState(state);
    });
  }

  async runEgmWorkflow(
    input: RunEgmWorkflowInput,
  ): Promise<{ snapshot: WorkflowStudioSnapshot; egmRun: EgmWorkflowRun }> {
    const id = input.resumeFromRunId?.trim() || `egm-${Date.now()}-${randomUUID().slice(0, 6)}`;
    const item = workItem('egm', id, 'preparing', { projectId: input.projectId });
    return this.quotaWork.run(item, signal => executeEgmWorkflow(this.egmContext(), input, item, signal));
  }

  async decideEgmRun(input: DecideEgmRunInput & { expectedVersionTag?: string }): Promise<WorkflowStudioSnapshot> {
    this.assertNotUntrusted(input.authority);
    if (input.decision !== 'approved' && input.decision !== 'rejected') {
      throw new Error('[egm:invalid-decision] La decisión debe ser approved o rejected.');
    }
    const cleanId = input.egmRunId?.trim();
    if (!cleanId) throw new Error('[egm:run-not-found] Indica el identificador de ejecución EGM.');

    return this.withStateLock(async () => {
      const state = this.loadState();
      const egmRun = state.egmRuns.find(r => r.id === cleanId);
      if (!egmRun) {
        throw new Error(`[egm:run-not-found] Ejecución EGM no encontrada: ${String(input.egmRunId)}`);
      }
      if (egmRun.status !== 'awaiting-approval') {
        throw new Error(`[egm:invalid-state] Solo se pueden aprobar o rechazar ejecuciones en awaiting-approval.`);
      }
      if (input.expectedVersionTag && input.expectedVersionTag !== egmVersionTag(egmRun)) {
        throw new Error('[decisions:stale-version] Cambió la ejecución EGM revisada.');
      }
      if (input.decision === 'approved') {
        for (const st of egmRun.stages) {
          await verifyEgmStageDeliverable(this.options.deliverables, st);
        }
      }

      const nowIso = this.now().toISOString();
      egmRun.approvalStatus = input.decision;
      egmRun.status = input.decision === 'approved' ? 'completed' : 'rejected';
      egmRun.approvedBy = input.decidedBy?.trim().slice(0, 120) || 'usuario';
      egmRun.approvedAt = nowIso;
      egmRun.decisionNote = input.note?.trim().slice(0, 500) || null;
      egmRun.updatedAt = nowIso;

      if (egmRun.workflowRunId) {
        const wfRun = state.runs.find(r => r.id === egmRun.workflowRunId);
        if (wfRun) {
          const finalStep = wfRun.steps.find(s => s.id === 'propose-adjustments');
          if (finalStep) {
            finalStep.gateApproved = input.decision === 'approved';
            finalStep.verdict = input.decision === 'approved' ? 'approved' : 'changes-requested';
            finalStep.waitReason = 'none';
            finalStep.provenance = `${finalStep.provenance ?? finalStep.agentId} · ${input.decision} por ${egmRun.approvedBy}`;
          }
          const reviewStep = wfRun.steps.find(s => s.id === 'review');
          if (reviewStep && reviewStep.status === 'completed') {
            reviewStep.gateApproved = input.decision === 'approved';
            reviewStep.verdict = input.decision === 'approved' ? 'approved' : 'changes-requested';
          }
          wfRun.updatedAt = nowIso;
          wfRun.stage = input.decision === 'approved' ? 'approved' : 'invalidated';
        }
      }

      return this.saveState(state);
    });
  }

  async createImplementationFromEgm(
    input: CreateImplementationFromEgmInput,
  ): Promise<{ snapshot: WorkflowStudioSnapshot; run: WorkflowRun }> {
    return executeCreateImplementationFromEgm(this.egmContext(), input);
  }
}
