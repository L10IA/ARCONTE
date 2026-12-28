import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
  quotaCheckpointPause,
  quotaProvider,
  safeQuotaEvidence,
  type QuotaWorkItem,
} from './quota-work.ts';
import { readBoundedFileByFd, writeBytesAtomic } from './security-primitives.ts';
import { matchesEgmAuthor } from './egm-session-binding.ts';
import { captureProjectExtensions } from './project-extension-context.ts';
import { projectContextPolicy } from './context-efficiency.ts';
import { sealWorkflowRoot } from './workflow-project-root.ts';
import {
  EGM_BUILTIN_TEMPLATE_ID,
  EGM_FACTORY_PACK_VERSION,
  EGM_STAGE_ROLES,
  buildDefaultEgmConfig,
  buildEgmStagePromptAndContext,
  validateAndNormalizeEgmConfig,
} from './egm-factory-pack.ts';
import { sha256Buffer } from './forge-paths.ts';
import type { DeliverablesService } from './deliverables-service.ts';
import type { PolicyBrokerService } from './policy-broker-service.ts';
import type {
  PolicyAgentId,
  PolicyEvaluateInput,
  WorkflowStage,
  WorkflowTrackedFile,
} from '../../contracts/src/policy-broker.ts';
import type {
  CreateImplementationFromEgmInput,
  EgmAuthorSession,
  EgmProjectWorkflowConfig,
  EgmStageAction,
  EgmStageResult,
  EgmStageRole,
  EgmStageSessionMode,
  EgmWorkflowRun,
  RunEgmWorkflowInput,
  WorkflowRun,
  WorkflowRunStep,
  WorkflowStepStatus,
  WorkflowStudioSnapshot,
} from '../../contracts/src/workflow-studio.ts';
import { assertPlainDirectory } from '../../storage/src/acp-workspace-store.ts';
import { assertNoSymlinkSegments } from './workflow-studio-evidence.ts';
import { normalizeLookupKey, normalizeRelativeCandidate } from './workflow-studio-impact.ts';
import { VALID_AGENTS, recomputeRunReadiness } from './workflow-studio-templates.ts';

export interface EgmStageExecutionInput {
  signal?: AbortSignal;
  extensionSha256?: string;
  verifySource?: () => void;
  authorSession?: EgmAuthorSession;
  projectId: string;
  projectRoot: string;
  egmRunId: string;
  stageId: EgmStageRole;
  action: EgmStageAction;
  agentId: PolicyAgentId;
  model: string;
  prompt: string;
  contextMarkdown: string;
  sessionId: string | null;
  readOnly: boolean;
}

export interface EgmStageExecutionResult {
  authorSession?: EgmAuthorSession;
  status: 'completed' | 'failed';
  output: string;
  effectiveModel: string | null;
  sessionId: string | null;
  error: string | null;
}

export type EgmStageExecutor = (input: EgmStageExecutionInput) => Promise<EgmStageExecutionResult>;

export interface EgmPersistedStateView {
  runs: WorkflowRun[];
  egmConfigs: Record<string, EgmProjectWorkflowConfig>;
  egmRuns: EgmWorkflowRun[];
}

export interface EgmServiceContext<TState extends EgmPersistedStateView = EgmPersistedStateView> {
  dataRoot: string;
  policyBroker?: PolicyBrokerService;
  deliverables?: DeliverablesService;
  egmStageExecutor?: EgmStageExecutor;
  now: () => Date;
  activeEgmRunIds: Set<string>;
  withStateLock: <T>(work: () => Promise<T> | T) => Promise<T>;
  loadState: () => TState;
  saveState: (state: TState) => WorkflowStudioSnapshot;
  resolveProjectRoot: (projectId: string) => string | null;
  assertNotUntrusted: (authority?: string) => void;
}

export function validateEgmSourcePaths(
  projectRoot: string,
  rawFiles?: string[],
): Array<{ absPath: string; relPath: string }> {
  if (!Array.isArray(rawFiles) || rawFiles.length === 0) return [];
  const cleaned = rawFiles.map(item => item.trim()).filter(Boolean);
  if (cleaned.length > 6) {
    throw new Error('[egm:too-many-files] Selecciona un máximo de 6 archivos fuente para el flujo EGM.');
  }
  const seen = new Set<string>();
  const paths: Array<{ absPath: string; relPath: string }> = [];
  for (const raw of cleaned) {
    const { absPath, relPath } = normalizeRelativeCandidate(projectRoot, raw);
    const dedupeKey = normalizeLookupKey(relPath);
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    paths.push({ absPath, relPath });
  }
  return paths;
}

export function readSafeEgmSourceDocuments(
  projectRoot: string,
  candidates: Array<{ absPath: string; relPath: string }>,
): Array<{ relativePath: string; content: string }> {
  const docs: Array<{ relativePath: string; content: string }> = [];
  for (const entry of candidates) {
    const { absPath: revalidatedAbs, relPath } = normalizeRelativeCandidate(projectRoot, entry.relPath);
    if (revalidatedAbs !== entry.absPath) {
      throw new Error(`[egm:unsafe-source] La ruta "${relPath}" cambió antes de la lectura.`);
    }
    let bytes: Buffer;
    try {
      bytes = readBoundedFileByFd(revalidatedAbs, 64 * 1024, { projectRoot });
    } catch (error) {
      switch ((error as NodeJS.ErrnoException).code) {
        case 'ENOENT': throw new Error(`[egm:source-missing] No existe el archivo fuente "${relPath}".`, { cause: error });
        case 'ERR_FILE_TOO_LARGE': throw new Error(`[egm:source-too-large] "${relPath}" supera el límite de 64 KB para contexto EGM.`, { cause: error });
        default: throw new Error(`[egm:unsafe-source] El archivo "${relPath}" cambió o no es regular.`, { cause: error });
      }
    }
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw new Error(`[egm:source-invalid] "${relPath}" debe estar codificado en UTF-8 válido.`);
    }
    if (text.includes('\0')) throw new Error(`[egm:source-invalid] "${relPath}" contiene caracteres nulos.`);
    docs.push({ relativePath: relPath, content: text });
  }
  return docs;
}

