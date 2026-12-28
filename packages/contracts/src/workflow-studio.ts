import type {
  PolicyAgentId,
  PolicyCapability,
  WorkflowStage,
  WorkflowTrackedFile,
  WorkflowVerdict,
  WorkflowWaitReason,
} from './policy-broker.ts';

export type WorkflowStepKind =
  | 'plan'
  | 'implementation'
  | 'review'
  | 'verification'
  | 'parallel-compare';

export type WorkflowStepStatus =
  | 'pending'
  | 'blocked'
  | 'ready'
  | 'running'
  | 'completed'
  | 'failed'
  | 'invalidated';

export interface WorkflowStepTemplate {
  id: string;
  title: string;
  kind: WorkflowStepKind;
  agentId: PolicyAgentId;
  dependsOn: string[];
  promptTemplate: string;
  requiredCapabilities: PolicyCapability[];
  gateRequiresApproval?: boolean;
}

export interface WorkflowTemplate {
  id: string;
  name: string;
  description: string;
  version: number;
  builtIn: boolean;
  steps: WorkflowStepTemplate[];
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowRunStep extends WorkflowStepTemplate {
  /** Calculada al consultar una aprobación pendiente. No se almacena en el flujo. */
  readonly reviewVersionTag?: string;
  status: WorkflowStepStatus;
  waitReason: WorkflowWaitReason;
  gateApproved: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  outputExcerpt: string | null;
  trackedFiles: WorkflowTrackedFile[];
  verdict: WorkflowVerdict | null;
  provenance: string | null;
}

export interface WorkflowRun {
  id: string;
  templateId: string;
  templateVersion: number;
  projectId: string;
  taskId: string | null;
  title: string;
  steps: WorkflowRunStep[];
  stage: WorkflowStage;
  createdAt: string;
  updatedAt: string;
}

export interface StructuredDiffLine {
  kind: 'context' | 'removed' | 'added';
  text: string;
  oldLine: number | null;
  newLine: number | null;
}

export interface StructuredDiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: StructuredDiffLine[];
}

export interface StructuredTextDiff {
  path: string | null;
  identical: boolean;
  onlyWhitespaceDiff: boolean;
  addedLines: number;
  removedLines: number;
  unchangedLines: number;
  similarityRatio: number;
  truncated: boolean;
  hunks: StructuredDiffHunk[];
}

export interface ParallelCompareCandidateInput {
  slot: 'A' | 'B';
  agentId: PolicyAgentId;
  model?: string | null;
  prompt: string;
  targetFiles?: string[];
}

export interface ParallelProposedFile {
  relativePath: string;
  sha256: string;
  content: string;
}

export interface ParallelRunBranch {
  slot: 'A' | 'B';
  agentId: PolicyAgentId;
  model: string | null;
  status: 'completed' | 'simulated' | 'failed' | 'cancelled';
  outputText: string;
  outputSha256: string;
  durationMs: number;
  proposedFiles: ParallelProposedFile[];
  error: string | null;
}

export interface ParallelFileDiffEntry {
  relativePath: string;
  presence: 'both' | 'left-only' | 'right-only';
  diff: StructuredTextDiff | null;
}

export interface ParallelComparisonResult {
  id: string;
  /** Unverified comparisons predate the recording of the executor. */
  executorKind: 'external' | 'deterministic' | 'unverified';
  projectId: string;
  taskId: string | null;
  workflowRunId: string | null;
  promptSummary: string;
  left: ParallelRunBranch;
  right: ParallelRunBranch;
  responseDiff: StructuredTextDiff;
  fileDiffs: ParallelFileDiffEntry[];
  chosenSlot: 'A' | 'B' | null;
  decisionNote: string | null;
  createdAt: string;
}

export interface FileImpactTouchInput {
  relativePath: string;
  touchKind?: 'modified' | 'created' | 'referenced';
  sourceAgent?: PolicyAgentId | 'user';
  expectedSha256?: string | null;
  taskId?: string;
  workflowRunId?: string;
}

export interface FileImpactTouch {
  relativePath: string;
  sha256: string | null;
  exists: boolean;
  touchKind: 'modified' | 'created' | 'referenced';
  sourceAgent: PolicyAgentId | 'user';
  taskId?: string;
  workflowRunId?: string;
}

export type FileDependencyKind =
  | 'ts-import'
  | 're-export'
  | 'dynamic-import'
  | 'markdown-link'
  | 'json-ref';

export interface FileDependencyEdge {
  from: string;
  to: string;
  specifier: string;
  kind: FileDependencyKind;
}

