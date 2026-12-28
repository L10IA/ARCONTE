import { runStatuses, type RunStatus } from './task.ts';
import type { LeaseProof } from './work-queue.ts';

const RUN_EVENT_KEYS = new Set([
  'schemaVersion', 'payloadVersion', 'eventId', 'correlationId', 'taskId',
  'runId', 'expectedRevision', 'actor', 'timestamp', 'type', 'status', 'lease',
]);
// Los consumidores también pueden pasar el WorkspaceLease devuelto por la cola;
// al persistir solo se conservan los campos de LeaseProof.
const LEASE_KEYS = new Set([
  'workspaceId', 'runId', 'agentId', 'fencingToken', 'projectRoot', 'expiresAt',
  'nativeSessionId', 'heavy', 'baseSha256', 'baseVersion', 'stale',
]);

export interface AgentEvent {
  schemaVersion: 1;
  payloadVersion: 1;
  eventId: string;
  correlationId: string;
  taskId: string;
  runId: string;
  expectedRevision: number;
  actor: string;
  timestamp: string;
  type: 'run.status';
  status: RunStatus;
  lease?: LeaseProof;
}

export function validateRunEvent(event: AgentEvent): void {
  if (!event || typeof event !== 'object' || Array.isArray(event)) throw new Error('invalid run event');
  const identifiers = [event.eventId, event.correlationId, event.taskId, event.runId, event.actor];
  const lease = event.lease;
  const isIdentifier = (value: unknown) => typeof value === 'string' && value.trim().length > 0 && value.length <= 512;
  if (
    Object.keys(event).some(key => !RUN_EVENT_KEYS.has(key)) ||
    event.schemaVersion !== 1 || event.payloadVersion !== 1 || event.type !== 'run.status' ||
    !runStatuses.includes(event.status) ||
    !Number.isSafeInteger(event.expectedRevision) || event.expectedRevision < 0 ||
    !identifiers.every(isIdentifier) ||
    typeof event.timestamp !== 'string' || !Number.isFinite(Date.parse(event.timestamp)) ||
    (lease !== undefined && (!lease || typeof lease !== 'object' || Array.isArray(lease) ||
      Object.keys(lease).some(key => !LEASE_KEYS.has(key)) ||
      ![lease.workspaceId, lease.runId, lease.agentId].every(isIdentifier) ||
      !Number.isSafeInteger(lease.fencingToken) || lease.fencingToken < 1))
  ) {
    throw new Error('invalid run event');
  }
}
