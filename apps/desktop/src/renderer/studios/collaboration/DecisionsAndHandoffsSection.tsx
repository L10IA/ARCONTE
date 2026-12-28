import { ModelChoice, ModelLabel, ModelPicker } from '../../ui/model-identity.tsx';
import { DecisionButton } from '../../ui/decision-button.tsx';
import type { AcpTask } from '../../../../../../packages/contracts/src/acp-workspace.ts';
import { ProjectField } from '../shared/ProjectField.tsx';
import { useEffect, useState, type FormEvent } from 'react';
import type {
  CollaborationSnapshot,
  DecisionEvidenceRef,
  DecisionInboxAction,
  DecisionInboxItem,
  HandoffRecord,
} from '../../../../../../packages/contracts/src/collaboration.ts';
import type { ArconteHubProjectInfo } from '../../../../../../packages/contracts/src/arconte-hub.ts';
import type { PolicyAgentId } from '../../../../../../packages/contracts/src/policy-broker.ts';
import type { TeamExecutionSnapshot } from '../../../../../../packages/contracts/src/team-execution.ts';
import type { ConfirmedHandoff } from '../../../../../../packages/core/src/collaboration-service.ts';

type EvidencePreview = DecisionEvidenceRef & { versionId?: string; deliverableId?: string | null };

const decisionGuide: Record<DecisionInboxItem['kind'], [string, string]> = {
  'team-report': ['Informe de equipo', 'Aceptar o rechazar registra tu decisión sobre el informe. Los criterios pendientes seguirán pendientes.'],
  'workflow-gate': ['Paso de un flujo', 'Aprobar desbloquea el paso. Si prefieres esperar, deja la decisión pendiente.'],
  'egm-approval': ['Revisión de propuesta', 'Aprobar deja la propuesta lista para una implementación posterior. Rechazar cierra esta revisión.'],
  'parallel-comparison': ['Comparación de propuestas', 'Elige la rama que quieres conservar como referencia después de revisar las dos respuestas.'],
  'handoff-confirm': ['Relevo entre agentes', 'El acuse JSON registra una declaración de entrega sin verificarla. Rechazar cancela el relevo.'],
};
const agentName = (id: string) => ({ codex: 'Codex', 'claude-code': 'Claude Code', antigravity: 'Antigravity' } as Record<string, string>)[id] ?? id;
const handoffState: Record<HandoffRecord['status'], string> = {
  draft: 'Borrador', 'blocked-uncertain-write': 'Revisa la escritura pendiente', dispatched: 'Sesión vinculada', cancelled: 'Cancelado',
};

function RawResponse({ text }: { text?: string | null }) {
  return text ? (
    <details>
      <summary>Respuesta sin validar</summary>
      <pre style={{ whiteSpace: 'pre-wrap' }}>{text}</pre>
    </details>
  ) : null;
}

function ManualReceipt({ handoff }: { handoff: ConfirmedHandoff }) {
  const receipt =
    handoff.deliveryReceipt?.kind === 'manual' ? handoff.deliveryReceipt : handoff.priorDeclaration;
  if (handoff.deliveryPendingReason) return <span role="status">{handoff.deliveryPendingReason}</span>;
  if (receipt?.kind !== 'manual') return null;
  return (
    <span>
      Acuse declarado, no verificado · {receipt.receivedBy} · {receipt.reference} · huella{' '}
      {receipt.sha256}
    </span>
  );
}

function EvidenceView({ evidence }: { evidence: EvidencePreview }) {
  const [expanded, setExpanded] = useState(false);
  const [content, setContent] = useState<string | null>(null);
  const [error, setError] = useState('');
  const id = evidence.versionId ?? evidence.deliverableId;
  useEffect(() => {
    setContent(null);
    setError('');
    if (!expanded || !id) return;
    let active = true;
    void window.arconte.deliverables
      .getVersionContent(id, 1)
      .then(result => {
        if (!active) return;
        if (result.version.contentSha256 !== evidence.sha256) {
          throw new Error('La versión archivada difiere del sello.');
        }
        setContent(result.content);
        if ('unavailable' in result && typeof result.unavailable === 'string') {
          setError(result.unavailable);
        }
      })
      .catch(err => {
        if (active) {
          setError(err instanceof Error ? err.message : 'No se pudo cargar la evidencia.');
        }
      });
    return () => {
      active = false;
    };
  }, [expanded, id, evidence.sha256]);
  return (
    <details onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>
        {evidence.label}
        {evidence.sha256 && ' · Ver huella'}
      </summary>
      {evidence.sha256 && <p className="acp-note">SHA-256 · {evidence.sha256}</p>}
      {expanded && id && content === null && !error && <span>Cargando evidencia…</span>}
      {error && <p className="status-banner is-error" role="alert">{error}</p>}
      {content !== null && (
        <pre style={{ whiteSpace: 'pre-wrap', maxHeight: 360, overflow: 'auto' }}>{content}</pre>
      )}
      {!id && <span>{evidence.path} · {evidence.sha256 ? 'Contenido sin vista previa' : 'Referencia sin sello'}</span>}
    </details>
  );
}