export type OverlapRiskReason =
  | 'concurrent-multi-agent-touch'
  | 'shared-direct-dependent'
  | 'hash-drift-since-seal';

export interface OverlapRisk {
  relativePath: string;
  severity: 'high' | 'medium' | 'low';
  reason: OverlapRiskReason;
  actors: string[];
  detail: string;
}

export interface FileImpactMap {
  projectId: string;
  projectRoot: string;
  generatedAt: string;
  scannedFilesCount: number;
  truncatedScan: boolean;
  touchedFiles: FileImpactTouch[];
  directDependencies: FileDependencyEdge[];
  reverseDependents: FileDependencyEdge[];
  overlapRisks: OverlapRisk[];
}

export interface CreateWorkflowTemplateInput {
  id?: string;
  name: string;
  description?: string;
  steps: WorkflowStepTemplate[];
}

export interface InstantiateWorkflowRunInput {
  templateId: string;
  projectId: string;
  taskId?: string | null;
  title: string;
}

export interface StartWorkflowStepInput {
  runId: string;
  stepId: string;
  authority?: string;
}

export interface CompleteWorkflowStepInput {
  runId: string;
  stepId: string;
  outputExcerpt?: string;
  trackedFilePaths?: string[];
  verdict?: 'approved' | 'changes-requested';
  provenance?: string;
  authority?: string;
}

export interface ApproveStepGateInput {
  /** Versión que se mostró al revisar esta etapa. */
  expectedVersionTag: string;
  runId: string;
  stepId: string;
  approvedBy?: string;
  authority?: string;
}

export interface RunParallelComparisonInput {
  projectId: string;
  taskId?: string | null;
  workflowRunId?: string | null;
  left: ParallelCompareCandidateInput;
  right: ParallelCompareCandidateInput;
  authority?: string;
}

export interface ChooseComparisonBranchInput {
  comparisonId: string;
  chosenSlot: 'A' | 'B';
  decisionNote?: string;
}

export interface AnalyzeFileImpactInput {
  projectId: string;
  projectRoot?: string;
  touches?: FileImpactTouchInput[];
  workflowRunId?: string;
  comparisonId?: string;
}

export type EgmStageRole = 'draft' | 'review' | 'propose-adjustments';

export type EgmStageAction =
  | 'redactar'
  | 'revisar'
  | 'evaluar-y-proponer'
  | 'sintetizar';

export type EgmStandardId =
  | 'feature-spec'
  | 'heilmeier'
  | 'implementation-readiness'
  | 're-implementation'
  | 'zoom-out';

export type EgmReviewerPersonaId =
  | 'design_critic'
  | 'codebase_details'
  | 'implementation_readiness'
  | 'comprehension'
  | 'zoom_out'
  | 'structural'
  | 'style'
  | 'inventive_catalyst'
  | 'synthesizer';

export interface EgmStandardSummary {
  id: EgmStandardId;
  name: string;
  summary: string;
  checklist: string[];
}

export interface EgmReviewerPersonaSummary {
  id: EgmReviewerPersonaId;
  name: string;
  summary: string;
  focusPrompt: string;
}

export interface EgmStageConfig {
  id: EgmStageRole;
  title: string;
  enabled: boolean;
  action: EgmStageAction;
  agentId: PolicyAgentId;
  model: string;
  instructions: string;
  freshSession: boolean;
  readOnly: boolean;
}

export interface EgmProjectWorkflowConfig {
  projectId: string;
  standardId: EgmStandardId;
  personas: EgmReviewerPersonaId[];
  stages: EgmStageConfig[];
  updatedAt: string;
}

export type EgmStageSessionMode =
  | 'new-isolated'
  | 'reused-author'
  | 'new-different-model'
  | 'skipped';

export interface EgmStageResult {
  /** Evidence from an interrupted call; its session is never eligible for automatic reuse. */
  checkpoint?: { observedSessionId: string | null; outputSha256: string | null; outputBytes: number };
  /** Verified native account and canonical source of a resumable author session. */
  authorSession?: EgmAuthorSession;
  id: EgmStageRole;
  title: string;
  action: EgmStageAction;
  agentId: PolicyAgentId;
  requestedModel: string;
  effectiveModel: string | null;
  status: 'completed' | 'failed' | 'skipped';
  sessionMode: EgmStageSessionMode;
  sessionId: string | null;
  readOnly: boolean;
  instructionsUsed: string;
  deliverableId: string | null;
  deliverablePath: string | null;
  deliverableSha256: string | null;
  outputExcerpt: string | null;
  error: string | null;
  startedAt: string;
  finishedAt: string;
}

