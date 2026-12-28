import type { CapabilityReleaseRecord } from './capability.ts';
import type { ForgeAcquisitionRecord } from './forge-acquisition.ts';
import type {
  ForgeActivationReviewPacket,
  HumanActivationApproval,
  SignedForgeAttestation,
} from './forge-verifier.ts';
import type { ArtifactRecord } from './artifact.ts';
import type { ModuleHostResponse } from './module-host.ts';

export type ForgeBuiltinModuleId = 'forge-pdf' | 'forge-image';

export type ForgeBuiltinErrorCode = 'invalid-input' | 'pipeline-failed' | 'invocation-failed';

export class ForgeBuiltinModuleError extends Error {
  readonly code: ForgeBuiltinErrorCode;

  constructor(code: ForgeBuiltinErrorCode, message: string) {
    super(message);
    this.name = 'ForgeBuiltinModuleError';
    this.code = code;
  }
}

export interface ForgeBuiltinPackageSpec {
  moduleId: ForgeBuiltinModuleId;
  version: string;
  entrypoint: 'main.mjs';
  packageFiles: readonly string[];
}

export interface ForgeBuiltinPipelineResult {
  moduleId: ForgeBuiltinModuleId;
  version: string;
  acquisition: ForgeAcquisitionRecord;
  attestation: SignedForgeAttestation;
  approval: HumanActivationApproval;
  reviewPacket: ForgeActivationReviewPacket;
  release: CapabilityReleaseRecord;
  packageDir: string;
}

export interface ForgeBuiltinInvocationArtifactResult {
  hostResponse: ModuleHostResponse;
  storedArtifacts: ArtifactRecord[];
}
