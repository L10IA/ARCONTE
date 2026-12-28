import { Signal } from '../../ui/signal.tsx';
import { ModelLabel } from '../../ui/model-identity.tsx';
import { DecisionButton } from '../../ui/decision-button.tsx';
import { useLiveAnnounce } from '../../ui/use-live-announce.ts';
import './team-plan.css';
import { ProjectField } from '../shared/ProjectField.tsx';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { AcpTask } from '../../../../../../packages/contracts/src/acp-workspace.ts';
import type { ArconteHubProjectInfo } from '../../../../../../packages/contracts/src/arconte-hub.ts';
import { BASE_TEAM_TEMPLATE_ID, isApiWorkerMemberId, type TeamTemplate } from '../../../../../../packages/contracts/src/api-workers.ts';
import { workerTokensUsed } from '../../../../../../packages/core/src/team-hierarchy.ts';
import {
  needsTeamReviewApproval,
  orchestratorPlanScope,
  teamAvailabilityIssue,
  teamPermissionScopes,
  type TeamExecutionSnapshot,
  type TeamPermissionScope,
} from '../../../../../../packages/contracts/src/team-execution.ts';
import {
  ORCHESTRATOR_PLAN_STATUS_LABELS,
  REVIEW_DECISION_LABELS,
  SECOND_OPINION_STATUS_LABELS,
  describeTeamUsage,
  describeUsage,
  destinationText,
  memberLabel,
  reviewCostsMore,
  summarizeTeamUsage,
} from '../../teams/team-usage.ts';

type TeamRunRecord = TeamExecutionSnapshot['runs'][number];

function labelAgent(id: string, connections: Readonly<Record<string, string>>, model?: string | null) {
  const name = id === 'codex' ? 'Codex' : id === 'claude-code' ? 'Claude Code' : id === 'antigravity' ? 'Antigravity' : memberLabel(id, connections);
  return <ModelLabel id={model || id}>{name}</ModelLabel>;
}

function confirmedLabel(model: string, requested?: string | null) {
  return model === requested ? model : <ModelLabel id={model}>{model}</ModelLabel>;
}

function scopeModel(run: TeamRunRecord, role: string) {
  if (role === 'verifier') return run.verifierModel;
  if (role === 'orchestrator') return run.orchestratorSeat?.model;
  if (role === 'second-opinion') return run.secondOpinion?.model;
  if (role.startsWith('review:')) return run.supervisors?.find(s => s.role === role)?.model;
  return run.workstreams.find(w => w.id === role)?.model;
}

/** Nombre del destinatario de un permiso: frente, supervisión, segunda opinión, orquestador o verificador. */
export function scopeRoleLabel(run: Pick<TeamRunRecord, 'workstreams' | 'supervisors'>, role: string): string {
  if (role === 'verifier') return 'Verificador (recibe todos los informes)';
  if (role === 'second-opinion') return 'Segunda opinión (no vinculante)';
  if (role === 'orchestrator') return 'Orquestador (propone el reparto)';
  if (role.startsWith('review:')) {
    const seat = run.supervisors?.find(s => s.role === role);
    return `Supervisión${seat ? ` · ${seat.label}` : ''}`;
  }
  const ws = run.workstreams.find(w => w.id === role);
  return ws ? `Frente ${ws.slot}: ${ws.title}` : `Frente ${role}`;
}

function ScopeList({ run, scopes, connectionLabels, localConnectionIds }: {
  run: TeamRunRecord;
  scopes: TeamPermissionScope[];
  connectionLabels: Readonly<Record<string, string>>;
  localConnectionIds: readonly string[];
}) {
  return (
    <ul className="coord-scopes">
      {scopes.map(scope => (
        <li key={scope.role}>
          <strong>{scopeRoleLabel(run, scope.role)}</strong>
          <p>{labelAgent(scope.agentId, connectionLabels, scopeModel(run, scope.role))}
          {scope.destination
            ? ` · ${destinationText(isApiWorkerMemberId(scope.agentId) ? scope.agentId.slice(4) : null, scope.destination, localConnectionIds)}`
            : ''}
          </p>
          <p>Fuentes · {scope.sourceFiles.join(', ') || 'sin archivos'}</p>
          <div className="acp-note">{isApiWorkerMemberId(scope.agentId)
            ? 'La conexión recibe el texto del encargo y sus fuentes. Puede generar cargos.'
            : 'Este puesto requiere trabajar solo con el texto aprobado, sin editar el proyecto.'}</div>
        </li>
      ))}
    </ul>
  );
}

function PermissionList({ run, connectionLabels = {}, localConnectionIds = [] }: {
  run: TeamRunRecord;
  connectionLabels?: Readonly<Record<string, string>>;
  localConnectionIds?: readonly string[];
}) {
  return <ScopeList run={run} scopes={teamPermissionScopes(run)} connectionLabels={connectionLabels} localConnectionIds={localConnectionIds} />;
}