export interface EgmAuthorSession {
  accountKey: string;
  scopeSha256: string;
}

export interface EgmWorkflowRun {
  projectRootIdentity?: string;
  id: string;
  workflowRunId: string | null;
  implementationRunId: string | null;
  projectId: string;
  title: string;
  objective: string;
  sourceFiles: string[];
  standardId: EgmStandardId;
  personas: EgmReviewerPersonaId[];
  egmVersion: string;
  status: 'running' | 'awaiting-approval' | 'partial-failed' | 'completed' | 'rejected';
  approvalStatus: 'pending' | 'approved' | 'rejected';
  approvedBy: string | null;
  approvedAt: string | null;
  decisionNote: string | null;
  failedStageId: EgmStageRole | null;
  failureMessage: string | null;
  stages: EgmStageResult[];
  createdAt: string;
  updatedAt: string;
}

export interface CreateImplementationFromEgmInput {
  egmRunId: string;
  executorAgentId: PolicyAgentId;
  reviewerAgentId?: PolicyAgentId;
  title?: string;
  authority?: string;
}

export interface EgmPackMetadata {
  id: 'egm';
  displayName: string;
  version: string;
  license: 'Apache-2.0';
  sourcePackage: string;
  noticeLocation: string;
  builtinTemplateId: string;
  standards: EgmStandardSummary[];
  personas: EgmReviewerPersonaSummary[];
  defaultConfig: EgmProjectWorkflowConfig;
}

export interface SaveEgmConfigInput {
  projectId: string;
  standardId: EgmStandardId;
  personas: EgmReviewerPersonaId[];
  stages: EgmStageConfig[];
  authority?: string;
}

export interface RunEgmWorkflowInput {
  projectId: string;
  title?: string;
  objective: string;
  sourceFiles?: string[];
  standardId?: EgmStandardId;
  personas?: EgmReviewerPersonaId[];
  stages?: EgmStageConfig[];
  resumeFromRunId?: string;
  retryFromStage?: EgmStageRole;
  authority?: string;
}

export interface DecideEgmRunInput {
  egmRunId: string;
  decision: 'approved' | 'rejected';
  decidedBy?: string;
  note?: string;
  authority?: string;
}

export interface WorkflowStudioSnapshot {
  statePath: string;
  updatedAt: string;
  templates: WorkflowTemplate[];
  runs: WorkflowRun[];
  comparisons: ParallelComparisonResult[];
  lastImpactMap: FileImpactMap | null;
  egmPack: EgmPackMetadata;
  egmConfigs: Record<string, EgmProjectWorkflowConfig>;
  egmRuns: EgmWorkflowRun[];
}

export interface WorkflowStudioApi {
  getSnapshot(): Promise<WorkflowStudioSnapshot>;
  createTemplate(input: CreateWorkflowTemplateInput): Promise<WorkflowStudioSnapshot>;
  instantiateWorkflow(input: InstantiateWorkflowRunInput): Promise<{ snapshot: WorkflowStudioSnapshot; run: WorkflowRun }>;
  startStep(input: StartWorkflowStepInput): Promise<WorkflowStudioSnapshot>;
  completeStep(input: CompleteWorkflowStepInput): Promise<WorkflowStudioSnapshot>;
  approveStepGate(input: ApproveStepGateInput): Promise<WorkflowStudioSnapshot>;
  runParallelComparison(input: RunParallelComparisonInput): Promise<{ snapshot: WorkflowStudioSnapshot; comparison: ParallelComparisonResult }>;
  chooseComparisonBranch(input: ChooseComparisonBranchInput): Promise<WorkflowStudioSnapshot>;
  analyzeFileImpact(input: AnalyzeFileImpactInput): Promise<{ snapshot: WorkflowStudioSnapshot; impactMap: FileImpactMap }>;
  saveEgmConfig(input: SaveEgmConfigInput): Promise<WorkflowStudioSnapshot>;
  runEgmWorkflow(input: RunEgmWorkflowInput): Promise<{ snapshot: WorkflowStudioSnapshot; egmRun: EgmWorkflowRun }>;
  decideEgmRun(input: DecideEgmRunInput): Promise<WorkflowStudioSnapshot>;
  createImplementationFromEgm(input: CreateImplementationFromEgmInput): Promise<{ snapshot: WorkflowStudioSnapshot; run: WorkflowRun }>;
}