export async function evaluateEgmStagePolicy(
  policyBroker: PolicyBrokerService | undefined,
  checks: readonly PolicyEvaluateInput[],
): Promise<string | null> {
  if (!policyBroker) return null;
  for (const check of checks) {
    const decision = await policyBroker.evaluateAccess(check);
    if (!decision.allowed) return `[egm:permission-denied] ${decision.reason}`;
  }
  return null;
}

export function truncateUtf8Safe(rawText: string, maxBytes: number): string {
  const sanitized = rawText.replace(/\0/g, '').toWellFormed();
  if (Buffer.byteLength(sanitized, 'utf8') <= maxBytes) return sanitized;
  let lo = 0;
  let hi = sanitized.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    const candidate = sanitized.slice(0, mid).toWellFormed();
    if (Buffer.byteLength(candidate, 'utf8') <= maxBytes) lo = mid;
    else hi = mid - 1;
  }
  return sanitized.slice(0, lo).toWellFormed();
}

export function syncEgmDagRun(
  state: Pick<EgmPersistedStateView, 'runs'>,
  egmRun: EgmWorkflowRun,
  projectRoot: string,
): void {
  const existingIdx = egmRun.workflowRunId
    ? state.runs.findIndex(r => r.id === egmRun.workflowRunId)
    : -1;

  const mapStageStatus = (res: EgmStageResult | undefined): WorkflowStepStatus => {
    if (!res) return 'blocked';
    if (res.status === 'completed' || res.status === 'skipped') return 'completed';
    return 'failed';
  };

  const byId = new Map(egmRun.stages.map(s => [s.id, s]));
  const draftRes = byId.get('draft');
  const reviewRes = byId.get('review');
  const propRes = byId.get('propose-adjustments');

  const trackedFromDeliverable = (res: EgmStageResult | undefined): WorkflowTrackedFile[] => {
    if (!res?.deliverablePath || !res.deliverableSha256) return [];
    const absPath = resolve(projectRoot, ...res.deliverablePath.split('/'));
    return [{ path: absPath, sha256AtImplementation: res.deliverableSha256 }];
  };

  const steps: WorkflowRunStep[] = [
    {
      id: 'draft',
      title: draftRes?.title || 'Redacción del borrador (Elefante)',
      kind: 'plan',
      agentId: draftRes?.agentId ?? 'claude-code',
      dependsOn: [],
      promptTemplate: 'Redacta borrador siguiendo estándar EGM.',
      requiredCapabilities: ['file-read'],
      status: mapStageStatus(draftRes),
      waitReason: 'none',
      gateApproved: draftRes?.status === 'completed',
      startedAt: draftRes?.startedAt ?? egmRun.createdAt,
      finishedAt: draftRes?.finishedAt ?? null,
      outputExcerpt: draftRes?.outputExcerpt ?? null,
      trackedFiles: trackedFromDeliverable(draftRes),
      verdict: null,
      provenance: draftRes
        ? `${draftRes.agentId}:${draftRes.effectiveModel ?? draftRes.requestedModel}`
        : null,
    },
    {
      id: 'review',
      title: reviewRes?.title || 'Revisión independiente (Pez dorado)',
      kind: 'review',
      agentId: reviewRes?.agentId ?? 'codex',
      dependsOn: ['draft'],
      promptTemplate: 'Audita en sesión nueva y solo lectura.',
      requiredCapabilities: ['file-read'],
      status: reviewRes
        ? mapStageStatus(reviewRes)
        : draftRes?.status === 'completed'
          ? 'ready'
          : 'blocked',
      waitReason: 'none',
      gateApproved: egmRun.approvalStatus === 'approved',
      startedAt: reviewRes?.startedAt ?? null,
      finishedAt: reviewRes?.finishedAt ?? null,
      outputExcerpt: reviewRes?.outputExcerpt ?? null,
      trackedFiles: [],
      verdict:
        egmRun.approvalStatus === 'approved' && reviewRes?.status === 'completed'
          ? 'approved'
          : egmRun.approvalStatus === 'rejected' || reviewRes?.status === 'failed'
            ? 'changes-requested'
            : reviewRes?.status === 'completed'
              ? 'pending'
              : null,
      provenance: reviewRes
        ? `${reviewRes.agentId}:${reviewRes.effectiveModel ?? reviewRes.requestedModel}:${reviewRes.sessionMode}`
        : null,
    },
    {
      id: 'propose-adjustments',
      title: propRes?.title || 'Propuesta de ajustes (Elefante)',
      kind: 'verification',
      agentId: propRes?.agentId ?? draftRes?.agentId ?? 'claude-code',
      dependsOn: ['review'],
      promptTemplate: 'Evalúa hallazgos y propón ajustes sujetos a aprobación.',
      requiredCapabilities: ['file-read'],
      gateRequiresApproval: true,
      status: propRes
        ? mapStageStatus(propRes)
        : reviewRes?.status === 'completed'
          ? 'ready'
          : 'blocked',
      waitReason: egmRun.status === 'awaiting-approval' ? 'user-input' : 'none',
      gateApproved: egmRun.approvalStatus === 'approved',
      startedAt: propRes?.startedAt ?? null,
      finishedAt: propRes?.finishedAt ?? null,
      outputExcerpt: propRes?.outputExcerpt ?? null,
      trackedFiles: [],
      verdict:
        egmRun.approvalStatus === 'approved'
          ? 'approved'
          : egmRun.approvalStatus === 'rejected'
            ? 'changes-requested'
            : 'pending',
      provenance: propRes
        ? `${propRes.agentId}:${propRes.effectiveModel ?? propRes.requestedModel}:${propRes.sessionMode}`
        : null,
    },
  ];

  const stage: WorkflowStage =
    egmRun.status === 'completed'
      ? 'approved'
      : egmRun.status === 'rejected'
        ? 'invalidated'
        : reviewRes?.status === 'completed' || reviewRes?.status === 'failed'
          ? 'review'
          : 'plan';

  const workflowRunId = egmRun.workflowRunId || `wfrun-egm-${Date.now()}-${randomUUID().slice(0, 6)}`;
  egmRun.workflowRunId = workflowRunId;

  const syncedRun: WorkflowRun = {
    id: workflowRunId,
    templateId: EGM_BUILTIN_TEMPLATE_ID,
    templateVersion: 1,
    projectId: egmRun.projectId,
    taskId: null,
    title: `EGM: ${egmRun.title}`,
    steps,
    stage,
    createdAt: egmRun.createdAt,
    updatedAt: egmRun.updatedAt,
  };

  if (existingIdx >= 0) {
    state.runs[existingIdx] = syncedRun;
  } else {
    state.runs.unshift(syncedRun);
  }
}

