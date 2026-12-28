import * as React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { AGENT_IDS, orderAgentIds } from '../../../../packages/contracts/src/agent.ts';
import type { ArconteHubProjectInfo } from '../../../../packages/contracts/src/arconte-hub.ts';
import type { PolicyAgentId } from '../../../../packages/contracts/src/policy-broker.ts';
import type {
  CheckDeliverableCoherenceInput,
  DeliverableCoherenceReport,
  DisagreementVerdict,
  ExpectedDeliverableFile,
  QaFactorySnapshot,
  QaOutcome,
  QaPlan,
} from '../../../../packages/contracts/src/qa.ts';
import type {
  ClaimNextReadyResult,
  RestoreTaskPointResult,
  WorkQueuePriority,
  WorkQueueSnapshot,
  WorkQueueStatus,
} from '../../../../packages/contracts/src/work-queue.ts';
import { usePanelFeedback } from './governance-panel.tsx';
import { QaPlanSection, type CoherenceRow } from './studios/qa-queue/QaPlanSection.tsx';
import { QaGuide } from './studios/qa-queue/QaGuide.tsx';
import { RestorePointsSection } from './studios/qa-queue/RestorePointsSection.tsx';
import { CoordinatedReleaseSection } from './studios/qa-queue/CoordinatedReleaseSection.tsx';
import { QaEvaluationSection } from './studios/qa-queue/QaEvaluationSection.tsx';
import { ArtifactRegistrySection } from './studios/qa-queue/ArtifactRegistrySection.tsx';
import { WorkQueueSection } from './studios/qa-queue/WorkQueueSection.tsx';
import { ProjectField } from './studios/shared/ProjectField.tsx';
import { useLiveAnnounce } from './ui/use-live-announce.ts';

const AGENTS = orderAgentIds(AGENT_IDS, ['codex', 'claude-code']);

function expectedFilesFromRows(rows: CoherenceRow[]): ExpectedDeliverableFile[] {
  return rows
    .filter(row => row.relativePath.trim())
    .map(row => ({
      relativePath: row.relativePath.trim(),
      ...(row.expectedVersion.trim() ? { expectedVersion: row.expectedVersion.trim() } : {}),
      ...(row.expectedSha256.trim() ? { expectedSha256: row.expectedSha256.trim() } : {}),
    }));
}

function parsePathsList(raw: string): string[] {
  return raw
    .split(/[\r\n,;]+/)
    .map(part => part.trim())
    .filter(Boolean);
}

const OUTCOME_NOTICE: Record<QaOutcome, string> = {
  passed: 'aprobada', failed: 'fallida', blocked: 'bloqueada', skipped: 'omitida', flaky: 'inestable', inconclusive: 'no concluyente',
};
const STATUS_NOTICE: Record<WorkQueueStatus, string> = {
  queued: 'en cola', ready: 'lista', running: 'en curso', 'waiting-permission': 'esperando permiso',
  'waiting-input': 'esperando datos', 'waiting-quota': 'esperando cuota', completed: 'completada', failed: 'fallida', cancelled: 'cancelada',
};

function runTransition(fn: () => void) {
  const st = (React as { startTransition?: (cb: () => void) => void }).startTransition;
  if (typeof st === 'function') st(fn);
  else fn();
}

/**
 * Calidad, cola y restauración. En «Producción y calidad» recibe el proyecto fijado y todo se limita a él.
 * En FORJA (`globalMode`) es la cola global entre proyectos, con selector de proyecto.
 */
