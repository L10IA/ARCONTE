/**
 * Contratos de E10-6: Perfil de Investigación — Cuaderno Reproducible Experiment (§16 / §6.2).
 */
export const researchExperimentSchemaVersion = 1 as const;

export const experimentStatuses = ['draft', 'running', 'completed', 'archived'] as const;
export type ExperimentStatus = typeof experimentStatuses[number];

export const experimentVerdicts = ['pending', 'supported', 'refuted', 'inconclusive'] as const;
export type ExperimentVerdict = typeof experimentVerdicts[number];

export type ExperimentParameterValue = string | number | boolean | null;
export type ExperimentParameters = Record<string, ExperimentParameterValue>;

export interface ExperimentEnvironmentSpec {
  runtime: string;
  os?: string;
  dependencies: Record<string, string>;
  hardwareNotes?: string;
}

export interface ExperimentDatasetVersion {
  datasetId: string;
  label: string;
  version: string;
  sha256: string;
  byteSize?: number;
  relativePath?: string | null;
  artifactId?: string | null;
  recordedAt: string;
}

export interface ExperimentTransformationStep {
  stepId: string;
  order: number;
  name: string;
  description: string;
  inputSha256s: string[];
  outputSha256: string;
  parameters: ExperimentParameters;
  seed?: string | number | null;
  scriptRef?: string | null;
  lineageSha256: string;
  recordedAt: string;
}

export interface ExperimentResultEntry {
  resultId: string;
  recordedAt: string;
  verdict: ExperimentVerdict;
  metrics: Record<string, number>;
  outputArtifactSha256s: string[];
  notes: string;
}

export interface ResearchExperimentRecord {
  experimentId: string;
  projectId: string;
  title: string;
  hypothesis: string;
  method: string;
  status: ExperimentStatus;
  seed: string | number | null;
  parameters: ExperimentParameters;
  environment: ExperimentEnvironmentSpec;
  datasets: ExperimentDatasetVersion[];
  transformations: ExperimentTransformationStep[];
  results: ExperimentResultEntry[];
  reproducibilityDigest: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateExperimentInput {
  projectId: string;
  title: string;
  hypothesis: string;
  method: string;
  seed?: string | number | null;
  parameters?: ExperimentParameters;
  environment: ExperimentEnvironmentSpec;
  status?: ExperimentStatus;
}

export interface RegisterDatasetInput {
  experimentId: string;
  label: string;
  version: string;
  sha256?: string;
  relativePath?: string;
  artifactId?: string | null;
  byteSize?: number;
}

export interface RecordTransformationInput {
  experimentId: string;
  name: string;
  description: string;
  inputSha256s: string[];
  outputSha256: string;
  parameters?: ExperimentParameters;
  seed?: string | number | null;
  scriptRef?: string | null;
}

export interface RecordExperimentResultInput {
  experimentId: string;
  verdict: ExperimentVerdict;
  metrics: Record<string, number>;
  outputArtifactSha256s?: string[];
  notes?: string;
  markCompleted?: boolean;
}

export interface DatasetIntegrityItem {
  datasetId: string;
  label: string;
  version: string;
  relativePath: string | null;
  expectedSha256: string;
  actualSha256: string | null;
  status: 'intact' | 'modified' | 'missing' | 'unlinked';
}

export interface DatasetIntegrityCheckResult {
  experimentId: string;
  checkedAt: string;
  allIntact: boolean;
  items: DatasetIntegrityItem[];
}

export interface ExperimentMetricDelta {
  metric: string;
  valueA: number | null;
  valueB: number | null;
  delta: number | null;
}

export interface ExperimentComparisonResult {
  experimentIdA: string;
  experimentIdB: string;
  seedEqual: boolean;
  environmentDiffs: string[];
  parameterDiffs: Array<{
    key: string;
    valueA: ExperimentParameterValue | undefined;
    valueB: ExperimentParameterValue | undefined;
  }>;
  datasetDiffs: Array<{
    label: string;
    sha256A: string | null;
    sha256B: string | null;
    versionA: string | null;
    versionB: string | null;
  }>;
  transformationDiffs: Array<{
    order: number;
    nameA: string | null;
    nameB: string | null;
    lineageA: string | null;
    lineageB: string | null;
  }>;
  metricDeltas: ExperimentMetricDelta[];
  identicalReproducibilityDigest: boolean;
}

export interface ResearchExperimentsSnapshot {
  schemaVersion: typeof researchExperimentSchemaVersion;
  statePath: string;
  updatedAt: string;
  totalCount: number;
  experiments: ResearchExperimentRecord[];
}

export type ResearchExperimentErrorCode =
  | 'invalid-input'
  | 'unsafe-path'
  | 'not-found'
  | 'lineage-error'
  | 'unsafe-state'
  | 'incompatible-store';

export class ResearchExperimentError extends Error {
  readonly code: ResearchExperimentErrorCode;

  constructor(code: ResearchExperimentErrorCode, message: string) {
    super(message);
    this.name = 'ResearchExperimentError';
    this.code = code;
  }
}

export interface ResearchExperimentApi {
  getSnapshot(projectId?: string): Promise<ResearchExperimentsSnapshot>;
  getExperiment(experimentId: string): Promise<ResearchExperimentRecord>;
  createExperiment(input: CreateExperimentInput): Promise<ResearchExperimentRecord>;
  registerDataset(input: RegisterDatasetInput): Promise<ResearchExperimentRecord>;
  recordTransformation(input: RecordTransformationInput): Promise<ResearchExperimentRecord>;
  recordResult(input: RecordExperimentResultInput): Promise<ResearchExperimentRecord>;
  verifyDatasetsIntegrity(experimentId: string): Promise<DatasetIntegrityCheckResult>;
  compareExperiments(experimentIdA: string, experimentIdB: string): Promise<ExperimentComparisonResult>;
  exportNotebookMarkdown(experimentId: string): Promise<string>;
}