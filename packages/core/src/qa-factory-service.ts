import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { AGENT_IDS } from '../../contracts/src/agent.ts';
import {
  assertNoSymlinkSegments,
  hashAndReadBoundedFileByFd,
  hashBoundedFileByFd,
  isPathWithinRoot,
  readBoundedFileByFd,
} from './security-primitives.ts';
import type { PolicyAgentId } from '../../contracts/src/policy-broker.ts';
import {
  qaOutcomes,
  type CheckDeliverableCoherenceInput,
  type CreateQaPlanInput,
  type DeliverableCoherenceIssue,
  type DeliverableCoherenceReport,
  type DisagreementVerdict,
  type EvaluateQaAcceptanceGateInput,
  type ExecuteQaPlanInput,
  type OpenDisagreementInput,
  type OpenQaRepairCycleInput,
  type QaAcceptanceGateResult,
  type QaCheckExecutor,
  type QaCriterion,
  type QaDisagreement,
  type QaEvidenceRecord,
  type QaFactoryApi,
  type QaFactorySnapshot,
  type QaOutcome,
  type QaPlan,
  type QaRepairCycle,
  type QaRunRecord,
  type RecordQaEvidenceInput,
  type RecordQaRepairAttemptInput,
  type ResolveDisagreementInput,
  type RunQaRepairCycleInput,
  type RunQaRepairCycleResult,
} from '../../contracts/src/qa.ts';
import {
  assertPlainDirectory,
  assertPlainFile,
  maxProjectStateBytes,
  readAcpWorkspaceSources,
  writeProjectState,
} from '../../storage/src/acp-workspace-store.ts';
import type { WorkflowProjectInfo } from './workflow-studio-service.ts';
import { normalizeQaWatchedFiles } from './qa-runner.ts';
import {
  appendQaEvidence,
  evaluateQaAcceptanceGate,
  openQaRepairCycle,
  performQaPlanRun,
  recordQaRepairAttempt,
  refreshPlanEvidence,
  runQaRepairCycle,
  validateArtifactSha256s,
  validateEvidenceLabels,
  validateQaFingerprint,
  validateQaRevisionLabel,
  type PersistedQaFactoryState,
  type QaRunnerHost,
} from './qa-plan-runner.ts';

const OUTCOME_SET = new Set<QaOutcome>(qaOutcomes);
const VALID_AGENTS = new Set<PolicyAgentId>(AGENT_IDS);
const DISAGREEMENT_VERDICTS = new Set<DisagreementVerdict>([
  'A',
  'B',
  'both-refuted',
  'inconclusive',
]);
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/;
const MAX_COHERENCE_FILE_BYTES = 1024 * 1024;
const MAX_COHERENCE_HASH_BYTES = 64 * 1024 * 1024;
const activeExecutions = new Map<string, Promise<void>>();

export interface QaFactoryServiceOptions {
  getProjects?: () => readonly WorkflowProjectInfo[];
  now?: () => Date;
  checkExecutor?: QaCheckExecutor;
  allowedCommands?: readonly string[];
}

function stripFencedCode(markdown: string): string {
  const out: string[] = [];
  let inFence = false;
  for (const line of markdown.replace(/\r\n|\r/g, '\n').split('\n')) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (!inFence) out.push(line);
  }
  return out.join('\n');
}

function extractDeclaredVersion(relPath: string, content: string): string | null {
  const ext = extname(relPath).toLowerCase();
  if (ext === '.json') {
    try {
      const parsed = JSON.parse(content) as { version?: unknown };
      if (typeof parsed?.version === 'string' && SEMVER_RE.test(parsed.version.trim())) {
        return parsed.version.trim();
      }
    } catch {
      return null;
    }
    return null;
  }

  if (ext === '.md' || ext === '.markdown' || ext === '.txt') {
    const normalized = content.replace(/\r\n|\r/g, '\n');
    const frontmatter = /^---\n([\s\S]*?)\n---/.exec(normalized);
    if (frontmatter?.[1]) {
      const fmVersion = /^version:\s*["']?(\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?)["']?\s*$/m.exec(
        frontmatter[1],
      );
      if (fmVersion?.[1]) return fmVersion[1];
    }
    const labelMatch =
      /^(?:[-*]\s*)?(?:\*\*)?(?:versi[oó]n|appVersion)(?::\*\*|\*\*:|:)\s*(?:\*\*)?v?(\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?)(?:\*\*)?(?:\s|$)/im.exec(
        stripFencedCode(normalized),
      );
    if (labelMatch?.[1]) return labelMatch[1];
  }
  return null;
}