export interface DecisionsAndHandoffsSectionProps {
  projectTasks?: Pick<AcpTask, 'id' | 'title' | 'projectId'>[];
  collabSnap: CollaborationSnapshot | null;
  teamSnap: TeamExecutionSnapshot | null;
  projects: ArconteHubProjectInfo[];
  providerOptions: readonly PolicyAgentId[];
  busy: boolean;
  fixedProjectId?: string;
  fixedProjectName?: string;
  decisionNotes: Record<string, string>;
  setDecisionNotes: (
    updater: (prev: Record<string, string>) => Record<string, string>,
  ) => void;
  onRefresh: () => void;
  onResolveDecision: (item: DecisionInboxItem, action: DecisionInboxAction) => void;
  handoffProjectId: string;
  setHandoffProjectId: (value: string) => void;
  handoffTaskId: string;
  setHandoffTaskId: (value: string) => void;
  handoffFrom: PolicyAgentId;
  setHandoffFrom: (agent: PolicyAgentId) => void;
  handoffTo: PolicyAgentId;
  setHandoffTo: (agent: PolicyAgentId) => void;
  handoffSessionId: string;
  setHandoffSessionId: (value: string) => void;
  handoffObjective: string;
  setHandoffObjective: (value: string) => void;
  handoffNextStep: string;
  setHandoffNextStep: (value: string) => void;
  handoffUncertain: boolean;
  setHandoffUncertain: (checked: boolean) => void;
  destinationSessions: Record<string, string>;
  setDestinationSessions: (next: Record<string, string>) => void;
  manualReceipts: Record<string, string>;
  setManualReceipts: (next: Record<string, string>) => void;
  reconcileNotes: Record<string, string>;
  setReconcileNotes: (
    updater: (prev: Record<string, string>) => Record<string, string>,
  ) => void;
  onPrepareHandoff: (event: FormEvent) => void;
  onReconcileHandoff: (handoff: HandoffRecord) => void;
  onConfirmHandoff: (handoff: HandoffRecord) => void;
}

