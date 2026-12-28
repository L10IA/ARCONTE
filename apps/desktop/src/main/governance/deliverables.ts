import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import { ipcMain } from 'electron';
import { AGENT_IDS } from '../../../../../packages/contracts/src/agent.ts';
import type {
  CheckDeliverableSourcesInput,
  CreateDeliverableInput,
  DeliverableProvenance,
  DeliverableProvenanceKind,
  LinkDeliverableSourceInput,
  RecordDeliverableOutcomeInput,
  RestoreDeliverableVersionInput,
  SaveDeliverableEditInput,
} from '../../../../../packages/contracts/src/deliverables.ts';
import type { PolicyAgentId } from '../../../../../packages/contracts/src/policy-broker.ts';
import type { CollaborationService } from '../../../../../packages/core/src/collaboration-service.ts';
import type { DeliverablesService } from '../../../../../packages/core/src/deliverables-service.ts';
import { desktopChannels } from '../../desktop-api.ts';
import {
  type AssertSender,
  asRecord,
  maskIpcPath,
  optionalProjectId,
  rejectIpcProjectRoot,
  rejectUnsafeIpcInput,
  sanitizeIpcError,
} from './ipc-input.ts';

const DELIVERABLES_METHODS = new Set([
  'getSnapshot',
  'listProjectSummaries',
  'createDeliverable',
  'readDeliverableContent',
  'saveBoundedEdit',
  'getVersionContent',
  'compareVersions',
  'restoreVersion',
  'linkWatchedSource',
  'checkWatchedSources',
  'recordOutcome',
]);

const VALID_POLICY_AGENTS = new Set<PolicyAgentId>(AGENT_IDS);

const VALID_LOCAL_PROVENANCE_KINDS = new Set<DeliverableProvenanceKind>([
  'user-authored',
  'agent-generated',
  'hybrid-edited',
]);

function sealIpcDeliverableProvenance(raw: unknown): DeliverableProvenance {
  const prov = asRecord(raw);
  if (prov.authority === 'imported-untrusted' || prov.kind === 'imported-untrusted') {
    throw new Error(
      '[deliverables:untrusted-rejected] El origen imported-untrusted no puede crear ni editar entregables por IPC.',
    );
  }
  if (prov.authority !== undefined && prov.authority !== 'local-authored') {
    throw new Error(`[deliverables:untrusted-rejected] Autoridad de procedencia inválida: ${String(prov.authority)}.`);
  }
  if (typeof prov.kind !== 'string' || !VALID_LOCAL_PROVENANCE_KINDS.has(prov.kind as DeliverableProvenanceKind)) {
    throw new Error(`[deliverables:invalid-provenance] Tipo de procedencia inválido: ${String(prov.kind)}.`);
  }
  const kind = prov.kind as Exclude<DeliverableProvenanceKind, 'imported-untrusted'>;

  let agentId: PolicyAgentId | null = null;
  if (prov.agentId !== null && prov.agentId !== undefined) {
    if (typeof prov.agentId !== 'string' || !VALID_POLICY_AGENTS.has(prov.agentId as PolicyAgentId)) {
      throw new Error(`[deliverables:invalid-provenance] Identificador de agente inválido: ${String(prov.agentId)}.`);
    }
    agentId = prov.agentId as PolicyAgentId;
  }

  if (kind === 'user-authored' && agentId !== null) {
    throw new Error('[deliverables:invalid-provenance] Una edición user-authored no puede declarar agentId.');
  }
  if (kind !== 'user-authored' && agentId === null) {
    throw new Error(`[deliverables:invalid-provenance] Una operación "${kind}" requiere indicar agentId.`);
  }

  const sourceNote = typeof prov.sourceNote === 'string' ? prov.sourceNote.trim() : '';
  if (!sourceNote) {
    throw new Error('[deliverables:invalid-provenance] Se requiere sourceNote en la procedencia.');
  }

  return {
    kind,
    agentId,
    model: typeof prov.model === 'string' && prov.model.trim() ? prov.model.trim() : null,
    sourceRunId: typeof prov.sourceRunId === 'string' && prov.sourceRunId.trim() ? prov.sourceRunId.trim() : null,
    sourceNote,
    authority: 'local-authored',
  };
}

function maskDeliverableRecord<T extends { versions?: Array<{ snapshotPath: string }> }>(record: T): T {
  if (!Array.isArray(record.versions)) return record;
  return {
    ...record,
    versions: record.versions.map(v => ({ ...v, snapshotPath: maskIpcPath(v.snapshotPath) })),
  };
}

function maskDeliverablesResponse<T>(value: T): T {
  if (!value || typeof value !== 'object') return value;
  const obj = value as Record<string, unknown>;
  const out: Record<string, unknown> = { ...obj };
  if (typeof obj.statePath === 'string') {
    out.statePath = maskIpcPath(obj.statePath);
  }
  if (Array.isArray(obj.deliverables)) {
    out.deliverables = obj.deliverables.map(item =>
      item && typeof item === 'object' ? maskDeliverableRecord(item as { versions?: Array<{ snapshotPath: string }> }) : item,
    );
  }
  if (obj.deliverable && typeof obj.deliverable === 'object') {
    out.deliverable = maskDeliverableRecord(obj.deliverable as { versions?: Array<{ snapshotPath: string }> });
  }
  if (obj.version && typeof obj.version === 'object' && typeof (obj.version as { snapshotPath?: unknown }).snapshotPath === 'string') {
    const v = obj.version as Record<string, unknown>;
    out.version = { ...v, snapshotPath: maskIpcPath(v.snapshotPath) };
  }
  if (obj.snapshot && typeof obj.snapshot === 'object') {
    out.snapshot = maskDeliverablesResponse(obj.snapshot);
  }
  return out as T;
}