const runStatus: Record<TeamRunRecord['status'], string> = {
  'awaiting-plan-confirmation': 'Pendiente de tu aprobación', running: 'Equipo en ejecución',
  verifying: 'Verificando resultados', cancelling: 'Cancelando el trabajo', cancelled: 'Trabajo cancelado',
  'awaiting-verification': 'Pendiente de verificación', 'awaiting-acceptance': 'Informe por revisar',
  accepted: 'Informe aceptado', rejected: 'Informe rechazado', 'partial-failed': 'Trabajo incompleto',
};

const verificationStatus = {
  'not-started':'Por iniciar', running:'En curso', uncertain:'Sin confirmar', cancelled:'Cancelada',
  'pending-independent-agent':'Falta un verificador independiente', completed:'Completada', failed:'Falló',
};
const attemptStatus = {
  pending:'Pendiente', running:'En curso', completed:'Completado', failed:'Falló', blocked:'Bloqueado',
  cancelled:'Cancelado', uncertain:'Sin confirmar',
};
const verdictStatus = { verified:'Verificado', unmet:'Incumplido', pending:'Pendiente' };

function TeamProgress({ run, labels, announce }: {
  run: TeamRunRecord; labels: Readonly<Record<string, string>>; announce: boolean;
}) {
  const finished = run.workstreams.filter(ws => ws.attempts.some(attempt =>
    attempt.attemptId === ws.activeAttemptId && attempt.status === 'completed')).length;
  return <div className="coord-progress">
    <div className="coord-kicker" role="status" aria-live={announce ? 'polite' : 'off'}>
      {run.status === 'running' || run.status === 'verifying' ? <><Signal state="working" /> </>
        : ['awaiting-plan-confirmation', 'awaiting-acceptance'].includes(run.status) && <><Signal state="needs" /> </>}{runStatus[run.status]} · {finished} de {run.workstreams.length} frentes completados
    </div>
    <h4>{run.title}</h4>
    <dl className="coord-roles">
      <div><dt>Coordina</dt><dd>{labelAgent(run.coordinator, labels, run.orchestratorSeat?.agentId === run.coordinator ? run.orchestratorSeat.model : null)}</dd></div>
      <div><dt>Investigan</dt><dd>{run.workstreams.map(ws => <div key={ws.id}>{ws.slot} · {labelAgent(ws.agentId, labels, ws.model)}</div>)}</dd></div>
      <div><dt>Verifica después</dt><dd>{run.verifierAgentId ? labelAgent(run.verifierAgentId, labels, run.verifierModel) : 'Sin asignar'}</dd></div>
    </dl>
  </div>;
}

function planIssue(run: TeamRunRecord) {
  return teamAvailabilityIssue(run.availability ?? [], teamPermissionScopes(run));
}

function verificationIssue(run: TeamRunRecord) {
  return teamAvailabilityIssue(run.availability ?? [], [
    run.verifierAgentId && { role: 'verifier', agentId: run.verifierAgentId },
  ]);
}

function TeamPlan({ run, connectionLabels }: { run:TeamRunRecord; connectionLabels:Readonly<Record<string,string>> }) {
  const files = new Set(run.workstreams.flatMap(item=>item.sourceFiles));
  const issue = planIssue(run);
  const agy = run.availability?.find(agent => agent.agentId === 'antigravity');
  const baseRelay = run.templateId === BASE_TEAM_TEMPLATE_ID && run.verifierAgentId === 'claude-code'
    && run.workstreams.length === 2 && run.workstreams.every(ws => ws.agentId === 'codex');
  return <section className="team-plan" aria-label="Revisar plan de equipo" data-testid={'team-plan-review-'+run.id}>
    <h4>Revisa el plan antes de autorizar</h4>
    <p>{run.objective}</p>
    {issue ? (
      <p role="alert">{issue} Comprueba la disponibilidad o prepara otro reparto. Aún no se ha lanzado el equipo.</p>
    ) : baseRelay && (
      <p className="acp-note" data-testid="team-base-relay">
        {agy && !agy.supportsReadOnly && <>{agy.detail} </>}
        En este plan del Equipo base se abrirán dos sesiones de Codex en paralelo. Después, Claude Code verificará ambos informes. Cada sesión puede consumir cuota.
      </p>
    )}
    <p className="acp-note">{run.workstreams.length} frentes de trabajo · {files.size===1?'1 archivo de referencia':files.size+' archivos de referencia'}</p>
    <ol className="team-plan-list">
      {run.workstreams.map(item=><li key={item.id}>
        <strong>{item.title} · {labelAgent(item.agentId, connectionLabels, item.model)} · {item.model}</strong>
        <p>{item.question}</p>
        {item.expectedOutput && <p><b>Entrega esperada</b> · {item.expectedOutput}</p>}
        {item.limits && <p><b>Límites</b> · {item.limits}</p>}
        <p><b>Archivos</b> · {item.sourceFiles.join(', ') || 'Sin archivos seleccionados'}</p>
      </li>)}
    </ol>
    <h5>Cómo se evaluará el resultado</h5>
    <ul>{run.acceptanceCriteria.map((item,index)=><li key={index}>{item}</li>)}</ul>
    <p className="acp-note">Revisa los destinatarios y sus permisos. Si el reparto no te convence, cancela esta propuesta y prepara otra.</p>
  </section>;
}

