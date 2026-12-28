import { ModelChoice, ModelLabel, ModelPicker } from './ui/model-identity.tsx';
import { ProductLabel } from './ui/product-label.tsx';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { AGENT_IDS, DELEGATION_AGENT_IDS, orderAgentIds } from '../../../../packages/contracts/src/agent.ts';
import { cliAgentModels } from '../../../../packages/contracts/src/cli-agent-project.ts';
import type { CodexModelOption } from '../../../../packages/contracts/src/codex-project.ts';
import type { ArconteHubProjectInfo } from '../../../../packages/contracts/src/arconte-hub.ts';
import type { PolicyAgentId } from '../../../../packages/contracts/src/policy-broker.ts';
import type {
  EgmReviewerPersonaId,
  EgmStageAction,
  EgmStageConfig,
  EgmStageRole,
  EgmStandardId,
  EgmWorkflowRun,
  ParallelComparisonResult,
  WorkflowStudioSnapshot,
} from '../../../../packages/contracts/src/workflow-studio.ts';
import { errorText, usePanelFeedback } from './governance-panel.tsx';
import { EgmFactorySection } from './studios/workflow-studio/EgmFactorySection.tsx';
import { ImpactMapSection } from './studios/workflow-studio/ImpactMapSection.tsx';
import { ParallelCompareSection } from './studios/workflow-studio/ParallelCompareSection.tsx';
import { ProjectField } from './studios/shared/ProjectField.tsx';
import { useLiveAnnounce } from './ui/use-live-announce.ts';

// Solo durante esta sesión. Los borradores de planificación se separan por proyecto, flujo y etapa.
const planDrafts = new Map<string, string>();
function planKey(projectId: string, runId: string, stepId: string) {
  return JSON.stringify([projectId, runId, stepId]);
}

const stageLabels = {
  plan: 'Planificación', implementation: 'Implementación', review: 'Revisión', approved: 'Flujo completado',
  invalidated: 'Se requiere una nueva revisión',
};
const stepLabels = {
  pending: 'Pendiente', blocked: 'En espera', ready: 'Listo para iniciar', running: 'En curso',
  completed: 'Completado', failed: 'Falló', invalidated: 'Requiere revisión',
};
const verdictLabels = {
  pending: 'Pendiente', approved: 'Aprobado', 'changes-requested': 'Cambios solicitados',
  'invalidated-by-external-change': 'Requiere revisión por cambios externos',
};

const AGENTS = orderAgentIds(AGENT_IDS, ['antigravity', 'claude-code']);

const EGM_PROVIDER_LABELS: Record<typeof DELEGATION_AGENT_IDS[number], string> = {
  'claude-code': 'Claude Code (Anthropic)',
  codex: 'Codex (OpenAI)',
  antigravity: 'Antigravity con Gemini',
  opencode: 'OpenCode',
  kimi: 'Kimi (Moonshot)',
  deepseek: 'DeepSeek mediante OpenCode',
};
const EGM_PROVIDER_OPTIONS = orderAgentIds(DELEGATION_AGENT_IDS, ['claude-code', 'codex'])
  .map(id => ({ id, label: EGM_PROVIDER_LABELS[id] }));

const EGM_ACTION_OPTIONS: Array<{ id: EgmStageAction; label: string }> = [
  { id: 'redactar', label: 'Redactar' },
  { id: 'revisar', label: 'Revisar (sesión nueva)' },
  { id: 'evaluar-y-proponer', label: 'Evaluar hallazgos y proponer ajustes' },
  { id: 'sintetizar', label: 'Sintetizar' },
];

function describeComparison(cmp: ParallelComparisonResult): string {
  switch (cmp.executorKind) {
    case 'deterministic': return 'Simulación con ejecutor determinista. Ningún agente ejecutó estas propuestas.';
    case 'external': return 'Comparación con ejecutor externo.';
    default: return 'Comparación sin ejecutor acreditado.';
  }
}

function getModelsForEgmAgent(
  agentId: PolicyAgentId,
  codexCatalog: CodexModelOption[],
  currentModel?: string,
): Array<{ id: string; name: string }> {
  let options: Array<{ id: string; name: string }>;
  switch (agentId) {
    case 'claude-code':
      options = cliAgentModels.claude;
      break;
    case 'antigravity':
      options = cliAgentModels.gemini.filter(m => !m.id.includes('orchestrator'));
      break;
    case 'opencode':
      options = cliAgentModels.opencode;
      break;
    case 'kimi':
      options = cliAgentModels.kimi;
      break;
    case 'deepseek':
      options = cliAgentModels.deepseek;
      break;
    case 'codex':
      return codexCatalog.map(m => ({ id: m.model || m.id, name: m.displayName || m.model || m.id }));
    default:
      options = [{ id: 'forja-local', name: 'Forja local' }];
  }
  const trimmed = currentModel?.trim();
  if (trimmed && !options.some(o => o.id === trimmed)) {
    return [...options, { id: trimmed, name: `${trimmed} (actual)` }];
  }
  return options;
}