export function registerDeliverables(
  assertSender: AssertSender,
  deliverables: DeliverablesService,
  collaboration: CollaborationService,
): void {
  handleDesktopIpc(ipcMain, desktopChannels.deliverables, assertSender, async (event, method: unknown, input: unknown) => {
    try {
      if (typeof method !== 'string' || !DELIVERABLES_METHODS.has(method)) {
        throw new Error(`Operación de entregables M4 desconocida: ${String(method)}`);
      }
      rejectUnsafeIpcInput(input);
      if (input && typeof input === 'object' && !Array.isArray(input)) {
        rejectIpcProjectRoot(input as Record<string, unknown>, 'deliverables:unsafe-project-root');
      }
      switch (method) {
        case 'listProjectSummaries': {
          const { projectId } = asRecord(input);
          if (typeof projectId !== 'string' || !projectId || projectId.trim() !== projectId) throw new Error('Se requiere un proyecto válido.');
          return await deliverables.listProjectSummaries(projectId);
        }
        case 'getSnapshot':
          return maskDeliverablesResponse(await deliverables.getSnapshot(optionalProjectId(input)));
        case 'createDeliverable': {
          const payload = rejectIpcProjectRoot(asRecord(input), 'deliverables:unsafe-project-root');
          payload.provenance = sealIpcDeliverableProvenance(payload.provenance);
          return maskDeliverablesResponse(await deliverables.createDeliverable(payload as unknown as CreateDeliverableInput));
        }
        case 'readDeliverableContent': {
          const deliverableId =
            input && typeof input === 'object' && !Array.isArray(input)
              ? String((input as { deliverableId?: unknown }).deliverableId ?? '')
              : String(input ?? '');
          return maskDeliverablesResponse(await deliverables.readDeliverableContent(deliverableId));
        }
        case 'saveBoundedEdit': {
          const payload = rejectIpcProjectRoot(asRecord(input), 'deliverables:unsafe-project-root');
          payload.provenance = sealIpcDeliverableProvenance(payload.provenance);
          return maskDeliverablesResponse(await deliverables.saveBoundedEdit(payload as unknown as SaveDeliverableEditInput));
        }
        case 'getVersionContent': {
          const payload = rejectIpcProjectRoot(asRecord(input), 'deliverables:unsafe-project-root');
          if (typeof payload.deliverableId === 'string' && payload.deliverableId.startsWith('decision-evidence-')) {
            if (payload.version !== 1) throw new Error('Versión de evidencia desconocida.');
            return maskDeliverablesResponse(await collaboration.readEvidenceVersion(payload.deliverableId));
          }
          return maskDeliverablesResponse(
            await deliverables.getVersionContent(
              String(payload.deliverableId ?? ''),
              Number(payload.version),
            ),
          );
        }
        case 'compareVersions': {
          const payload = rejectIpcProjectRoot(asRecord(input), 'deliverables:unsafe-project-root');
          return await deliverables.compareVersions(
            String(payload.deliverableId ?? ''),
            Number(payload.fromVersion),
            Number(payload.toVersion),
          );
        }
        case 'restoreVersion': {
          const payload = rejectIpcProjectRoot(asRecord(input), 'deliverables:unsafe-project-root');
          if ('provenance' in payload && payload.provenance !== undefined) {
            sealIpcDeliverableProvenance(payload.provenance);
          }
          const deliverableId = String(payload.deliverableId ?? '');
          const targetVersion = Number(payload.targetVersion);
          const { version } = await deliverables.getVersionContent(deliverableId, targetVersion);
          if (
            version.provenance.authority === 'imported-untrusted' ||
            version.provenance.kind === 'imported-untrusted'
          ) {
            throw new Error(
              '[deliverables:untrusted-rejected] No se permite restaurar por IPC una versión con procedencia imported-untrusted.',
            );
          }
          return maskDeliverablesResponse(await deliverables.restoreVersion(payload as unknown as RestoreDeliverableVersionInput));
        }
        case 'linkWatchedSource':
          return maskDeliverablesResponse(
            await deliverables.linkWatchedSource(
              rejectIpcProjectRoot(asRecord(input), 'deliverables:unsafe-project-root') as unknown as LinkDeliverableSourceInput,
            ),
          );
        case 'checkWatchedSources':
          return maskDeliverablesResponse(
            await deliverables.checkWatchedSources(
              rejectIpcProjectRoot(asRecord(input), 'deliverables:unsafe-project-root') as unknown as CheckDeliverableSourcesInput,
            ),
          );
        case 'recordOutcome':
          return maskDeliverablesResponse(
            await deliverables.recordOutcome(
              rejectIpcProjectRoot(asRecord(input), 'deliverables:unsafe-project-root') as unknown as RecordDeliverableOutcomeInput,
            ),
          );
      }
    } catch (error) {
      throw sanitizeIpcError(error, 'No se pudo completar la operación de entregables.');
    }
  });
}
