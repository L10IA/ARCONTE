import { ModelChoice, ModelLabel, ModelPicker } from '../../ui/model-identity.tsx';
import type { FormEvent } from 'react';
import type { PolicyAgentId } from '../../../../../../packages/contracts/src/policy-broker.ts';
import {
  workQueuePriorities,
  type ClaimNextReadyResult,
  type WorkQueueItem,
  type WorkQueuePriority,
  type WorkQueueStatus,
} from '../../../../../../packages/contracts/src/work-queue.ts';

const PRIORITY_LABELS: Record<WorkQueuePriority, string> = {
  urgent: 'Urgente',
  high: 'Alta',
  normal: 'Normal',
  low: 'Baja',
};

export interface WorkQueueSectionProps {
  projectPrefix: (id: string) => string;
  projectId: string;
  busy: boolean;
  agents: readonly PolicyAgentId[];
  items: WorkQueueItem[];
  queueTitle: string;
  setQueueTitle: (value: string) => void;
  queuePriority: WorkQueuePriority;
  setQueuePriority: (value: WorkQueuePriority) => void;
  queueWorktree: string;
  setQueueWorktree: (value: string) => void;
  queueAgent: PolicyAgentId;
  setQueueAgent: (value: PolicyAgentId) => void;
  queueDependsOn: string;
  setQueueDependsOn: (value: string) => void;
  claimWorktree: string;
  setClaimWorktree: (value: string) => void;
  claimAgent: PolicyAgentId | '';
  setClaimAgent: (value: PolicyAgentId | '') => void;
  lastClaim: ClaimNextReadyResult | null;
  /** Reclamar no filtra por proyecto en el contrato: solo se ofrece en la cola global. */
  claimEnabled?: boolean;
  onEnqueue: (event: FormEvent) => void;
  onClaimNext: () => void;
  onStatusChange: (queueItemId: string, status: WorkQueueStatus, waitReason?: string) => void;
}