function resolveProjectRelativePath(projectRoot: string, rawRelative: string): { absPath: string; relPath: string } {
  const raw = rawRelative?.trim();
  if (!raw || raw.includes('\0') || raw.includes(':') || isAbsolute(raw)) {
    throw new Error(
      `[qa-factory:unsafe-path] Ruta relativa inválida fuera del proyecto: ${String(rawRelative)}`,
    );
  }
  const segments = raw.replaceAll('\\', '/').split('/').filter(Boolean);
  if (segments.length === 0 || segments.some(seg => seg === '.' || seg === '..')) {
    throw new Error(
      `[qa-factory:unsafe-path] La ruta "${rawRelative}" no puede contener "." ni "..".`,
    );
  }
  const absPath = resolve(projectRoot, ...segments);
  assertNoSymlinkSegments(absPath, { allowMissingSuffix: true });
  if (!isPathWithinRoot(projectRoot, absPath)) {
    throw new Error(`[qa-factory:unsafe-path] La ruta "${rawRelative}" queda fuera del proyecto.`);
  }
  if (existsSync(absPath)) {
    const stat = lstatSync(absPath);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error(
        `[qa-factory:symlink-rejected] El entregable debe ser un archivo regular sin enlaces simbólicos: ${segments.join('/')}`,
      );
    }
  }
  return { absPath, relPath: segments.join('/') };
}

export class QaFactoryService implements QaFactoryApi {
  readonly dataRoot: string;
  readonly statePath: string;
  private readonly options: QaFactoryServiceOptions;
  private readonly now: () => Date;

  constructor(dataRoot: string, options: QaFactoryServiceOptions = {}) {
    if (!dataRoot || !isAbsolute(dataRoot)) {
      throw new Error('QaFactoryService requiere una ruta dataRoot absoluta.');
    }
    this.dataRoot = dataRoot;
    this.options = options;
    this.now = options.now ?? (() => new Date());
    this.statePath = join(dataRoot, 'qa', 'qa-factory-v1.json');
  }