function UsageLines({ runs, testId }: { runs: TeamRunRecord[]; testId: string }) {
  const totals = summarizeTeamUsage(runs);
  if (!totals.entries) return null;
  return (
    <p className="acp-note" style={{ fontVariantNumeric: 'tabular-nums' }} data-testid={testId}>
      {describeTeamUsage(totals).join(' · ')}
      {totals.estimated ? ' · parte del consumo es estimado (el proveedor no lo informó)' : ''}
      {reviewCostsMore(totals) ? ' · revisar costó más que redactar' : ''}
    </p>
  );
}

function RawResponse({ text }: { text?: string | null }) {
  return text ? (
    <details>
      <summary>Respuesta sin validar</summary>
      <pre style={{ whiteSpace: 'pre-wrap' }}>{text}</pre>
    </details>
  ) : null;
}

export interface TeamRunsSectionProps {
  teamSnap: TeamExecutionSnapshot | null;
  onRefreshAvailability?: () => void;
  projects: ArconteHubProjectInfo[];
  projectTasks: Pick<AcpTask, 'id' | 'projectId' | 'title'>[];
  busy: boolean;
  fixedProjectId?: string;
  fixedProjectName?: string;
  labSimulatorsEnabled?: boolean;
  teamProjectId: string;
  setTeamProjectId: (value: string) => void;
  teamTaskId: string;
  setTeamTaskId: (value: string) => void;
  teamTitle: string;
  setTeamTitle: (value: string) => void;
  teamSourcesCsv: string;
  setTeamSourcesCsv: (value: string) => void;
  teamObjective: string;
  setTeamObjective: (value: string) => void;
  teamCriteriaText: string;
  setTeamCriteriaText: (value: string) => void;
  teamAgyAvailable: boolean;
  setTeamAgyAvailable: (checked: boolean) => void;
  teamNotes: Record<string, string>;
  setTeamNotes: (next: Record<string, string>) => void;
  onProposeTeam: (event: FormEvent) => void;
  onLaunchTeam: (run: TeamRunRecord) => void;
  onReconcileAndRetry: (
    run: TeamRunRecord,
    workstreamId: string,
    attemptId: string,
    reconciliationNote?: string,
  ) => void;
  onSetAvailability: (runId: string, available: boolean) => void;
  onCancelTeam: (runId: string, reconciliationNote?: string) => void;
  onRunVerification: (run: TeamRunRecord, reconciliationNote?: string) => void;
  onAcceptReport: (runId: string, decision: 'accepted' | 'rejected') => void;
  /** Plantillas de equipo de Configuración → Equipo. Sin ellas se usa la predeterminada. */
  templates?: TeamTemplate[];
  defaultTemplateId?: string;
  teamTemplateId?: string;
  setTeamTemplateId?: (value: string) => void;
  /** Nombre de cada conexión por API, por su identificador. */
  connectionLabels?: Readonly<Record<string, string>>;
  /** Conexiones locales: sus datos no salen del equipo. */
  localConnectionIds?: readonly string[];
  onPlanWithOrchestrator?: (run: TeamRunRecord) => void;
  /** Ejecución cuyo orquestador está planificando. Mientras tanto se puede cancelar, pero no lanzar. */
  planningRunId?: string | null;
}