export function WorkQueueSection({
  projectPrefix,
  projectId,
  busy,
  agents,
  items,
  queueTitle,
  setQueueTitle,
  queuePriority,
  setQueuePriority,
  queueWorktree,
  setQueueWorktree,
  queueAgent,
  setQueueAgent,
  queueDependsOn,
  setQueueDependsOn,
  claimWorktree,
  setClaimWorktree,
  claimAgent,
  setClaimAgent,
  lastClaim,
  claimEnabled = true,
  onEnqueue,
  onClaimNext,
  onStatusChange,
}: WorkQueueSectionProps) {
  return (
    <section className="acp-entry" aria-labelledby="queue-heading">
      <h3 id="queue-heading" tabIndex={-1}>5. Cola inteligente de tareas</h3>
      <p className="acp-note qa-advice">Asigna un agente y una prioridad. Usa la misma clave de espacio de trabajo para las tareas que no puedan ejecutarse al mismo tiempo.</p>
      <form onSubmit={onEnqueue}>
      <div className="forge-form-grid" style={{ marginTop: 8 }}>
        <div className="acp-field">
          <label htmlFor="queue-title">Título de tarea en cola</label>
          <input
            id="queue-title"
            value={queueTitle}
            required
            disabled={busy}
            onChange={e => setQueueTitle(e.target.value)}
          />
        </div>
        <div className="acp-field">
          <label htmlFor="queue-priority">Prioridad</label>
          <select
            id="queue-priority"
            value={queuePriority}
            disabled={busy}
            onChange={e => setQueuePriority(e.target.value as WorkQueuePriority)}
          >
            {workQueuePriorities.map(priority => (
              <option key={priority} value={priority}>{PRIORITY_LABELS[priority]}</option>
            ))}
          </select>
        </div>
        <div className="acp-field">
          <label htmlFor="queue-worktree">Espacio de trabajo (worktree)</label>
          <input
            id="queue-worktree"
            value={queueWorktree}
            required
            disabled={busy}
            onChange={e => setQueueWorktree(e.target.value)}
          />
        </div>
        <div className="acp-field">
          <label htmlFor="queue-agent">Agente asignado</label>
          <ModelPicker
            id="queue-agent"
            value={queueAgent}
            disabled={busy}
            onChange={e => setQueueAgent(e.target.value as PolicyAgentId)}
          >
            {agents.map(a => (
              <ModelChoice key={a} value={a}>{a}</ModelChoice>
            ))}
          </ModelPicker>
        </div>
        <div className="acp-field">
          <label htmlFor="queue-depends-on">Depende de identificadores (opcional, separados por coma)</label>
          <input
            id="queue-depends-on"
            value={queueDependsOn}
            disabled={busy}
            onChange={e => setQueueDependsOn(e.target.value)}
            placeholder="wq-..."
          />
        </div>
      </div>
      <div className="acp-actions" style={{ marginTop: 8 }}>
        <button
          type="submit"
          className="button primary"
          disabled={busy || !projectId}
          data-testid="queue-enqueue-btn"
        >
          Encolar tarea
        </button>
      </div>
      </form>

      {claimEnabled && <p className="acp-note qa-advice">Al reclamar una tarea sin filtros puedes tomar trabajo de cualquier proyecto. Revisa el espacio y el agente antes de continuar.</p>}
      {claimEnabled && <div className="forge-form-grid" style={{ marginTop: 8 }} role="group" aria-label="Reclamar la siguiente tarea lista">
        <div className="acp-field">
          <label htmlFor="queue-claim-worktree">Filtro por worktree al reclamar (opcional)</label>
          <input
            id="queue-claim-worktree"
            value={claimWorktree}
            disabled={busy}
            onChange={e => setClaimWorktree(e.target.value)}
            placeholder="Cualquiera"
          />
        </div>
        <div className="acp-field">
          <label htmlFor="queue-claim-agent">Filtro por agente al reclamar (opcional)</label>
          <ModelPicker
            id="queue-claim-agent"
            value={claimAgent}
            disabled={busy}
            onChange={e => setClaimAgent(e.target.value as PolicyAgentId | '')}
          >
            <option value="">Cualquier agente</option>
            {agents.map(a => (
              <ModelChoice key={a} value={a}>{a}</ModelChoice>
            ))}
          </ModelPicker>
        </div>
        <div className="acp-actions">
          <button
            type="button"
            className="button"
            disabled={busy}
            data-testid="queue-claim-btn"
            onClick={onClaimNext}
          >
            Reclamar siguiente lista
          </button>
        </div>
      </div>}

      {claimEnabled && lastClaim && (
        <div className="acp-note" data-testid="queue-claim-result" style={{ marginTop: 8 }}>
          Reclamo: {lastClaim.claimed ? `${lastClaim.claimed.title} (${lastClaim.claimed.id})` : 'ninguna reclamada'} ·
          Bloqueado por worktree: {lastClaim.blockedByRunningWorktree ? 'Sí' : 'No'} · {lastClaim.reason}
        </div>
      )}

      <div className="forge-audit-list" data-testid="queue-items-list" style={{ marginTop: 10 }}>
        {items.map(item => (
          <div key={item.id} className="forge-audit-item">
            <div>
              <strong>{projectPrefix(item.projectId)}{item.title}</strong> ({item.id}) ·{' '}
              <span className="acp-badge">{item.status}</span> · prioridad {PRIORITY_LABELS[item.priority] ?? item.priority} · worktree{' '}
              <span className="forge-meta-mono">{item.worktreeKey}</span> · agente <ModelLabel id={item.assignedAgent}>{item.assignedAgent}</ModelLabel>
            </div>
            <div className="acp-note">
              Incompleta: {item.incompleteWork ? 'Sí' : 'No'}
              {item.dependsOn.length > 0 ? ` · Depende de: ${item.dependsOn.join(', ')}` : ''}
              {item.waitReason ? ` · Motivo: ${item.waitReason}` : ''}
              {item.resultNote ? ` · Nota: ${item.resultNote}` : ''}
            </div>
            {item.status !== 'completed' && item.status !== 'cancelled' && (
              <div className="acp-actions" style={{ marginTop: 4 }}>
                <button
                  type="button"
                  className="button primary"
                  disabled={busy}
                  data-testid={`queue-complete-${item.id}`}
                  onClick={() => onStatusChange(item.id, 'completed')}
                >
                  Completar
                </button>
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  data-testid={`queue-wait-perm-${item.id}`}
                  onClick={() => onStatusChange(item.id, 'waiting-permission', 'Esperando permiso del usuario')}
                >
                  Esperar permiso
                </button>
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  data-testid={`queue-wait-quota-${item.id}`}
                  onClick={() => onStatusChange(item.id, 'waiting-quota', 'Límite temporal de cuota')}
                >
                  Esperar cuota
                </button>
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  data-testid={`queue-cancel-${item.id}`}
                  onClick={() => onStatusChange(item.id, 'cancelled')}
                >
                  Cancelar
                </button>
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
