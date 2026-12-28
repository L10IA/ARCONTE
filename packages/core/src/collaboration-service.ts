import { DELEGATION_AGENT_IDS } from '../../contracts/src/agent.ts';
import { buildCleanChildEnv } from './security-primitives.ts';
import { findUserNode, NODE_NOT_FOUND } from './user-node.ts';
import { execFile } from 'node:child_process';
import { readGitBaseline } from './team-execution-service.ts';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import type {
  CollaborationApi,
  CollaborationSnapshot,
  ConfirmHandoffInput,
  DecisionInboxItem,
  DecisionEvidenceRef,
  DecisionReceipt,
  HandoffRecord,
  McpBridgeInspection,
  McpBridgePingCheck,
  PrepareHandoffInput,
  ReconcileHandoffWriteInput,
  ResolveDecisionInput,
} from '../../contracts/src/collaboration.ts';
import type { PolicyAgentId } from '../../contracts/src/policy-broker.ts';
import type { DeliverableVersion } from '../../contracts/src/deliverables.ts';
import type { AcceptTeamReportInput, TeamExecutionApi } from '../../contracts/src/team-execution.ts';
import { assertPlainDirectory, assertPlainFile, writeProjectState } from '../../storage/src/acp-workspace-store.ts';
import { EGM_BUILTIN_TEMPLATE_ID } from './egm-factory-pack.ts';
import { comparisonVersionTag, egmVersionTag, gateTrackedFiles, gateVersionTag, readBoundedProjectFile, readGateArchive, readSealedEvidence, type WorkflowProjectInfo, type WorkflowStudioService } from './workflow-studio-service.ts';

const VALID_HANDOFF_AGENTS = new Set<PolicyAgentId>(DELEGATION_AGENT_IDS);

const REQUIRED_MCP_FILES = [
  'bridge-policy.mjs',
  'mcp-stdio.mjs',
  'antigravity-mcp-server.mjs',
  'claude-code-mcp-server.mjs',
  'codex-mcp-server.mjs',
] as const;

const MAX_HISTORY_ENTRIES = 300;
const MAX_HANDOFFS = 200;
const manualReceiptLabel = 'Acuse declarado, no verificado';

export interface ConfirmedHandoff extends HandoffRecord {
  deliveryReceipt?: { kind: 'session' | 'manual'; reference: string; sha256?: string; receivedBy?: string;
    observedAt?: string; declaration?: string };
  deliveryPendingReason?: string;
  priorDeclaration?: ConfirmedHandoff['deliveryReceipt'];
}

interface PersistedCollaborationState {
  version: 1;
  updatedAt: string;
  handoffs: ConfirmedHandoff[];
  decisionHistory: DecisionReceipt[];
}

export interface CollaborationServiceOptions {
  getProjects: () => readonly WorkflowProjectInfo[];
  workflowStudio: Pick<
    WorkflowStudioService,
    'getSnapshot' | 'approveStepGate' | 'decideEgmRun' | 'chooseComparisonBranch'
  >;
  getTaskSessionObservedAt?: (projectId: string, taskId: string, agentId: PolicyAgentId, sessionId: string) =>
    string | null | Promise<string | null>;
  hasUncertainWrite?: (
    projectId: string,
    taskId: string,
  ) => Promise<{ uncertain: boolean; detail: string | null }> | { uncertain: boolean; detail: string | null };
  getPendingTeamDecisions?: () => Promise<DecisionInboxItem[]> | DecisionInboxItem[];
  resolveTeamDecision?: (input: {
    itemId: string;
    action: 'approve' | 'reject';
    decidedBy: string;
    note?: string;
    authority?: string;
  }) => Promise<void>;
  mcpBridgesSrcDir?: string;
  /** Node.js con el que los clientes del usuario arrancan los puentes; `null` si no está instalado. */
  findNode?: () => string | null;
  now?: () => Date;
}

