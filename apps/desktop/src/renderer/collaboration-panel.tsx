import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { AcpTask } from '../../../../packages/contracts/src/acp-workspace.ts';
import type { TeamTemplatesSnapshot } from '../../../../packages/contracts/src/api-workers.ts';
import type {
  CollaborationSnapshot,
  DecisionInboxAction,
  DecisionInboxItem,
  HandoffRecord,
} from '../../../../packages/contracts/src/collaboration.ts';
import type { ArconteHubProjectInfo } from '../../../../packages/contracts/src/arconte-hub.ts';
import type { PolicyAgentId } from '../../../../packages/contracts/src/policy-broker.ts';
import {
  needsTeamReviewApproval,
  orchestratorPlanScope,
  teamPermissionScopes,
  type TeamExecutionSnapshot,
} from '../../../../packages/contracts/src/team-execution.ts';

import { errorText, usePanelFeedback } from './governance-panel.tsx';
import { DecisionsAndHandoffsSection } from './studios/collaboration/DecisionsAndHandoffsSection.tsx';
import { TeamRunsSection } from './studios/collaboration/TeamRunsSection.tsx';
import { useLiveAnnounce } from './ui/use-live-announce.ts';
import { ActionIcon } from './ui/icons.tsx';
import './studios/collaboration/coordination.css';

const PROVIDER_OPTIONS: PolicyAgentId[] = ['antigravity', 'claude-code', 'codex'];
const decisionResult: Record<DecisionInboxAction, string> = {
  approve: 'Aprobación registrada', reject: 'Rechazo registrado',
  'choose-A': 'Rama A seleccionada', 'choose-B': 'Rama B seleccionada',
};

