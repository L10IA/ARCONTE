import type { ForgeObservationInputs } from '../../../../../packages/contracts/src/forge-suggestions.ts';
import type { ProfilesAndSecurityApi } from '../../../../../packages/contracts/src/profiles-and-security.ts';
import type { QaFactoryApi } from '../../../../../packages/contracts/src/qa.ts';
import type { ArtifactRegistryApi } from '../../../../../packages/contracts/src/artifact.ts';

type Sources = {
  profilesSecurity: Pick<ProfilesAndSecurityApi, 'getSnapshot'>;
  qaFactory: Pick<QaFactoryApi, 'getSnapshot'>;
  artifactRegistry: Pick<ArtifactRegistryApi, 'getSnapshot'>;
};

export function createGovernanceForgeSuggestionsCollector({ profilesSecurity, qaFactory, artifactRegistry }: Sources) {
  return async (authorizedProjectIds: string[]): Promise<ForgeObservationInputs> => {
    const authorized = new Set(authorizedProjectIds);
    if (!authorized.size) return { glueCodeObservations: [], qaFailureObservations: [], artifactLineageObservations: [] };
    const [profiles, qa, registry] = await Promise.all([profilesSecurity.getSnapshot(), qaFactory.getSnapshot(), artifactRegistry.getSnapshot()]);
    const glueCodeObservations: NonNullable<ForgeObservationInputs['glueCodeObservations']> = [];
    for (const demo of profiles.demonstrations) {
      if (!authorized.has(demo.projectId)) continue;
      if (!demo.steps.length) glueCodeObservations.push({ id: `demo:${demo.id}`, projectId: demo.projectId, patternKey: 'demonstration', title: demo.title, summary: demo.provenance, observedAt: demo.observedAt });
      for (const step of demo.steps) glueCodeObservations.push({ id: `demo:${demo.id}:${step.order}`, projectId: demo.projectId, patternKey: step.kind, title: demo.title, summary: step.summary, fileRefs: step.targetRef ? [step.targetRef] : [], observedAt: demo.observedAt });
    }
    const plans = new Map(qa.plans.filter(plan => authorized.has(plan.projectId)).map(plan => [plan.id, plan]));
    const qaFailureObservations: NonNullable<ForgeObservationInputs['qaFailureObservations']> = [];
    for (const rec of qa.evidence) {
      const plan = plans.get(rec.planId);
      if (!plan || (rec.outcome !== 'failed' && rec.outcome !== 'blocked')) continue;
      const criterion = plan.criteria.find(item => item.id === rec.criterionId);
      qaFailureObservations.push({ id: `qa:${rec.id}`, projectId: plan.projectId, failureKey: rec.criterionId, title: criterion?.title ?? plan.objective, summary: rec.snapshot, blocking: rec.outcome === 'blocked', runId: rec.runId, artifactSha256s: Object.values(rec.artifactSha256s ?? {}), observedAt: rec.recordedAt });
    }
    const artifactLineageObservations: NonNullable<ForgeObservationInputs['artifactLineageObservations']> = [];
    for (const art of registry.artifacts) {
      if (!art.projectId || !authorized.has(art.projectId)) continue;
      const metadata = art.metadata ?? {};
      artifactLineageObservations.push({ id: `art:${art.id}`, projectId: art.projectId, capabilityKey: typeof metadata.capabilityKey === 'string' ? metadata.capabilityKey : art.kind, title: art.originalName, summary: art.sourceTag ?? art.kind, artifactSha256: art.sha256, stack: typeof metadata.stack === 'string' ? metadata.stack : undefined, license: typeof metadata.license === 'string' ? metadata.license : undefined, observedAt: art.createdAt });
    }
    return { glueCodeObservations, qaFailureObservations, artifactLineageObservations };
  };
}