function sha256Json(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function decisionEvidenceVersionId(item: DecisionInboxItem, ref: DecisionEvidenceRef) {
  return 'decision-evidence-' + sha256Json([item.kind, item.id, item.projectId, item.reviewedVersionTag, ref.path, ref.sha256]);
}

/** Las dos entradas de escritorio aceptan el informe con las salvedades que vio el revisor. */
export async function decideReviewedTeamReport(
  team: Pick<TeamExecutionApi, 'getSnapshot' | 'acceptTeamReport'>,
  projects: readonly WorkflowProjectInfo[],
  input: AcceptTeamReportInput,
) {
  if (input.decision === 'accepted' && input.authority !== 'imported-untrusted') {
    const run = (await team.getSnapshot()).runs.find(r => r.id === input.runId);
    if (run?.status === 'awaiting-acceptance') {
      const root = projects.find(p => p.id === run.projectId)?.root;
      if (!root || resolve(root) !== resolve(run.baseline.projectRoot)) throw new Error('[team:project-changed] Cambió la carpeta del proyecto.');
      for (const source of run.baseline.sourceHashes) {
        if (run.verification.sourceDriftDetected && run.verification.driftedFiles.includes(source.relativePath)) continue;
        try {
          readSealedEvidence(root, source.relativePath, source.sha256);
        } catch {
          throw new Error('[decisions:stale-version] La fuente ' + source.relativePath + ' cambió o dejó de estar disponible después de la revisión.');
        }
      }
    }
  }
  return team.acceptTeamReport(input);
}

export class CollaborationService implements CollaborationApi {
  readonly dataRoot: string;
  readonly statePath: string;
  private readonly options: CollaborationServiceOptions;
  private readonly now: () => Date;
  private stateLock: Promise<void> = Promise.resolve();

  constructor(dataRoot: string, options: CollaborationServiceOptions) {
    if (!dataRoot || !isAbsolute(dataRoot)) {
      throw new Error('CollaborationService requiere una ruta dataRoot absoluta.');
    }
    this.dataRoot = dataRoot;
    this.options = options;
    this.now = options.now ?? (() => new Date());
    this.statePath = join(dataRoot, 'collaboration', 'collaboration-v1.json');
  }

  private async withStateLock<T>(work: () => Promise<T> | T): Promise<T> {
    const prev = this.stateLock;
    let release!: () => void;
    this.stateLock = new Promise<void>(resolveLock => {
      release = resolveLock;
    });
    await prev;
    try {
      return await work();
    } finally {
      release();
    }
  }

  private assertNotUntrusted(authority?: string): void {
    if (authority === 'imported-untrusted') {
      throw new Error(
        '[collaboration:untrusted-authority] El historial importado (imported-untrusted) no puede autorizar relevos ni decisiones.',
      );
    }
  }

  private async loadState(): Promise<PersistedCollaborationState> {
    assertPlainDirectory(this.dataRoot);
    const dir = join(this.dataRoot, 'collaboration');
    if (existsSync(dir)) assertPlainDirectory(dir);
    assertPlainFile(this.statePath);

    if (!existsSync(this.statePath)) {
      const empty: PersistedCollaborationState = {
        version: 1,
        updatedAt: this.now().toISOString(),
        handoffs: [],
        decisionHistory: [],
      };
      mkdirSync(dir, { recursive: true });
      writeProjectState(this.statePath, empty);
      return empty;
    }

    const parsed = JSON.parse(readFileSync(this.statePath, 'utf8')) as Partial<PersistedCollaborationState>;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.handoffs)) {
      throw new Error('El estado de colaboración v1 guardado es incompatible.');
    }
    const state: PersistedCollaborationState = {
      version: 1,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : this.now().toISOString(),
      handoffs: parsed.handoffs,
      decisionHistory: Array.isArray(parsed.decisionHistory) ? parsed.decisionHistory : [],
    };
    const legacy = state.handoffs.filter(h => h.status === 'dispatched' && !(h.deliveryReceipt?.kind === 'session' &&
      Date.parse(h.deliveryReceipt.observedAt ?? '') > Date.parse(h.createdAt)));
    for (const h of legacy) {
      if (h.deliveryReceipt?.kind === 'manual') {
        h.deliveryReceipt.declaration = manualReceiptLabel;
        for (const entry of state.decisionHistory.filter(e => e.kind === 'handoff-confirm' && e.itemId === h.id && e.action === 'approve')) {
          entry.note = [manualReceiptLabel, entry.note].filter(Boolean).join(' · ');
        }
        h.status = 'draft';
        h.dispatchedAt = null;
        h.updatedAt = this.now().toISOString();
        continue;
      }
      const link = h.linkedSessions.find(s => s.role === 'continuation' && s.agentId === h.toAgentId);
      try {
        if (!link) throw new Error('Falta una sesión de destino vinculada al relevo.');
        const observedAt = await this.destinationSession(h, link.sessionId);
        h.deliveryReceipt = { kind: 'session', reference: link.sessionId, observedAt };
      } catch (error) {
        h.deliveryPendingReason = error instanceof Error ? error.message : 'No se pudo acreditar la sesión de destino.';
        delete h.deliveryReceipt;
        h.status = h.uncertainWritePending ? 'blocked-uncertain-write' : 'draft';
        h.dispatchedAt = null;
        h.linkedSessions = h.linkedSessions.filter(s => s.role === 'origin');
      }
      h.updatedAt = this.now().toISOString();
    }
    return legacy.length ? this.saveState(state) : state;
  }

  private saveState(state: PersistedCollaborationState): PersistedCollaborationState {
    state.updatedAt = this.now().toISOString();
    if (state.handoffs.length > MAX_HANDOFFS) {
      state.handoffs = state.handoffs.slice(0, MAX_HANDOFFS);
    }
    if (state.decisionHistory.length > MAX_HISTORY_ENTRIES) {
      state.decisionHistory = state.decisionHistory.slice(0, MAX_HISTORY_ENTRIES);
    }
    const dir = join(this.dataRoot, 'collaboration');
    mkdirSync(dir, { recursive: true });
    assertPlainDirectory(dir);
    writeProjectState(this.statePath, state);
    return state;
  }

  private projectMap(): Map<string, WorkflowProjectInfo> {
    return new Map(this.options.getProjects().map(p => [p.id, p]));
  }

  private async collectPendingDecisions(state: PersistedCollaborationState,
    wfSnap = this.options.workflowStudio.getSnapshot()): Promise<DecisionInboxItem[]> {
    const projects = this.projectMap();
    const projectNameOf = (projectId: string) => projects.get(projectId)?.name ?? projectId;
    const workflows = await wfSnap;
    const items: DecisionInboxItem[] = [];

    for (const wfRun of workflows.runs) {
      if (wfRun.templateId === EGM_BUILTIN_TEMPLATE_ID) continue;
      const pendingGate = wfRun.steps.find(
        s => s.gateRequiresApproval && !s.gateApproved && s.status === 'completed',
      );
      if (!pendingGate) continue;
      const tracked = gateTrackedFiles(wfRun, pendingGate);
      const dependentSteps = wfRun.steps
        .filter(s => s.dependsOn.includes(pendingGate.id))
        .map(s => s.title);
      items.push({
        id: wfRun.id,
        kind: 'workflow-gate',
        projectId: wfRun.projectId,
        projectName: projectNameOf(wfRun.projectId),
        title: `Compuerta pendiente: ${wfRun.title} (${pendingGate.title})`,
        summary: pendingGate.outputExcerpt || `Paso ${pendingGate.title} (${pendingGate.agentId}) completado en espera de aprobación.`,
        reviewedVersionTag: gateVersionTag(wfRun, pendingGate),
        createdAt: wfRun.updatedAt,
        evidenceRefs: tracked.map(tf => ({ label: tf.path, path: tf.path, sha256: tf.sha256AtImplementation })),
        dependentSteps,
        allowedActions: ['approve'],
        stepId: pendingGate.id,
      });
    }

    for (const egmRun of workflows.egmRuns) {
      if (egmRun.status !== 'awaiting-approval' || egmRun.approvalStatus !== 'pending') continue;
      const evidenceRefs = egmRun.stages
        .filter(st => st.status === 'completed' && st.deliverablePath)
        .map(st => ({
          label: st.title,
          path: st.deliverablePath!,
          sha256: st.deliverableSha256,
          deliverableId: st.deliverableId,
        }));
      items.push({
        id: egmRun.id,
        kind: 'egm-approval',
        projectId: egmRun.projectId,
        projectName: projectNameOf(egmRun.projectId),
        title: `Revisión EGM: ${egmRun.title}`,
        summary: egmRun.objective,
        reviewedVersionTag: egmVersionTag(egmRun),
        createdAt: egmRun.updatedAt,
        evidenceRefs,
        dependentSteps: ['Implementación posterior tras aprobación humana'],
        allowedActions: ['approve', 'reject'],
      });
    }

    for (const cmp of workflows.comparisons) {
      if (cmp.chosenSlot !== null) continue;
      items.push({
        id: cmp.id,
        kind: 'parallel-comparison',
        projectId: cmp.projectId,
        projectName: projectNameOf(cmp.projectId),
        title: `Elegir rama (${cmp.left.agentId} vs ${cmp.right.agentId})`,
        summary: cmp.promptSummary,
        reviewedVersionTag: comparisonVersionTag(cmp),
        createdAt: cmp.createdAt,
        evidenceRefs: [
          { label: `Rama A (${cmp.left.agentId})`, path: `comparison:${cmp.id}:A`, sha256: cmp.left.outputSha256 },
          { label: `Rama B (${cmp.right.agentId})`, path: `comparison:${cmp.id}:B`, sha256: cmp.right.outputSha256 },
        ],
        dependentSteps: cmp.workflowRunId ? [`Flujo vinculado ${cmp.workflowRunId}`] : [],
        allowedActions: ['choose-A', 'choose-B'],
      });
    }

    for (const h of state.handoffs) {
      if (h.status !== 'draft' || h.deliveryReceipt?.kind === 'manual') continue;
      items.push({
        id: h.id,
        kind: 'handoff-confirm',
        projectId: h.projectId,
        projectName: projectNameOf(h.projectId),
        title: `Relevo ${h.fromAgentId} → ${h.toAgentId}`,
        summary: `${h.objective} · Siguiente paso: ${h.nextStep}`,
        reviewedVersionTag: sha256Json({
          id: h.id,
          updatedAt: h.updatedAt,
          gitCommit: h.gitCommit,
          status: h.status,
        }),
        createdAt: h.updatedAt,
        evidenceRefs: h.localChanges.slice(0, 8).map(ch => ({
          label: ch,
          path: ch,
          sha256: null,
        })),
        dependentSteps: [`Continuar tarea ${h.taskId} con ${h.toAgentId}`],
        allowedActions: ['approve', 'reject'],
      });
    }

    if (this.options.getPendingTeamDecisions) {
      const teamItems = await this.options.getPendingTeamDecisions();
      items.push(...teamItems);
    }

    for (const item of items) {
      if (['workflow-gate', 'parallel-comparison', 'team-report'].includes(item.kind)) {
        item.evidenceRefs = item.evidenceRefs.map(ref => ({ ...ref, versionId: decisionEvidenceVersionId(item, ref) }));
      }
    }
    items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return items;
  }

  private async toSnapshot(state: PersistedCollaborationState): Promise<CollaborationSnapshot> {
    const pendingDecisions = await this.collectPendingDecisions(state);
    return structuredClone({
      statePath: this.statePath,
      updatedAt: state.updatedAt,
      handoffs: state.handoffs,
      pendingDecisions,
      decisionHistory: state.decisionHistory,
    });
  }

  async getSnapshot(): Promise<CollaborationSnapshot> {
    return this.withStateLock(async () => this.toSnapshot(await this.loadState()));
  }

  async readEvidenceVersion(versionId: string): Promise<{ content: string; version: DeliverableVersion; unavailable?: string }> {
    const state = await this.withStateLock(() => this.loadState());
    const workflows = this.options.workflowStudio.getSnapshot();
    const items = await this.collectPendingDecisions(state, workflows);
    for (const item of items) {
      const ref = item.evidenceRefs.find(ref => 'versionId' in ref && ref.versionId === versionId);
      if (!ref?.sha256) continue;
      let content: string;
      let unavailable: string | undefined;
      let snapshotPath: string;
      let agentId: PolicyAgentId | null = null;
      let model: string | null = null;
      if (item.kind === 'parallel-comparison') {
        const snapshot = await workflows;
        const comparison = snapshot.comparisons.find(c => c.id === item.id)!;
        const branch = ref.path === `comparison:${item.id}:A` ? comparison.left : comparison.right;
        if (createHash('sha256').update(branch.outputText).digest('hex') !== ref.sha256) {
          throw new Error('[decisions:stale-version] La respuesta difiere de su sello.');
        }
        content = branch.outputText;
        snapshotPath = snapshot.statePath;
        agentId = branch.agentId;
        model = branch.model;
      } else if (item.kind === 'workflow-gate' || item.kind === 'team-report') {
        const root = this.projectMap().get(item.projectId)?.root ?? null;
        try {
          content = readSealedEvidence(root, ref.path, ref.sha256);
          snapshotPath = resolve(root!, ref.path);
        } catch (error) {
          if (item.kind !== 'workflow-gate') throw error;
          const archived = readGateArchive(this.dataRoot, ref.sha256);
          if (archived === null) throw error;
          content = archived;
          snapshotPath = join(this.dataRoot, 'workflows', 'evidence', ref.sha256 + '.json');
          unavailable = 'Copia archivada. ' + (error instanceof Error ? error.message : String(error));
        }
      } else continue;
      const hexPrefix = 'Hexadecimal\n';
      const hexPreview = content.startsWith(hexPrefix) && createHash('sha256').update(content).digest('hex') !== ref.sha256;
      return { content, unavailable, version: {
        version: 1, contentSha256: ref.sha256, snapshotPath, createdAt: item.createdAt,
        author: agentId ?? 'Sin atribución registrada', summary: ref.label,
        byteLength: hexPreview ? (content.length - hexPrefix.length) / 2 : Buffer.byteLength(content),
        provenance: { kind: agentId ? 'agent-generated' : 'imported-untrusted', agentId, model,
          sourceRunId: item.id, sourceNote: ref.label, authority: 'imported-untrusted' },
      } };
    }
    throw new Error('[decisions:stale-version] Esta versión de la evidencia ya no está pendiente.');
  }

  async prepareHandoff(
    input: PrepareHandoffInput,
  ): Promise<{ snapshot: CollaborationSnapshot; handoff: HandoffRecord }> {
    this.assertNotUntrusted(input.authority);
    const projectId = input.projectId?.trim();
    const taskId = input.taskId?.trim();
    const objective = input.objective?.trim();
    const nextStep = input.nextStep?.trim();
    const reason = input.reason?.trim() || 'Cuota agotada o pérdida de sesión del proveedor origen.';
    if (!projectId) throw new Error('[handoff:invalid-input] Selecciona el proyecto de la tarea.');
    if (!taskId) throw new Error('[handoff:invalid-input] Indica el identificador de la tarea.');
    if (!VALID_HANDOFF_AGENTS.has(input.fromAgentId) || !VALID_HANDOFF_AGENTS.has(input.toAgentId)) {
      throw new Error('[handoff:invalid-agent] Proveedor de relevo no válido.');
    }
    if (input.fromAgentId === input.toAgentId) {
      throw new Error('[handoff:same-agent] Selecciona un agente destino distinto al agente de origen.');
    }
    if (!objective || objective.length > 2000) {
      throw new Error('[handoff:invalid-input] El objetivo del relevo debe tener entre 1 y 2000 caracteres.');
    }
    if (!nextStep || nextStep.length > 1000) {
      throw new Error('[handoff:invalid-input] Indica el siguiente paso concreto (1–1000 caracteres).');
    }

    const proj = this.projectMap().get(projectId);
    const git = proj?.root ? await readGitBaseline(proj.root, this.dataRoot, 3000, true) : null;
    let uncertain = Boolean(input.uncertainWritePending);
    let uncertainDetail = input.uncertainWriteDetail?.trim() || null;

    if (!proj) throw new Error('[handoff:unknown-project] Proyecto desconocido.');
    if (input.fromSessionId?.trim() && !await this.options.getTaskSessionObservedAt?.(
      projectId, taskId, input.fromAgentId, input.fromSessionId.trim(),
    )) throw new Error('[handoff:unknown-session] La sesión de origen no consta en esta tarea y proyecto.');

    if (!uncertain && this.options.hasUncertainWrite) {
      const check = await this.checkWrite(projectId, taskId);
      if (check.uncertain) {
        uncertain = true;
        uncertainDetail = check.detail || 'Operación de escritura en estado incierto pendiente de reconciliación.';
      }
    } else if (uncertain && !uncertainDetail) {
      uncertainDetail = 'Existe una escritura pendiente de verificación antes de transferir la tarea.';
    }

    return this.withStateLock(async () => {
      const state = await this.loadState();
      const nowIso = this.now().toISOString();
      const linkedSessions = input.fromSessionId?.trim()
        ? [
            {
              agentId: input.fromAgentId,
              sessionId: input.fromSessionId.trim(),
              role: 'origin' as const,
              linkedAt: nowIso,
            },
          ]
        : [];
      const handoff: HandoffRecord = {
        id: `hoff-${Date.now()}-${randomUUID().slice(0, 6)}`,
        projectId,
        taskId,
        fromAgentId: input.fromAgentId,
        toAgentId: input.toAgentId,
        reason: reason.slice(0, 400),
        objective,
        acceptanceCriteria: (input.acceptanceCriteria ?? []).map(s => s.trim()).filter(Boolean).slice(0, 20),
        gitCommit: git?.gitCommit ?? null,
        localChanges: git?.gitStatus?.slice(0, 60) ?? [],
        testsSummary: input.testsSummary?.trim().slice(0, 800) || 'Sin resultados de pruebas registrados.',
        pendingOperations: (input.pendingOperations ?? []).map(s => s.trim()).filter(Boolean).slice(0, 20),
        nextStep,
        uncertainWritePending: uncertain,
        uncertainWriteDetail: uncertainDetail,
        reconciledAt: null,
        reconciledBy: null,
        reconciliationNote: null,
        status: uncertain ? 'blocked-uncertain-write' : 'draft',
        linkedSessions,
        createdAt: nowIso,
        updatedAt: nowIso,
        dispatchedAt: null,
      };
      state.handoffs.unshift(handoff);
      this.saveState(state);
      return {
        snapshot: await this.toSnapshot(state),
        handoff: structuredClone(handoff),
      };
    });
  }

  private async checkWrite(projectId: string, taskId: string) {
    try {
      return await this.options.hasUncertainWrite?.(projectId, taskId) ?? { uncertain: false, detail: null };
    } catch {
      return { uncertain: true, detail: 'No se pudo consultar la cola de escrituras.' };
    }
  }

  async reconcileHandoffWrite(
    input: ReconcileHandoffWriteInput,
  ): Promise<{ snapshot: CollaborationSnapshot; handoff: HandoffRecord }> {
    this.assertNotUntrusted(input.authority);
    const note = input.resolutionNote?.trim();
    if (!note || note.length > 500) {
      throw new Error('[handoff:invalid-reconciliation] Describe la verificación de la escritura (1–500 caracteres).');
    }

    return this.withStateLock(async () => {
      const state = await this.loadState();
      const handoff = state.handoffs.find(h => h.id === input.handoffId?.trim());
      if (!handoff) {
        throw new Error(`[handoff:not-found] Relevo no encontrado: ${String(input.handoffId)}`);
      }
      if (handoff.status !== 'blocked-uncertain-write') {
        throw new Error('[handoff:not-blocked] Solo pueden reconciliarse relevos bloqueados por escritura incierta.');
      }
      const check = await this.checkWrite(handoff.projectId, handoff.taskId);
      if (check.uncertain) throw new Error('[handoff:uncertain-write] ' + check.detail);
      const nowIso = this.now().toISOString();
      handoff.uncertainWritePending = false;
      handoff.reconciledAt = nowIso;
      handoff.reconciledBy = input.resolvedBy?.trim().slice(0, 120) || 'usuario';
      handoff.reconciliationNote = note;
      handoff.status = 'draft';
      handoff.updatedAt = nowIso;
      this.saveState(state);
      return {
        snapshot: await this.toSnapshot(state),
        handoff: structuredClone(handoff),
      };
    });
  }

  private async destinationSession(handoff: HandoffRecord, session: string): Promise<string> {
    let observedAt: string | null | undefined;
    try {
      observedAt = await this.options.getTaskSessionObservedAt?.(handoff.projectId, handoff.taskId, handoff.toAgentId, session);
    } catch {
      throw new Error('No se pudo consultar el historial de sesiones de la tarea.');
    }
    if (!observedAt || !(Date.parse(observedAt) > Date.parse(handoff.createdAt))) {
      throw new Error('[handoff:unknown-session] Se requiere una sesión de destino de esta tarea y proyecto posterior a la creación del relevo.');
    }
    return observedAt;
  }

  private async registerDelivery(state: PersistedCollaborationState, handoff: ConfirmedHandoff,
    sessionId?: string | null, receiptPath?: string | null) {
    const check = await this.checkWrite(handoff.projectId, handoff.taskId);
    if (check.uncertain) {
      handoff.status = 'blocked-uncertain-write';
      handoff.uncertainWritePending = true;
      handoff.uncertainWriteDetail = check.detail;
      handoff.updatedAt = this.now().toISOString();
      this.saveState(state);
      throw new Error('[handoff:uncertain-write] ' + check.detail);
    }
    const now = this.now().toISOString();
    const session = sessionId?.trim();
    if (session && receiptPath?.trim()) throw new Error('Selecciona una sola forma de acreditar la entrega.');
    if (session) {
      const observedAt = await this.destinationSession(handoff, session);
      if (handoff.deliveryReceipt?.kind === 'manual') handoff.priorDeclaration = handoff.deliveryReceipt;
      handoff.linkedSessions.push({ agentId: handoff.toAgentId, sessionId: session, role: 'continuation', linkedAt: now });
      handoff.deliveryReceipt = { kind: 'session', reference: session, observedAt };
      handoff.status = 'dispatched';
      handoff.dispatchedAt = now;
    } else {
      const root = this.projectMap().get(handoff.projectId)?.root;
      const path = receiptPath?.trim();
      if (!root || !path || isAbsolute(path)) throw new Error('[handoff:missing-receipt] Vincula la sesión de destino o un acuse JSON relativo al proyecto.');
      const bytes = readBoundedProjectFile(root, path, 16 * 1024);
      const receipt = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      if (!receipt || receipt.handoffId !== handoff.id || receipt.projectId !== handoff.projectId ||
          receipt.taskId !== handoff.taskId || receipt.toAgentId !== handoff.toAgentId ||
          typeof receipt.receivedBy !== 'string' || !receipt.receivedBy.trim() || receipt.receivedBy.length > 120) {
        throw new Error('[handoff:invalid-receipt] El acuse requiere relevo, proyecto, tarea, agente de destino y receptor coincidentes.');
      }
      handoff.deliveryReceipt = { kind: 'manual', declaration: manualReceiptLabel, reference: path, receivedBy: receipt.receivedBy.trim(),
        sha256: createHash('sha256').update(bytes).digest('hex') };
    }
    delete handoff.deliveryPendingReason;
    handoff.updatedAt = now;
  }

  async confirmHandoff(
    input: ConfirmHandoffInput & { manualReceiptPath?: string },
  ): Promise<{ snapshot: CollaborationSnapshot; handoff: HandoffRecord }> {
    this.assertNotUntrusted(input.authority);
    return this.withStateLock(async () => {
      const state = await this.loadState();
      const handoff = state.handoffs.find(h => h.id === input.handoffId?.trim());
      if (!handoff) {
        throw new Error(`[handoff:not-found] Relevo no encontrado: ${String(input.handoffId)}`);
      }
      if (handoff.uncertainWritePending || handoff.status === 'blocked-uncertain-write') {
        throw new Error(
          '[handoff:uncertain-write] La escritura previa tiene estado incierto; reconcilia antes de transferir la tarea.',
        );
      }
      if (handoff.status !== 'draft') {
        throw new Error(`[handoff:invalid-state] El relevo ya se encuentra en estado ${handoff.status}.`);
      }

      await this.registerDelivery(state, handoff, input.toSessionId, input.manualReceiptPath);
      this.saveState(state);
      return {
        snapshot: await this.toSnapshot(state),
        handoff: structuredClone(handoff),
      };
    });
  }

  async resolveDecision(
    input: ResolveDecisionInput,
  ): Promise<{ snapshot: CollaborationSnapshot; receipt: DecisionReceipt }> {
    this.assertNotUntrusted(input.authority);
    const decidedBy = input.decidedBy?.trim().slice(0, 120) || 'usuario';
    const note = input.note?.trim().slice(0, 500) || null;

    return this.withStateLock(async () => {
      const state = await this.loadState();
      const pending = await this.collectPendingDecisions(state);
      const item = pending.find(p => p.id === input.itemId && p.kind === input.kind);
      if (!item) {
        throw new Error(`[decisions:not-found] Decisión pendiente no encontrada (${input.kind}:${input.itemId}).`);
      }
      if (item.reviewedVersionTag !== input.expectedVersionTag) {
        throw new Error(
          '[decisions:stale-version] El entregable o evidencia cambió desde que abriste esta tarjeta; revisa la versión actual antes de decidir.',
        );
      }
      if (!item.allowedActions.includes(input.action)) {
        throw new Error(`[decisions:invalid-action] La acción "${input.action}" no aplica a ${item.kind}.`);
      }

      if (item.kind === 'workflow-gate') {
        await this.options.workflowStudio.approveStepGate({
          runId: item.id,
          stepId: item.stepId!,
          approvedBy: decidedBy,
          expectedVersionTag: item.reviewedVersionTag,
          authority: input.authority,
        });
      } else if (item.kind === 'egm-approval') {
        await this.options.workflowStudio.decideEgmRun({
          egmRunId: item.id,
          expectedVersionTag: item.reviewedVersionTag,
          decision: input.action === 'approve' ? 'approved' : 'rejected',
          decidedBy,
          ...(note ? { note } : {}),
          authority: input.authority,
        });
      } else if (item.kind === 'parallel-comparison') {
        await this.options.workflowStudio.chooseComparisonBranch({
          comparisonId: item.id,
          expectedVersionTag: item.reviewedVersionTag,
          chosenSlot: input.action === 'choose-A' ? 'A' : 'B',
          ...(note ? { decisionNote: note } : {}),
        });
      } else if (item.kind === 'handoff-confirm') {
        const handoff = state.handoffs.find(h => h.id === item.id);
        if (!handoff) throw new Error(`[decisions:not-found] Relevo ${item.id} no encontrado.`);
        if (input.action === 'approve') {
          if (handoff.uncertainWritePending || handoff.status === 'blocked-uncertain-write') {
            throw new Error('[handoff:uncertain-write] Reconcilia la escritura pendiente antes de confirmar.');
          }
          await this.registerDelivery(state, handoff, null, note);
        } else {
          handoff.status = 'cancelled';
          handoff.updatedAt = this.now().toISOString();
        }
      } else if (item.kind === 'team-report') {
        // Ambas entradas deciden sobre el informe del verificador, incluida la deriva que documenta.
        // La decisión humana no modifica el sello de las fuentes ni los veredictos de los criterios.
        if (!this.options.resolveTeamDecision) {
          throw new Error('[decisions:team-unavailable] El coordinador de equipo no está conectado.');
        }
        await this.options.resolveTeamDecision({
          itemId: item.id,
          action: input.action === 'approve' ? 'approve' : 'reject',
          decidedBy,
          ...(note ? { note } : {}),
          authority: input.authority,
        });
      }

      const receipt: DecisionReceipt = {
        id: `drcpt-${Date.now()}-${randomUUID().slice(0, 6)}`,
        itemId: item.id,
        kind: item.kind,
        projectId: item.projectId,
        action: input.action,
        decidedBy,
        note: item.kind === 'handoff-confirm' && input.action === 'approve' ? manualReceiptLabel + ' · ' + note : note,
        reviewedVersionTag: item.reviewedVersionTag,
        decidedAt: this.now().toISOString(),
      };
      state.decisionHistory.unshift(receipt);
      this.saveState(state);
      return {
        snapshot: await this.toSnapshot(state),
        receipt: structuredClone(receipt),
      };
    });
  }

  async inspectMcpBridges(projectRoot?: string): Promise<McpBridgeInspection> {
    const defaultSrcDir = resolve(dirname(this.dataRoot), '..', 'packages', 'mcp-bridges', 'src');
    const bridgesDir = resolve(this.options.mcpBridgesSrcDir || defaultSrcDir);
    const missingFiles = REQUIRED_MCP_FILES.filter(name => !existsSync(join(bridgesDir, name)));
    const policyModulePresent = existsSync(join(bridgesDir, 'bridge-policy.mjs'));
    const requiredModulesPresent = missingFiles.length === 0;

    let safeProject = '<PROYECTO>';
    if (typeof projectRoot === 'string' && projectRoot.trim()) {
      const trimmed = projectRoot.trim();
      if (!trimmed.includes('\0') && isAbsolute(trimmed) && !/^[/\\]{2}/.test(trimmed)) {
        safeProject = resolve(trimmed);
      }
    }

    const probeRoot = mkdtempSync(join(tmpdir(), 'arconte-mcp-probe-'));
    const servers: McpBridgePingCheck[] = [];
    try {
      const serverSpecs: Array<{
        serverId: 'codex-local' | 'claude-code-local' | 'antigravity-local';
        file: string;
      }> = [
        { serverId: 'codex-local', file: 'codex-mcp-server.mjs' },
        { serverId: 'claude-code-local', file: 'claude-code-mcp-server.mjs' },
        { serverId: 'antigravity-local', file: 'antigravity-mcp-server.mjs' },
      ];

      const minimalEnv = buildCleanChildEnv({
        allowedKeys: ['SystemRoot', 'PATH'],
        extraEnv: {
          HOME: probeRoot, USERPROFILE: probeRoot, APPDATA: probeRoot,
          LOCALAPPDATA: probeRoot, TEMP: probeRoot, TMP: probeRoot,
        },
      });

      const node = (this.options.findNode ?? findUserNode)();
      const deadline = AbortSignal.timeout(5000);
      const results = await Promise.all(serverSpecs.map(async (spec): Promise<McpBridgePingCheck> => {
        const scriptPath = join(bridgesDir, spec.file);
        if (!existsSync(scriptPath)) {
          return {
            serverId: spec.serverId,
            scriptPath,
            exists: false,
            pingOk: false,
            version: null,
            tools: [],
            error: `Falta ${spec.file}`,
          };
        }
        if (!node) {
          return {
            serverId: spec.serverId,
            scriptPath,
            exists: true,
            pingOk: false,
            version: null,
            tools: [],
            error: `${NODE_NOT_FOUND} Instálalo para usar este puente desde tu cliente.`,
          };
        }
        try {
          const payload = [
            JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
            JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
            JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'bridge_ping', arguments: {} } }),
          ].join('\n') + '\n';
          const stdout = await new Promise<string>((resolveOutput, reject) => {
            const child = execFile(node, [scriptPath], {
              cwd: probeRoot, env: minimalEnv, encoding: 'utf8', windowsHide: true,
              signal: deadline, killSignal: 'SIGKILL', maxBuffer: 256 * 1024,
            }, (error, output) => error ? reject(error) : resolveOutput(output));
            child.stdin?.on('error', () => { /* El cierre del hijo resuelve execFile. */ });
            child.stdin?.end(payload);
          });
          const messages = stdout
            .trim()
            .split(/\r?\n/)
            .filter(Boolean)
            .map(line => JSON.parse(line) as { result?: Record<string, unknown> });
          const initInfo = (messages[0]?.result?.serverInfo ?? {}) as { version?: string };
          const listTools = Array.isArray(messages[1]?.result?.tools)
            ? (messages[1]!.result!.tools as Array<{ name?: string }>).map(t => String(t.name ?? '')).filter(Boolean)
            : [];
          const pingText = Array.isArray(messages[2]?.result?.content)
            ? String((messages[2]!.result!.content as Array<{ text?: string }>)[0]?.text ?? '')
            : '';
          return {
            serverId: spec.serverId,
            scriptPath,
            exists: true,
            pingOk: pingText.includes('ARCONTE_OK'),
            version: typeof initInfo.version === 'string' ? initInfo.version : null,
            tools: listTools,
            error: pingText.includes('ARCONTE_OK') ? null : 'Respuesta inesperada de bridge_ping.',
          };
        } catch (err) {
          return {
            serverId: spec.serverId,
            scriptPath,
            exists: true,
            pingOk: false,
            version: null,
            tools: [],
            error: (err instanceof Error ? err.message : String(err)).slice(0, 240),
          };
        }
      }));
      servers.push(...results);
    } finally {
      await rm(probeRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    }

    const pingOnlyJson = JSON.stringify(
      {
        mcpServers: {
          'codex-local': { command: 'node', args: [join(bridgesDir, 'codex-mcp-server.mjs')] },
          'claude-code-local': { command: 'node', args: [join(bridgesDir, 'claude-code-mcp-server.mjs')] },
        },
      },
      null,
      2,
    );
    const readOnlyProjectJson = JSON.stringify(
      {
        mcpServers: {
          'codex-local': {
            command: 'node',
            args: [
              join(bridgesDir, 'codex-mcp-server.mjs'),
              '--allow-project-data',
              '--project-root',
              safeProject,
              '--access',
              'read-only',
            ],
          },
          'claude-code-local': {
            command: 'node',
            args: [
              join(bridgesDir, 'claude-code-mcp-server.mjs'),
              '--allow-project-data',
              '--project-root',
              safeProject,
              '--access',
              'read-only',
            ],
          },
        },
      },
      null,
      2,
    );
    const readWriteMailboxJson = JSON.stringify(
      {
        mcpServers: {
          'antigravity-local': {
            command: 'node',
            args: [
              join(bridgesDir, 'antigravity-mcp-server.mjs'),
              '--allow-project-data',
              '--project-root',
              safeProject,
              '--access',
              'read-write',
              '--mailbox-as',
              'codex',
            ],
          },
        },
      },
      null,
      2,
    );

    return {
      bridgesDir,
      policyModulePresent,
      requiredModulesPresent,
      missingFiles: [...missingFiles],
      servers,
      snippets: {
        pingOnlyJson,
        readOnlyProjectJson,
        readWriteMailboxJson,
      },
    };
  }
}