export function CollaborationPanel({
  active,
  fixedProjectId,
  fixedProjectName,
  labSimulatorsEnabled = false,
}: {
  active: boolean;
  fixedProjectId?: string;
  fixedProjectName?: string;
  labSimulatorsEnabled?: boolean;
}) {
  const collabApi = window.arconte.collaboration;
  const teamApi = window.arconte.teamExecution;
  const announce = useLiveAnnounce();

  const [collabSnap, setCollabSnap] = useState<CollaborationSnapshot | null>(null);
  const [teamSnap, setTeamSnap] = useState<TeamExecutionSnapshot | null>(null);
  const [projects, setProjects] = useState<ArconteHubProjectInfo[]>([]);
  const { busy, error, setError, notice, setNotice, runAction } = usePanelFeedback();

  const [decisionNotes, setDecisionNotes] = useState<Record<string, string>>({});

  const [handoffProjectId, setHandoffProjectId] = useState(fixedProjectId ?? '');
  const [handoffTaskId, setHandoffTaskId] = useState('');
  const [handoffFrom, setHandoffFrom] = useState<PolicyAgentId>('antigravity');
  const [handoffTo, setHandoffTo] = useState<PolicyAgentId>('claude-code');
  const [handoffSessionId, setHandoffSessionId] = useState('');
  const [handoffObjective, setHandoffObjective] = useState('');
  const [handoffNextStep, setHandoffNextStep] = useState('');
  const [destinationSessions, setDestinationSessions] = useState<Record<string, string>>({});
  const [manualReceipts, setManualReceipts] = useState<Record<string, string>>({});
  const [handoffUncertain, setHandoffUncertain] = useState(false);
  const [reconcileNotes, setReconcileNotes] = useState<Record<string, string>>({});

  const [teamProjectId, setTeamProjectId] = useState(fixedProjectId ?? '');
  const [teamTaskId, setTeamTaskId] = useState('');
  const [projectTasks, setProjectTasks] = useState<Pick<AcpTask, 'id' | 'projectId' | 'title'>[]>([]);
  const [teamNotes, setTeamNotes] = useState<Record<string, string>>({});
  const [teamTitle, setTeamTitle] = useState('Investigación en equipo (solo lectura)');
  const [teamObjective, setTeamObjective] = useState(
    'Revisa los archivos seleccionados y señala qué funciona, qué riesgos hay y qué falta comprobar.',
  );
  const [teamCriteriaText, setTeamCriteriaText] = useState(
    'Citar rutas verificables en el proyecto\nIdentificar riesgos o huecos pendientes',
  );
  const [teamSourcesCsv, setTeamSourcesCsv] = useState('README.md');
  const [teamAgyAvailable, setTeamAgyAvailable] = useState(false);
  const [teamTemplates, setTeamTemplates] = useState<TeamTemplatesSnapshot | null>(null);
  const [teamTemplateId, setTeamTemplateId] = useState('');
  const [connectionLabels, setConnectionLabels] = useState<Record<string, string>>({});
  const [localConnectionIds, setLocalConnectionIds] = useState<string[]>([]);
  const [planningRunId, setPlanningRunId] = useState<string | null>(null);

  useEffect(() => {
    if (!fixedProjectId) return;
    setHandoffProjectId(fixedProjectId);
    setTeamProjectId(fixedProjectId);
  }, [fixedProjectId]);

  const refresh = useCallback(async () => {
    try {
      const nextTeam = await teamApi.getSnapshot();
      const [nextCollab, hubSnap, workspace] = await Promise.all([
        collabApi.getSnapshot(),
        window.arconte.arconteHub.getSnapshot(),
        window.arconte.acp.snapshot(),
      ]);
      const [templatesSnap, connectionsSnap] = await Promise.all([
        window.arconte.teamTemplates?.getSnapshot().catch(() => null) ?? null,
        window.arconte.apiConnections?.getSnapshot().catch(() => null) ?? null,
      ]);
      setTeamTemplates(templatesSnap);
      setTeamTemplateId(cur => (cur && templatesSnap?.templates.some(t => t.id === cur) ? cur : ''));
      setConnectionLabels(
        Object.fromEntries((connectionsSnap?.connections ?? []).map(c => [c.id, c.label])),
      );
      setLocalConnectionIds((connectionsSnap?.connections ?? []).filter(c => !c.dataLeavesDevice).map(c => c.id));
      setCollabSnap(nextCollab);
      setTeamSnap(nextTeam);
      setProjectTasks(workspace.tasks.map(({ id, projectId, title }) => ({ id, projectId, title })));
      setProjects(hubSnap.knownProjects);
      setHandoffProjectId(cur => {
        if (fixedProjectId) return fixedProjectId;
        return cur && hubSnap.knownProjects.some(p => p.id === cur)
          ? cur
          : (hubSnap.knownProjects[0]?.id ?? '');
      });
      setTeamProjectId(cur => {
        if (fixedProjectId) return fixedProjectId;
        return cur && hubSnap.knownProjects.some(p => p.id === cur)
          ? cur
          : (hubSnap.knownProjects[0]?.id ?? '');
      });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'No se pudo cargar colaboración y decisiones.',
      );
    }
  }, [collabApi, fixedProjectId, setError, teamApi]);

  useEffect(() => {
    if (active) void refresh();
  }, [active, refresh]);

  const hasActiveTeam = teamSnap?.runs.some(run =>
    ['running', 'verifying', 'cancelling'].includes(run.status),
  );
  useEffect(() => {
    if (!active || !hasActiveTeam) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const snapshot = await teamApi.getSnapshot();
        if (stopped) return;
        const decisions = snapshot.runs.some(run => run.status === 'awaiting-acceptance')
          ? await collabApi.getSnapshot()
          : null;
        if (stopped) return;
        if (decisions) setCollabSnap(decisions);
        setTeamSnap(snapshot);
      } catch (err) {
        if (!stopped) {
          setError(
            err instanceof Error ? err.message : 'No se pudo actualizar el estado del equipo.',
          );
        }
      }
      if (!stopped) timer = setTimeout(poll, 450);
    };
    timer = setTimeout(poll, 450);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [active, hasActiveTeam, teamApi, collabApi, setError]);

  const handleResolveDecision = (item: DecisionInboxItem, action: DecisionInboxAction) => {
    void runAction(async () => {
      await collabApi.resolveDecision({
        itemId: item.id,
        kind: item.kind,
        action,
        expectedVersionTag: item.reviewedVersionTag,
        decidedBy: 'usuario',
        ...(decisionNotes[item.id]?.trim() ? { note: decisionNotes[item.id]!.trim() } : {}),
      });
      await refresh();
    },
    item.kind === 'handoff-confirm' && action === 'approve'
      ? 'Acuse declarado, no verificado.'
      : `${decisionResult[action]} para «${item.title}».`);
  };

  const handlePrepareHandoff = (event: FormEvent) => {
    event.preventDefault();
    void runAction(async () => {
      const {snapshot} = await collabApi.prepareHandoff({
        projectId: fixedProjectId ?? handoffProjectId,
        taskId: handoffTaskId.trim(),
        fromAgentId: handoffFrom,
        toAgentId: handoffTo,
        fromSessionId: handoffSessionId.trim() || null,
        reason: 'Relevo explícito entre agentes registrado en la aplicación.',
        objective: handoffObjective.trim(),
        nextStep: handoffNextStep.trim(),
        uncertainWritePending: handoffUncertain,
      });
      // The mutation already returns the complete decision inbox and handoffs.
      setCollabSnap(snapshot);
    }, 'Borrador de relevo preparado.');
  };

  const handleReconcileHandoff = (handoff: HandoffRecord) => {
    void runAction(async () => {
      const note = reconcileNotes[handoff.id]?.trim() ?? '';
      const {snapshot} = await collabApi.reconcileHandoffWrite({
        handoffId: handoff.id,
        resolvedBy: 'usuario',
        resolutionNote: note,
      });
      setCollabSnap(snapshot);
    }, 'Escritura incierta reconciliada; relevo listo para confirmación.');
  };

  const handleConfirmHandoff = (handoff: HandoffRecord) => {
    void runAction(async () => {
      const confirmation = {
        handoffId: handoff.id,
        toSessionId: destinationSessions[handoff.id]?.trim(),
        manualReceiptPath: manualReceipts[handoff.id]?.trim(),
        confirmedBy: 'usuario',
      };
      const {snapshot} = await collabApi.confirmHandoff(confirmation);
      setCollabSnap(snapshot);
    },
    manualReceipts[handoff.id]?.trim()
      ? 'Acuse declarado, no verificado.'
      : `Relevo confirmado hacia ${handoff.toAgentId}.`);
  };

  const handleProposeTeam = (event: FormEvent) => {
    event.preventDefault();
    void runAction(async () => {
      const criteria = teamCriteriaText
        .split(/\r?\n/)
        .map(s => s.trim())
        .filter(Boolean);
      const sourceFiles = teamSourcesCsv
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
      await teamApi.proposeTeamRun({
        projectId: fixedProjectId ?? teamProjectId,
        taskId: teamTaskId.trim(),
        title: teamTitle.trim() || undefined,
        objective: teamObjective.trim(),
        acceptanceCriteria: criteria,
        sourceFiles,
        ...(labSimulatorsEnabled && teamAgyAvailable && { antigravityAvailable: true }),
        ...(teamTemplateId ? { templateId: teamTemplateId } : {}),
      });
      await refresh();
    }, 'Propuesta de ejecución en equipo generada para confirmación.');
  };

  const effectiveHandoffProjectId = fixedProjectId ?? handoffProjectId;
  const effectiveTeamProjectId = fixedProjectId ?? teamProjectId;
  const pending = collabSnap?.pendingDecisions.filter(item => !fixedProjectId || item.projectId === fixedProjectId);
  const runs = teamSnap?.runs.filter(run => !fixedProjectId || run.projectId === fixedProjectId);
  const shortcuts = [
    ['inbox', 'check', 'Revisar decisiones', pending ? (pending.length === 1 ? '1 decisión pendiente' : pending.length + ' decisiones pendientes') : 'Consultar la bandeja'],
    ['team', 'team', 'Preparar un equipo', 'Repartir una tarea y verificar informes'],
    ['handoff', 'link', 'Registrar un relevo', 'Continuar con otro agente'],
    ['runs', 'list', 'Seguir encargos', runs ? (runs.length === 1 ? '1 plan de equipo' : runs.length + ' planes de equipo') : 'Ver planes y resultados'],
  ] as const;

  return (
    <div className="forge-workbench coordination" data-testid="collaboration-panel">
      <nav className="coord-choices" aria-label="Acciones de colaboración">
        <h3 tabIndex={-1} data-coord="start">¿Qué quieres hacer{fixedProjectName ? ` en «${fixedProjectName}»` : ''}?</h3>
        {shortcuts.map(([key, icon, label, hint]) => (
          <button key={key} type="button" data-testid={`coord-go-${key}`} onClick={event => {
            const target = event.currentTarget.closest('.coordination')?.querySelector<HTMLElement>(`[data-coord="${key}"]`);
            target?.focus({ preventScroll: true });
            target?.scrollIntoView({ block: 'start' });
          }}>
            <ActionIcon name={icon} size={19} />
            <span><strong>{label}</strong><small>{hint}</small></span><span aria-hidden="true">→</span>
          </button>
        ))}
      </nav>

      {error && (
        <div className="status-banner is-error" role="alert" data-testid="collab-error">
          {error}
        </div>
      )}
      {notice && (
        <p className="acp-note" role="status" aria-live={announce ? 'polite' : 'off'} data-testid="collab-notice">
          {notice}
        </p>
      )}

      <DecisionsAndHandoffsSection
        collabSnap={collabSnap}
        projectTasks={projectTasks}
        teamSnap={teamSnap}
        projects={projects}
        providerOptions={PROVIDER_OPTIONS}
        busy={busy}
        fixedProjectId={fixedProjectId}
        fixedProjectName={fixedProjectName}
        decisionNotes={decisionNotes}
        setDecisionNotes={setDecisionNotes}
        onRefresh={() => void refresh()}
        onResolveDecision={handleResolveDecision}
        handoffProjectId={effectiveHandoffProjectId}
        setHandoffProjectId={setHandoffProjectId}
        handoffTaskId={handoffTaskId}
        setHandoffTaskId={setHandoffTaskId}
        handoffFrom={handoffFrom}
        setHandoffFrom={setHandoffFrom}
        handoffTo={handoffTo}
        setHandoffTo={setHandoffTo}
        handoffSessionId={handoffSessionId}
        setHandoffSessionId={setHandoffSessionId}
        handoffObjective={handoffObjective}
        setHandoffObjective={setHandoffObjective}
        handoffNextStep={handoffNextStep}
        setHandoffNextStep={setHandoffNextStep}
        handoffUncertain={handoffUncertain}
        setHandoffUncertain={setHandoffUncertain}
        destinationSessions={destinationSessions}
        setDestinationSessions={setDestinationSessions}
        manualReceipts={manualReceipts}
        setManualReceipts={setManualReceipts}
        reconcileNotes={reconcileNotes}
        setReconcileNotes={setReconcileNotes}
        onPrepareHandoff={handlePrepareHandoff}
        onReconcileHandoff={handleReconcileHandoff}
        onConfirmHandoff={handleConfirmHandoff}
      />

      <TeamRunsSection
        teamSnap={teamSnap}
        onRefreshAvailability={() => void refresh()}
        projects={projects}
        projectTasks={projectTasks}
        busy={busy}
        fixedProjectId={fixedProjectId}
        fixedProjectName={fixedProjectName}
        labSimulatorsEnabled={labSimulatorsEnabled}
        teamProjectId={effectiveTeamProjectId}
        setTeamProjectId={setTeamProjectId}
        teamTaskId={teamTaskId}
        setTeamTaskId={setTeamTaskId}
        teamTitle={teamTitle}
        setTeamTitle={setTeamTitle}
        teamSourcesCsv={teamSourcesCsv}
        setTeamSourcesCsv={setTeamSourcesCsv}
        teamObjective={teamObjective}
        setTeamObjective={setTeamObjective}
        teamCriteriaText={teamCriteriaText}
        setTeamCriteriaText={setTeamCriteriaText}
        teamAgyAvailable={teamAgyAvailable}
        setTeamAgyAvailable={setTeamAgyAvailable}
        teamNotes={teamNotes}
        setTeamNotes={setTeamNotes}
        onProposeTeam={handleProposeTeam}
        templates={teamTemplates?.templates ?? []}
        defaultTemplateId={teamTemplates?.defaultTemplateId}
        teamTemplateId={teamTemplateId}
        setTeamTemplateId={setTeamTemplateId}
        connectionLabels={connectionLabels}
        localConnectionIds={localConnectionIds}
        planningRunId={planningRunId}
        onPlanWithOrchestrator={run => {
          // Fuera de runAction: planificar puede tardar varias llamadas y «Cancelar equipo» debe seguir disponible.
          const scope = orchestratorPlanScope(run);
          if (planningRunId || !scope) return;
          setPlanningRunId(run.id);
          setError('');
          setNotice('');
          void teamApi
            .planWithOrchestrator({ runId: run.id, approvedPermissions: [scope] })
            .then(
              () => setNotice('El orquestador terminó. Revisa su resultado y el reparto antes de autorizar.'),
              err => setError(errorText(err)),
            )
            .finally(async () => {
              // Con o sin plan aplicado, el registro del orquestador y su sello renovado quedan guardados.
              await refresh();
              setPlanningRunId(null);
            });
        }}
        onLaunchTeam={run =>
          void runAction(async () => {
            await teamApi.confirmAndLaunchTeamRun({
              runId: run.id,
              approvedPermissions: teamPermissionScopes(run),
            });
            await refresh();
          }, 'Arranque del equipo registrado.')
        }
        onReconcileAndRetry={(run, workstreamId, attemptId, reconciliationNote) =>
          void runAction(async () => {
            await teamApi.reconcileAndRetryWorkstream({
              runId: run.id,
              workstreamId,
              previousAttemptId: attemptId,
              approvedPermissions: run.permissionBundleId ? undefined : teamPermissionScopes(run),
              reconciliationNote,
            });
            await refresh();
          }, 'Reintento registrado.')
        }
        onSetAvailability={(runId, antigravityAvailable) =>
          void runAction(async () => {
            await teamApi.setCoordinatorAvailability({
              runId,
              antigravityAvailable,
              reason: antigravityAvailable
                ? 'Retorno de Antigravity para coordinación y verificación independiente.'
                : 'Simulación de pérdida de disponibilidad de Antigravity.',
            });
            await refresh();
          },
          antigravityAvailable
            ? 'Antigravity restaurado como coordinador.'
            : 'Relevo de coordinación activado hacia Claude Code.')
        }
        onCancelTeam={(runId, reconciliationNote) =>
          void runAction(async () => {
            await teamApi.cancelTeamRun({
              runId,
              ...(reconciliationNote ? { reconciliationNote } : {}),
            });
            await refresh();
          },
          reconciliationNote
            ? 'Cancelación reconciliada.'
            : 'Solicitud de cancelación registrada.')
        }
        onRunVerification={(run, reconciliationNote) =>
          void runAction(async () => {
            await teamApi.runTeamVerification({
              runId: run.id,
              approvedPermissions: needsTeamReviewApproval(run)
                ? teamPermissionScopes(run)
                : undefined,
              reconciliationNote,
            });
            await refresh();
          }, 'Revisión independiente solicitada.')
        }
        onAcceptReport={(runId, decision) =>
          void runAction(async () => {
            await teamApi.acceptTeamReport({
              runId,
              decision,
              decidedBy: 'usuario',
            });
            await refresh();
          },
          decision === 'accepted'
            ? 'Informe de equipo aceptado.'
            : 'Informe de equipo rechazado.')
        }
      />
    </div>
  );
}