export function QaQueuePanel({
  active,
  fixedProjectId,
  fixedProjectName,
  globalMode = false,
  initialProjectId,
  onOpenForge,
}: {
  active: boolean;
  fixedProjectId?: string;
  fixedProjectName?: string;
  globalMode?: boolean;
  /** En FORJA, proyecto preseleccionado al llegar desde un proyecto. */
  initialProjectId?: string;
  onOpenForge?: () => void;
}) {
  const qaApi = window.arconte.qaFactory;
  const queueApi = window.arconte.workQueue;
  const announce = useLiveAnnounce();
  const [qaSnap, setQaSnap] = useState<QaFactorySnapshot | null>(null);
  const [queueSnap, setQueueSnap] = useState<WorkQueueSnapshot | null>(null);
  const [projects, setProjects] = useState<ArconteHubProjectInfo[]>([]);
  const [secondaryActive, setSecondaryActive] = useState(false);
  const { busy, error, setError, notice, setNotice, runAction } = usePanelFeedback();

  const [projectId, setProjectId] = useState(fixedProjectId ?? initialProjectId ?? '');
  const [objective, setObjective] = useState('Verificar compilación, coherencia y evidencia');
  const [criterionTitle, setCriterionTitle] = useState('Suite de verificación completa');
  const [criterionMethod, setCriterionMethod] = useState('Ejecución verificada sin omisiones');
  const [criterionCommand, setCriterionCommand] = useState('npm run check');

  const [evPlanId, setEvPlanId] = useState('');
  const evPlanIdRef = useRef(evPlanId);
  evPlanIdRef.current = evPlanId;
  const [evCriterionId, setEvCriterionId] = useState('');
  const [evRunId, setEvRunId] = useState('');
  const [evSnapshot, setEvSnapshot] = useState('');
  const [evOutcome, setEvOutcome] = useState<QaOutcome | ''>('');
  const [evCommand, setEvCommand] = useState('');
  const [evExcerpt, setEvExcerpt] = useState('');
  const evidenceReady = evOutcome !== '' && !!evRunId.trim() && !!evSnapshot.trim() &&
    !!evCommand.trim() && !!evExcerpt.trim();

  const [cohRows, setCohRows] = useState<CoherenceRow[]>([
    { relativePath: 'docs/indice.md', expectedVersion: '0.1.15', expectedSha256: '' },
    { relativePath: 'docs/spec.md', expectedVersion: '0.1.15', expectedSha256: '' },
  ]);
  const [lastCoherence, setLastCoherence] = useState<DeliverableCoherenceReport | null>(null);

  const [disTopic, setDisTopic] = useState('Integridad de entregable');
  const [disAgentA, setDisAgentA] = useState<PolicyAgentId>('codex');
  const [disClaimA, setDisClaimA] = useState('Los enlaces del documento están sincronizados');
  const [disAgentB, setDisAgentB] = useState<PolicyAgentId>('claude-code');
  const [disClaimB, setDisClaimB] = useState('Existe referencia rota pendiente de comprobar');
  const [disRule, setDisRule] = useState('Comprobar resultado reproducible en evidencia');
  const [resolveEvidenceId, setResolveEvidenceId] = useState('');
  const [resolveWinner, setResolveWinner] = useState<DisagreementVerdict>('inconclusive');
  const [resolveSummary, setResolveSummary] = useState('');

  const chooseResolutionEvidence = (id: string) => {
    setResolveEvidenceId(id);
    setResolveWinner('inconclusive');
    setResolveSummary('');
  };

  const [queueTitle, setQueueTitle] = useState('Revisar módulo y documentar evidencia');
  const [queuePriority, setQueuePriority] = useState<WorkQueuePriority>('high');
  const [queueWorktree, setQueueWorktree] = useState('wt-main');
  const [queueAgent, setQueueAgent] = useState<PolicyAgentId>('codex');
  const [queueDependsOn, setQueueDependsOn] = useState('');
  const [claimWorktree, setClaimWorktree] = useState('');
  const [claimAgent, setClaimAgent] = useState<PolicyAgentId | ''>('');
  const [lastClaim, setLastClaim] = useState<ClaimNextReadyResult | null>(null);

  const [rpItemId, setRpItemId] = useState('');
  const [rpPaths, setRpPaths] = useState('docs/nota-cola.txt');
  const [rpLabel, setRpLabel] = useState('Punto previo a cambio de tarea');
  const [lastRestoreResult, setLastRestoreResult] = useState<RestoreTaskPointResult | null>(null);

  useEffect(() => {
    if (fixedProjectId) setProjectId(fixedProjectId);
    else if (initialProjectId) setProjectId(initialProjectId);
  }, [fixedProjectId, initialProjectId]);

  const effectiveProjectId = fixedProjectId ?? projectId;
  const coherenceRequest = useRef(0);
  const activeProject = useRef(effectiveProjectId);
  activeProject.current = effectiveProjectId;

  // La cola global conserva todos los proyectos, incluso los que comparten nombre.
  const projectChoices = useMemo(() => {
    const repeated = new Set<string>();
    const seen = new Set<string>();
    for (const project of projects) {
      const key = project.name.toLowerCase();
      if (seen.has(key)) repeated.add(key);
      seen.add(key);
    }
    return projects.map(project => repeated.has(project.name.toLowerCase())
      ? { ...project, name: project.name + ' · ' + project.id } : project);
  }, [projects]);
  const projectPrefix = useMemo(() => {
    const names = new Map(projectChoices.map(project => [project.id, project.name]));
    return (id: string) => globalMode && id ? (names.get(id) ?? id) + ' · ' : '';
  }, [projectChoices, globalMode]);

  const plans: QaPlan[] = useMemo(() => {
    const all = qaSnap?.plans ?? [];
    if (!fixedProjectId) return all;
    return all.filter(plan => plan.projectId === fixedProjectId);
  }, [fixedProjectId, qaSnap]);

  const resolutionEvidence = useMemo(() => {
    const planIds = new Set(plans.filter(p => p.projectId === effectiveProjectId).map(p => p.id));
    return (qaSnap?.evidence ?? []).filter(ev => planIds.has(ev.planId));
  }, [effectiveProjectId, plans, qaSnap]);
  const selectedEvidence = resolutionEvidence.find(ev => ev.id === resolveEvidenceId);

  const queueItems = useMemo(() => {
    const all = queueSnap?.items ?? [];
    if (!fixedProjectId) return all;
    return all.filter(item => item.projectId === fixedProjectId);
  }, [fixedProjectId, queueSnap]);

  const restorePoints = useMemo(() => {
    const all = queueSnap?.restorePoints ?? [];
    if (!fixedProjectId) return all;
    return all.filter(rp => rp.projectId === fixedProjectId);
  }, [fixedProjectId, queueSnap]);

  const selectedPlan: QaPlan | undefined = useMemo(
    () => plans.find(p => p.id === evPlanId) ?? plans[0],
    [plans, evPlanId],
  );

  const refresh = useCallback(async () => {
    try {
      const [nextQa, nextQueue, hubSnap] = await Promise.all([
        qaApi.getSnapshot(),
        queueApi.getSnapshot(),
        window.arconte.arconteHub.getSnapshot(),
      ]);
      runTransition(() => {
        setQaSnap(nextQa);
        setQueueSnap(nextQueue);
        setProjects(hubSnap.knownProjects);

        setProjectId(cur => {
          if (fixedProjectId) return fixedProjectId;
          return cur && hubSnap.knownProjects.some(p => p.id === cur)
            ? cur
            : (hubSnap.knownProjects[0]?.id ?? '');
        });
        const scopedPlans = fixedProjectId ? nextQa.plans.filter(p => p.projectId === fixedProjectId) : nextQa.plans;
        const scopedItems = fixedProjectId ? nextQueue.items.filter(i => i.projectId === fixedProjectId) : nextQueue.items;
        // Los actualizadores deben ser puros: el plan se decide con el valor vigente (ref) y cada
        // estado se fija por separado, sin llamar a un setState dentro del actualizador de otro.
        const plan = scopedPlans.find(p => p.id === evPlanIdRef.current) ?? scopedPlans[0];
        setEvPlanId(plan?.id ?? '');
        if (plan) {
          setEvCriterionId(prevCrit =>
            prevCrit && plan.criteria.some(c => c.id === prevCrit)
              ? prevCrit
              : (plan.criteria[0]?.id ?? ''),
          );
        }
        setRpItemId(cur =>
          cur && scopedItems.some(item => item.id === cur)
            ? cur
            : (scopedItems[0]?.id ?? ''),
        );
        setSecondaryActive(true);
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar verificación y cola de trabajo.');
    }
  }, [fixedProjectId, qaApi, queueApi, setError]);

  useEffect(() => {
    if (!active) {
      setSecondaryActive(false);
      return;
    }
    let cancelled = false;
    if (typeof requestAnimationFrame === 'function') {
      const rafId = requestAnimationFrame(() => {
        if (!cancelled) void refresh();
      });
      return () => {
        cancelled = true;
        cancelAnimationFrame(rafId);
      };
    }
    queueMicrotask(() => {
      if (!cancelled) void refresh();
    });
    return () => {
      cancelled = true;
    };
  }, [active, refresh]);

  const handleCreatePlan = (event: FormEvent) => {
    event.preventDefault();
    void runAction(async () => {
      const res = await qaApi.createQaPlan({
        projectId: effectiveProjectId.trim(),
        objective: objective.trim(),
        criteria: [
          {
            title: criterionTitle.trim(),
            verificationMethod: criterionMethod.trim(),
            ...(criterionCommand.trim() ? { requiredCommand: criterionCommand.trim() } : {}),
          },
        ],
      });
      setQaSnap(res.snapshot);
      setEvPlanId(res.plan.id);
      setEvCriterionId(res.plan.criteria[0]?.id ?? '');
    }, 'Plan de verificación creado con criterios.');
  };

  const handleRecordEvidence = (event: FormEvent) => {
    event.preventDefault();
    if (busy || !selectedPlan || !evCriterionId || !evidenceReady) return;
    void runAction(async () => {
      const res = await qaApi.recordQaEvidence({
        planId: selectedPlan.id,
        criterionId: evCriterionId,
        runId: evRunId.trim(),
        snapshot: evSnapshot.trim(),
        outcome: evOutcome,
        command: evCommand.trim(),
        outputExcerpt: evExcerpt.trim(),
      });
      setQaSnap(res.snapshot);
      setEvRunId('');
      setEvSnapshot('');
      setEvOutcome('');
      setEvCommand('');
      setEvExcerpt('');
    }, `Evidencia registrada: ${OUTCOME_NOTICE[evOutcome as QaOutcome] ?? evOutcome}.`);
  };

  const handleCheckCoherence = (event: FormEvent) => {
    event.preventDefault();
    const ticket = ++coherenceRequest.current;
    void runAction(async () => {
      const input: CheckDeliverableCoherenceInput = {
        projectId: effectiveProjectId.trim(),
        expectedFiles: expectedFilesFromRows(cohRows),
      };
      const current = () => ticket === coherenceRequest.current && activeProject.current === effectiveProjectId;
      try {
        const res = await qaApi.checkDeliverableCoherence(input);
        if (!current()) return;
        setQaSnap(res.snapshot);
        setLastCoherence(res.report);
        setNotice('Verificación de coherencia entre entregables completada.');
      } catch (err) {
        if (current()) throw err;
      }
    });
  };

  const handleOpenDisagreement = (event: FormEvent) => {
    event.preventDefault();
    void runAction(async () => {
      const res = await qaApi.openDisagreement({
        projectId: effectiveProjectId.trim(),
        topic: disTopic.trim(),
        claimA: { agentId: disAgentA, statement: disClaimA.trim() },
        claimB: { agentId: disAgentB, statement: disClaimB.trim() },
        verificationRule: disRule.trim(),
      });
      setQaSnap(res.snapshot);
    }, 'Desacuerdo entre agentes registrado en estado abierto.');
  };

  const handleResolveDisagreement = (disagreementId: string) => {
    if (busy || !selectedEvidence || !resolveSummary.trim() ||
      !qaSnap?.disagreements.some(d => d.id === disagreementId && d.status === 'open' && d.projectId === effectiveProjectId)) return;
    void runAction(async () => {
      const res = await qaApi.resolveDisagreementWithEvidence({
        disagreementId,
        evidenceId: selectedEvidence.id,
        evidenceRunId: selectedEvidence.runId,
        verifiedWinner: resolveWinner,
        summary: resolveSummary.trim(),
      });
      setQaSnap(res.snapshot);
      chooseResolutionEvidence('');
    }, 'Desacuerdo resuelto con evidencia verificada.');
  };

  const handleEnqueue = (event: FormEvent) => {
    event.preventDefault();
    void runAction(async () => {
      const deps = parsePathsList(queueDependsOn);
      const res = await queueApi.enqueueTask({
        projectId: effectiveProjectId.trim(),
        title: queueTitle.trim(),
        priority: queuePriority,
        worktreeKey: queueWorktree.trim(),
        assignedAgent: queueAgent,
        ...(deps.length > 0 ? { dependsOn: deps } : {}),
      });
      setQueueSnap(res.snapshot);
      setRpItemId(res.item.id);
    }, 'Tarea agregada a la cola inteligente.');
  };

  const handleClaimNext = () =>
    void runAction(async () => {
      const res = await queueApi.claimNextReady({
        ...(claimWorktree.trim() ? { worktreeKey: claimWorktree.trim() } : {}),
        ...(claimAgent ? { agentId: claimAgent } : {}),
      });
      setQueueSnap(res.snapshot);
      setLastClaim(res);
    });

  const handleStatusChange = (queueItemId: string, status: WorkQueueStatus, waitReason?: string) =>
    void runAction(async () => {
      const res = await queueApi.updateTaskStatus({
        queueItemId,
        status,
        ...(waitReason ? { waitReason } : {}),
        ...(status === 'completed' ? { resultNote: 'Finalizada y verificada desde panel.' } : {}),
      });
      setQueueSnap(res.snapshot);
    }, `Estado de la tarea: ${STATUS_NOTICE[status] ?? status}.`);

  const handleCreateRestorePoint = (event: FormEvent) => {
    event.preventDefault();
    void runAction(async () => {
      const res = await queueApi.createTaskRestorePoint({
        queueItemId: rpItemId.trim(),
        relativePaths: parsePathsList(rpPaths),
        ...(rpLabel.trim() ? { label: rpLabel.trim() } : {}),
      });
      setQueueSnap(res.snapshot);
    }, 'Punto de restauración por tarea guardado.');
  };

  const handleRestorePoint = (restorePointId: string) =>
    void runAction(async () => {
      const res = await queueApi.restoreTaskPoint({ restorePointId });
      setQueueSnap(res.snapshot);
      setLastRestoreResult(res.result);
    }, 'Archivos restaurados al punto de tarea (respaldo previo generado).');

  const coherenceReports = useMemo(() => {
    if (lastCoherence && lastCoherence.projectId === effectiveProjectId) return [lastCoherence];
    const all = qaSnap?.coherenceReports ?? [];
    return all.filter(r => r.projectId === effectiveProjectId).slice(0, 3);
  }, [effectiveProjectId, lastCoherence, qaSnap]);
  const scopedQaSnap = useMemo(() => {
    if (!qaSnap || !fixedProjectId) return qaSnap;
    const planIds = new Set(plans.map(p => p.id));
    return { ...qaSnap, evidence: qaSnap.evidence.filter(ev => planIds.has(ev.planId)) };
  }, [fixedProjectId, plans, qaSnap]);
  const incomplete = useMemo(
    () => queueItems.filter(i => !['completed', 'cancelled'].includes(i.status)).length,
    [queueItems],
  );
  const disagreements = useMemo(() => {
    const all = qaSnap?.disagreements ?? [];
    if (!fixedProjectId) return all;
    return all.filter(d => d.projectId === fixedProjectId);
  }, [fixedProjectId, qaSnap]);

  return (
    <div className="forge-workbench qa-workbench" data-testid="qa-queue-panel">
      <div className="acp-section-heading">
        {fixedProjectId
          ? <h3>Calidad, coherencia, cola y restauración del proyecto</h3>
          : <h2>{globalMode ? 'Cola global de trabajo y verificación' : 'Calidad, coherencia, cola y restauración'}</h2>}
        <div className="acp-actions">
          <span className="acp-badge" data-testid="queue-summary-badge">
            {qaSnap && queueSnap
              ? `Planes: ${plans.length} · Cola: ${queueItems.length} · Trabajo incompleto: ${incomplete ? `Sí (${incomplete})` : 'No'}`
              : '…'}
          </span>
          {onOpenForge && (
            <button type="button" className="button" data-testid="qa-open-forge-btn" onClick={onOpenForge}>
              Ver cola global en FORJA
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="status-banner is-error" role="alert" data-testid="qa-queue-error">
          {error}
        </div>
      )}
      {notice && (
        <p className="acp-note" role="status" aria-live={announce ? 'polite' : 'off'} data-testid="qa-queue-notice">
          {notice}
        </p>
      )}

      <div className="acp-entry">
        <ProjectField
          id="qa-project"
          testId="qa-project-select"
          projects={projectChoices}
          value={effectiveProjectId}
          fixedProjectId={fixedProjectId}
          fixedProjectName={fixedProjectName}
          busy={busy}
          onChange={id => {
            coherenceRequest.current++;
            setLastCoherence(null);
            setNotice('');
            setError('');
            setProjectId(id);
            chooseResolutionEvidence('');
          }}
        />
        <QaGuide
          globalMode={globalMode}
          hasProject={!!effectiveProjectId}
          loaded={!!qaSnap && !!queueSnap}
          plans={plans.length}
          evidence={scopedQaSnap?.evidence.length ?? 0}
          files={cohRows.filter(row => row.relativePath.trim()).length}
          open={disagreements.filter(item => item.status === 'open').length}
          incomplete={incomplete}
          points={restorePoints.length}
        />
      </div>

      <QaPlanSection
        projectPrefix={projectPrefix}
        projectId={effectiveProjectId}
        busy={busy}
        agents={AGENTS}
        resolutionEvidence={resolutionEvidence}
        plans={plans}
        selectedPlan={selectedPlan}
        objective={objective}
        setObjective={setObjective}
        criterionTitle={criterionTitle}
        setCriterionTitle={setCriterionTitle}
        criterionMethod={criterionMethod}
        setCriterionMethod={setCriterionMethod}
        criterionCommand={criterionCommand}
        setCriterionCommand={setCriterionCommand}
        onCreatePlan={handleCreatePlan}
        setEvPlanId={setEvPlanId}
        evCriterionId={evCriterionId}
        setEvCriterionId={setEvCriterionId}
        evRunId={evRunId}
        setEvRunId={setEvRunId}
        evSnapshot={evSnapshot}
        setEvSnapshot={setEvSnapshot}
        evOutcome={evOutcome}
        setEvOutcome={setEvOutcome}
        evCommand={evCommand}
        setEvCommand={setEvCommand}
        evExcerpt={evExcerpt}
        setEvExcerpt={setEvExcerpt}
        evidenceReady={evidenceReady}
        onRecordEvidence={handleRecordEvidence}
        cohRows={cohRows}
        setCohRows={setCohRows}
        coherenceReports={coherenceReports}
        onCheckCoherence={handleCheckCoherence}
        disTopic={disTopic}
        setDisTopic={setDisTopic}
        disAgentA={disAgentA}
        setDisAgentA={setDisAgentA}
        disClaimA={disClaimA}
        setDisClaimA={setDisClaimA}
        disAgentB={disAgentB}
        setDisAgentB={setDisAgentB}
        disClaimB={disClaimB}
        setDisClaimB={setDisClaimB}
        disRule={disRule}
        setDisRule={setDisRule}
        onOpenDisagreement={handleOpenDisagreement}
        resolveEvidenceId={selectedEvidence?.id ?? ''}
        setResolveEvidenceId={chooseResolutionEvidence}
        resolveWinner={resolveWinner}
        setResolveWinner={setResolveWinner}
        resolveSummary={resolveSummary}
        setResolveSummary={setResolveSummary}
        disagreements={disagreements}
        onResolveDisagreement={handleResolveDisagreement}
      />

      <WorkQueueSection
        projectPrefix={projectPrefix}
        projectId={effectiveProjectId}
        busy={busy}
        agents={AGENTS}
        items={queueItems}
        queueTitle={queueTitle}
        setQueueTitle={setQueueTitle}
        queuePriority={queuePriority}
        setQueuePriority={setQueuePriority}
        queueWorktree={queueWorktree}
        setQueueWorktree={setQueueWorktree}
        queueAgent={queueAgent}
        setQueueAgent={setQueueAgent}
        queueDependsOn={queueDependsOn}
        setQueueDependsOn={setQueueDependsOn}
        claimWorktree={claimWorktree}
        setClaimWorktree={setClaimWorktree}
        claimAgent={claimAgent}
        setClaimAgent={setClaimAgent}
        lastClaim={lastClaim}
        claimEnabled={!fixedProjectId}
        onEnqueue={handleEnqueue}
        onClaimNext={handleClaimNext}
        onStatusChange={handleStatusChange}
      />

      <RestorePointsSection
        projectPrefix={projectPrefix}
        busy={busy}
        items={queueItems}
        restorePoints={restorePoints}
        rpItemId={rpItemId}
        setRpItemId={setRpItemId}
        rpPaths={rpPaths}
        setRpPaths={setRpPaths}
        rpLabel={rpLabel}
        setRpLabel={setRpLabel}
        lastRestoreResult={lastRestoreResult}
        onCreateRestorePoint={handleCreateRestorePoint}
        onRestorePoint={handleRestorePoint}
      />
      <CoordinatedReleaseSection api={window.arconte?.coordinatedRelease} active={secondaryActive} projectId={effectiveProjectId} projects={projects} />
      <QaEvaluationSection api={window.arconte?.qaEvaluation} active={secondaryActive} />
      <ArtifactRegistrySection api={window.arconte?.artifactRegistry} active={secondaryActive} projectId={effectiveProjectId} fixedProjectId={fixedProjectId} projects={projects} />
    </div>
  );
}
