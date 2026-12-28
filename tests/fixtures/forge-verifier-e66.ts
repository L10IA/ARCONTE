import { createHash } from 'node:crypto';
import type { ForgeAcquisitionSource, StartForgeAcquisitionInput } from '../../packages/contracts/src/forge-acquisition.ts';
import type { ForgeVerifierAttestationPayload } from '../../packages/contracts/src/forge-verifier.ts';
import type { QaEvidenceRecord } from '../../packages/contracts/src/qa.ts';
import type { ForgeAcquisitionService } from '../../packages/core/src/forge-acquisition-service.ts';
import type { computePackageDiff } from '../../packages/core/src/forge-independent-verifier.ts';

function sha256Text(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function makeSource(overrides: Partial<ForgeAcquisitionSource> = {}): ForgeAcquisitionSource {
  return {
    sourceKind: 'built-in-forge',
    location: 'forja://internal/doc-helper',
    commitOrHash: '0123456789abcdef0123456789abcdef01234567',
    authors: ['Equipo FORJA'],
    licensing: {
      spdxExpression: 'MIT',
      notices: ['Copyright (c) 2026 ARCONTE'],
      attributionPreserved: true,
      dependencies: [],
      compatibilityResolved: true,
    },
    runtime: {
      entrypoint: 'index.mjs',
      engine: 'node',
      platforms: ['win32-x64'],
      runtimeVersionRange: '>=24.0.0',
      compatibleDependencies: { node: '24' },
    },
    actions: [
      {
        id: 'inspect',
        description: 'Procesa documento de entrada.',
        inputSchema: { type: 'object', required: ['text'] },
        outputSchema: { type: 'object', required: ['summary'] },
        effects: ['read-project-files'],
      },
    ],
    permissions: {
      files: ['input/*.txt'],
      processes: [],
      network: [],
      accounts: [],
      allowPrivilegeEscalation: false,
      allowPowerControl: false,
    },
    uiExtensions: {
      extensionPoints: ['document-action'],
      associatedDocuments: ['README.md'],
      injectsIntoPrivilegedRenderer: false,
    },
    lifecycle: {
      migrations: [],
      disableStrategy: 'Deshabilitar acción y limpiar permisos.',
      rollbackStrategy: 'Revertir a versión anterior segura.',
      previousSafeVersion: null,
    },
    ...overrides,
  };
}

export function makeRequest(version: string, previousSafeVersion: string | null = null): StartForgeAcquisitionInput {
  return {
    capabilityId: 'doc-helper',
    version,
    name: 'Doc Helper',
    goal: 'Validar y resumir documentos locales.',
    examples: ['Resumir documento.txt'],
    acceptanceCriteria: [
      {
        id: 'crit-smoke',
        title: 'Ejecuta sin errores',
        mandatory: true,
        verificationMethod: 'node-integration-check',
      },
    ],
    source: makeSource({
      lifecycle: {
        ...makeSource().lifecycle,
        previousSafeVersion,
      },
    }),
  };
}

export function makeEvidence(runId: string): QaEvidenceRecord[] {
  return [
    {
      schemaVersion: 1,
      id: `ev-${runId}`,
      planId: 'plan-e66',
      caseId: 'case-smoke',
      runId,
      snapshot: 'v1',
      criterionId: 'crit-smoke',
      outcome: 'passed',
      command: null,
      outputExcerpt: null,
      artifactIds: ['art-smoke'],
      artifactSha256s: { 'smoke.log': sha256Text(runId) },
      recordedAt: '2026-12-02T13:35:00.000Z',
      satisfiesCriterion: true,
    },
  ];
}

export function makeVerifierPayload(params: {
  proposal: NonNullable<Awaited<ReturnType<ForgeAcquisitionService['startAcquisition']>>['proposal']>;
  diffEntries: ReturnType<typeof computePackageDiff>;
  verifierId?: string;
  authorAgentId?: string;
  keyId?: string;
  issuedAt?: string;
  expiresAt?: string;
}): ForgeVerifierAttestationPayload {
  const { proposal, diffEntries } = params;
  return {
    schemaVersion: 1,
    attestationId: `att-${proposal.capabilityId}-${proposal.version}`,
    verifierId: params.verifierId ?? 'independent-verifier-1',
    keyId: params.keyId ?? 'verifier-key-2026',
    authorAgentId: params.authorAgentId ?? 'codex-author-1',
    acquisitionId: proposal.acquisitionId,
    capabilityId: proposal.capabilityId,
    version: proposal.version,
    packageSha256: proposal.digests.packageSha256,
    fileSha256s: proposal.digests.fileSha256s,
    qaRunId: proposal.runId,
    qaPassed: true,
    mandatoryChecksPassed: true,
    effectivePermissions: proposal.effectivePermissions,
    diffEntries,
    issuedAt: params.issuedAt ?? '2026-12-02T13:30:00.000Z',
    expiresAt: params.expiresAt ?? '2026-12-02T14:30:00.000Z',
  };
}
