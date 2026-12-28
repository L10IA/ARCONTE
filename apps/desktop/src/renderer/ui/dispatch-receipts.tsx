import type { CodexProjectSnapshot } from '../../../../../packages/contracts/src/codex-project.ts';
import type { RunStatus } from '../../../../../packages/contracts/src/task.ts';

const labels: Record<RunStatus, string> = {
  queued: 'En espera', running: 'En curso', 'waiting-input': 'Esperando respuesta',
  'waiting-approval': 'Pendiente de aprobación', 'waiting-quota': 'Esperando cuota',
  verifying: 'Verificando', succeeded: 'Completada', failed: 'Fallida', interrupted: 'Interrumpida', cancelled: 'Cancelada',
};

type DispatchSnapshot = Pick<CodexProjectSnapshot, 'dispatches'> & { runs: { harnessRunId?: string }[] };
const terminal = new Set<RunStatus>(['succeeded', 'failed', 'interrupted', 'cancelled']);

export function waitingForDispatch(snapshot: DispatchSnapshot) {
  return snapshot.dispatches?.some(({ status }) => !terminal.has(status)) ?? false;
}

export function DispatchReceipts({ snapshot }: { snapshot: DispatchSnapshot | null }) {
  const receipts = snapshot?.dispatches?.filter(item => item.unconfirmed ||
    (!terminal.has(item.status) && !snapshot.runs.some(run => run.harnessRunId === item.runId)));
  if (!receipts?.length) return null;
  return <details className="acp-entry" open>
    <summary>Envíos pendientes de confirmación del proveedor</summary>
    <ul className="org-tasks">{receipts.map(item => <li key={item.runId}>
      <strong>{labels[item.status]} · {new Date(item.createdAt).toLocaleString('es-MX')}</strong>
      <span>{item.unconfirmed ? 'El resultado sigue sin confirmar. Comprueba el historial del cliente antes de repetir el envío.'
        : 'El registro local está disponible. Aún falta el historial del cliente.'}</span>
      <span>Referencia {item.runId}</span>
    </li>)}</ul>
  </details>;
}