export async function verifyEgmStageDeliverable(
  deliverables: DeliverablesService | undefined,
  res: EgmStageResult,
): Promise<void> {
  if (res.status !== 'completed') return;
  if (!res.deliverableId || !res.deliverableSha256 || !deliverables) {
    throw new Error('[egm:deliverable-drift] Falta la versión sellada de la etapa ' + res.id);
  }
  const v1 = await deliverables.getVersionContent(res.deliverableId, 1);
  if (v1.version.contentSha256 !== res.deliverableSha256) {
    throw new Error(
      `[egm:deliverable-drift] El snapshot inmutable de ${res.deliverablePath ?? res.deliverableId} cambió desde la etapa ${res.id}.`,
    );
  }
  const disk = await deliverables.readDeliverableContent(res.deliverableId);
  if (!disk.diskMatchesVersion || disk.currentDiskSha256 !== res.deliverableSha256) {
    throw new Error(
      `[egm:deliverable-drift] El archivo en disco ${res.deliverablePath ?? res.deliverableId} difiere del hash sellado (${res.deliverableSha256.slice(0, 12)}).`,
    );
  }
}

export async function extractEgmStageBodyVerified(
  deliverables: DeliverablesService | undefined,
  res: EgmStageResult | undefined,
): Promise<string> {
  if (!res) return '';
  if (res.deliverableId && deliverables) {
    if (!res.deliverableSha256) {
      throw new Error(`[egm:deliverable-drift] Falta el sello SHA-256 para la etapa ${res.id}.`);
    }
    const v1 = await deliverables.getVersionContent(res.deliverableId, 1);
    if (v1.version.contentSha256 !== res.deliverableSha256) {
      throw new Error(
        `[egm:deliverable-drift] El snapshot inmutable de la etapa ${res.id} perdió integridad SHA-256.`,
      );
    }
    const disk = await deliverables.readDeliverableContent(res.deliverableId);
    if (!disk.diskMatchesVersion || disk.currentDiskSha256 !== res.deliverableSha256) {
      throw new Error(
        `[egm:deliverable-drift] El entregable en disco de la etapa ${res.id} fue alterado fuera del flujo EGM.`,
      );
    }
    const marker = '<!-- egm-body -->';
    const markerIdx = v1.content.indexOf(marker);
    if (markerIdx >= 0) {
      return v1.content.slice(markerIdx + marker.length).trim();
    }
    return v1.content.trim();
  }
  return res.outputExcerpt?.trim() ?? '';
}

export function stageModelMatches(stageModel: string, draftModelRef: string | null | undefined): boolean {
  if (!draftModelRef) return false;
  return stageModel.trim() === draftModelRef.trim();
}

export async function persistEgmProgress<TState extends EgmPersistedStateView>(
  ctx: EgmServiceContext<TState>,
  egmRun: EgmWorkflowRun,
  projectRoot: string,
  activeCfgToPersist?: EgmProjectWorkflowConfig,
): Promise<WorkflowStudioSnapshot> {
  return ctx.withStateLock(() => {
    const state = ctx.loadState();
    if (activeCfgToPersist) {
      state.egmConfigs[activeCfgToPersist.projectId] = activeCfgToPersist;
    }
    syncEgmDagRun(state, egmRun, projectRoot);
    const existingIdx = state.egmRuns.findIndex(r => r.id === egmRun.id);
    const clone = structuredClone(egmRun);
    if (existingIdx >= 0) state.egmRuns[existingIdx] = clone;
    else state.egmRuns.unshift(clone);
    return ctx.saveState(state);
  });
}

