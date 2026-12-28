export type QaEvaluationErrorCode = 'invalid-input' | 'not-found' | 'duplicate-version' | 'unsafe-path' | 'incompatible-store';
export class QaEvaluationError extends Error {
  readonly code: QaEvaluationErrorCode;

  constructor(code: QaEvaluationErrorCode, message: string) {
    super(message);
    this.name = 'QaEvaluationError';
    this.code = code;
  }
}

export type AiEvalSplit = 'dev' | 'eval';
export interface AiEvalRubricCriterion { id: string; description: string; weight: number; mandatory: boolean; passThreshold: number }
export interface AiEvalRubric { id: string; version: string; criteria: AiEvalRubricCriterion[]; rubricSha256: string; createdAt: string }
export interface AiEvalCase { id: string; inputHash: string; label: string; tags: string[] }
export interface AiEvalDataset { id: string; version: string; split: AiEvalSplit; cases: AiEvalCase[]; datasetSha256: string; createdAt: string }
export type AiEvalContaminationKind = 'cross-split-id-overlap' | 'cross-split-input-overlap' | 'evaluator-changed' | 'rubric-changed';
export interface AiEvalContaminationEvent { kind: AiEvalContaminationKind; detectedAt: string; detail: string; datasetId: string; datasetVersion: string; runId: string | null }
export interface AiEvalCaseResultInput { caseId: string; criterionScores: Record<string, number> }
export interface AiEvalCaseScore { caseId: string; criterionScores: Record<string, number>; weightedScore: number; passed: boolean }
export interface AiEvalRunRecord { id: string; datasetId: string; datasetVersion: string; split: AiEvalSplit; rubricId: string; rubricVersion: string; rubricSha256: string; evaluatorId: string; evaluatorVersion: string; modelId: string; caseResults: AiEvalCaseScore[]; overallScore: number; passed: boolean; contaminated: boolean; contaminationEvents: AiEvalContaminationEvent[]; recordedAt: string }

export interface QualityEfficiencySampleInput { variantId: string; label: string; taskKey: string; modelId: string; tools: string[]; inputTokens: number; outputTokens: number; totalTokens: number; durationMs: number; confirmationsCount: number; functionalTestPassed: boolean; functionalPassCount: number; functionalTotalCount: number; evidenceRunId: string; recordedAt?: string }
export interface QualityEfficiencySample extends Omit<QualityEfficiencySampleInput, 'recordedAt'> { recordedAt: string }
export type QualityComparisonVerdict = 'improved' | 'regressed-quality' | 'regressed-efficiency' | 'neutral' | 'not-comparable';
export interface QualityEfficiencyComparison { id: string; taskKey: string; baseline: QualityEfficiencySample; candidate: QualityEfficiencySample; comparable: boolean; incomparabilityReasons: string[]; qualityParityMet: boolean; tokenDelta: number; tokenSavingsPct: number | null; durationDeltaMs: number; confirmationsDelta: number; verdict: QualityComparisonVerdict; createdAt: string }
export interface QaEvaluationSnapshot { schemaVersion: 1; statePath: string; updatedAt: string | null; rubrics: AiEvalRubric[]; datasets: AiEvalDataset[]; runs: AiEvalRunRecord[]; contaminationEvents: AiEvalContaminationEvent[]; comparisons: QualityEfficiencyComparison[] }

export interface RegisterAiEvalRubricInput { id: string; version: string; criteria: AiEvalRubricCriterion[] }
export interface RegisterAiEvalDatasetInput { id: string; version: string; split: AiEvalSplit; cases: AiEvalCase[] }
export interface RecordAiEvalRunInput { datasetId: string; datasetVersion: string; rubricId: string; rubricVersion: string; evaluatorId: string; evaluatorVersion: string; modelId: string; caseResults: AiEvalCaseResultInput[] }
export interface CompareQualityEfficiencyInput { baseline: QualityEfficiencySampleInput; candidate: QualityEfficiencySampleInput }
export interface QaEvaluationApi {
  getSnapshot(): Promise<QaEvaluationSnapshot>;
  registerRubric(input: RegisterAiEvalRubricInput): Promise<AiEvalRubric>;
  registerDataset(input: RegisterAiEvalDatasetInput): Promise<{ dataset: AiEvalDataset; contaminationEvents: AiEvalContaminationEvent[] }>;
  recordEvalRun(input: RecordAiEvalRunInput): Promise<AiEvalRunRecord>;
  compareVariants(input: CompareQualityEfficiencyInput): Promise<QualityEfficiencyComparison>;
}
