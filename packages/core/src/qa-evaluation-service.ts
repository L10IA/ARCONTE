import { createHash, randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { maxProjectStateBytes, writeProjectState } from '../../storage/src/acp-workspace-store.ts';
import { assertNoSymlinkSegments, ensurePlainDirectory, isLocalAbsolutePath, readBoundedFileByFd } from './security-primitives.ts';
import {
  QaEvaluationError,
  type AiEvalCase, type AiEvalCaseResultInput, type AiEvalCaseScore, type AiEvalContaminationEvent,
  type AiEvalContaminationKind, type AiEvalDataset, type AiEvalRubric, type AiEvalRubricCriterion,
  type AiEvalRunRecord, type AiEvalSplit, type QaEvaluationSnapshot, type QualityEfficiencyComparison,
  type QualityEfficiencySample, type QualityEfficiencySampleInput,
} from '../../contracts/src/qa-evaluation.ts';

type State = Omit<QaEvaluationSnapshot, 'statePath'>;
const forbidden = new Set(['__proto__', 'constructor', 'prototype']);
const errorCode = (e: unknown): string | undefined => (e as NodeJS.ErrnoException | null)?.code;
const kinds = new Set<AiEvalContaminationKind>(['cross-split-id-overlap', 'cross-split-input-overlap', 'evaluator-changed', 'rubric-changed']);
const verdicts = new Set(['improved', 'regressed-quality', 'regressed-efficiency', 'neutral', 'not-comparable']);
function invalid(message: string): never { throw new QaEvaluationError('invalid-input', message); }
function obj(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function text(value: unknown): value is string { return typeof value === 'string' && value.trim().length > 0 && value.length <= 4000 && !/[\x00-\x1f\x7f]/.test(value); }
function safeKey(value: unknown): value is string { return text(value) && !forbidden.has(value); }
function date(value: unknown): value is string { return text(value) && Number.isFinite(Date.parse(value)); }
function hash(value: unknown): value is string { return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value); }
function unit(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1; }
function count(value: unknown): value is number { return Number.isSafeInteger(value) && (value as number) >= 0; }
function number(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value); }
function noForbidden(value: unknown): boolean {
  if (Array.isArray(value)) return value.every(noForbidden);
  return !obj(value) || Object.entries(value).every(([key, item]) => !forbidden.has(key) && noForbidden(item));
}
function unique(items: string[]): boolean { return new Set(items).size === items.length; }
function sha(value: unknown): string { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
function rubricHash(r: Pick<AiEvalRubric, 'id' | 'version' | 'criteria'>): string {
  return sha({ id: r.id, version: r.version, criteria: r.criteria.map(c => ({ id: c.id, description: c.description, weight: c.weight, mandatory: c.mandatory, passThreshold: c.passThreshold })) });
}
function datasetHash(d: Pick<AiEvalDataset, 'id' | 'version' | 'split' | 'cases'>): string {
  return sha({ id: d.id, version: d.version, split: d.split, cases: d.cases.map(c => ({ id: c.id, inputHash: c.inputHash, label: c.label, tags: c.tags })) });
}
function validCriteria(value: unknown): value is AiEvalRubricCriterion[] {
  if (!Array.isArray(value) || !value.length || !value.every(c => obj(c) && safeKey(c.id) && text(c.description) && number(c.weight) && c.weight > 0 && typeof c.mandatory === 'boolean' && unit(c.passThreshold))) return false;
  return unique(value.map(c => c.id)) && Number.isFinite(value.reduce((sum, c) => sum + c.weight, 0));
}
function validCases(value: unknown): value is AiEvalCase[] {
  return Array.isArray(value) && value.length > 0 && value.every(c => obj(c) && safeKey(c.id) && hash(c.inputHash) && text(c.label) && Array.isArray(c.tags) && c.tags.every(text)) && unique(value.map(c => c.id));
}
function validEvent(value: unknown): value is AiEvalContaminationEvent {
  return obj(value) && kinds.has(value.kind as AiEvalContaminationKind) && date(value.detectedAt) && text(value.detail) && text(value.datasetId) && text(value.datasetVersion) && (value.runId === null || text(value.runId));
}
function validSample(value: unknown): value is QualityEfficiencySample {
  return obj(value) && text(value.variantId) && text(value.label) && text(value.taskKey) && text(value.modelId) && Array.isArray(value.tools) && value.tools.every(text) &&
    count(value.inputTokens) && count(value.outputTokens) && count(value.totalTokens) && number(value.durationMs) && value.durationMs >= 0 && count(value.confirmationsCount) &&
    typeof value.functionalTestPassed === 'boolean' && count(value.functionalPassCount) && count(value.functionalTotalCount) && value.functionalPassCount <= value.functionalTotalCount && text(value.evidenceRunId) && date(value.recordedAt);
}
function validComparison(value: unknown): value is QualityEfficiencyComparison {
  return obj(value) && text(value.id) && text(value.taskKey) && validSample(value.baseline) && validSample(value.candidate) && typeof value.comparable === 'boolean' &&
    Array.isArray(value.incomparabilityReasons) && value.incomparabilityReasons.every(text) && typeof value.qualityParityMet === 'boolean' && number(value.tokenDelta) &&
    (value.tokenSavingsPct === null || number(value.tokenSavingsPct)) && number(value.durationDeltaMs) && number(value.confirmationsDelta) && verdicts.has(value.verdict as string) && date(value.createdAt);
}
function validRun(value: unknown): value is AiEvalRunRecord {
  return obj(value) && text(value.id) && text(value.datasetId) && text(value.datasetVersion) && (value.split === 'dev' || value.split === 'eval') &&
    text(value.rubricId) && text(value.rubricVersion) && hash(value.rubricSha256) && text(value.evaluatorId) && text(value.evaluatorVersion) && text(value.modelId) &&
    Array.isArray(value.caseResults) && value.caseResults.length > 0 && value.caseResults.every(c => obj(c) && safeKey(c.caseId) && obj(c.criterionScores) && Object.entries(c.criterionScores).every(([key, score]) => safeKey(key) && unit(score)) && unit(c.weightedScore) && typeof c.passed === 'boolean') &&
    unit(value.overallScore) && typeof value.passed === 'boolean' && typeof value.contaminated === 'boolean' && Array.isArray(value.contaminationEvents) && value.contaminationEvents.every(validEvent) && date(value.recordedAt);
}
function validState(value: unknown): value is State {
  if (!noForbidden(value) || !obj(value) || value.schemaVersion !== 1 || !(value.updatedAt === null || date(value.updatedAt)) ||
      !Array.isArray(value.rubrics) || !Array.isArray(value.datasets) || !Array.isArray(value.runs) || !Array.isArray(value.contaminationEvents) || !Array.isArray(value.comparisons)) return false;
  if (!value.rubrics.every(r => obj(r) && text(r.id) && text(r.version) && validCriteria(r.criteria) && hash(r.rubricSha256) && date(r.createdAt) && rubricHash(r as unknown as AiEvalRubric) === r.rubricSha256) ||
      !value.datasets.every(d => obj(d) && text(d.id) && text(d.version) && (d.split === 'dev' || d.split === 'eval') && validCases(d.cases) && hash(d.datasetSha256) && date(d.createdAt) && datasetHash(d as unknown as AiEvalDataset) === d.datasetSha256) ||
      !value.runs.every(validRun) || !value.contaminationEvents.every(validEvent) || !value.comparisons.every(validComparison)) return false;
  return unique(value.rubrics.map(r => JSON.stringify([r.id, r.version]))) && unique(value.datasets.map(d => JSON.stringify([d.id, d.version]))) &&
    unique(value.runs.map(r => r.id)) && unique(value.comparisons.map(c => c.id));
}

export class QaEvaluationService {
  readonly statePath: string;
  private readonly dataRoot: string;
  private readonly qaDir: string;
  private readonly now: () => Date;
  constructor(dataRoot: string, options: { now?: () => Date } = {}) {
    if (typeof dataRoot !== 'string' || !isLocalAbsolutePath(dataRoot.trim()) || /[\x00-\x1f\x7f]/.test(dataRoot) || dataRoot.trim().split(/[/\\]+/).includes('..')) {
      throw new QaEvaluationError('unsafe-path', 'Invalid data root.');
    }
    const rawRoot = dataRoot.trim();
    const resolvedRoot = resolve(rawRoot);
    try {
      assertNoSymlinkSegments(rawRoot, { allowMissingSuffix: true });
      assertNoSymlinkSegments(resolvedRoot, { allowMissingSuffix: true });
      ensurePlainDirectory(resolvedRoot);
      this.dataRoot = resolvedRoot;
      this.qaDir = join(resolvedRoot, 'qa');
      ensurePlainDirectory(this.qaDir);
      this.statePath = join(this.qaDir, 'evaluation-v1.json');
    } catch (error) { throw new QaEvaluationError('unsafe-path', `Unsafe data root: ${String(error)}`); }
    this.now = options.now ?? (() => new Date());
  }
  private timestamp(): string {
    const now = this.now();
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) return invalid('Invalid clock.');
    return now.toISOString();
  }
  private load(): State {
    try {
      assertNoSymlinkSegments(this.dataRoot);
      assertNoSymlinkSegments(this.qaDir);
    } catch (error) {
      throw new QaEvaluationError('unsafe-path', `Unsafe QA directory: ${String(error)}`);
    }
    let raw: Buffer;
    try {
      raw = readBoundedFileByFd(this.statePath, maxProjectStateBytes, { projectRoot: this.qaDir });
    } catch (error) {
      const code = errorCode(error);
      if (code === 'ENOENT') return { schemaVersion: 1, updatedAt: null, rubrics: [], datasets: [], runs: [], contaminationEvents: [], comparisons: [] };
      if (code === 'ERR_FILE_TOO_LARGE') throw new QaEvaluationError('incompatible-store', 'Evaluation state exceeds max size.');
      throw new QaEvaluationError('unsafe-path', `Unsafe evaluation state file: ${String(error)}`);
    }
    try {
      const parsed: unknown = JSON.parse(raw.toString('utf8'));
      if (!validState(parsed)) throw new Error('Invalid evaluation state.');
      return parsed;
    } catch (error) { throw new QaEvaluationError('incompatible-store', `Cannot load evaluation state: ${String(error)}`); }
  }
  private save(state: State, at: string): void {
    state.updatedAt = at;
    if (!validState(state)) throw new QaEvaluationError('incompatible-store', 'Invalid evaluation state.');
    try {
      writeProjectState(this.statePath, state);
    } catch (error) {
      if (errorCode(error) === 'ERR_FILE_TOO_LARGE') throw new QaEvaluationError('incompatible-store', 'Evaluation state exceeds max size.');
      throw new QaEvaluationError('unsafe-path', `Cannot write evaluation state: ${String(error)}`);
    }
  }
  async getSnapshot(): Promise<QaEvaluationSnapshot> { return structuredClone({ ...this.load(), statePath: this.statePath }); }
  async registerRubric(input: { id: string; version: string; criteria: AiEvalRubricCriterion[] }): Promise<AiEvalRubric> {
    if (!obj(input) || !noForbidden(input) || !text(input.id) || !text(input.version) || !validCriteria(input.criteria)) return invalid('Invalid rubric.');
    const state = this.load();
    if (state.rubrics.some(r => r.id === input.id && r.version === input.version)) throw new QaEvaluationError('duplicate-version', 'Rubric version already exists.');
    const createdAt = this.timestamp();
    const criteria = input.criteria.map(c => ({ id: c.id, description: c.description, weight: c.weight, mandatory: c.mandatory, passThreshold: c.passThreshold }));
    const base = { id: input.id, version: input.version, criteria };
    const rubric: AiEvalRubric = { ...base, rubricSha256: rubricHash(base), createdAt };
    state.rubrics.push(rubric); this.save(state, createdAt); return structuredClone(rubric);
  }
  async registerDataset(input: { id: string; version: string; split: AiEvalSplit; cases: AiEvalCase[] }): Promise<{ dataset: AiEvalDataset; contaminationEvents: AiEvalContaminationEvent[] }> {
    if (!obj(input) || !noForbidden(input) || !text(input.id) || !text(input.version) || (input.split !== 'dev' && input.split !== 'eval') || !validCases(input.cases)) return invalid('Invalid dataset.');
    const state = this.load();
    if (state.datasets.some(d => d.id === input.id && d.version === input.version)) throw new QaEvaluationError('duplicate-version', 'Dataset version already exists.');
    const createdAt = this.timestamp();
    const cases = input.cases.map(c => ({ id: c.id, inputHash: c.inputHash, label: c.label, tags: [...c.tags] }));
    const base = { id: input.id, version: input.version, split: input.split, cases };
    const dataset: AiEvalDataset = { ...base, datasetSha256: datasetHash(base), createdAt };
    const events: AiEvalContaminationEvent[] = [];
    for (const other of state.datasets.filter(d => d.split !== dataset.split)) {
      const ids = new Set(other.cases.map(c => c.id)); const hashes = new Set(other.cases.map(c => c.inputHash));
      for (const [kind, overlap] of [
        ['cross-split-id-overlap', dataset.cases.some(c => ids.has(c.id))],
        ['cross-split-input-overlap', dataset.cases.some(c => hashes.has(c.inputHash))],
      ] as const) {
        if (!overlap) continue;
        const detail = `Overlap between ${dataset.id}@${dataset.version} and ${other.id}@${other.version}.`;
        for (const target of [dataset, other]) events.push({ kind, detectedAt: createdAt, detail, datasetId: target.id, datasetVersion: target.version, runId: null });
      }
    }
    state.datasets.push(dataset); state.contaminationEvents.push(...events); this.save(state, createdAt);
    return structuredClone({ dataset, contaminationEvents: events });
  }
  async recordEvalRun(input: { datasetId: string; datasetVersion: string; rubricId: string; rubricVersion: string; evaluatorId: string; evaluatorVersion: string; modelId: string; caseResults: AiEvalCaseResultInput[] }): Promise<AiEvalRunRecord> {
    if (!obj(input) || !noForbidden(input) || ![input.datasetId, input.datasetVersion, input.rubricId, input.rubricVersion, input.evaluatorId, input.evaluatorVersion, input.modelId].every(text) || !Array.isArray(input.caseResults)) return invalid('Invalid evaluation run.');
    const state = this.load();
    const dataset = state.datasets.find(d => d.id === input.datasetId && d.version === input.datasetVersion);
    const rubric = state.rubrics.find(r => r.id === input.rubricId && r.version === input.rubricVersion);
    if (!dataset || !rubric) throw new QaEvaluationError('not-found', 'Dataset or rubric not found.');
    const results = input.caseResults;
    if (results.length !== dataset.cases.length || !results.every(r => obj(r) && safeKey(r.caseId) && obj(r.criterionScores) && Object.entries(r.criterionScores).every(([key, score]) => safeKey(key) && unit(score))) ||
        !unique(results.map(r => r.caseId)) || !dataset.cases.every(c => results.some(r => r.caseId === c.id)) ||
        !results.every(r => Object.keys(r.criterionScores).length === rubric.criteria.length && rubric.criteria.every(c => Object.hasOwn(r.criterionScores, c.id)))) return invalid('Scores must cover every case and criterion exactly once.');
    const totalWeight = rubric.criteria.reduce((sum, c) => sum + c.weight, 0);
    const caseResults: AiEvalCaseScore[] = dataset.cases.map(item => {
      const scores = results.find(r => r.caseId === item.id)!.criterionScores;
      const weightedScore = Math.min(1, rubric.criteria.reduce((sum, c) => sum + scores[c.id]! * (c.weight / totalWeight), 0));
      return { caseId: item.id, criterionScores: structuredClone(scores), weightedScore, passed: rubric.criteria.every(c => !c.mandatory || scores[c.id]! >= c.passThreshold) };
    });
    const recordedAt = this.timestamp(); const id = `qaeval-${randomUUID()}`;
    const contaminationEvents = state.contaminationEvents.filter(e => e.datasetId === dataset.id && e.datasetVersion === dataset.version && (e.kind === 'cross-split-id-overlap' || e.kind === 'cross-split-input-overlap'));
    const previous = state.runs.filter(r => r.datasetId === dataset.id && r.datasetVersion === dataset.version);
    const added: AiEvalContaminationEvent[] = [];
    if (previous.some(r => r.evaluatorId !== input.evaluatorId || r.evaluatorVersion !== input.evaluatorVersion)) added.push({ kind: 'evaluator-changed', detectedAt: recordedAt, detail: 'Evaluator differs from a previous run on this dataset version.', datasetId: dataset.id, datasetVersion: dataset.version, runId: id });
    if (previous.some(r => r.rubricId !== rubric.id || r.rubricVersion !== rubric.version || r.rubricSha256 !== rubric.rubricSha256)) added.push({ kind: 'rubric-changed', detectedAt: recordedAt, detail: 'Rubric differs from a previous run on this dataset version.', datasetId: dataset.id, datasetVersion: dataset.version, runId: id });
    contaminationEvents.push(...added);
    const run: AiEvalRunRecord = { id, datasetId: dataset.id, datasetVersion: dataset.version, split: dataset.split, rubricId: rubric.id, rubricVersion: rubric.version, rubricSha256: rubric.rubricSha256,
      evaluatorId: input.evaluatorId, evaluatorVersion: input.evaluatorVersion, modelId: input.modelId, caseResults,
      overallScore: Math.min(1, caseResults.reduce((sum, result) => sum + result.weightedScore / caseResults.length, 0)), passed: caseResults.every(result => result.passed),
      contaminated: contaminationEvents.length > 0, contaminationEvents, recordedAt };
    state.runs.push(run); state.contaminationEvents.push(...added); this.save(state, recordedAt); return structuredClone(run);
  }
  async compareVariants(input: { baseline: QualityEfficiencySampleInput; candidate: QualityEfficiencySampleInput }): Promise<QualityEfficiencyComparison> {
    if (!obj(input) || !noForbidden(input) || !obj(input.baseline) || !obj(input.candidate)) return invalid('Invalid comparison.');
    const createdAt = this.timestamp();
    const normalize = (sample: QualityEfficiencySampleInput): QualityEfficiencySample => ({
      variantId: sample.variantId,
      label: sample.label,
      taskKey: sample.taskKey,
      modelId: sample.modelId,
      tools: Array.isArray(sample.tools) ? [...new Set(sample.tools.map(t => typeof t === 'string' ? t.trim() : t))].sort() : sample.tools,
      inputTokens: sample.inputTokens,
      outputTokens: sample.outputTokens,
      totalTokens: sample.totalTokens,
      durationMs: sample.durationMs,
      confirmationsCount: sample.confirmationsCount,
      functionalTestPassed: sample.functionalTestPassed,
      functionalPassCount: sample.functionalPassCount,
      functionalTotalCount: sample.functionalTotalCount,
      evidenceRunId: sample.evidenceRunId,
      recordedAt: sample.recordedAt === undefined ? createdAt : sample.recordedAt,
    });
    const baseline = normalize(input.baseline); const candidate = normalize(input.candidate);
    if (!validSample(baseline) || !validSample(candidate)) return invalid('Invalid quality or efficiency sample.');
    const reasons: string[] = [];
    if (baseline.taskKey !== candidate.taskKey) reasons.push('taskKey differs');
    if (baseline.modelId !== candidate.modelId) reasons.push('modelId differs');
    if (JSON.stringify(baseline.tools) !== JSON.stringify(candidate.tools)) reasons.push('tools differ');
    const comparable = reasons.length === 0;
    const qualityParityMet = baseline.functionalTestPassed && candidate.functionalTestPassed && candidate.functionalPassCount >= baseline.functionalPassCount && candidate.functionalTotalCount === baseline.functionalTotalCount;
    const tokenDelta = candidate.totalTokens - baseline.totalTokens;
    const durationDeltaMs = candidate.durationMs - baseline.durationMs;
    const confirmationsDelta = candidate.confirmationsCount - baseline.confirmationsCount;
    const verdict = !comparable ? 'not-comparable' : !qualityParityMet ? 'regressed-quality' :
      tokenDelta < 0 ? (confirmationsDelta <= 0 ? 'improved' : 'regressed-efficiency') :
      tokenDelta > 0 ? 'regressed-efficiency' :
      (durationDeltaMs < 0 || confirmationsDelta < 0) && durationDeltaMs <= 0 && confirmationsDelta <= 0 ? 'improved' :
      durationDeltaMs > 0 || confirmationsDelta > 0 ? 'regressed-efficiency' : 'neutral';
    const comparison: QualityEfficiencyComparison = { id: `qacompare-${randomUUID()}`, taskKey: baseline.taskKey, baseline, candidate, comparable, incomparabilityReasons: reasons,
      qualityParityMet, tokenDelta, tokenSavingsPct: baseline.totalTokens === 0 ? null : -tokenDelta / baseline.totalTokens * 100, durationDeltaMs, confirmationsDelta, verdict, createdAt };
    const state = this.load(); state.comparisons.push(comparison); this.save(state, createdAt); return structuredClone(comparison);
  }
}
