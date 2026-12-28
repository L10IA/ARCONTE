import { ForgeVerifierError, type RecordHumanApprovalInput, type SignedForgeAttestation, type TrustedPublicKeyMap } from '../../../../../packages/contracts/src/forge-verifier.ts';
import type { ForgeAcquisitionService } from '../../../../../packages/core/src/forge-acquisition-service.ts';
import { assertPublicForgeAttestation } from '../../../../../packages/contracts/src/forge-attestation-file.ts';
import { verifyForgeAttestation, type ForgeActivationGateService } from '../../../../../packages/core/src/forge-independent-verifier.ts';
import type { ForgeManifestRegistry } from '../../../../../packages/core/src/forge-manifest-registry.ts';
import {
  checkedIpcRecord,
  rejectUnsafeIpcInput,
  sanitizeIpcError,
} from './ipc-input.ts';

const methods = new Set(['getSnapshot', 'recordAttestation', 'recordHumanApproval', 'buildReviewPacket', 'verifyAndActivate']);
const EXTRA_FORBIDDEN = ['projectRoot', 'rootDir', 'filePath', 'workspaceDir', 'packageDir', 'sourceDir', 'sourceFiles', 'trustedKeys', 'privateKey', 'privateKeyPem'] as const;

class ForgeVerifierIpcValidationError extends Error {
  constructor(message: string) { super(message); this.name = 'ForgeVerifierIpcValidationError'; }
}
function invalid(message = 'Parámetros inválidos.'): never { throw new ForgeVerifierIpcValidationError(message); }
function fields(raw: unknown, allowed: string[], required: string[]): Record<string, unknown> {
  const obj = checkedIpcRecord(raw, allowed, {
    extraForbidden: EXTRA_FORBIDDEN,
    onError: msg => new ForgeVerifierIpcValidationError(msg),
  });
  if (required.some(key => !Object.hasOwn(obj, key))) invalid();
  return obj;
}
function str(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || /[\0\r\n]/.test(value)) return invalid();
  return value;
}
function safeError(error: unknown): Error {
  return sanitizeIpcError(error, 'No se pudo completar la operación del verificador.', {
    preserveErrorClasses: [ForgeVerifierError, ForgeVerifierIpcValidationError],
  });
}
export interface ForgeVerifierDeps {
  acquisition: Pick<ForgeAcquisitionService, 'getSnapshot'>;
  registry: ForgeManifestRegistry;
  getTrustedKeys?: () => TrustedPublicKeyMap;
  now?: () => Date;
}
type ConfirmApproval = (signed: SignedForgeAttestation) => Promise<boolean>;
export function createForgeVerifierHandler(verifier: Pick<ForgeActivationGateService, 'getSnapshot' | 'recordAttestation' | 'recordHumanApproval' | 'buildReviewPacket' | 'verifyAndActivate'>, deps: ForgeVerifierDeps): (method: unknown, input?: unknown, confirmApproval?: ConfirmApproval) => Promise<unknown> {
  const getTrustedKeys = deps.getTrustedKeys ?? (() => ({}));
  let queue: Promise<unknown> = Promise.resolve();
  return async (method, input, confirmApproval) => {
    try {
      if (typeof method !== 'string' || !methods.has(method)) invalid('Operación desconocida.');
      rejectUnsafeIpcInput(input, EXTRA_FORBIDDEN, {
        onError: msg => new ForgeVerifierIpcValidationError(msg),
      });
      if (method === 'getSnapshot' && input !== undefined) invalid();
      let args: Record<string, unknown> = {};
      if (method === 'recordAttestation') {
        args = fields(input, ['attestation'], ['attestation']);
        if (!args.attestation || typeof args.attestation !== 'object' || Array.isArray(args.attestation)) invalid();
      }
      if (method === 'recordHumanApproval') {
        args = fields(input, ['attestationId', 'approvedBy', 'rollbackPlanConfirmed', 'note'], ['attestationId', 'approvedBy', 'rollbackPlanConfirmed']);
        str(args.attestationId); str(args.approvedBy);
        if (typeof args.rollbackPlanConfirmed !== 'boolean' || (args.note !== undefined && args.note !== null && typeof args.note !== 'string')) invalid();
      }
      if (method === 'buildReviewPacket' || method === 'verifyAndActivate') {
        args = fields(input, ['acquisitionId', 'attestationId', 'approvalId'], method === 'verifyAndActivate' ? ['acquisitionId', 'attestationId', 'approvalId'] : ['acquisitionId']);
        str(args.acquisitionId);
        if (method === 'verifyAndActivate' || args.attestationId !== undefined) str(args.attestationId);
        if (method === 'verifyAndActivate' || args.approvalId !== undefined) str(args.approvalId);
      }
      const run = async (): Promise<unknown> => {
        if (method === 'getSnapshot') return { ...await verifier.getSnapshot(), statePath: 'activation-gate-v1.json', trustedKeyIds: Object.keys(getTrustedKeys()).sort() };
        if (method === 'recordAttestation') {
          assertPublicForgeAttestation(args.attestation);
          return verifier.recordAttestation(args.attestation, getTrustedKeys());
        }
        if (method === 'recordHumanApproval') {
          const approval = args as unknown as RecordHumanApprovalInput;
          if (!confirmApproval) throw new ForgeVerifierError('approval-invalidated', 'Se requiere la confirmación nativa de FORJA.');
          const signed = (await verifier.getSnapshot()).attestations.find(item => item.payload.attestationId === approval.attestationId);
          if (!signed || !approval.rollbackPlanConfirmed) throw new ForgeVerifierError('approval-invalidated', 'Falta la firma o la confirmación de la reversión.');
          verifyForgeAttestation(signed, getTrustedKeys(), deps.now?.());
          if (!await confirmApproval(signed)) throw new ForgeVerifierError('approval-invalidated', 'Se canceló la aprobación de la versión.');
          return verifier.recordHumanApproval({ ...approval, approvedBy: 'Usuario local' }, getTrustedKeys(), signed.payloadSha256);
        }
        const record = (await deps.acquisition.getSnapshot()).acquisitions.find(item => item.id === args.acquisitionId);
        if (!record?.proposal) throw new ForgeVerifierError('not-found', 'No se encontró la propuesta de adquisición.');
        const proposal = record.proposal;
        const snapshot = await verifier.getSnapshot();
        const match = (item: { capabilityId: string; version: string; packageSha256: string }) => item.capabilityId === proposal.capabilityId && item.version === proposal.version && item.packageSha256 === proposal.digests.packageSha256;
        const attestation = args.attestationId !== undefined ? snapshot.attestations.find(item => item.payload.attestationId === args.attestationId) : [...snapshot.attestations].reverse().find(item => match(item.payload));
        const approval = args.approvalId !== undefined ? snapshot.approvals.find(item => item.approvalId === args.approvalId)
          : [...snapshot.approvals].reverse().find(item => match(item) && item.attestationPayloadSha256 === attestation?.payloadSha256);
        if (method === 'verifyAndActivate') {
          if (!record.workspaceDir || !attestation || !approval) throw new ForgeVerifierError('not-found', 'Faltan registros para la activación.');
          const result = await verifier.verifyAndActivate({ registry: deps.registry, proposal, packageDir: record.workspaceDir, attestation, approval, trustedKeys: getTrustedKeys() });
          return {
            ...result,
            release: {
              ...result.release,
              registeredPackageDir: `acquisitions/${record.id}/workspace`,
            },
          };
        }
        if ((args.attestationId !== undefined && !attestation) || (args.approvalId !== undefined && !approval)) throw new ForgeVerifierError('not-found', 'No se encontró el registro solicitado.');
        const entry = (await deps.registry.getSnapshot()).capabilities.find(item => item.id === proposal.capabilityId);
        const previousRelease = entry?.releases.find(item => item.manifest.identity.version === entry.activeVersion) ?? null;
        return verifier.buildReviewPacket({ proposal, previousRelease, attestation: attestation ?? null, approval: approval ?? null, trustedKeys: getTrustedKeys() });
      };
      if (method === 'recordAttestation' || method === 'recordHumanApproval' || method === 'verifyAndActivate') {
        const current = queue.catch(() => undefined).then(run);
        queue = current;
        return await current;
      }
      return await run();
    } catch (error) { throw safeError(error); }
  };
}
