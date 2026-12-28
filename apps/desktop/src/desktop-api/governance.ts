import type { ForgeActivationGateSnapshot, ForgeActivationReviewPacket, HumanActivationApproval, RecordHumanApprovalInput, SignedForgeAttestation, VerifyAndActivateResult } from '../../../../packages/contracts/src/forge-verifier.ts';
import type { AuthorizedSavingsApi } from '../../../../packages/contracts/src/authorized-savings.ts';
import type { ForgeAcquisitionRecord, ForgeAcquisitionSnapshot, StartForgeAcquisitionInput } from '../../../../packages/contracts/src/forge-acquisition.ts';
import type { ResearchExperimentApi } from '../../../../packages/contracts/src/research-experiment.ts';
import type { DecideForgeSuggestionInput, ForgeObservationScope, ForgeSuggestionDecisionResult, ForgeSuggestionRecord, ForgeSuggestionsSnapshot } from '../../../../packages/contracts/src/forge-suggestions.ts';

export interface DesktopForgeAcquisitionApi {
  getSnapshot(): Promise<ForgeAcquisitionSnapshot>;
  startAcquisition(input: StartForgeAcquisitionInput): Promise<ForgeAcquisitionRecord>;
}

export type DesktopForgeActivationGateSnapshot = ForgeActivationGateSnapshot & { trustedKeyIds: string[] };
export interface DesktopForgeVerifierApi {
  getSnapshot(): Promise<DesktopForgeActivationGateSnapshot>;
  recordAttestation(input: { attestation: SignedForgeAttestation }): Promise<SignedForgeAttestation>;
  recordHumanApproval(input: RecordHumanApprovalInput): Promise<HumanActivationApproval>;
  buildReviewPacket(input: { acquisitionId: string; attestationId?: string; approvalId?: string }): Promise<ForgeActivationReviewPacket>;
  verifyAndActivate(input: { acquisitionId: string; attestationId: string; approvalId: string }): Promise<VerifyAndActivateResult>;
}

export interface DesktopForgeSuggestionsApi {
  getSnapshot(): Promise<ForgeSuggestionsSnapshot>;
  listPending(projectId?: string): Promise<ForgeSuggestionRecord[]>;
  evaluateAuthorized(scope: ForgeObservationScope): Promise<ForgeSuggestionsSnapshot>;
  decide(input: DecideForgeSuggestionInput): Promise<ForgeSuggestionDecisionResult>;
  unsilence(ruleId: string): Promise<ForgeSuggestionsSnapshot>;
}

import type { ProjectEditorApi } from '../../../../packages/contracts/src/project-editor.ts';
import type { CoordinatedReleaseApi } from '../../../../packages/contracts/src/coordinated-release.ts';
import type { QaEvaluationApi } from '../../../../packages/contracts/src/qa-evaluation.ts';
import type { DesktopArtifactRegistryApi } from '../../../../packages/contracts/src/artifact.ts';
import type { PolicyBrokerApi } from '../../../../packages/contracts/src/policy-broker.ts';
import type { PowerAndAlertsApi } from '../../../../packages/contracts/src/power.ts';
import type { UserPreferencesApi } from '../../../../packages/contracts/src/preferences.ts';
import type { ProfilesAndSecurityApi } from '../../../../packages/contracts/src/profiles-and-security.ts';
import type { QaFactoryApi } from '../../../../packages/contracts/src/qa.ts';
import type { ApiConnectionsApi, TeamTemplatesApi } from '../../../../packages/contracts/src/api-workers.ts';
import type { LienzoApi } from '../../../../packages/contracts/src/lienzo.ts';
import type { Lienzo11Api } from '../../../../packages/contracts/src/lienzo-11.ts';

export interface GovernanceApi {
  authorizedSavings: AuthorizedSavingsApi;
  forgeAcquisition: DesktopForgeAcquisitionApi;
  forgeVerifier: DesktopForgeVerifierApi;
  researchExperiment: ResearchExperimentApi;
  forgeSuggestions: DesktopForgeSuggestionsApi;
  projectEditor: ProjectEditorApi;
  coordinatedRelease: CoordinatedReleaseApi;
  qaEvaluation: QaEvaluationApi;
  artifactRegistry: DesktopArtifactRegistryApi;
  policy: PolicyBrokerApi;
  power: PowerAndAlertsApi;
  preferences: UserPreferencesApi;
  profilesSecurity: ProfilesAndSecurityApi;
  qaFactory: QaFactoryApi;
  apiConnections: ApiConnectionsApi;
  teamTemplates: TeamTemplatesApi;
  lienzo: LienzoApi;
  lienzo11: Lienzo11Api;
}

export const governanceChannels = {
  authorizedSavings: 'arconte:authorized-savings',
  forgeAcquisition: 'arconte:forge-acquisition',
  forgeVerifier: 'arconte:forge-verifier',
  researchExperiment: 'arconte:research-experiment',
  forgeSuggestions: 'arconte:forge-suggestions',
  projectEditor: 'arconte:project-editor',
  coordinatedRelease: 'arconte:coordinated-release',
  qaEvaluation: 'arconte:qa-evaluation',
  artifactRegistry: 'arconte:artifact-registry',
  policy: 'arconte:policy',
  power: 'arconte:power',
  preferences: 'arconte:preferences',
  profilesSecurity: 'arconte:profiles-security',
  qaFactory: 'arconte:qa-factory',
  apiConnections: 'arconte:api-connections',
  teamTemplates: 'arconte:team-templates',
  lienzo: 'arconte:lienzo',
  lienzo11: 'arconte:lienzo-11',
  /** Canal de solo envío main → ventana principal con lo que piden los agentes (`Lienzo11Ask`). */
  lienzo11Ask: 'arconte:lienzo-11-ask',
  /** Canal de solo envío main → ventana principal con metadatos de `LienzoChangeEvent`. */
  lienzoChanged: 'arconte:lienzo:changed',
} as const;