export { StructuredDiffView } from './studios/shared/StructuredDiffView.tsx';

/**
 * Flujos multiagente. En FORJA (`mode="forge"`) reúne lo reutilizable entre proyectos: plantillas y comparación
 * en paralelo. En «Producción y calidad» (`mode="production"`, con el proyecto fijado) reúne el trabajo vivo del
 * proyecto: revisión de diseño, flujos instanciados con sus compuertas e impacto de archivos.
 */
export function WorkflowStudioPanel({
  active,
  mode,
  fixedProjectId,
  fixedProjectName,
  initialProjectId,
  onOpenForge,
}: {
  active: boolean;
  mode?: 'forge' | 'production';
  fixedProjectId?: string;
  fixedProjectName?: string;
  /** En FORJA, proyecto preseleccionado al llegar desde un proyecto; el usuario puede cambiarlo. */
  initialProjectId?: string;
  onOpenForge?: () => void;
}) {
  const view = mode ?? (fixedProjectId ? 'production' : 'forge');
  const api = window.arconte.workflowStudio;
  const announce = useLiveAnnounce();
  const [snapshot, setSnapshot] = useState<WorkflowStudioSnapshot | null>(null);
  const [projects, setProjects] = useState<ArconteHubProjectInfo[]>([]);
  const { busy, error, setError, notice, setNotice, runAction } = usePanelFeedback();

  const [projectId, setProjectId] = useState(fixedProjectId ?? initialProjectId ?? '');
  const [templateId, setTemplateId] = useState('builtin-plan-impl-review');
  const [runTitle, setRunTitle] = useState('Flujo multiagente de proyecto');
  const [taskId, setTaskId] = useState('');
  const [, updatePlan] = useState(0);
  const [trackedFilesCsv, setTrackedFilesCsv] = useState('');

  const [customTplName, setCustomTplName] = useState('');
  const [customPlanAgent, setCustomPlanAgent] = useState<PolicyAgentId>('antigravity');
  const [customImplAgent, setCustomImplAgent] = useState<PolicyAgentId>('claude-code');
  const [customRevAgent, setCustomRevAgent] = useState<PolicyAgentId>('codex');
  const [customGateApproval, setCustomGateApproval] = useState(true);

  const [leftAgent, setLeftAgent] = useState<PolicyAgentId>('claude-code');
  const [rightAgent, setRightAgent] = useState<PolicyAgentId>('codex');
  const [leftPrompt, setLeftPrompt] = useState(
    'Analiza el alcance y propón una implementación modular segura.',
  );
  const [rightPrompt, setRightPrompt] = useState(
    'Analiza el alcance y propón una implementación alternativa con pruebas.',
  );
  const [compareTargetsCsv, setCompareTargetsCsv] = useState('');

  const [impactPathsCsv, setImpactPathsCsv] = useState('');
  const [impactRunId, setImpactRunId] = useState('');
  const [impactComparisonId, setImpactComparisonId] = useState('');

  const [codexModels, setCodexModels] = useState<CodexModelOption[]>([]);
  const [codexCatalogError, setCodexCatalogError] = useState('');
  const codexCatalogRequest = useRef(0);
  const [egmStandardId, setEgmStandardId] = useState<EgmStandardId>('feature-spec');
  const [egmPersonas, setEgmPersonas] = useState<EgmReviewerPersonaId[]>([
    'design_critic',
    'codebase_details',
    'implementation_readiness',
  ]);
  const [egmStages, setEgmStages] = useState<EgmStageConfig[]>([]);
  const [egmObjective, setEgmObjective] = useState('');
  const [egmTitle, setEgmTitle] = useState('');
  const [egmSourceFilesCsv, setEgmSourceFilesCsv] = useState('');
  const [implExecutorsByRun, setImplExecutorsByRun] = useState<Record<string, PolicyAgentId>>({});
  const selectedProjectRef = useRef(fixedProjectId ?? initialProjectId ?? '');
  const loadedEgmProjectRef = useRef('');

  const applyEgmConfigFromSnapshot = useCallback(
    (wfSnap: WorkflowStudioSnapshot, targetProjectId: string) => {
      const cfg =
        (targetProjectId && wfSnap.egmConfigs?.[targetProjectId]) || wfSnap.egmPack.defaultConfig;
      setEgmStandardId(cfg.standardId);
      setEgmPersonas([...cfg.personas]);
      setEgmStages(cfg.stages.map(s => ({ ...s })));
      loadedEgmProjectRef.current = targetProjectId;
    },
    [],
  );

  // Solo al cambiar de proyecto: refrescar la instantánea no debe borrar la configuración sin guardar.
  useEffect(() => {
    if (!fixedProjectId) return;
    selectedProjectRef.current = fixedProjectId;
    setProjectId(fixedProjectId);
    if (snapshot && loadedEgmProjectRef.current !== fixedProjectId) applyEgmConfigFromSnapshot(snapshot, fixedProjectId);
  }, [applyEgmConfigFromSnapshot, fixedProjectId, snapshot]);

  useEffect(() => {
    if (fixedProjectId || !initialProjectId) return;
    selectedProjectRef.current = initialProjectId;
    setProjectId(initialProjectId);
  }, [fixedProjectId, initialProjectId]);

  const refreshCodexModels = useCallback(async () => {
    const request = ++codexCatalogRequest.current;
    try {
      const catalog = await window.arconte.codex.listModels();
      if (request !== codexCatalogRequest.current) return;
      setCodexModels(catalog.catalogError ? [] : catalog.models);
      setCodexCatalogError(
        catalog.catalogError || (catalog.models.length ? '' : 'Catálogo sin modelos disponibles.'),
      );
    } catch (err) {
      if (request !== codexCatalogRequest.current) return;
      setCodexModels([]);
      setCodexCatalogError(errorText(err));
    }
  }, []);

  const refresh = useCallback(async () => {
    setError('');
    if (view === 'production') void refreshCodexModels();
    try {
      const [wfSnap, hubSnap] = await Promise.all([
        api.getSnapshot(),
        window.arconte.arconteHub.getSnapshot(),
      ]);
      const knownProjects = hubSnap.knownProjects;
      const resolvedProjectId = fixedProjectId
        ? fixedProjectId
        : selectedProjectRef.current && knownProjects.some(p => p.id === selectedProjectRef.current)
          ? selectedProjectRef.current
          : (knownProjects[0]?.id ?? '');

      selectedProjectRef.current = resolvedProjectId;
      setSnapshot(wfSnap);
      setProjects(knownProjects);
      setProjectId(resolvedProjectId);
      setTemplateId(cur =>
        cur && wfSnap.templates.some(t => t.id === cur)
          ? cur
          : (wfSnap.templates[0]?.id ?? 'builtin-plan-impl-review'),
      );
      if (loadedEgmProjectRef.current !== resolvedProjectId || !loadedEgmProjectRef.current) {
        applyEgmConfigFromSnapshot(wfSnap, resolvedProjectId);
      }
    } catch (err) {
      setError(errorText(err));
    }
  }, [api, applyEgmConfigFromSnapshot, fixedProjectId, refreshCodexModels, setError, view]);

  const handleProjectSelectionChange = (nextProjectId: string) => {
    if (fixedProjectId) return;
    selectedProjectRef.current = nextProjectId;
    setProjectId(nextProjectId);
    if (snapshot) {
      applyEgmConfigFromSnapshot(snapshot, nextProjectId);
    }
  };

  useEffect(() => {
    if (active) void refresh();
  }, [active, refresh]);

  const updateEgmStage = (role: EgmStageRole, patch: Partial<EgmStageConfig>) => {
    setEgmStages(prev =>
      prev.map(stage => {
        if (stage.id !== role) return stage;
        const nextAgent = patch.agentId ?? stage.agentId;
        let nextModel = patch.model ?? stage.model;
        if (patch.agentId && patch.agentId !== stage.agentId && !patch.model) {
          const candidates = getModelsForEgmAgent(nextAgent, codexModels);
          nextModel = candidates[0]?.id ?? '';
        }
        return {
          ...stage,
          ...patch,
          agentId: nextAgent,
          model: nextModel,
        };
      }),
    );
  };

  const handleSwapEgmRoles = () => {
    setEgmStages(prev => {
      const draft = prev.find(s => s.id === 'draft');
      const review = prev.find(s => s.id === 'review');
      if (!draft || !review) return prev;
      return prev.map(stage => {
        if (stage.id === 'draft') {
          return { ...stage, agentId: review.agentId, model: review.model };
        }
        if (stage.id === 'review') {
          return { ...stage, agentId: draft.agentId, model: draft.model };
        }
        if (
          stage.id === 'propose-adjustments' &&
          stage.agentId === draft.agentId &&
          stage.model === draft.model
        ) {
          return { ...stage, agentId: review.agentId, model: review.model };
        }
        return stage;
      });
    });
  };

  const toggleEgmPersona = (personaId: EgmReviewerPersonaId) => {
    setEgmPersonas(prev => {
      if (prev.includes(personaId)) {
        return prev.length > 1 ? prev.filter(p => p !== personaId) : prev;
      }
      return [...prev, personaId];
    });
  };

  const effectiveProjectId = fixedProjectId ?? projectId;

  const handleSaveEgmConfig = () => {
    void runAction(async () => {
      const next = await api.saveEgmConfig({
        projectId: effectiveProjectId.trim(),
        standardId: egmStandardId,
        personas: egmPersonas,
        stages: egmStages,
      });
      setSnapshot(next);
      applyEgmConfigFromSnapshot(next, effectiveProjectId.trim());
    }, 'Configuración de revisión del proyecto guardada.');
  };

  const handleRunEgm = (event: FormEvent) => {
    event.preventDefault();
    void runAction(async () => {
      const sourceFiles = egmSourceFilesCsv
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
      const res = await api.runEgmWorkflow({
        projectId: effectiveProjectId.trim(),
        ...(egmTitle.trim() ? { title: egmTitle.trim() } : {}),
        objective: egmObjective.trim(),
        ...(sourceFiles.length > 0 ? { sourceFiles } : {}),
        standardId: egmStandardId,
        personas: egmPersonas,
        stages: egmStages,
      });
      setSnapshot(res.snapshot);
      applyEgmConfigFromSnapshot(res.snapshot, effectiveProjectId.trim());
      if (res.egmRun.status === 'partial-failed') {
        throw new Error(
          `Etapa "${res.egmRun.failedStageId}" detenida: ${res.egmRun.failureMessage ?? 'error sin detalle'}. Los resultados previos se conservaron.`,
        );
      }
    }, 'Flujo de revisión ejecutado y guardado en Entregables.');
  };

  const handleRetryEgmRun = (egmRun: EgmWorkflowRun) => {
    void runAction(async () => {
      if (egmRun.projectId !== effectiveProjectId.trim()) {
        throw new Error('Selecciona el proyecto de la ejecución antes de reintentar.');
      }
      const res = await api.runEgmWorkflow({
        projectId: egmRun.projectId,
        objective: egmRun.objective,
        sourceFiles: egmRun.sourceFiles,
        standardId: egmRun.standardId,
        personas: egmPersonas,
        stages: egmStages,
        resumeFromRunId: egmRun.id,
        retryFromStage: egmRun.failedStageId ?? 'review',
      });
      setSnapshot(res.snapshot);
      if (res.egmRun.status === 'partial-failed') {
        throw new Error(
          `La etapa "${res.egmRun.failedStageId}" volvió a fallar: ${res.egmRun.failureMessage ?? 'error sin detalle'}.`,
        );
      }
    }, 'Reintento completado desde la etapa afectada.');
  };

  const handleDecideEgm = (egmRunId: string, decision: 'approved' | 'rejected') => {
    void runAction(async () => {
      const next = await api.decideEgmRun({
        egmRunId,
        decision,
        decidedBy: 'usuario',
      });
      setSnapshot(next);
    }, decision === 'approved' ? 'Propuesta aprobada.' : 'Propuesta rechazada.');
  };

  const handleGrantEgmPermissions = () => {
    void runAction(async () => {
      const targetId = effectiveProjectId.trim();
      const proj = projects.find(p => p.id === targetId);
      const distinctAgents = [...new Set(egmStages.filter(s => s.enabled).map(s => s.agentId))];
      if (!targetId || distinctAgents.length === 0) {
        throw new Error('Selecciona un proyecto autorizado con etapas configuradas.');
      }
      if (!proj?.root) {
        throw new Error('El proyecto no tiene una carpeta registrada; regístralo antes de autorizar la revisión.');
      }
      for (const agentId of distinctAgents) {
        await window.arconte.policy.grantPermission({
          projectId: targetId,
          agentId,
          capability: 'file-read',
          pathScope: proj.root,
          reason: 'Autorización explícita del usuario para lectura y análisis de diseño.',
        });
        await window.arconte.policy.grantPermission({
          projectId: targetId,
          agentId,
          capability: 'child-process',
          pathScope: proj.root,
          reason: 'Autorización explícita del usuario para subprocesos de revisión.',
        });
        await window.arconte.policy.grantPermission({
          projectId: targetId,
          agentId,
          capability: 'network',
          reason: 'Autorización explícita del usuario para modelo de revisión.',
        });
      }
    }, 'Permisos de ejecución (lectura, CLI y red) autorizados.');
  };

  const handleLaunchImplementationFromEgm = (egmRun: EgmWorkflowRun) => {
    void runAction(async () => {
      const executorAgentId =
        implExecutorsByRun[egmRun.id] ??
        egmRun.stages.find(s => s.id === 'draft')?.agentId ??
        'claude-code';
      const res = await api.createImplementationFromEgm({
        egmRunId: egmRun.id,
        executorAgentId,
      });
      setSnapshot(res.snapshot);
    }, 'Flujo de implementación vinculado a la aprobación.');
  };

  const handleCreateTemplate = (event: FormEvent) => {
    event.preventDefault();
    void runAction(async () => {
      const next = await api.createTemplate({
        name: customTplName.trim(),
        steps: [
          {
            id: 'plan',
            title: 'Planificación',
            kind: 'plan',
            agentId: customPlanAgent,
            dependsOn: [],
            promptTemplate: 'Define alcance y criterios.',
            requiredCapabilities: ['file-read'],
            ...(customGateApproval ? { gateRequiresApproval: true } : {}),
          },
          {
            id: 'impl',
            title: 'Implementación',
            kind: 'implementation',
            agentId: customImplAgent,
            dependsOn: ['plan'],
            promptTemplate: 'Implementa cambios acotados.',
            requiredCapabilities: ['file-read', 'file-write'],
          },
          {
            id: 'review',
            title: 'Revisión',
            kind: 'review',
            agentId: customRevAgent,
            dependsOn: ['impl'],
            promptTemplate: 'Verifica SHA-256 y calidad.',
            requiredCapabilities: ['file-read'],
          },
        ],
      });
      setSnapshot(next);
      setCustomTplName('');
    }, 'Plantilla de flujo creada y validada.');
  };

  const handleInstantiate = (event: FormEvent) => {
    event.preventDefault();
    void runAction(async () => {
      const res = await api.instantiateWorkflow({
        templateId,
        projectId: effectiveProjectId.trim(),
        title: runTitle.trim(),
        ...(taskId.trim() ? { taskId: taskId.trim() } : {}),
      });
      setSnapshot(res.snapshot);
      setImpactRunId(res.run.id);
    }, 'Flujo creado. Las dependencias están verificadas.');
  };

  const handleParallelCompare = (event: FormEvent) => {
    event.preventDefault();
    void runAction(async () => {
      const targets = compareTargetsCsv
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
      const res = await api.runParallelComparison({
        projectId: effectiveProjectId.trim(),
        ...(taskId.trim() ? { taskId: taskId.trim() } : {}),
        left: {
          slot: 'A',
          agentId: leftAgent,
          prompt: leftPrompt.trim(),
          ...(targets.length > 0 ? { targetFiles: targets } : {}),
        },
        right: {
          slot: 'B',
          agentId: rightAgent,
          prompt: rightPrompt.trim(),
          ...(targets.length > 0 ? { targetFiles: targets } : {}),
        },
      });
      setSnapshot(res.snapshot);
      setImpactComparisonId(res.comparison.id);
      setNotice(describeComparison(res.comparison));
    });
  };

  const handleAnalyzeImpact = (event: FormEvent) => {
    event.preventDefault();
    void runAction(async () => {
      const touches = impactPathsCsv
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)
        .map(relativePath => ({
          relativePath,
          touchKind: 'modified' as const,
          sourceAgent: 'user' as const,
        }));
      const res = await api.analyzeFileImpact({
        projectId: effectiveProjectId.trim(),
        ...(touches.length > 0 ? { touches } : {}),
        ...(impactRunId.trim() ? { workflowRunId: impactRunId.trim() } : {}),
        ...(impactComparisonId.trim() ? { comparisonId: impactComparisonId.trim() } : {}),
      });
      setSnapshot(res.snapshot);
    }, 'Mapa determinista de impacto generado en solo lectura.');
  };

  const parsedTrackedFiles = trackedFilesCsv
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);

  const scopedSnapshot: WorkflowStudioSnapshot | null = snapshot && fixedProjectId
    ? {
        ...snapshot,
        runs: snapshot.runs.filter(r => r.projectId === fixedProjectId),
        comparisons: snapshot.comparisons.filter(c => c.projectId === fixedProjectId),
        lastImpactMap: snapshot.lastImpactMap?.projectId === fixedProjectId ? snapshot.lastImpactMap : null,
      }
    : snapshot;
  const visibleRuns = scopedSnapshot?.runs ?? [];
  const selectedTemplate = snapshot?.templates.find(template => template.id === templateId);
  const planSteps = selectedTemplate?.steps.filter(step => step.kind === 'plan') ?? [];
  const gatedPlans = planSteps.filter(step => step.gateRequiresApproval);
  const forge = view === 'forge';

  return (
    <div className="forge-workbench" data-testid="workflow-studio-panel">
      <div className="acp-section-heading">
        {forge ? <h2>Plantillas de flujo y comparación en paralelo</h2> : <h3>Flujos activos e impacto</h3>}
        <div className="acp-actions">
          <span className="acp-badge">
            {scopedSnapshot
              ? forge
                ? `${scopedSnapshot.templates.length} plantillas · ${scopedSnapshot.comparisons.length} comparaciones`
                : `${visibleRuns.length} ejecuciones`
              : '…'}
          </span>
          {onOpenForge && (
            <button type="button" className="button" data-testid="wfstudio-open-forge-btn" onClick={onOpenForge}>
              Abrir plantillas y comparación en FORJA
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="status-banner is-error" role="alert" data-testid="wfstudio-error">
          {error}
        </div>
      )}
      {notice && (
        <p className="acp-note" role="status" aria-live={announce ? 'polite' : 'off'} data-testid="wfstudio-notice">
          {notice}
        </p>
      )}

      {!forge && <EgmFactorySection
        snapshot={scopedSnapshot}
        projects={projects}
        projectId={effectiveProjectId}
        fixedProjectId={fixedProjectId}
        busy={busy}
        codexModels={codexModels}
        codexCatalogError={codexCatalogError}
        egmStandardId={egmStandardId}
        setEgmStandardId={setEgmStandardId}
        egmTitle={egmTitle}
        setEgmTitle={setEgmTitle}
        egmSourceFilesCsv={egmSourceFilesCsv}
        setEgmSourceFilesCsv={setEgmSourceFilesCsv}
        egmObjective={egmObjective}
        setEgmObjective={setEgmObjective}
        egmPersonas={egmPersonas}
        egmStages={egmStages}
        egmProviderOptions={EGM_PROVIDER_OPTIONS}
        egmActionOptions={EGM_ACTION_OPTIONS}
        getModelsForAgent={getModelsForEgmAgent}
        implExecutorsByRun={implExecutorsByRun}
        setImplExecutorsByRun={setImplExecutorsByRun}
        onSelectProject={handleProjectSelectionChange}
        onTogglePersona={toggleEgmPersona}
        onSwapRoles={handleSwapEgmRoles}
        onUpdateStage={updateEgmStage}
        onGrantPermissions={handleGrantEgmPermissions}
        onSaveConfig={handleSaveEgmConfig}
        onRunEgm={handleRunEgm}
        onRetryRun={handleRetryEgmRun}
        onDecideRun={handleDecideEgm}
        onLaunchImplementation={handleLaunchImplementationFromEgm}
        fixedProjectName={fixedProjectName}
      />}

      {forge && (
        <section className="acp-entry" aria-label="Proyecto para comparar">
          <ProjectField
            id="wfstudio-project"
            testId="wfstudio-project-select"
            projects={projects}
            value={effectiveProjectId}
            busy={busy}
            onChange={handleProjectSelectionChange}
          />
          <div className="acp-field">
            <label htmlFor="wfstudio-compare-task-id">Identificador de tarea asociada a la comparación (opcional)</label>
            <input
              id="wfstudio-compare-task-id"
              value={taskId}
              disabled={busy}
              onChange={e => setTaskId(e.target.value)}
            />
          </div>
        </section>
      )}

      {!forge && <form onSubmit={handleInstantiate} className="acp-entry">
        <h3>Flujos por etapas del proyecto (Plan → Implementación → Revisión)</h3>
        <div className="forge-form-grid" style={{ marginTop: 8 }}>
          <ProjectField
            id="wfstudio-project"
            testId="wfstudio-project-select"
            projects={projects}
            value={effectiveProjectId}
            fixedProjectId={fixedProjectId}
            fixedProjectName={fixedProjectName}
            busy={busy}
            onChange={handleProjectSelectionChange}
          />
          <div className="acp-field">
            <label htmlFor="wfstudio-template">Plantilla de flujo</label>
            <select
              id="wfstudio-template"
              value={templateId}
              disabled={busy}
              onChange={e => setTemplateId(e.target.value)}
            >
              {(snapshot?.templates ?? []).map(tpl => (
                <option key={tpl.id} value={tpl.id}>
                  {tpl.name} (v{tpl.version})
                </option>
              ))}
            </select>
          </div>
          <div className="acp-field">
            <label htmlFor="wfstudio-run-title">Título del flujo</label>
            <input
              id="wfstudio-run-title"
              value={runTitle}
              required
              disabled={busy}
              onChange={e => setRunTitle(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="wfstudio-task-id">Identificador de tarea asociada (opcional)</label>
            <input
              id="wfstudio-task-id"
              value={taskId}
              disabled={busy}
              onChange={e => setTaskId(e.target.value)}
            />
          </div>
        </div>
        <div className="acp-field" style={{ marginTop: 8 }}>
          {planSteps.length > 0 && <div className="acp-note" data-testid="plan-confirmation-policy">
            <p role="status" aria-live={announce ? 'polite' : 'off'}>{gatedPlans.length === planSteps.length ?
              'Debes confirmar la planificación antes de habilitar los pasos que dependen de ella.' :
              gatedPlans.length ? 'Solo se pide confirmación en estas etapas de planificación · ' + gatedPlans.map(step => step.title).join(', ') :
              'Esta plantilla permite avanzar al completar la planificación. Para pedir confirmación, elige una plantilla con aprobación o crea una en FORJA.'}</p>
            <p>Estos controles registran el avance manual. Marcar un paso como completado no ejecuta agentes ni concede permisos.</p>
          </div>}
          <label htmlFor="wfstudio-tracked-files">
            Archivos a sellar al completar etapa (opcional, separados por coma)
          </label>
          <input
            id="wfstudio-tracked-files"
            value={trackedFilesCsv}
            disabled={busy}
            onChange={e => setTrackedFilesCsv(e.target.value)}
            placeholder="src/core.ts, README.md"
          />
        </div>
        <div className="acp-actions" style={{ marginTop: 8 }}>
          <button
            type="submit"
            className="button primary"
            disabled={busy || !effectiveProjectId || !runTitle.trim()}
            data-testid="wfstudio-instantiate-btn"
          >
            Crear flujo
          </button>
          <button type="button" className="button" disabled={busy} onClick={() => void refresh()}>
            Actualizar
          </button>
        </div>
      </form>}

      {forge && <details className="acp-entry">
        <summary><strong>Crear plantilla personalizada</strong></summary>
        <form onSubmit={handleCreateTemplate} style={{ marginTop: 8 }}>
          <div className="forge-form-grid">
            <div className="acp-field">
              <label htmlFor="wfstudio-tpl-name">Nombre de la plantilla</label>
              <input
                id="wfstudio-tpl-name"
                value={customTplName}
                required
                disabled={busy}
                onChange={e => setCustomTplName(e.target.value)}
                placeholder="Flujo con compuerta"
              />
            </div>
            <div className="acp-field">
              <label htmlFor="wfstudio-tpl-plan">Agente Plan</label>
              <ModelPicker
                id="wfstudio-tpl-plan"
                value={customPlanAgent}
                disabled={busy}
                onChange={e => setCustomPlanAgent(e.target.value as PolicyAgentId)}
              >
                {AGENTS.map(a => <ModelChoice key={a} value={a}>{a}</ModelChoice>)}
              </ModelPicker>
            </div>
            <div className="acp-field">
              <label htmlFor="wfstudio-tpl-impl">Agente Implementación</label>
              <ModelPicker
                id="wfstudio-tpl-impl"
                value={customImplAgent}
                disabled={busy}
                onChange={e => setCustomImplAgent(e.target.value as PolicyAgentId)}
              >
                {AGENTS.map(a => <ModelChoice key={a} value={a}>{a}</ModelChoice>)}
              </ModelPicker>
            </div>
            <div className="acp-field">
              <label htmlFor="wfstudio-tpl-rev">Agente Revisión</label>
              <ModelPicker
                id="wfstudio-tpl-rev"
                value={customRevAgent}
                disabled={busy}
                onChange={e => setCustomRevAgent(e.target.value as PolicyAgentId)}
              >
                {AGENTS.map(a => <ModelChoice key={a} value={a}>{a}</ModelChoice>)}
              </ModelPicker>
            </div>
          </div>
          <label className="org-check" style={{ marginTop: 8 }}>
            <input
              type="checkbox"
              checked={customGateApproval}
              disabled={busy}
              onChange={e => setCustomGateApproval(e.target.checked)}
            />
            Exigir aprobación humana tras la planificación
          </label>
          <p className="acp-note">
            {customGateApproval ? 'Anota el plan y confírmalo antes de habilitar la implementación.' : 'Al completar la planificación se habilitará la implementación.'}
            {' '}Después de guardar, elige tu plantilla en Proyectos → Producción y calidad → Flujos activos e impacto.
          </p>
          <div className="acp-actions" style={{ marginTop: 8 }}>
            <button
              type="submit"
              className="button"
              disabled={busy || !customTplName.trim()}
              data-testid="wfstudio-create-template-btn"
            >
              Guardar plantilla
            </button>
          </div>
        </form>
      </details>}

      {!forge && scopedSnapshot && visibleRuns.length > 0 && (
        <section className="acp-entry" data-testid="wfstudio-runs-list">
          <h3>Ejecuciones registradas</h3>
          <ul className="org-tasks" style={{ marginTop: 8 }}>
            {visibleRuns.map(run => (
              <li key={run.id} data-testid={`wfstudio-run-${run.id}`}>
                <strong>{run.title} · {stageLabels[run.stage]}</strong>
                <span>Plantilla · {scopedSnapshot.templates.find(item => item.id === run.templateId)?.name ?? 'Versión anterior'} v{run.templateVersion}</span>
                <ul className="org-tasks" style={{ marginTop: 6 }}>
                  {run.steps.map(step => (
                    <li key={step.id}>
                      <strong>{step.title} · {step.agentId === 'forja' ? <ProductLabel product="FORJA" /> : <ModelLabel id={step.agentId}>{step.agentId}</ModelLabel>} · {stepLabels[step.status]}</strong>
                      <span>
                        {step.dependsOn.length > 0 && <>Requiere {step.dependsOn.map(id => run.steps.find(s => s.id === id)?.title ?? id).join(', ')} · </>}
                        Archivos sellados · {step.trackedFiles.length}
                        {step.verdict ? ` · ${verdictLabels[step.verdict]}` : ''}
                      </span>
                      {run.templateId !== 'builtin-egm-design-review' && step.kind === 'plan' && step.gateRequiresApproval &&
                        ((step.status === 'ready' || step.status === 'running') ?
                          <label className="acp-field">Plan para revisión
                            <textarea data-testid={`wfstudio-plan-${run.id}-${step.id}`} rows={3} maxLength={8000}
                              placeholder="Resume el alcance y cómo comprobar el resultado. Evita incluir secretos."
                              disabled={busy} value={planDrafts.get(planKey(run.projectId, run.id, step.id)) ?? ''}
                              onChange={event => {
                                const value = event.target.value;
                                const key = planKey(run.projectId, run.id, step.id);
                                if (value) planDrafts.set(key, value);
                                else planDrafts.delete(key);
                                updatePlan(n => n + 1);
                              }} />
                            <small>Al completar el paso, el texto quedará en el registro de este flujo.</small>
                          </label> : step.status === 'completed' && <div className="acp-entry">
                            <strong>{step.gateApproved ? 'Plan confirmado' : 'Revisa el plan antes de continuar'}</strong>
                            <p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{step.outputExcerpt || 'El registro anterior no contiene un resumen. Consulta el plan original.'}</p>
                          </div>)}
                      <div className="acp-actions" style={{ marginTop: 4 }}>
                        {run.templateId === 'builtin-egm-design-review' ? (
                          <span className="acp-badge">Gestionado desde tarjeta de revisión</span>
                        ) : (
                          <>
                            {step.status === 'ready' && (
                              <button
                                type="button"
                                className="button"
                                disabled={busy}
                                data-testid={`wfstudio-start-${run.id}-${step.id}`}
                                onClick={() =>
                                  void runAction(async () => {
                                    setSnapshot(await api.startStep({ runId: run.id, stepId: step.id }));
                                  }, `Paso "${step.title}" iniciado.`)
                                }
                              >
                                Iniciar
                              </button>
                            )}
                            {(step.status === 'ready' || step.status === 'running') && (
                              <button
                                type="button"
                                className="button primary"
                                disabled={busy || (step.kind === 'plan' && !!step.gateRequiresApproval && !planDrafts.get(planKey(run.projectId, run.id, step.id))?.trim())}
                                data-testid={`wfstudio-complete-${run.id}-${step.id}`}
                                onClick={() =>
                                  void runAction(async () => {
                                    setSnapshot(
                                      await api.completeStep({
                                        runId: run.id,
                                        stepId: step.id,
                                        outputExcerpt: step.kind === 'plan' && step.gateRequiresApproval
                                          ? planDrafts.get(planKey(run.projectId, run.id, step.id))?.trim() : `Completado desde panel (${step.agentId}).`,
                                        ...(parsedTrackedFiles.length > 0 && step.kind === 'implementation'
                                          ? { trackedFilePaths: parsedTrackedFiles }
                                          : {}),
                                      }),
                                    );
                                    planDrafts.delete(planKey(run.projectId, run.id, step.id));
                                  }, `Paso "${step.title}" completado.`)
                                }
                              >
                                Completar
                              </button>
                            )}
                            {step.status === 'completed' && step.gateRequiresApproval && !step.gateApproved && (
                              <button
                                type="button"
                                className="button"
                                disabled={busy || !step.reviewVersionTag}
                                data-testid={`wfstudio-gate-${run.id}-${step.id}`}
                                onClick={() =>
                                  void runAction(async () => {
                                    setSnapshot(
                                      await api.approveStepGate({
                                        expectedVersionTag: step.reviewVersionTag!,
                                        runId: run.id,
                                        stepId: step.id,
                                        approvedBy: 'usuario',
                                      }),
                                    );
                                  }, `Etapa «${step.title}» aprobada.`)
                                }
                              >
                                {step.kind === 'plan' ? 'Confirmar plan y habilitar el siguiente paso' : 'Aprobar etapa'}
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </section>
      )}

      {forge && <ParallelCompareSection
        projectId={effectiveProjectId}
        busy={busy}
        agents={AGENTS}
        snapshot={scopedSnapshot}
        leftAgent={leftAgent}
        setLeftAgent={setLeftAgent}
        rightAgent={rightAgent}
        setRightAgent={setRightAgent}
        compareTargetsCsv={compareTargetsCsv}
        setCompareTargetsCsv={setCompareTargetsCsv}
        leftPrompt={leftPrompt}
        setLeftPrompt={setLeftPrompt}
        rightPrompt={rightPrompt}
        setRightPrompt={setRightPrompt}
        describeComparison={describeComparison}
        onParallelCompare={handleParallelCompare}
        onChooseBranch={(comparisonId, chosenSlot) =>
          void runAction(async () => {
            setSnapshot(
              await api.chooseComparisonBranch({
                comparisonId,
                chosenSlot,
              }),
            );
          }, `Rama ${chosenSlot} seleccionada.`)
        }
      />}

      {!forge && <ImpactMapSection
        projectId={effectiveProjectId}
        busy={busy}
        snapshot={scopedSnapshot}
        impactPathsCsv={impactPathsCsv}
        setImpactPathsCsv={setImpactPathsCsv}
        impactRunId={impactRunId}
        setImpactRunId={setImpactRunId}
        impactComparisonId={impactComparisonId}
        setImpactComparisonId={setImpactComparisonId}
        onAnalyzeImpact={handleAnalyzeImpact}
      />}
    </div>
  );
}