export function DecisionsAndHandoffsSection({
  projectTasks = [],
  collabSnap,
  teamSnap,
  projects,
  providerOptions,
  busy,
  fixedProjectId,
  fixedProjectName,
  decisionNotes,
  setDecisionNotes,
  onRefresh,
  onResolveDecision,
  handoffProjectId,
  setHandoffProjectId,
  handoffTaskId,
  setHandoffTaskId,
  handoffFrom,
  setHandoffFrom,
  handoffTo,
  setHandoffTo,
  handoffSessionId,
  setHandoffSessionId,
  handoffObjective,
  setHandoffObjective,
  handoffNextStep,
  setHandoffNextStep,
  handoffUncertain,
  setHandoffUncertain,
  destinationSessions,
  setDestinationSessions,
  manualReceipts,
  setManualReceipts,
  reconcileNotes,
  setReconcileNotes,
  onPrepareHandoff,
  onReconcileHandoff,
  onConfirmHandoff,
}: DecisionsAndHandoffsSectionProps) {
  const pendingDecisions = fixedProjectId
    ? (collabSnap?.pendingDecisions ?? []).filter(
        d => d.projectId === fixedProjectId,
      )
    : (collabSnap?.pendingDecisions ?? []);

  const handoffs = fixedProjectId
    ? (collabSnap?.handoffs ?? []).filter(h => h.projectId === fixedProjectId)
    : (collabSnap?.handoffs ?? []);
  const linkedTasks = projectTasks.filter(task => task.projectId === handoffProjectId);

  const decisionHistory = fixedProjectId
    ? (collabSnap?.decisionHistory ?? []).filter(r => r.projectId === fixedProjectId)
    : (collabSnap?.decisionHistory ?? []);

  const actionButtonLabel = (action: DecisionInboxAction): string => {
    if (action === 'approve') return 'Aprobar';
    if (action === 'reject') return 'Rechazar';
    if (action === 'choose-A') return 'Elegir rama A';
    return 'Elegir rama B';
  };

  const actionButtonTestId = (itemId: string, action: DecisionInboxAction): string => {
    if (action === 'choose-A') return `decision-choose-a-${itemId}`;
    if (action === 'choose-B') return `decision-choose-b-${itemId}`;
    return `decision-${action}-${itemId}`;
  };

  return (
    <>
      <section className="acp-entry" data-testid="decisions-inbox-section">
        <div className="acp-section-heading">
          <h3 tabIndex={-1} data-coord="inbox">Bandeja de decisiones pendientes ({collabSnap ? pendingDecisions.length : '…'})</h3>
          <button
            type="button"
            className="button"
            disabled={busy}
            data-testid="decisions-refresh-btn"
            onClick={onRefresh}
          >
            Actualizar bandeja
          </button>
        </div>

        <ul className="org-tasks" style={{ marginTop: 8 }} data-testid="decisions-pending-list">
          {!collabSnap ? <li>Sin datos de la bandeja. Usa «Actualizar bandeja» para consultar las decisiones.</li> : pendingDecisions.length === 0 ? (
            <li>{fixedProjectId ? 'No hay decisiones pendientes en este proyecto.' : 'No hay decisiones pendientes en los proyectos actuales.'}</li>
          ) : (
            pendingDecisions.map(item => {
              const report = item.kind === 'team-report' ? teamSnap?.runs.find(run =>
                run.id === item.id && run.projectId === item.projectId && run.verification.checkedAt === item.reviewedVersionTag) : undefined;
              const [label, impact] = decisionGuide[item.kind];
              return (
              <li className="coord-card" key={`${item.kind}-${item.id}-${item.reviewedVersionTag}`} data-testid={`decision-item-${item.kind}-${item.id}`}>
                <p className="coord-kicker">{label} · {item.projectName}</p>
                <h4>{item.title}</h4>
                {report?.verification.verifierAgentId && <p>Verificó <ModelLabel id={report.verification.verifierModel || report.verification.verifierAgentId}>{agentName(report.verification.verifierAgentId)}</ModelLabel>{report.verification.verifierModel && ' · ' + report.verification.verifierModel}</p>}
                <p>{item.summary}</p>
                <p className="coord-impact" id={`coord-impact-${item.kind}-${item.id}`}>{impact}</p>
                {item.dependentSteps.length > 0 && <p className="acp-note">Pasos vinculados · {item.dependentSteps.join(', ')}</p>}
                <RawResponse text={report?.verification.rawResponse} />
                {item.evidenceRefs.length > 0 && (
                  <div className="coord-evidence">
                    <strong>Referencias ({item.evidenceRefs.length})</strong>
                    {item.evidenceRefs.map((ev, i) => (
                      <EvidenceView
                        key={[item.reviewedVersionTag, ev.path, ev.sha256, i].join('/')}
                        evidence={ev}
                      />
                    ))}
                  </div>
                )}
                <details><summary>Identificación de la versión</summary>
                  <p className="acp-note">[{item.kind}] {item.id} · {item.reviewedVersionTag}</p>
                </details>
                <label className="acp-field">
                  {item.kind === 'handoff-confirm' ? 'Ruta del acuse JSON para registrar la entrega' : 'Nota de revisión (opcional)'}
                  <input
                    aria-label={`Nota para decisión ${item.id}`}
                    data-testid={`decision-note-${item.id}`}
                    value={decisionNotes[item.id] ?? ''}
                    disabled={busy}
                    placeholder={
                      item.kind === 'handoff-confirm'
                        ? 'Para aprobar, ruta relativa del acuse JSON'
                        : 'Nota opcional del revisor'
                    }
                    onChange={e =>
                      setDecisionNotes(prev => ({ ...prev, [item.id]: e.target.value }))
                    }
                  />
                </label>
                <div className="acp-actions" style={{ flexWrap: 'wrap' }}>
                  {item.allowedActions.map(action => (
                    <DecisionButton
                      key={action}
                      type="button"
                      decision={action === 'approve' ? 'allow' : action === 'reject' ? 'deny' : 'neutral'}
                      disabled={
                        busy ||
                        (item.kind === 'handoff-confirm' &&
                          action === 'approve' &&
                          !decisionNotes[item.id]?.trim())
                      }
                      data-testid={actionButtonTestId(item.id, action)}
                      aria-describedby={`coord-impact-${item.kind}-${item.id}`}
                      onClick={() => onResolveDecision(item, action)}
                    >
                      {item.kind === 'handoff-confirm' && action === 'approve'
                        ? 'Registrar acuse declarado'
                        : actionButtonLabel(action)}
                    </DecisionButton>
                  ))}
                </div>
              </li>
            ); })
          )}
        </ul>

        {decisionHistory.length > 0 && (
          <div style={{ marginTop: 8 }}>
            <h3>Historial de decisiones registradas ({decisionHistory.length})</h3>
            <ul className="org-tasks" style={{ marginTop: 4 }} data-testid="decisions-history-list">
              {decisionHistory.slice(0, 8).map(rcpt => (
                <li key={rcpt.id}>
                  <strong>
                    {decisionGuide[rcpt.kind][0]} · {actionButtonLabel(rcpt.action)} · {rcpt.decidedBy}
                  </strong>
                  {rcpt.note && <span>{rcpt.note}</span>}
                  <details><summary>Ver registro</summary>
                    <span>[{rcpt.kind}] {rcpt.action} · {rcpt.itemId} · {rcpt.reviewedVersionTag} · {rcpt.decidedAt}</span>
                  </details>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <form onSubmit={onPrepareHandoff} className="acp-entry" data-testid="handoff-section">
        <h3 tabIndex={-1} data-coord="handoff">Registro manual de relevo entre agentes</h3>
        <p className="acp-note">Prepara un borrador con lo que queda por hacer. Para confirmar el relevo vincula una sesión posterior del agente de destino o registra un acuse declarado.</p>
        {linkedTasks.length > 0 && <div className="acp-field">
          <label htmlFor="hoff-linked">Usar una tarea del proyecto</label>
          <select id="hoff-linked" disabled={busy} value={linkedTasks.some(t => t.id === handoffTaskId) ? handoffTaskId : ''}
            onChange={event => { setHandoffTaskId(event.target.value); setHandoffSessionId(''); }}>
            <option value="">Elige una tarea o escribe su identificador</option>
            {linkedTasks.map(t => <option key={t.id} value={t.id}>{t.title} · {t.id}</option>)}
          </select>
        </div>}
        <div className="forge-form-grid" style={{ marginTop: 8 }}>
          <ProjectField
            id="hoff-project"
            testId="handoff-project-select"
            label="Proyecto"
            projects={projects}
            value={handoffProjectId}
            fixedProjectId={fixedProjectId}
            fixedProjectName={fixedProjectName}
            busy={busy}
            onChange={value => {
              setHandoffProjectId(value);
              setHandoffTaskId('');
              setHandoffSessionId('');
            }}
          />
          <div className="acp-field">
            <label htmlFor="hoff-task">Identificador de tarea</label>
            <input
              id="hoff-task"
              data-testid="handoff-task-input"
              value={handoffTaskId}
              required
              disabled={busy}
              onChange={e => setHandoffTaskId(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="hoff-from">Agente de origen</label>
            <ModelPicker
              id="hoff-from"
              data-testid="handoff-from-select"
              value={handoffFrom}
              disabled={busy}
              onChange={e => setHandoffFrom(e.target.value as PolicyAgentId)}
            >
              {providerOptions.map(a => (
                <ModelChoice key={a} value={a}>{agentName(a)}</ModelChoice>
              ))}
            </ModelPicker>
          </div>
          <div className="acp-field">
            <label htmlFor="hoff-to">Continuar con otro agente</label>
            <ModelPicker
              id="hoff-to"
              data-testid="handoff-to-select"
              value={handoffTo}
              disabled={busy}
              onChange={e => setHandoffTo(e.target.value as PolicyAgentId)}
            >
              {providerOptions.map(a => (
                <ModelChoice key={a} value={a}>{agentName(a)}</ModelChoice>
              ))}
            </ModelPicker>
          </div>
          <div className="acp-field">
            <label htmlFor="hoff-session">Sesión de origen</label>
            <input
              id="hoff-session"
              data-testid="handoff-session-input"
              value={handoffSessionId}
              disabled={busy}
              onChange={e => setHandoffSessionId(e.target.value)}
            />
          </div>
        </div>
        <div className="acp-field" style={{ marginTop: 8 }}>
          <label htmlFor="hoff-objective">Objetivo transferido</label>
          <input
            id="hoff-objective"
            placeholder="Ej. Revisar los puntos pendientes del informe"
            data-testid="handoff-objective-input"
            value={handoffObjective}
            required
            disabled={busy}
            onChange={e => setHandoffObjective(e.target.value)}
          />
        </div>
        <div className="acp-field" style={{ marginTop: 8 }}>
          <label htmlFor="hoff-next">Siguiente paso concreto</label>
          <input
            id="hoff-next"
            placeholder="Ej. Contrastar los totales con el inventario"
            data-testid="handoff-nextstep-input"
            value={handoffNextStep}
            required
            disabled={busy}
            onChange={e => setHandoffNextStep(e.target.value)}
          />
        </div>
        {handoffFrom === handoffTo && <p className="acp-note">Elige un agente de destino distinto del de origen.</p>}
        <div className="acp-actions" style={{ marginTop: 8, flexWrap: 'wrap' }}>
          <label className="org-check">
            <input
              type="checkbox"
              data-testid="handoff-uncertain-toggle"
              checked={handoffUncertain}
              disabled={busy}
              onChange={e => setHandoffUncertain(e.target.checked)}
            />
            Marcar escritura previa en estado incierto
          </label>
          <button
            type="submit"
            className="button primary"
            disabled={busy || !handoffProjectId || handoffFrom === handoffTo}
            data-testid="handoff-prepare-btn"
          >
            Continuar con otro agente (preparar paquete)
          </button>
        </div>

        <ul className="org-tasks" style={{ marginTop: 10 }} data-testid="handoff-list">
          {handoffs.map(h => (
            <li key={h.id} data-testid={`handoff-item-${h.id}`}>
              <strong><ModelLabel id={h.fromAgentId}>{agentName(h.fromAgentId)}</ModelLabel> → <ModelLabel id={h.toAgentId}>{agentName(h.toAgentId)}</ModelLabel> · {handoffState[h.status]}</strong>
              <p>{h.objective}</p>
              <p className="acp-note">Siguiente paso · {h.nextStep}</p>
              <details><summary>Ver tarea, sesiones y versión</summary>
                <p>Tarea {h.taskId} · estado {h.status} · Git {h.gitCommit ?? 'sin commit registrado'}</p>
                <p>{h.linkedSessions.map(s => `${s.role}:${s.agentId}:${s.sessionId}`).join(' | ')}</p>
              </details>
              <ManualReceipt handoff={h} />
              {h.status === 'blocked-uncertain-write' && (
                <div className="acp-actions" style={{ marginTop: 6, flexWrap: 'wrap' }}>
                  <span className="acp-note">{h.uncertainWriteDetail}</span>
                  <input
                    aria-label="Nota de reconciliación"
                    data-testid={`handoff-note-reconcile-${h.id}`}
                    value={reconcileNotes[h.id] ?? ''}
                    disabled={busy}
                    placeholder="Confirmar estado de escritura en disco"
                    onChange={e =>
                      setReconcileNotes(prev => ({ ...prev, [h.id]: e.target.value }))
                    }
                  />
                  <button
                    type="button"
                    className="button"
                    disabled={busy || !reconcileNotes[h.id]?.trim()}
                    data-testid={`handoff-reconcile-${h.id}`}
                    onClick={() => onReconcileHandoff(h)}
                  >
                    Reconciliar escritura
                  </button>
                </div>
              )}
              {h.status === 'draft' && (
                <div className="acp-actions" style={{ marginTop: 6 }}>
                  <label>
                    Sesión de destino de la tarea
                    <input
                      value={destinationSessions[h.id] ?? ''}
                      disabled={busy}
                      onChange={e =>
                        setDestinationSessions({ ...destinationSessions, [h.id]: e.target.value })
                      }
                    />
                  </label>
                  <label>
                    O ruta relativa del acuse JSON recibido
                    <input
                      value={manualReceipts[h.id] ?? ''}
                      disabled={busy}
                      onChange={e =>
                        setManualReceipts({ ...manualReceipts, [h.id]: e.target.value })
                      }
                    />
                  </label>
                  <details>
                    <summary>Datos que debe incluir el acuse</summary>
                    <p>
                      El campo receivedBy identifica al receptor declarado. Cualquier persona con escritura en el proyecto puede generar este acuse.
                    </p>
                    <pre>
                      {JSON.stringify(
                        {
                          handoffId: h.id,
                          projectId: h.projectId,
                          taskId: h.taskId,
                          toAgentId: h.toAgentId,
                          receivedBy: '',
                        },
                        null,
                        2,
                      )}
                    </pre>
                  </details>
                  <button
                    type="button"
                    className="button primary"
                    disabled={
                      busy ||
                      Boolean(destinationSessions[h.id]?.trim()) ===
                        Boolean(manualReceipts[h.id]?.trim())
                    }
                    data-testid={`handoff-confirm-${h.id}`}
                    onClick={() => onConfirmHandoff(h)}
                  >
                    {manualReceipts[h.id]?.trim()
                      ? 'Registrar acuse declarado'
                      : 'Confirmar envío de relevo'}
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      </form>
    </>
  );
}