export async function executeEgmWorkflow<TState extends EgmPersistedStateView>(
  ctx: EgmServiceContext<TState>,
  input: RunEgmWorkflowInput,
  work: QuotaWorkItem,
  signal: AbortSignal,
): Promise<{ snapshot: WorkflowStudioSnapshot; egmRun: EgmWorkflowRun }> {
  ctx.assertNotUntrusted(input.authority);
  const projectId = input.projectId?.trim();
  if (!projectId) {
    throw new Error('[egm:invalid-project] Selecciona un proyecto autorizado para ejecutar EGM.');
  }
  const projectRoot = ctx.resolveProjectRoot(projectId);
  if (!projectRoot || !existsSync(projectRoot)) {
    throw new Error(`[egm:missing-project-root] El proyecto "${projectId}" requiere una carpeta local válida.`);
  }
  assertPlainDirectory(projectRoot);
  assertNoSymlinkSegments(projectRoot);

  const requestedResumeId = input.resumeFromRunId?.trim();
  const origin = sealWorkflowRoot(projectRoot);
  if (requestedResumeId && ctx.activeEgmRunIds.has(requestedResumeId)) {
    throw new Error(`[egm:run-in-progress] La ejecución EGM "${requestedResumeId}" ya está en curso.`);
  }

  const prep = await ctx.withStateLock(() => {
    const state = ctx.loadState();
    const prevRun = requestedResumeId
      ? state.egmRuns.find(r => r.id === requestedResumeId && r.projectId === projectId)
      : undefined;
    if (requestedResumeId && !prevRun) {
      throw new Error(`[egm:run-not-found] No se encontró la ejecución EGM previa: ${requestedResumeId}`);
    }
    if (prevRun && prevRun.status !== 'partial-failed') {
      throw new Error('[egm:invalid-resume] Solo pueden reanudarse ejecuciones EGM en estado partial-failed.');
    }
    if (prevRun?.projectRootIdentity !== undefined && prevRun.projectRootIdentity !== origin.identity) {
      throw new Error('La carpeta física del proyecto cambió desde la ejecución EGM anterior.');
    }

    const rawObjective = input.objective?.trim();
    if (prevRun && rawObjective && rawObjective !== prevRun.objective) {
      throw new Error('[egm:invalid-resume] Al reanudar una ejecución parcial no se permite cambiar el objetivo.');
    }
    const objective = (prevRun ? prevRun.objective : rawObjective ?? '').trim();
    if (!objective || objective.length > 4000 || !objective.isWellFormed() || objective.includes('\0')) {
      throw new Error('[egm:invalid-objective] Ingresa un objetivo claro (1–4000 caracteres).');
    }

    if (prevRun && input.standardId && input.standardId !== prevRun.standardId) {
      throw new Error('[egm:invalid-resume] Al reanudar no se puede cambiar el estándar de etapas previas.');
    }

    const candidateSourcesRaw = prevRun ? prevRun.sourceFiles : (input.sourceFiles ?? []);
    const sourceCandidates = validateEgmSourcePaths(projectRoot, candidateSourcesRaw);
    if (prevRun && Array.isArray(input.sourceFiles)) {
      const incomingCandidates = validateEgmSourcePaths(projectRoot, input.sourceFiles);
      const prevList = sourceCandidates.map(s => s.relPath);
      const nextList = incomingCandidates.map(s => s.relPath);
      if (JSON.stringify(prevList) !== JSON.stringify(nextList)) {
        throw new Error('[egm:invalid-resume] Al reanudar no se pueden alterar los archivos fuente de la corrida.');
      }
    }

    const nowIso = ctx.now().toISOString();
    const baseCfg = state.egmConfigs[projectId] ?? buildDefaultEgmConfig(projectId, nowIso);
    const activeCfg = validateAndNormalizeEgmConfig({
      projectId,
      standardId: prevRun ? prevRun.standardId : (input.standardId ?? baseCfg.standardId),
      personas: input.personas ?? prevRun?.personas ?? baseCfg.personas,
      stages: input.stages ?? baseCfg.stages,
      updatedAt: nowIso,
    });

    const retryRole = input.retryFromStage ?? prevRun?.failedStageId ?? 'draft';
    const retryIdx = prevRun ? Math.max(0, EGM_STAGE_ROLES.indexOf(retryRole)) : 0;
    const egmRunId = work.id;
    if (ctx.activeEgmRunIds.has(egmRunId)) {
      throw new Error(`[egm:run-in-progress] La ejecución EGM "${egmRunId}" ya está en curso.`);
    }
    ctx.activeEgmRunIds.add(egmRunId);

    const title =
      input.title?.trim().slice(0, 160) ||
      prevRun?.title ||
      objective.split(/\r?\n/)[0]!.trim().slice(0, 120);

    const initialRun: EgmWorkflowRun = {
      id: egmRunId,
      workflowRunId: prevRun?.workflowRunId ?? null,
      implementationRunId: prevRun?.implementationRunId ?? null,
      projectId,
      projectRootIdentity: origin.identity,
      title,
      objective,
      sourceFiles: sourceCandidates.map(s => s.relPath),
      standardId: activeCfg.standardId,
      personas: [...activeCfg.personas],
      egmVersion: EGM_FACTORY_PACK_VERSION,
      status: 'running',
      approvalStatus: 'pending',
      approvedBy: null,
      approvedAt: null,
      decisionNote: null,
      failedStageId: null,
      failureMessage: null,
      stages: [],
      createdAt: prevRun?.createdAt ?? nowIso,
      updatedAt: nowIso,
    };

    return {
      prevRun: prevRun ? structuredClone(prevRun) : undefined,
      objective,
      sourceCandidates,
      activeCfg,
      retryIdx,
      egmRun: initialRun,
      configPersisted: false,
    };
  });

  const { prevRun, objective, sourceCandidates, activeCfg, retryIdx, egmRun } = prep;
  let configPersisted = prep.configPersisted;

  const folderShort = egmRun.id.replace(/[^a-zA-Z0-9._-]/g, '').slice(-24) || 'run';
  const stageFilenames: Record<EgmStageRole, string> = {
    draft: '01-borrador',
    review: '02-informe-revision',
    'propose-adjustments': '03-propuesta-ajustes',
  };

  let draftOutput = '';
  let reviewOutput = '';
  let draftResult: EgmStageResult | undefined;
  let sourceDocs: Array<{ relativePath: string; content: string }> | null = null;

  try {
    for (let idx = 0; idx < EGM_STAGE_ROLES.length; idx++) {
      const role = EGM_STAGE_ROLES[idx]!;
      const stageCfg = activeCfg.stages.find(s => s.id === role)!;

      if (prevRun && idx < retryIdx) {
        const preserved = prevRun.stages.find(s => s.id === role && s.status === 'completed');
        if (preserved) {
          const body = await extractEgmStageBodyVerified(ctx.deliverables, preserved);
          egmRun.stages.push(structuredClone(preserved));
          if (role === 'draft') {
            draftResult = preserved;
            draftOutput = body;
          } else if (role === 'review') {
            reviewOutput = body;
          }
          continue;
        }
      }

      work.state = 'stage';
      work.cursor = role;
      work.model = stageCfg.model;
      work.provider = quotaProvider(stageCfg.agentId);
      const stageStartedAt = ctx.now().toISOString();

      if (role === 'propose-adjustments' && !stageCfg.enabled) {
        egmRun.stages.push({
          id: role,
          title: stageCfg.title,
          action: stageCfg.action,
          agentId: stageCfg.agentId,
          requestedModel: stageCfg.model,
          effectiveModel: null,
          status: 'skipped',
          sessionMode: 'skipped',
          sessionId: null,
          readOnly: true,
          instructionsUsed: stageCfg.instructions,
          deliverableId: null,
          deliverablePath: null,
          deliverableSha256: null,
          outputExcerpt: null,
          error: null,
          startedAt: stageStartedAt,
          finishedAt: stageStartedAt,
        });
        continue;
      }

      const readTargetPaths =
        sourceCandidates.length > 0 && role !== 'propose-adjustments'
          ? sourceCandidates.map(s => s.absPath)
          : [projectRoot];
      const base = { projectId, agentId: stageCfg.agentId, authority: input.authority };
      const checks: PolicyEvaluateInput[] = readTargetPaths.map(targetPath => ({ ...base, capability: 'file-read', targetPath }));
      checks.push({ ...base, capability: 'child-process', targetPath: projectRoot });
      if (stageCfg.agentId !== 'forja') checks.push({ ...base, capability: 'network' });
      let permissionError = await evaluateEgmStagePolicy(ctx.policyBroker, checks);
      let extensions: ReturnType<typeof captureProjectExtensions> | undefined;
      if (!permissionError) {
        try { extensions = captureProjectExtensions(ctx.dataRoot, projectId, projectRoot); }
        catch (error) { permissionError = error instanceof Error ? error.message : 'No se pudieron leer las extensiones del proyecto.'; }
      }
      const verifySource = () => { origin.verify(); ctx.policyBroker?.assertAccessStillAllowed(checks); extensions?.assertCurrent(); };

      if (!permissionError && role !== 'propose-adjustments' && sourceDocs === null) {
        origin.verify();
        sourceDocs = readSafeEgmSourceDocuments(projectRoot, sourceCandidates);
      }

      if (!permissionError && !configPersisted) {
        await persistEgmProgress(ctx, egmRun, projectRoot, activeCfg);
        configPersisted = true;
      } else if (egmRun.stages.length > 0 && !prevRun) {
        egmRun.updatedAt = stageStartedAt;
      }

      let sessionMode: EgmStageSessionMode = 'new-isolated';
      let inputSessionId: string | null = null;
      const authorScope = { projectId, projectRoot, egmRunId: egmRun.id, agentId: stageCfg.agentId, model: stageCfg.model,
        extensionSha256: extensions?.sha256 };
      if (role === 'review') {
        sessionMode = 'new-isolated';
        inputSessionId = null;
      } else if (role === 'propose-adjustments') {
        const draftCfg = activeCfg.stages.find(s => s.id === 'draft')!;
        const draftModelRef = draftResult?.effectiveModel ?? draftResult?.requestedModel;
        const matchesAuthorProviderAndModel =
          Boolean(draftResult?.sessionId) &&
          !stageCfg.freshSession &&
          stageCfg.agentId === draftResult!.agentId &&
          stageModelMatches(stageCfg.model, draftModelRef) &&
          draftCfg.agentId === stageCfg.agentId;
        if (matchesAuthorProviderAndModel && matchesEgmAuthor(authorScope, draftResult!.sessionId!, draftResult!.authorSession)) {
          sessionMode = 'reused-author';
          inputSessionId = draftResult!.sessionId;
        } else {
          sessionMode = matchesAuthorProviderAndModel ? 'new-isolated' : 'new-different-model';
          inputSessionId = null;
        }
      }

      let execStatus: 'completed' | 'failed' = 'failed';
      let execOutput = '';
      let effectiveModel: string | null = null;
      let returnedSessionId: string | null = null;
      let authorSession: EgmAuthorSession | undefined;
      let checkpoint: EgmStageResult['checkpoint'];
      let startedCall = false;
      let execError: string | null = signal.aborted ? String(signal.reason) : permissionError;

      if (!execError) {
        if (!ctx.egmStageExecutor) {
          execError =
            'No hay conector de ejecución EGM disponible en este entorno para invocar al agente seleccionado.';
        } else {
          const savings = projectContextPolicy(ctx.dataRoot, projectId);
          const { prompt, contextMarkdown } = buildEgmStagePromptAndContext({
            stage: stageCfg,
            objective,
            standardId: activeCfg.standardId,
            personas: activeCfg.personas,
            sourceDocuments: (sourceDocs ?? []).map(doc => ({ ...doc,
              content: savings.document(doc.relativePath, doc.content) })),
            draftOutput,
            reviewOutput,
          });
          try {
            verifySource();
            signal.throwIfAborted();
            startedCall = true;
            const res = await ctx.egmStageExecutor({
              signal,
              projectId,
              projectRoot,
              verifySource: () => { verifySource(); savings.verify(); },
              egmRunId: egmRun.id,
              stageId: role,
              action: stageCfg.action,
              agentId: stageCfg.agentId,
              model: stageCfg.model,
              prompt: extensions?.withPrompt(prompt) ?? prompt,
              extensionSha256: extensions?.sha256,
              contextMarkdown,
              sessionId: inputSessionId,
              ...(inputSessionId && { authorSession: draftResult!.authorSession }),
              readOnly: true,
            });
            const observedEffective = res.effectiveModel?.trim() || null;
            effectiveModel = observedEffective;
            returnedSessionId = role === 'review' ? null : (res.sessionId?.trim() || null);

            if (observedEffective && observedEffective !== stageCfg.model) {
              execStatus = 'failed';
              execError = `[egm:model-mismatch] El proveedor sustituyó el modelo solicitado (${stageCfg.model} → ${observedEffective}); se detuvo sin aceptar cambios silenciosos.`;
            } else if (res.status === 'completed' && res.output.trim()) {
              if (role === 'draft' && stageCfg.agentId === 'claude-code' && observedEffective === stageCfg.model &&
                  returnedSessionId && matchesEgmAuthor(authorScope, returnedSessionId, res.authorSession)) {
                authorSession = res.authorSession;
              }
              execStatus = 'completed';
              execOutput = res.output.replace(/\0/g, '').toWellFormed().trim();
            } else {
              execStatus = 'failed';
              execError =
                res.error?.trim() ||
                `La etapa "${stageCfg.title}" terminó sin respuesta válida (${stageCfg.agentId}/${stageCfg.model}).`;
              if (signal.reason === quotaCheckpointPause) {
                execOutput = safeQuotaEvidence(res.output.replace(/\0/g, '').toWellFormed());
                const observedSessionId = res.sessionId?.trim() || null;
                if (observedSessionId) work.sessionId = observedSessionId;
                checkpoint = { observedSessionId, outputSha256: null, outputBytes: 0 };
                if (execOutput) {
                  const bytes = Buffer.from(execOutput);
                  const digest = sha256Buffer(bytes);
                  const directory = join(ctx.dataRoot, 'workflows', 'evidence');
                  assertPlainDirectory(dirname(directory));
                  mkdirSync(directory, { recursive: true });
                  assertPlainDirectory(directory);
                  writeBytesAtomic(join(directory, 'egm-partial-' + digest + '.txt'), bytes);
                  checkpoint = { observedSessionId, outputSha256: digest, outputBytes: bytes.length };
                }
              }
            }
          } catch (error) {
            execStatus = 'failed';
            execError = error instanceof Error ? error.message : String(error);
          }
        }
      }

      const stageFinishedAt = ctx.now().toISOString();
      if (execStatus !== 'completed') {
        if (startedCall && signal.reason === quotaCheckpointPause) work.outcome = 'unconfirmed';
        egmRun.stages.push({
          ...(checkpoint && { checkpoint }),
          id: role,
          title: stageCfg.title,
          action: stageCfg.action,
          agentId: stageCfg.agentId,
          requestedModel: stageCfg.model,
          effectiveModel,
          status: 'failed',
          sessionMode,
          sessionId: returnedSessionId,
          readOnly: true,
          instructionsUsed: stageCfg.instructions,
          deliverableId: null,
          deliverablePath: null,
          deliverableSha256: null,
          outputExcerpt: execOutput ? execOutput.slice(0, 8000) : null,
          error: execError,
          startedAt: stageStartedAt,
          finishedAt: stageFinishedAt,
        });
        egmRun.status = 'partial-failed';
        egmRun.failedStageId = role;
        egmRun.failureMessage = execError;
        egmRun.updatedAt = stageFinishedAt;
        const snapshot = await persistEgmProgress(ctx, egmRun, projectRoot);
        return { snapshot, egmRun: structuredClone(egmRun) };
      }

      let deliverableId: string | null = null;
      let deliverablePath: string | null = null;
      let deliverableSha256: string | null = null;

      if (ctx.deliverables) {
        try {
          const stem = stageFilenames[role];
          const existingSnap = await ctx.deliverables.getSnapshot(projectId);
          const registeredPaths = new Set(
            existingSnap.deliverables.map(d => normalizeLookupKey(d.relativePath)),
          );
          let relPath = `.arconte/egm/${folderShort}/${stem}.md`;
          for (
            let attempt = 2;
            existsSync(join(projectRoot, ...relPath.split('/'))) ||
            registeredPaths.has(normalizeLookupKey(relPath));
            attempt++
          ) {
            relPath = `.arconte/egm/${folderShort}/${stem}-r${attempt}.md`;
          }
          const header = [
            `# ${stageCfg.title}`,
            '',
            `- **Flujo EGM:** \`${egmRun.id}\` (v${EGM_FACTORY_PACK_VERSION} · ${activeCfg.standardId})`,
            `- **Proveedor / Modelo solicitado:** \`${stageCfg.agentId}\` · \`${stageCfg.model}\``,
            `- **Modelo efectivo reportado:** \`${effectiveModel ?? 'no reportado'}\``,
            `- **Modo de sesión:** \`${sessionMode}\`${returnedSessionId ? ` (\`${returnedSessionId}\`)` : ''}`,
            `- **Fecha UTC:** ${stageFinishedAt}`,
            '',
            '<!-- egm-body -->',
            '',
          ].join('\n');
          const bodyBudgetBytes = Math.max(2048, 240 * 1024 - Buffer.byteLength(header, 'utf8'));
          const boundedBody = truncateUtf8Safe(execOutput, bodyBudgetBytes);
          const authorLabel = `${stageCfg.agentId}:${effectiveModel ?? stageCfg.model}`.slice(0, 120);
          const saved = await ctx.deliverables.recordWorkflowDeliverable({
            projectId,
            workflowRunId: egmRun.id,
            title: `EGM ${role}: ${egmRun.title}`.slice(0, 200),
            relativePath: relPath,
            format: 'markdown',
            content: header + boundedBody + '\n',
            author: authorLabel,
            summary: `Etapa ${role} (${stageCfg.action}) completada con ${effectiveModel ?? stageCfg.model}`.slice(0, 280),
            provenance: {
              kind: 'agent-generated',
              agentId: stageCfg.agentId,
              model: effectiveModel,
              sourceRunId: egmRun.id,
              sourceNote: `EGM ${activeCfg.standardId} · ${role} (${sessionMode})`,
              authority: 'local-authored',
            },
          });
          deliverableId = saved.deliverable.id;
          deliverablePath = saved.deliverable.relativePath;
          deliverableSha256 = saved.deliverable.currentSha256;
        } catch (persistErr) {
          const msg = persistErr instanceof Error ? persistErr.message : String(persistErr);
          egmRun.stages.push({
            id: role,
            title: stageCfg.title,
            action: stageCfg.action,
            agentId: stageCfg.agentId,
            requestedModel: stageCfg.model,
            effectiveModel,
            status: 'failed',
            sessionMode,
            sessionId: returnedSessionId,
            readOnly: true,
            instructionsUsed: stageCfg.instructions,
            deliverableId: null,
            deliverablePath: null,
            deliverableSha256: null,
            outputExcerpt: null,
            error: msg,
            startedAt: stageStartedAt,
            finishedAt: ctx.now().toISOString(),
          });
          egmRun.status = 'partial-failed';
          egmRun.failedStageId = role;
          egmRun.failureMessage = msg;
          egmRun.updatedAt = ctx.now().toISOString();
          const snapshot = await persistEgmProgress(ctx, egmRun, projectRoot);
          return { snapshot, egmRun: structuredClone(egmRun) };
        }
      }

      const stageResult: EgmStageResult = {
        ...(authorSession && { authorSession }),
        id: role,
        title: stageCfg.title,
        action: stageCfg.action,
        agentId: stageCfg.agentId,
        requestedModel: stageCfg.model,
        effectiveModel,
        status: 'completed',
        sessionMode,
        sessionId: returnedSessionId,
        readOnly: true,
        instructionsUsed: stageCfg.instructions,
        deliverableId,
        deliverablePath,
        deliverableSha256,
        outputExcerpt: execOutput.slice(0, 8000),
        error: null,
        startedAt: stageStartedAt,
        finishedAt: stageFinishedAt,
      };
      egmRun.stages.push(stageResult);
      egmRun.updatedAt = stageFinishedAt;
      await persistEgmProgress(ctx, egmRun, projectRoot);

      if (role === 'draft') {
        draftResult = stageResult;
        draftOutput = execOutput;
      } else if (role === 'review') {
        reviewOutput = execOutput;
      }
    }

    egmRun.status = 'awaiting-approval';
    egmRun.approvalStatus = 'pending';
    egmRun.failedStageId = null;
    egmRun.failureMessage = null;
    egmRun.updatedAt = ctx.now().toISOString();
    const snapshot = await persistEgmProgress(ctx, egmRun, projectRoot);
    return { snapshot, egmRun: structuredClone(egmRun) };
  } catch (unexpectedError) {
    if (configPersisted && egmRun.status === 'running') {
      egmRun.status = 'partial-failed';
      egmRun.failureMessage =
        unexpectedError instanceof Error ? unexpectedError.message : String(unexpectedError);
      egmRun.updatedAt = ctx.now().toISOString();
      try {
        await persistEgmProgress(ctx, egmRun, projectRoot);
      } catch {
        // Preservar el error original si falla también el guardado de respaldo.
      }
    }
    throw unexpectedError;
  } finally {
    ctx.activeEgmRunIds.delete(egmRun.id);
  }
}

export async function executeCreateImplementationFromEgm<TState extends EgmPersistedStateView>(
  ctx: EgmServiceContext<TState>,
  input: CreateImplementationFromEgmInput,
): Promise<{ snapshot: WorkflowStudioSnapshot; run: WorkflowRun }> {
  ctx.assertNotUntrusted(input.authority);
  if (!VALID_AGENTS.has(input.executorAgentId) || input.executorAgentId === 'forja') {
    throw new Error(`[egm:invalid-agent] Ejecutor inválido para implementación posterior: ${String(input.executorAgentId)}`);
  }
  const reviewerAgentId: PolicyAgentId =
    input.reviewerAgentId && VALID_AGENTS.has(input.reviewerAgentId) && input.reviewerAgentId !== 'forja'
      ? input.reviewerAgentId
      : input.executorAgentId === 'codex'
        ? 'claude-code'
        : 'codex';

  return ctx.withStateLock(async () => {
    const state = ctx.loadState();
    const egmRun = state.egmRuns.find(r => r.id === input.egmRunId?.trim());
    if (!egmRun) {
      throw new Error(`[egm:run-not-found] Ejecución EGM no encontrada: ${String(input.egmRunId)}`);
    }
    if (egmRun.status !== 'completed' || egmRun.approvalStatus !== 'approved') {
      throw new Error(
        '[egm:approval-required] Solo una propuesta EGM aprobada por el usuario puede generar una implementación posterior.',
      );
    }
    if (egmRun.implementationRunId) {
      const existing = state.runs.find(r => r.id === egmRun.implementationRunId);
      if (existing) {
        throw new Error(
          `[egm:impl-exists] La ejecución EGM ya tiene vinculado un flujo de implementación (${existing.id}).`,
        );
      }
    }

    const projectRoot = ctx.resolveProjectRoot(egmRun.projectId);
    if (!projectRoot) {
      throw new Error(`[egm:missing-project-root] Proyecto sin carpeta válida: ${egmRun.projectId}`);
    }
    for (const st of egmRun.stages) {
      await verifyEgmStageDeliverable(ctx.deliverables, st);
    }

    const nowIso = ctx.now().toISOString();
    const sealedFromEgm: WorkflowTrackedFile[] = egmRun.stages
      .filter(s => s.status === 'completed' && s.deliverablePath && s.deliverableSha256)
      .map(s => ({
        path: resolve(projectRoot, ...s.deliverablePath!.split('/')),
        sha256AtImplementation: s.deliverableSha256!,
      }));
    const draftStage = egmRun.stages.find(s => s.id === 'draft');
    const deliverablePathsList = egmRun.stages
      .filter(s => s.deliverablePath)
      .map(s => s.deliverablePath)
      .join(', ');

    const implRun: WorkflowRun = {
      id: `wfrun-${Date.now()}-${randomUUID().slice(0, 6)}`,
      templateId: 'builtin-plan-impl-review',
      templateVersion: 1,
      projectId: egmRun.projectId,
      taskId: null,
      title: input.title?.trim().slice(0, 180) || `Implementación EGM: ${egmRun.title}`,
      stage: 'implementation',
      createdAt: nowIso,
      updatedAt: nowIso,
      steps: [
        {
          id: 'plan',
          title: 'Diseño aprobado en EGM',
          kind: 'plan',
          agentId: draftStage?.agentId ?? 'claude-code',
          dependsOn: [],
          promptTemplate: `Propuesta aprobada (${egmRun.id}): ${deliverablePathsList}`,
          requiredCapabilities: ['file-read'],
          gateRequiresApproval: true,
          gateApproved: true,
          status: 'completed',
          waitReason: 'none',
          startedAt: egmRun.createdAt,
          finishedAt: egmRun.approvedAt ?? nowIso,
          outputExcerpt: `Aprobado por ${egmRun.approvedBy ?? 'usuario'}. Artefactos EGM: ${deliverablePathsList}`,
          trackedFiles: sealedFromEgm,
          verdict: 'approved',
          provenance: `egm:${egmRun.id} · aprobado por ${egmRun.approvedBy ?? 'usuario'}`,
        },
        {
          id: 'implementation',
          title: `Implementación acotada (${input.executorAgentId})`,
          kind: 'implementation',
          agentId: input.executorAgentId,
          dependsOn: ['plan'],
          promptTemplate: `Implementar la propuesta aprobada en ${deliverablePathsList}.`,
          requiredCapabilities: ['file-read', 'file-write'],
          status: 'ready',
          waitReason: 'none',
          gateApproved: false,
          startedAt: null,
          finishedAt: null,
          outputExcerpt: null,
          trackedFiles: [],
          verdict: null,
          provenance: null,
        },
        {
          id: 'review',
          title: `Revisión independiente (${reviewerAgentId})`,
          kind: 'review',
          agentId: reviewerAgentId,
          dependsOn: ['implementation'],
          promptTemplate: 'Auditar sellos SHA-256 de la implementación y cumplimiento frente a EGM.',
          requiredCapabilities: ['file-read'],
          status: 'blocked',
          waitReason: 'none',
          gateApproved: false,
          startedAt: null,
          finishedAt: null,
          outputExcerpt: null,
          trackedFiles: [],
          verdict: null,
          provenance: null,
        },
      ],
    };

    recomputeRunReadiness(implRun);
    egmRun.implementationRunId = implRun.id;
    egmRun.updatedAt = nowIso;
    state.runs.unshift(implRun);
    const snapshot = ctx.saveState(state);
    return { snapshot, run: structuredClone(implRun) };
  });
}