  private loadState(): PersistedQaFactoryState {
    assertPlainDirectory(this.dataRoot);
    const dir = join(this.dataRoot, 'qa');
    assertNoSymlinkSegments(this.statePath, { allowMissingSuffix: true });
    if (existsSync(dir)) assertPlainDirectory(dir);
    assertPlainFile(this.statePath);

    if (!existsSync(this.statePath)) {
      const empty: PersistedQaFactoryState = {
        version: 1,
        updatedAt: this.now().toISOString(),
        plans: [],
        evidence: [],
        coherenceReports: [],
        disagreements: [],
        runs: [],
        repairCycles: [],
        repairTasks: [],
        executionTargets: {},
        staleEvidence: {},
      };
      mkdirSync(dir, { recursive: true });
      writeProjectState(this.statePath, empty);
      return empty;
    }

    const stored = readBoundedFileByFd(this.statePath, maxProjectStateBytes, { projectRoot: this.dataRoot });
    const parsed = JSON.parse(stored.toString('utf8')) as Partial<PersistedQaFactoryState>;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.plans) || !Array.isArray(parsed.evidence)) {
      throw new Error('El estado de QA Factory guardado es incompatible; se conserva sin modificar.');
    }
    return {
      version: 1,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : this.now().toISOString(),
      plans: parsed.plans,
      evidence: parsed.evidence,
      coherenceReports: Array.isArray(parsed.coherenceReports) ? parsed.coherenceReports : [],
      disagreements: Array.isArray(parsed.disagreements) ? parsed.disagreements : [],
      runs: parsed.runs ?? [],
      repairCycles: parsed.repairCycles ?? [],
      repairTasks: parsed.repairTasks ?? [],
      executionTargets: parsed.executionTargets ?? {},
      staleEvidence: parsed.staleEvidence ?? {},
    };
  }

  private toSnapshot(state: PersistedQaFactoryState, projectId?: string): QaFactorySnapshot {
    const planIds = projectId
      ? new Set(state.plans.filter(p => p.projectId === projectId).map(p => p.id))
      : null;
    return structuredClone({
      statePath: this.statePath,
      updatedAt: state.updatedAt,
      plans: projectId ? state.plans.filter(p => p.projectId === projectId) : state.plans,
      evidence: state.evidence.filter(e => !planIds || planIds.has(e.planId)).map(evidence => {
        const staleReason = state.staleEvidence[evidence.id];
        return staleReason ? { ...evidence, stale: true, staleReason, satisfiesCriterion: false } : evidence;
      }),
      coherenceReports: projectId
        ? state.coherenceReports.filter(r => r.projectId === projectId)
        : state.coherenceReports,
      disagreements: projectId
        ? state.disagreements.filter(d => d.projectId === projectId)
        : state.disagreements,
      runs: state.runs.filter(run => !planIds || planIds.has(run.planId)),
      repairCycles: state.repairCycles.filter(cycle => !planIds || planIds.has(cycle.planId)),
      repairTasks: state.repairTasks.filter(task => !planIds || planIds.has(task.planId)),
    });
  }

  private saveState(state: PersistedQaFactoryState): QaFactorySnapshot {
    state.updatedAt = this.now().toISOString();
    const dir = join(this.dataRoot, 'qa');
    mkdirSync(dir, { recursive: true });
    assertPlainDirectory(dir);
    writeProjectState(this.statePath, state);
    return this.toSnapshot(state);
  }

  private resolveProjectRoot(projectId: string, explicitRoot?: string): string {
    const candidate = explicitRoot?.trim();
    if (candidate) {
      if (!isAbsolute(candidate) || candidate.includes('\0')) {
        throw new Error('La carpeta del proyecto debe ser una ruta absoluta.');
      }
      const resolved = resolve(candidate);
      assertPlainDirectory(resolved);
      return resolved;
    }
    const custom = this.options.getProjects?.() ?? [];
    const fromCustom = custom.find(p => p.id === projectId && p.root);
    if (fromCustom?.root) {
      const resolved = resolve(fromCustom.root);
      assertPlainDirectory(resolved);
      return resolved;
    }
    try {
      const acp = readAcpWorkspaceSources(this.dataRoot).projects.find(p => p.id === projectId);
      if (acp?.root) {
        const resolved = resolve(acp.root);
        assertPlainDirectory(resolved);
        return resolved;
      }
    } catch {
      /* Fallback to explicit error below. */
    }
    throw new Error(`No se encontró una carpeta raíz válida para el proyecto ${projectId}.`);
  }

  async getSnapshot(projectId?: string): Promise<QaFactorySnapshot> {
    const state = this.loadState();
    let changed = false;
    const host = this.runnerHost();
    for (const plan of state.plans) {
      if (!projectId || plan.projectId === projectId) {
        changed = refreshPlanEvidence(state, plan, host) || changed;
      }
    }
    if (changed) this.saveState(state);
    return this.toSnapshot(state, projectId);
  }

  async createQaPlan(input: CreateQaPlanInput): Promise<{ snapshot: QaFactorySnapshot; plan: QaPlan }> {
    const projectId = input.projectId?.trim();
    const objective = input.objective?.trim();
    if (!projectId) throw new Error('Indica el proyecto del plan de QA.');
    if (!objective || objective.length > 500) {
      throw new Error('Indica un objetivo válido (1–500 caracteres) para el plan de QA.');
    }
    if (!Array.isArray(input.criteria) || input.criteria.length === 0) {
      throw new Error('El plan de QA debe definir al menos un criterio verificable.');
    }

    const seenIds = new Set<string>();
    const criteria: QaCriterion[] = input.criteria.map((raw, idx) => {
      const id = raw.id?.trim() || `crit-${idx + 1}`;
      if (!/^[a-zA-Z0-9._-]+$/.test(id) || id.length > 80) {
        throw new Error(`Identificador de criterio inválido: ${String(raw.id)}`);
      }
      if (seenIds.has(id)) {
        throw new Error(`Criterio duplicado en el plan de QA: ${id}`);
      }
      seenIds.add(id);

      const title = raw.title?.trim();
      const method = raw.verificationMethod?.trim();
      if (!title || title.length > 240) {
        throw new Error(`Título inválido en criterio ${id}.`);
      }
      if (!method || method.length > 300) {
        throw new Error(`Indica un método de verificación claro en el criterio ${id}.`);
      }

      return {
        id,
        title,
        verificationMethod: method,
        requiredCommand: raw.requiredCommand?.trim() || null,
        satisfied: false,
        latestOutcome: null,
        latestRunId: null,
        evidenceCount: 0,
        updatedAt: null,
        ...(raw.mandatory !== undefined && { mandatory: raw.mandatory }),
        ...(raw.commandArgs !== undefined && { commandArgs: [...raw.commandArgs] }),
        ...(raw.watchedFiles !== undefined && { watchedFiles: normalizeQaWatchedFiles(raw.watchedFiles) }),
        ...(raw.targetRevision !== undefined && { targetRevision: validateQaRevisionLabel(raw.targetRevision, 'revisión') }),
        ...(raw.targetVersion !== undefined && { targetVersion: validateQaRevisionLabel(raw.targetVersion, 'versión') }),
        ...(raw.targetFingerprintSha256 !== undefined && { targetFingerprintSha256: validateQaFingerprint(raw.targetFingerprintSha256) }),
      };
    });

    const nowIso = this.now().toISOString();
    const plan: QaPlan = {
      id: `qaplan-${Date.now()}-${randomUUID().slice(0, 6)}`,
      projectId,
      taskId: input.taskId?.trim() || null,
      objective,
      criteria,
      overallStatus: 'pending',
      satisfiedCount: 0,
      totalCount: criteria.length,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const state = this.loadState();
    state.plans.unshift(plan);
    const snapshot = this.saveState(state);
    return { snapshot, plan: structuredClone(plan) };
  }

  async recordQaEvidence(
    input: RecordQaEvidenceInput,
  ): Promise<{ snapshot: QaFactorySnapshot; evidence: QaEvidenceRecord; plan: QaPlan }> {
    if (!OUTCOME_SET.has(input.outcome)) {
      throw new Error(`Resultado de QA inválido: ${String(input.outcome)}`);
    }
    const runId = input.runId?.trim();
    const snapshotText = input.snapshot?.trim();
    validateEvidenceLabels(runId, snapshotText);

    const state = this.loadState();
    const plan = state.plans.find(p => p.id === input.planId);
    if (!plan) throw new Error(`Plan de QA no encontrado: ${input.planId}`);
    const criterion = plan.criteria.find(c => c.id === input.criterionId);
    if (!criterion) throw new Error(`Criterio de QA no encontrado: ${input.criterionId}`);

    const artifactSha256s = validateArtifactSha256s(input.artifactSha256s);

    const artifactIds = Array.isArray(input.artifactIds)
      ? input.artifactIds.map(id => id.trim()).filter(Boolean)
      : Object.keys(artifactSha256s);

    // Strict verification rule: ONLY `passed` satisfies a criterion.
    const satisfiesCriterion = input.outcome === 'passed';
    const nowIso = this.now().toISOString();

    const evidence: QaEvidenceRecord = {
      id: `qaev-${Date.now()}-${randomUUID().slice(0, 6)}`,
      schemaVersion: 1,
      planId: plan.id,
      criterionId: criterion.id,
      runId,
      caseId: criterion.id,
      snapshot: snapshotText,
      outcome: input.outcome,
      artifactIds,
      command: input.command?.trim() || null,
      outputExcerpt: input.outputExcerpt?.trim().slice(0, 8000) || null,
      artifactSha256s,
      recordedAt: nowIso,
      satisfiesCriterion,
    };

    const host = this.runnerHost();
    appendQaEvidence(state, plan, criterion, evidence);
    refreshPlanEvidence(state, plan, host);
    const snapshot = this.saveState(state);
    return {
      snapshot,
      evidence: snapshot.evidence.find(item => item.id === evidence.id)!,
      plan: structuredClone(plan),
    };
  }

  private withExecution<T>(work: () => Promise<T> | T): Promise<T> {
    const key = process.platform === 'win32' ? resolve(this.statePath).toLowerCase() : resolve(this.statePath);
    const result = (activeExecutions.get(key) ?? Promise.resolve()).then(work);
    const tail = result.then(() => undefined, () => undefined);
    activeExecutions.set(key, tail);
    return result.finally(() => {
      if (activeExecutions.get(key) === tail) activeExecutions.delete(key);
    });
  }

  private registeredProjectRoot(projectId: string): string | undefined {
    const configured = this.options.getProjects?.().find(project => project.id === projectId)?.root;
    if (configured) return configured;
    try {
      return readAcpWorkspaceSources(this.dataRoot).projects.find(project => project.id === projectId)?.root ?? undefined;
    } catch {
      return undefined;
    }
  }

  private runnerHost(): QaRunnerHost {
    return {
      loadState: () => this.loadState(),
      saveState: state => this.saveState(state),
      toSnapshot: (state, projectId) => this.toSnapshot(state, projectId),
      registeredProjectRoot: projectId => this.registeredProjectRoot(projectId),
      now: () => this.now(),
      ...(this.options.checkExecutor ? { defaultCheckExecutor: this.options.checkExecutor } : {}),
      ...(this.options.allowedCommands ? { allowedCommands: this.options.allowedCommands } : {}),
    };
  }

  executeQaPlan(input: ExecuteQaPlanInput): Promise<{ snapshot: QaFactorySnapshot; run: QaRunRecord; plan: QaPlan }> {
    return this.withExecution(() => performQaPlanRun(this.runnerHost(), input));
  }

  evaluateAcceptanceGate(
    input: EvaluateQaAcceptanceGateInput,
  ): Promise<{ snapshot: QaFactorySnapshot; gate: QaAcceptanceGateResult; plan: QaPlan }> {
    return this.withExecution(() => evaluateQaAcceptanceGate(this.runnerHost(), input));
  }

  openRepairCycle(input: OpenQaRepairCycleInput): Promise<{ snapshot: QaFactorySnapshot; cycle: QaRepairCycle }> {
    return this.withExecution(() => openQaRepairCycle(this.runnerHost(), input));
  }

  recordRepairAttempt(
    input: RecordQaRepairAttemptInput,
  ): Promise<{ snapshot: QaFactorySnapshot; cycle: QaRepairCycle; plan: QaPlan }> {
    return this.withExecution(() => recordQaRepairAttempt(this.runnerHost(), input));
  }

  runRepairCycle(input: RunQaRepairCycleInput): Promise<RunQaRepairCycleResult> {
    return this.withExecution(() => runQaRepairCycle(this.runnerHost(), input));
  }

  async checkDeliverableCoherence(
    input: CheckDeliverableCoherenceInput,
  ): Promise<{ snapshot: QaFactorySnapshot; report: DeliverableCoherenceReport }> {
    const projectId = input.projectId?.trim();
    if (!projectId) throw new Error('Indica el proyecto para verificar coherencia entre entregables.');
    if (!Array.isArray(input.expectedFiles) || input.expectedFiles.length === 0) {
      throw new Error('Indica al menos un archivo esperado para comprobar coherencia.');
    }

    const projectRoot = this.resolveProjectRoot(projectId, input.projectRoot);
    const issues: DeliverableCoherenceIssue[] = [];
    const declaredVersions: Record<string, string> = {};
    const expectedVersions = new Map<string, string>();

    for (const expected of input.expectedFiles) {
      const { absPath, relPath } = resolveProjectRelativePath(projectRoot, expected.relativePath);
      if (expected.expectedVersion?.trim()) {
        expectedVersions.set(relPath, expected.expectedVersion.trim());
      }

      if (!existsSync(absPath)) {
        issues.push({
          kind: 'missing-file',
          severity: 'high',
          relativePath: relPath,
          detail: `Archivo esperado faltante en disco: ${relPath}.`,
        });
        continue;
      }

      const ext = extname(relPath).toLowerCase();
      const isTextual = ['.md', '.markdown', '.txt', '.json'].includes(ext);
      const expectedHex = expected.expectedSha256?.trim().toLowerCase() || null;
      let actualHex: string | null = null;
      let content: string | null = null;

      const hashLargeDeliverable = (): string => {
        try {
          return hashBoundedFileByFd(absPath, MAX_COHERENCE_HASH_BYTES, { projectRoot }).sha256;
        } catch (hashError) {
          if ((hashError as NodeJS.ErrnoException).code === 'ERR_FILE_TOO_LARGE') {
            throw new Error(
              `[qa-factory:file-too-large] El entregable ${relPath} supera el límite de ${MAX_COHERENCE_HASH_BYTES} bytes para verificar SHA-256.`,
              { cause: hashError },
            );
          }
          throw hashError;
        }
      };

      if (isTextual) {
        try {
          const file = hashAndReadBoundedFileByFd(absPath, MAX_COHERENCE_FILE_BYTES, { projectRoot });
          actualHex = file.sha256;
          content = file.content.toString('utf8');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ERR_FILE_TOO_LARGE') throw error;
          if (expectedHex) {
            actualHex = hashLargeDeliverable();
          }
        }
      } else if (expectedHex) {
        actualHex = hashLargeDeliverable();
      } else {
        const stat = lstatSync(absPath);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
          throw new Error(`[qa-factory:unsafe-path] El entregable ${relPath} debe ser un archivo regular único.`);
        }
      }

      if (expectedHex) {
        if (actualHex !== expectedHex) {
          issues.push({
            kind: 'hash-drift',
            severity: 'high',
            relativePath: relPath,
            detail: `Deriva SHA-256 en ${relPath}: esperado ${expectedHex.slice(0, 12)}, actual ${(actualHex ?? '').slice(0, 12)}.`,
          });
        }
      }

      if (content === null) continue;
      const declared = extractDeclaredVersion(relPath, content);
      if (declared) {
        declaredVersions[relPath] = declared;
      }

      const wantedVersion = expectedVersions.get(relPath);
      if (wantedVersion && declared !== wantedVersion) {
        issues.push({
          kind: 'version-divergence',
          severity: 'high',
          relativePath: relPath,
          declaredVersion: declared ?? 'ausente',
          detail: `Versión declarada en ${relPath} (${declared ?? 'ausente'}) difiere de la esperada (${wantedVersion}).`,
        });
      }

      if (ext === '.md' || ext === '.markdown') {
        const prose = stripFencedCode(content);
        const linkRe = /\[[^\]]*\]\(([^)\s]+)\)/g;
        for (const match of prose.matchAll(linkRe)) {
          const rawHref = match[1]!;
          if (/^(?:https?:|mailto:|data:|file:|#)/i.test(rawHref)) continue;
          const cleanHref = rawHref.split('#')[0]!.split('?')[0]!.trim();
          if (!cleanHref) continue;

          const targetAbs = resolve(dirname(absPath), cleanHref);
          if (!isPathWithinRoot(projectRoot, targetAbs)) {
            issues.push({
              kind: 'broken-markdown-link',
              severity: 'high',
              relativePath: relPath,
              targetRef: rawHref,
              detail: `Enlace Markdown en ${relPath} apunta fuera del proyecto: ${rawHref}.`,
            });
            continue;
          }

          let symlinkBlocked = false;
          try {
            assertNoSymlinkSegments(targetAbs, { allowMissingSuffix: true });
          } catch {
            symlinkBlocked = true;
          }
          if (symlinkBlocked) {
            issues.push({
              kind: 'broken-markdown-link',
              severity: 'high',
              relativePath: relPath,
              targetRef: rawHref,
              detail: `Enlace Markdown en ${relPath} apunta a un enlace simbólico bloqueado: ${rawHref}.`,
            });
            continue;
          }

          if (!existsSync(targetAbs)) {
            issues.push({
              kind: 'broken-markdown-link',
              severity: 'high',
              relativePath: relPath,
              targetRef: rawHref,
              detail: `Enlace Markdown roto en ${relPath}: no existe "${rawHref}".`,
            });
          }
        }
      }
    }

    const versionEntries = Object.entries(declaredVersions);
    const uniqueVersions = new Set(versionEntries.map(([, ver]) => ver));
    if (uniqueVersions.size > 1) {
      const counts = new Map<string, number>();
      for (const [, ver] of versionEntries) {
        counts.set(ver, (counts.get(ver) ?? 0) + 1);
      }
      const baselineVersion = [...counts.entries()].sort(
        (a, b) => b[1] - a[1] || b[0].localeCompare(a[0]),
      )[0]![0];

      for (const [relPath, ver] of versionEntries) {
        if (ver === baselineVersion) continue;
        const alreadyFlagged = issues.some(
          issue => issue.kind === 'version-divergence' && issue.relativePath === relPath,
        );
        if (!alreadyFlagged) {
          issues.push({
            kind: 'version-divergence',
            severity: 'high',
            relativePath: relPath,
            declaredVersion: ver,
            detail: `Divergencia de versión en ${relPath}: declara ${ver} frente a ${baselineVersion}.`,
          });
        }
      }
    }

    const report: DeliverableCoherenceReport = {
      id: `qacoh-${Date.now()}-${randomUUID().slice(0, 6)}`,
      projectId,
      projectRoot,
      checkedAt: this.now().toISOString(),
      checkedFiles: input.expectedFiles.length,
      coherent: issues.length === 0,
      declaredVersions,
      issues,
    };

    const state = this.loadState();
    state.coherenceReports.unshift(report);
    const snapshot = this.saveState(state);
    return { snapshot, report: structuredClone(report) };
  }

  async openDisagreement(
    input: OpenDisagreementInput,
  ): Promise<{ snapshot: QaFactorySnapshot; disagreement: QaDisagreement }> {
    const projectId = input.projectId?.trim();
    const topic = input.topic?.trim();
    const verificationRule = input.verificationRule?.trim();
    if (!projectId) throw new Error('Indica el proyecto del desacuerdo técnico.');
    if (!topic || topic.length > 300) {
      throw new Error('Indica un tema válido (1–300 caracteres).');
    }
    if (!verificationRule || verificationRule.length > 400) {
      throw new Error('Indica la regla de verificación para resolver el desacuerdo.');
    }
    if (!VALID_AGENTS.has(input.claimA?.agentId) || !VALID_AGENTS.has(input.claimB?.agentId)) {
      throw new Error('Las posturas A y B deben pertenecer a agentes válidos.');
    }
    const stmtA = input.claimA.statement?.trim();
    const stmtB = input.claimB.statement?.trim();
    if (!stmtA || stmtA.length > 1000 || !stmtB || stmtB.length > 1000) {
      throw new Error('Las afirmaciones A y B deben tener entre 1 y 1000 caracteres.');
    }

    const disagreement: QaDisagreement = {
      id: `qadis-${Date.now()}-${randomUUID().slice(0, 6)}`,
      projectId,
      topic,
      claimA: { agentId: input.claimA.agentId, statement: stmtA },
      claimB: { agentId: input.claimB.agentId, statement: stmtB },
      verificationRule,
      status: 'open',
      evidenceRunId: null,
      evidenceId: null,
      verifiedWinner: null,
      resolutionSummary: null,
      openedAt: this.now().toISOString(),
      resolvedAt: null,
    };

    const state = this.loadState();
    state.disagreements.unshift(disagreement);
    const snapshot = this.saveState(state);
    return { snapshot, disagreement: structuredClone(disagreement) };
  }

  async resolveDisagreementWithEvidence(
    input: ResolveDisagreementInput,
  ): Promise<{ snapshot: QaFactorySnapshot; disagreement: QaDisagreement }> {
    if (!DISAGREEMENT_VERDICTS.has(input.verifiedWinner)) {
      throw new Error(`Veredicto de desacuerdo inválido: ${String(input.verifiedWinner)}`);
    }
    const evidenceRunId = input.evidenceRunId?.trim();
    const summary = input.summary?.trim();
    if (!evidenceRunId) {
      throw new Error('Debes indicar el evidenceRunId de una prueba registrada para resolver el desacuerdo.');
    }
    if (!summary || summary.length > 1000) {
      throw new Error('Indica un resumen verificable (1–1000 caracteres) de la resolución.');
    }

    const state = this.loadState();
    const disagreement = state.disagreements.find(d => d.id === input.disagreementId);
    if (!disagreement) {
      throw new Error(`Desacuerdo no encontrado: ${input.disagreementId}`);
    }
    if (disagreement.status !== 'open') {
      throw new Error(`El desacuerdo ${disagreement.id} ya fue resuelto.`);
    }

    // Un nombre de ejecución puede repetirse entre proyectos o entre criterios.
    const matches = state.evidence.filter(ev => ev.runId === evidenceRunId &&
      (input.evidenceId === undefined || ev.id === input.evidenceId));
    if (matches.length > 1) {
      throw new Error('[qa-factory:ambiguous-evidence] Hay varios registros de la misma ejecución. Selecciona la evidencia exacta.');
    }
    const [evidence] = matches;
    if (!evidence || !state.plans.some(plan => plan.id === evidence.planId && plan.projectId === disagreement.projectId)) {
      throw new Error(
        `[qa-factory:missing-evidence] No existe evidencia registrada con runId "${evidenceRunId}" para este proyecto.`,
      );
    }

    disagreement.status = 'resolved';
    disagreement.evidenceRunId = evidenceRunId;
    disagreement.evidenceId = evidence.id;
    disagreement.verifiedWinner = input.verifiedWinner;
    disagreement.resolutionSummary = summary;
    disagreement.resolvedAt = this.now().toISOString();

    const snapshot = this.saveState(state);
    return { snapshot, disagreement: structuredClone(disagreement) };
  }
}