export function TeamRunsSection({
  teamSnap,
  onRefreshAvailability,
  projects,
  projectTasks,
  busy,
  fixedProjectId,
  fixedProjectName,
  labSimulatorsEnabled = false,
  teamProjectId,
  setTeamProjectId,
  teamTaskId,
  setTeamTaskId,
  teamTitle,
  setTeamTitle,
  teamSourcesCsv,
  setTeamSourcesCsv,
  teamObjective,
  setTeamObjective,
  teamCriteriaText,
  setTeamCriteriaText,
  teamAgyAvailable,
  setTeamAgyAvailable,
  teamNotes,
  setTeamNotes,
  onProposeTeam,
  onLaunchTeam,
  onReconcileAndRetry,
  onSetAvailability,
  onCancelTeam,
  onRunVerification,
  onAcceptReport,
  templates = [],
  defaultTemplateId,
  teamTemplateId = '',
  setTeamTemplateId,
  connectionLabels = {},
  localConnectionIds = [],
  onPlanWithOrchestrator,
  planningRunId = null,
}: TeamRunsSectionProps) {
  const announce = useLiveAnnounce();
  const [confirmingCancelRun, setConfirmingCancelRun] = useState<TeamRunRecord | null>(null);
  const cancelDialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialogEl = cancelDialogRef.current;
    if (!dialogEl) return;
    if (confirmingCancelRun) {
      if (!dialogEl.open) {
        if (typeof dialogEl.showModal === 'function') dialogEl.showModal();
        else dialogEl.setAttribute('open', '');
      }
    } else if (dialogEl.open) {
      dialogEl.close();
    }
  }, [confirmingCancelRun]);

  const runs = fixedProjectId
    ? (teamSnap?.runs ?? []).filter(run => run.projectId === fixedProjectId)
    : (teamSnap?.runs ?? []);
  const defaultTemplate = templates.find(t => t.id === defaultTemplateId);
  const tasks = projectTasks.filter(task => task.projectId === teamProjectId);
  const sourceCount = teamSourcesCsv.split(',').filter(path => path.trim()).length;
  const criteriaCount = teamCriteriaText.split(/\r?\n/).filter(criterion => criterion.trim()).length;
  const taskExists = tasks.some(task => task.id === teamTaskId);
  const templateName = (id?: string) => (id ? templates.find(t => t.id === id)?.name : undefined);

  return (
    <section className="acp-entry" data-testid="team-execution-section">
      <h3 tabIndex={-1} data-coord="team">Ejecución coordinada en equipo</h3>
      <p className="acp-note">El equipo investiga en paralelo. Después, un agente independiente verifica los informes y tú decides si los aceptas.</p>
      <details className="coord-help">
        <summary>Ver un ejemplo de encargo y de verificación</summary>
        <p>Para comprobar un inventario, elige su tarea y escribe <code>datos/inventario.csv</code> como fuente si existe en tu proyecto.</p>
        <p><strong>Objetivo</strong> · Contrastar el total declarado con las cantidades de cada región.</p>
        <p><strong>Criterio</strong> · Citar las filas usadas en la suma y explicar cualquier diferencia.</p>
      </details>
      <UsageLines runs={runs} testId="team-usage-totals" />
      <form onSubmit={onProposeTeam}>
      <h4>1. Elige la tarea y el equipo</h4>
      <div className="forge-form-grid" style={{ marginTop: 8 }}>
        <ProjectField
          id="team-project"
          testId="team-project-select"
          label="Proyecto"
          projects={projects}
          value={teamProjectId}
          fixedProjectId={fixedProjectId}
          fixedProjectName={fixedProjectName}
          busy={busy}
          onChange={value => {
            setTeamProjectId(value);
            setTeamTaskId('');
          }}
        />
        <div className="acp-field">
          <label htmlFor="team-task">Tarea vinculada</label>
          <select
            id="team-task"
            data-testid="team-task-input"
            value={teamTaskId}
            required
            aria-describedby="team-task-help"
            disabled={busy}
            onChange={e => setTeamTaskId(e.target.value)}
          >
            <option value="">Seleccionar tarea del proyecto</option>
            {tasks.map(t => (
                <option key={t.id} value={t.id}>
                  {t.title} ({t.id})
                </option>
              ))}
          </select>
          <small className="meta" id="team-task-help">{tasks.length
            ? 'Los informes quedarán vinculados a esta tarea.'
            : 'Crea una tarea en la conversación del proyecto y vuelve aquí para seleccionarla.'}</small>
        </div>
        {setTeamTemplateId && (
          <div className="acp-field">
            <label htmlFor="team-template">Plantilla de equipo</label>
            <select
              id="team-template"
              data-testid="team-template-select"
              value={teamTemplateId}
              disabled={busy}
              aria-describedby="team-template-hint"
              onChange={e => setTeamTemplateId(e.target.value)}
            >
              <option value="">
                {defaultTemplate ? `Predeterminada: ${defaultTemplate.name}` : 'Predeterminada'}
              </option>
              {templates
                .filter(t => t.id !== defaultTemplateId)
                .map(t => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
            </select>
            <small id="team-template-hint" className="meta">
              Las plantillas se editan en Configuración → Equipo.
            </small>
          </div>
        )}
      </div>
      <h4>2. Define qué investigar y cómo comprobarlo</h4>
      <div className="forge-form-grid">
        <div className="acp-field">
          <label htmlFor="team-title">Título del encargo en equipo</label>
          <input
            id="team-title"
            data-testid="team-title-input"
            value={teamTitle}
            disabled={busy}
            onChange={e => setTeamTitle(e.target.value)}
          />
        </div>
        <div className="acp-field">
          <label htmlFor="team-sources">Fuentes seleccionadas (rutas relativas separadas por coma)</label>
          <input
            id="team-sources"
            data-testid="team-sources-input"
            aria-describedby="team-files-help"
            aria-invalid={sourceCount > 8}
            value={teamSourcesCsv}
            disabled={busy}
            onChange={e => setTeamSourcesCsv(e.target.value)}
          />
          <small id="team-files-help" className="meta">{sourceCount > 8 ? 'Elige hasta 8 archivos.' :
            sourceCount ? `${sourceCount} de 8 archivos. Comprueba que pertenecen a este proyecto.` :
              'Sin fuentes, los criterios quedarán sin verificar.'}</small>
        </div>
      </div>
      <div className="acp-field" style={{ marginTop: 8 }}>
        <label htmlFor="team-objective">Objetivo del equipo</label>
        <input
          id="team-objective"
          data-testid="team-objective-input"
          value={teamObjective}
          required
          disabled={busy}
          onChange={e => setTeamObjective(e.target.value)}
        />
      </div>
      <div className="acp-field" style={{ marginTop: 8 }}>
        <label htmlFor="team-criteria">Criterios de verificación (uno por línea)</label>
        <textarea
          id="team-criteria"
          aria-describedby="team-criteria-help"
          aria-invalid={criteriaCount > 12}
          rows={2}
          data-testid="team-criteria-input"
          value={teamCriteriaText}
          disabled={busy}
          onChange={e => setTeamCriteriaText(e.target.value)}
        />
        <small className="meta" id="team-criteria-help">{criteriaCount > 12 ? 'Reduce la lista a 12 criterios.' : 'Hasta 12 criterios. Pide una evidencia concreta para cada uno.'}</small>
      </div>
      <p className="coord-impact">Al preparar el plan podrás revisar el reparto antes de autorizarlo. Pedir una propuesta al orquestador por API requiere una autorización aparte.</p>
      <div className="acp-actions" style={{ marginTop: 8, flexWrap: 'wrap' }}>
        {labSimulatorsEnabled && <label className="org-check">
          <input
            type="checkbox"
            data-testid="team-agy-available-toggle"
            checked={teamAgyAvailable}
            disabled={busy}
            onChange={e => setTeamAgyAvailable(e.target.checked)}
          />
          Probar Equipo base con Antigravity
        </label>}
        <button
          type="submit"
          className="button primary"
          disabled={busy || !teamProjectId || !taskExists || sourceCount > 8 || criteriaCount > 12}
          data-testid="team-propose-btn"
        >
          Preparar plan de equipo
        </button>
      </div>

      </form>
      <h3 tabIndex={-1} data-coord="runs">Planes y resultados ({teamSnap ? runs.length : '…'})</h3>
      {teamSnap && !runs.length && <p className="acp-note">Aquí podrás revisar el reparto, seguir cada frente y decidir sobre el informe.</p>}
      <ul className="org-tasks" style={{ marginTop: 10 }} data-testid="team-runs-list">
        {runs.map(run => (
          <li key={run.id} className="coord-card" data-testid={`team-run-${run.id}`}>
            <TeamProgress run={run} labels={connectionLabels} announce={announce} />
            <p className="acp-note">
              Tarea · {projectTasks.find(task => task.projectId === run.projectId && task.id === run.taskId)?.title || run.title}
              {run.cancellationState !== 'none' && (run.cancellationState === 'confirmed' ? ' · Cancelación confirmada' : ' · Cancelación solicitada')}
              {run.templateId && ` · Plantilla ${templateName(run.templateId) ?? run.templateId}`}
            </p>
            <details><summary>Versión de trabajo y agentes asignados</summary>
            <p>Identificadores · coordinador activo {memberLabel(run.coordinator,connectionLabels)} · verificador {run.verifierAgentId ?? 'pendiente'}</p>
            <span>
              Commit base {run.baseline.gitCommit ?? 'sin Git'} · Git sin cambios:{' '}
              {run.baseline.gitUnchanged === null
                ? 'sin verificar'
                : run.baseline.gitUnchanged
                  ? 'sí'
                  : 'no'}
              {run.baseline.gitUnknownReason && ` (${run.baseline.gitUnknownReason})`}
            </span></details>
            <span>
              {run.runTokenCap
                ? ` · Tope de tokens de obreros: ${workerTokensUsed(run).toLocaleString('es-MX')} de ${run.runTokenCap.toLocaleString('es-MX')} (incluye revisiones, segunda opinión y plan)`
                : ''}
            </span>
            {run.status==='awaiting-plan-confirmation' && <TeamPlan run={run} connectionLabels={connectionLabels}/>}
            {onRefreshAvailability && ['awaiting-plan-confirmation', 'cancelled', 'running', 'partial-failed', 'awaiting-verification'].includes(run.status)
              && (run.status === 'awaiting-verification' ? verificationIssue(run) : planIssue(run)) && (
              <button className="button" type="button" disabled={busy} onClick={onRefreshAvailability}>
                Volver a comprobar los agentes
              </button>
            )}
            <UsageLines runs={[run]} testId={`team-run-usage-${run.id}`} />
            {!run.baseline.sourceHashes.length && (
              <p>Sin fuentes seleccionadas ningún criterio puede quedar verificado.</p>
            )}
            {(run.status!=='awaiting-plan-confirmation' || run.workstreams.some(item=>item.attempts.length)) && <ul className="org-tasks" style={{ marginTop: 4 }}>
              {run.workstreams.map(ws => {
                const att = ws.attempts.find(a => a.attemptId === ws.activeAttemptId);
                const requested = att?.requestedModel ?? ws.model;
                const retryIssue = teamAvailabilityIssue(run.availability ?? [], [
                  { role: ws.id, agentId: ws.agentId }, ...(run.supervisors ?? []),
                  run.verifierAgentId && { role: 'verifier', agentId: run.verifierAgentId },
                ]);
                return (
                  <li key={ws.id}>
                    <strong>
                      Línea {ws.slot}: {ws.title} ({memberLabel(ws.agentId, connectionLabels)}) · solicitado{' '}
                      <ModelLabel id={requested}>{requested}</ModelLabel>
                      {att?.effectiveModel && <> · Modelo confirmado {confirmedLabel(att.effectiveModel, requested)}</>} — {att ? attemptStatus[att.status] : 'propuesta'}
                    </strong>
                    <span>
                      Sesión: {att?.sessionId ?? 'sin sesión'} · Intentos: {ws.attempts.length}
                      {att?.calls ? ` · Llamadas: ${att.calls}` : ''}
                      {att?.tokenUsage ? ` · ${describeUsage(att.tokenUsage)}` : ''}
                      {ws.worker ? ` · ${destinationText(ws.worker.connectionId, ws.worker.host, localConnectionIds)}` : ''}
                    </span>
                    {att?.reviews && att.reviews.length > 0 && (
                      <ul className="org-tasks" style={{ marginTop: 4 }} data-testid={`team-reviews-${ws.id}`}>
                        {att.reviews.map((review, idx) => (
                          <li key={`${att.attemptId}-review-${idx}`}>
                            <strong>
                              Revisión {idx + 1}: {REVIEW_DECISION_LABELS[review.decision] ?? review.decision}
                            </strong>
                            <span>
                              {review.reviewerRole === 'none'
                                ? 'Sin supervisor disponible'
                                : <>{scopeRoleLabel(run, review.reviewerRole)} · <ModelLabel id={review.reviewerModel || review.reviewerAgentId}>{memberLabel(review.reviewerAgentId, connectionLabels)}</ModelLabel> ({review.reviewerModel})</>}
                              {review.tokenUsage ? ` · ${describeUsage(review.tokenUsage)}` : ''}
                              {review.note ? ` · ${review.note}` : ''}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                    {run.planConfirmedAt &&
                      ['partial-failed', 'running', 'cancelled'].includes(run.status) &&
                      att &&
                      ['uncertain', 'blocked', 'failed', 'cancelled'].includes(att.status) && (
                        <div>
                          {retryIssue && <p role="alert">{retryIssue} Comprueba los agentes antes de reintentar.</p>}
                          {!run.permissionBundleId && (
                            <>
                              <p>
                                Autoriza de nuevo la CLI de solo lectura y el uso de red para este reparto.
                              </p>
                              <PermissionList run={run} connectionLabels={connectionLabels} localConnectionIds={localConnectionIds} />
                            </>
                          )}
                          {att.status === 'uncertain' && (
                            <label>
                              Comprobación del intento anterior
                              <input
                                value={teamNotes[att.attemptId] ?? ''}
                                onChange={e =>
                                  setTeamNotes({ ...teamNotes, [att.attemptId]: e.target.value })
                                }
                              />
                            </label>
                          )}
                          <button
                            type="button"
                            className="button"
                            disabled={
                              busy || !!retryIssue || (att.status === 'uncertain' && !teamNotes[att.attemptId]?.trim())
                            }
                            onClick={() =>
                              onReconcileAndRetry(
                                run,
                                ws.id,
                                att.attemptId,
                                teamNotes[att.attemptId],
                              )
                            }
                          >
                            {run.permissionBundleId ? 'Reintentar' : 'Autorizar reparto y reintentar'} línea{' '}
                            {ws.slot}
                          </button>
                        </div>
                      )}
                    {att?.error && <p className="acp-note">{att.error}</p>}
                    {att?.output && <pre style={{ whiteSpace: 'pre-wrap' }}>{att.output}</pre>}
                    {att?.workerOutput && (
                      <details>
                        <summary>Informe original del frente, antes de la corrección del supervisor</summary>
                        <pre style={{ whiteSpace: 'pre-wrap' }}>{att.workerOutput}</pre>
                      </details>
                    )}
                  </li>
                );
              })}
            </ul>}
            <p className="acp-note">
              Verificación · {verificationStatus[run.verification.status]} · {run.verification.summary}
              {run.verification.verifierRequestedModel && <> · Modelo solicitado <ModelLabel id={run.verification.verifierRequestedModel}>{run.verification.verifierRequestedModel}</ModelLabel></>}
              {run.verification.verifierModel && <> · Modelo confirmado {confirmedLabel(run.verification.verifierModel, run.verification.verifierRequestedModel)}</>}
              {run.verification.verifierSessionId && ' · Sesión ' + run.verification.verifierSessionId}
              {run.verification.sourceDriftDetected
                ? ` · DERIVA DETECTADA: ${run.verification.driftedFiles.join(', ')}`
                : ''}
            </p>
            <RawResponse text={run.verification.rawResponse} />
            {run.verification.secondOpinion && (
              <div className="acp-note" data-testid={`team-second-opinion-${run.id}`}>
                <strong>
                  Segunda opinión (no vinculante):{' '}
                  {SECOND_OPINION_STATUS_LABELS[run.verification.secondOpinion.status] ?? run.verification.secondOpinion.status}
                </strong>
                {' · '}
                <ModelLabel id={run.verification.secondOpinion.model}>{memberLabel(run.verification.secondOpinion.agentId, connectionLabels)}</ModelLabel> ({run.verification.secondOpinion.model})
                {run.verification.secondOpinion.tokenUsage ? ` · ${describeUsage(run.verification.secondOpinion.tokenUsage)}` : ''}
                <p>No cambia los veredictos del verificador ni el estado de la ejecución.</p>
                {run.verification.secondOpinion.error && <p>{run.verification.secondOpinion.error}</p>}
                {run.verification.secondOpinion.output && (
                  <details>
                    <summary>Ver la segunda opinión</summary>
                    <pre style={{ whiteSpace: 'pre-wrap' }}>{run.verification.secondOpinion.output}</pre>
                  </details>
                )}
              </div>
            )}
            {run.verification.criteriaVerdicts.length > 0 && (
              <ul className="org-tasks" style={{ marginTop: 4 }}>
                {run.verification.criteriaVerdicts.map((cv, idx) => (
                  <li key={`${run.id}-cv-${idx}`}>
                    <strong>
                      {verdictStatus[cv.status]} · {cv.criterion}
                    </strong>
                    <span>
                      Evidencia: {cv.evidence || 'pendiente'} · Versión:{' '}
                      {cv.versionRef ?? 'pendiente'} · {cv.note}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <div className="acp-actions" style={{ marginTop: 6, flexWrap: 'wrap' }}>
              {run.status === 'awaiting-plan-confirmation' && (
                <div>
                  <h4>Quién recibe tus datos</h4>
                  <p className="coord-impact">
                    Autorizas este reparto, sus reintentos y la revisión. ARCONTE podrá iniciar los clientes locales y enviar por red el encargo y las fuentes indicadas a cada destinatario.
                  </p>
                  <PermissionList run={run} connectionLabels={connectionLabels} localConnectionIds={localConnectionIds} />
                  {run.orchestratorSeat && orchestratorPlanScope(run) && onPlanWithOrchestrator && (
                    <div data-testid={`team-orchestrator-${run.id}`}>
                      <p>
                        El orquestador <ModelLabel id={run.orchestratorSeat.model}>{memberLabel(run.orchestratorSeat.agentId, connectionLabels)}</ModelLabel> ({run.orchestratorSeat.model}) puede
                        proponer el reparto de los frentes. Antes, autoriza que reciba el objetivo, los criterios y estas fuentes:
                      </p>
                      <ScopeList run={run} scopes={[orchestratorPlanScope(run)!]} connectionLabels={connectionLabels} localConnectionIds={localConnectionIds} />
                      {planningRunId === run.id && (
                        <p className="acp-note" role="status" data-testid={`team-orchestrator-planning-${run.id}`}>
                          El orquestador está planificando el reparto. Puedes cancelar el equipo si no quieres esperar.
                        </p>
                      )}
                      {run.orchestratorPlan && (
                        <p className="acp-note" data-testid={`team-orchestrator-result-${run.id}`}>
                          {ORCHESTRATOR_PLAN_STATUS_LABELS[run.orchestratorPlan.status] ?? run.orchestratorPlan.status}
                          {' · '}
                          {run.orchestratorPlan.note}
                          {` · Llamadas ${run.orchestratorPlan.callsUsed} de ${run.orchestratorSeat.budget.maxCalls}`}
                          {run.orchestratorPlan.tokenUsage ? ` · ${describeUsage(run.orchestratorPlan.tokenUsage)}` : ''}
                        </p>
                      )}
                      <button
                        type="button"
                        className="button"
                        disabled={
                          busy ||
                          Boolean(planIssue(run)) ||
                          Boolean(planningRunId) ||
                          (run.orchestratorPlan?.callsUsed ?? 0) >= run.orchestratorSeat.budget.maxCalls
                        }
                        data-testid={`team-orchestrator-plan-${run.id}`}
                        onClick={() => onPlanWithOrchestrator(run)}
                      >
                        Autorizar y que el orquestador proponga el reparto
                      </button>
                    </div>
                  )}
                  {!run.verifierAgentId && (
                    <p>
                      Necesitas un verificador independiente antes de lanzar el equipo. Elige a alguien que no haya escrito los informes.
                    </p>
                  )}
                  <button
                    type="button"
                    className="button primary"
                    disabled={busy || planningRunId === run.id || !run.verifierAgentId || Boolean(planIssue(run))}
                    data-testid={`team-launch-${run.id}`}
                    onClick={() => onLaunchTeam(run)}
                  >
                    Autorizar el reparto y lanzar equipo
                  </button>
                </div>
              )}
              {labSimulatorsEnabled &&
                !['verifying', 'cancelling', 'cancelled', 'awaiting-acceptance', 'accepted', 'rejected'].includes(
                  run.status,
                ) &&
                (run.antigravityAvailable ? (
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    data-testid={`team-failover-${run.id}`}
                    onClick={() => onSetAvailability(run.id, false)}
                  >
                    Simular caída de Antigravity
                  </button>
                ) : (
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    data-testid={`team-restore-coord-${run.id}`}
                    onClick={() => onSetAvailability(run.id, true)}
                  >
                    Restaurar Antigravity
                  </button>
                ))}
              {['running', 'verifying', 'awaiting-plan-confirmation', 'partial-failed', 'awaiting-verification'].includes(
                run.status,
              ) && (
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  data-testid={`team-cancel-${run.id}`}
                  onClick={() => setConfirmingCancelRun(run)}
                >
                  Cancelar equipo
                </button>
              )}
              {run.status === 'cancelling' &&
                (run.verification.status === 'uncertain' ||
                  run.workstreams.some(
                    ws =>
                      ws.attempts.find(a => a.attemptId === ws.activeAttemptId)?.status ===
                      'uncertain',
                  )) && (
                  <div>
                    <label>
                      Comprobación del trabajo interrumpido
                      <input
                        value={teamNotes[run.id] ?? ''}
                        onChange={e => setTeamNotes({ ...teamNotes, [run.id]: e.target.value })}
                      />
                    </label>
                    <button
                      type="button"
                      className="button"
                      disabled={busy || !teamNotes[run.id]?.trim()}
                      onClick={() => onCancelTeam(run.id, teamNotes[run.id])}
                    >
                      Confirmar cancelación tras reconciliar
                    </button>
                  </div>
                )}
              {run.status === 'awaiting-verification' && run.verification.status === 'uncertain' && (
                <label>
                  Comprobación del verificador interrumpido
                  <input
                    value={teamNotes[run.id] ?? ''}
                    onChange={e => setTeamNotes({ ...teamNotes, [run.id]: e.target.value })}
                  />
                </label>
              )}
              {run.planConfirmedAt && run.status === 'awaiting-verification' && (
                <div>
                  {verificationIssue(run) && <p role="alert">{verificationIssue(run)} Conservamos los informes para que puedas verificarlos después.</p>}
                  {run.verifierAgentId && needsTeamReviewApproval(run) && (
                    <>
                      <p>
                        Al autorizar, <ModelLabel id={run.verifierModel || run.verifierAgentId}>{memberLabel(run.verifierAgentId, connectionLabels)}</ModelLabel> recibirá los informes de los frentes y las fuentes indicadas por red. Ejecutará la revisión con {run.verifierModel ?? 'el modelo asignado'} en modo de solo lectura.
                      </p>
                      <PermissionList run={run} connectionLabels={connectionLabels} localConnectionIds={localConnectionIds} />
                    </>
                  )}
                  <button
                    type="button"
                    className="button"
                    disabled={busy || !run.verifierAgentId || !!verificationIssue(run)}
                    data-testid={`team-verify-${run.id}`}
                    onClick={() => onRunVerification(run, teamNotes[run.id])}
                  >
                    {needsTeamReviewApproval(run) && run.verifierAgentId
                      ? 'Autorizar reparto y verificar informe'
                      : 'Verificar informe independiente'}
                  </button>
                </div>
              )}
              {run.status === 'awaiting-acceptance' && (
                <>
                  <DecisionButton
                    type="button"
                    decision="allow"
                    disabled={busy}
                    data-testid={`team-accept-${run.id}`}
                    onClick={() => onAcceptReport(run.id, 'accepted')}
                  >
                    Aceptar informe
                  </DecisionButton>
                  <DecisionButton
                    type="button"
                    decision="deny"
                    disabled={busy}
                    data-testid={`team-reject-${run.id}`}
                    onClick={() => onAcceptReport(run.id, 'rejected')}
                  >
                    Rechazar informe
                  </DecisionButton>
                </>
              )}
            </div>
          </li>
        ))}
      </ul>

      <dialog
        ref={cancelDialogRef}
        data-testid="team-cancel-confirm-dialog"
        aria-labelledby="team-cancel-confirm-title"
        onCancel={event => {
          event.preventDefault();
          setConfirmingCancelRun(null);
        }}
      >
        {confirmingCancelRun && (
          <div className="acp-entry">
            <h3 id="team-cancel-confirm-title">Confirmar cancelación del equipo</h3>
            <p className="acp-note">
              Se detendrá la ejecución en equipo <strong>{confirmingCancelRun.title}</strong>
              {confirmingCancelRun.status === 'awaiting-plan-confirmation'
                ? ' antes de lanzar ningún frente.'
                : ' y los frentes en curso quedarán marcados como cancelados.'}
            </p>
            <div className="acp-actions">
              <button type="button" className="button" onClick={() => setConfirmingCancelRun(null)}>
                Mantener en curso
              </button>
                <DecisionButton
                type="button"
                  decision="deny"
                data-testid="team-cancel-confirm-submit"
                disabled={busy}
                onClick={() => {
                  const targetRunId = confirmingCancelRun.id;
                  setConfirmingCancelRun(null);
                  onCancelTeam(targetRunId);
                }}
              >
                Confirmar cancelación
                </DecisionButton>
            </div>
          </div>
        )}
      </dialog>
    </section>
  );
}
