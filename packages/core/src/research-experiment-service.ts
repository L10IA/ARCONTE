import { createHash, randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { isAbsolute, join, resolve, win32 } from 'node:path';
import {
  experimentStatuses,
  experimentVerdicts,
  researchExperimentSchemaVersion,
  ResearchExperimentError,
  type CreateExperimentInput,
  type DatasetIntegrityCheckResult,
  type DatasetIntegrityItem,
  type ExperimentComparisonResult,
  type ExperimentDatasetVersion,
  type ExperimentEnvironmentSpec,
  type ExperimentMetricDelta,
  type ExperimentParameters,
  type ExperimentParameterValue,
  type ExperimentResultEntry,
  type ExperimentStatus,
  type ExperimentTransformationStep,
  type ExperimentVerdict,
  type RecordExperimentResultInput,
  type RecordTransformationInput,
  type RegisterDatasetInput,
  type ResearchExperimentApi,
  type ResearchExperimentRecord,
  type ResearchExperimentsSnapshot,
} from '../../contracts/src/research-experiment.ts';
import { maxProjectStateBytes, writeProjectState } from '../../storage/src/acp-workspace-store.ts';
import {
  assertNoSymlinkSegments,
  ensurePlainDirectory,
  hashBoundedFileByFd,
  isPathWithinRoot,
  readBoundedFileByFd,
} from './security-primitives.ts';

const STATE_FORMAT = 'arconte-research-experiments' as const;
const MAX_DATASET_HASH_BYTES = 64 * 1024 * 1024;
const SHA256_RE = /^[a-f0-9]{64}$/;
const VALID_STATUSES = new Set<ExperimentStatus>(experimentStatuses);
const VALID_VERDICTS = new Set<ExperimentVerdict>(experimentVerdicts);
const FORBIDDEN_SEGMENTS = new Set(['.git', '.claude', '.codex', '.ssh', '.aws', '.gnupg', '.vscode', '.arconte']);

interface PersistedResearchExperimentsState {
  format: typeof STATE_FORMAT;
  version: typeof researchExperimentSchemaVersion;
  updatedAt: string;
  experiments: ResearchExperimentRecord[];
}

export interface ResearchExperimentServiceOptions {
  now?: () => Date;
  resolveProjectRoot?: (projectId: string) => string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isIsoDate(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && Number.isFinite(Date.parse(value));
}

function sanitizeText(value: unknown, maxLen = 400): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function redactHostPaths(text: string, knownRoots: string[] = []): string {
  let out = text;
  for (const root of knownRoots) {
    if (!root) continue;
    const normFwd = root.replace(/\\/g, '/');
    const normBack = root.replace(/\//g, '\\');
    out = out.split(root).join('[ruta-oculta]').split(normFwd).join('[ruta-oculta]').split(normBack).join('[ruta-oculta]');
  }
  out = out.replace(/(["'])(?:[A-Za-z]:[\\/]|\/)(?:(?!\1).)*\1/g, '$1[ruta-oculta]$1');
  out = out.replace(/\b[A-Za-z]:[\\/][^\s"'<>]*/g, '[ruta-oculta]');
  return out.replace(/(^|[\s('"=])\/(?!\/)[^\s"'<>]*/g, '$1[ruta-oculta]');
}

function sanitizeMarkdownInline(text: string, knownRoots: string[] = []): string {
  return redactHostPaths(sanitizeText(text, 1200), knownRoots)
    .replace(/[`\\*_{}[\]()#+.!|~]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanIdentity(value: unknown, fieldName: string): string {
  if (typeof value !== 'string') {
    throw new ResearchExperimentError('invalid-input', `Se requiere ${fieldName} válido.`);
  }
  const trimmed = value.trim();
  if (!trimmed || sanitizeText(trimmed, 160) !== trimmed) {
    throw new ResearchExperimentError('invalid-input', `${fieldName} contiene caracteres inválidos o está vacío.`);
  }
  return trimmed;
}

function validateSha256(value: unknown, fieldName: string): string {
  if (typeof value !== 'string') {
    throw new ResearchExperimentError('invalid-input', `${fieldName} debe ser una huella SHA-256 válida.`);
  }
  const normalized = value.trim().toLowerCase();
  if (!SHA256_RE.test(normalized)) {
    throw new ResearchExperimentError('invalid-input', `${fieldName} debe ser SHA-256 hexadecimal de 64 caracteres.`);
  }
  return normalized;
}

function validateSeed(value: unknown): string | number | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') {
    const clean = sanitizeText(value, 120);
    if (!clean) throw new ResearchExperimentError('invalid-input', 'Seed textual vacía.');
    return clean;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  throw new ResearchExperimentError('invalid-input', 'Seed inválida.');
}

function validateParameters(raw: unknown): ExperimentParameters {
  if (raw === undefined) return {};
  if (!isRecord(raw)) throw new ResearchExperimentError('invalid-input', 'parameters debe ser un objeto.');
  const out: ExperimentParameters = {};
  for (const key of Object.keys(raw).sort()) {
    const cleanKey = sanitizeText(key, 120);
    if (!cleanKey) throw new ResearchExperimentError('invalid-input', 'Nombre de parámetro inválido.');
    const val = raw[key];
    if (val === null || typeof val === 'boolean') {
      out[cleanKey] = val;
    } else if (typeof val === 'number') {
      if (!Number.isFinite(val)) throw new ResearchExperimentError('invalid-input', `Parámetro "${cleanKey}" no es finito.`);
      out[cleanKey] = val;
    } else if (typeof val === 'string') {
      out[cleanKey] = sanitizeText(val, 400);
    } else {
      throw new ResearchExperimentError('invalid-input', `Tipo inválido en parámetro "${cleanKey}".`);
    }
  }
  return out;
}

function validateEnvironment(raw: unknown): ExperimentEnvironmentSpec {
  if (!isRecord(raw)) throw new ResearchExperimentError('invalid-input', 'environment inválido.');
  const runtime = sanitizeText(raw.runtime, 160);
  if (!runtime) throw new ResearchExperimentError('invalid-input', 'Se requiere environment.runtime.');
  if (!isRecord(raw.dependencies)) {
    throw new ResearchExperimentError('invalid-input', 'environment.dependencies debe ser un objeto clave-valor.');
  }
  const dependencies: Record<string, string> = {};
  for (const dep of Object.keys(raw.dependencies).sort()) {
    const cleanDep = sanitizeText(dep, 120);
    const ver = raw.dependencies[dep];
    if (!cleanDep || typeof ver !== 'string' || !sanitizeText(ver, 80)) {
      throw new ResearchExperimentError('invalid-input', 'Dependencia inválida en environment.');
    }
    dependencies[cleanDep] = sanitizeText(ver, 80);
  }
  const result: ExperimentEnvironmentSpec = { runtime, dependencies };
  if (raw.os !== undefined) {
    const sanitizedOs = sanitizeText(raw.os, 120);
    if (sanitizedOs) result.os = sanitizedOs;
  }
  if (raw.hardwareNotes !== undefined) {
    const notes = sanitizeText(raw.hardwareNotes, 240);
    if (notes) result.hardwareNotes = notes;
  }
  return result;
}

function validateMetrics(raw: unknown): Record<string, number> {
  if (!isRecord(raw)) throw new ResearchExperimentError('invalid-input', 'metrics debe ser un objeto.');
  const keys = Object.keys(raw).sort();
  if (keys.length === 0) throw new ResearchExperimentError('invalid-input', 'Se requiere al menos una métrica.');
  const metrics: Record<string, number> = {};
  for (const key of keys) {
    const cleanKey = sanitizeText(key, 120);
    const val = raw[key];
    if (!cleanKey || typeof val !== 'number' || !Number.isFinite(val)) {
      throw new ResearchExperimentError('invalid-input', `Métrica inválida o no finita: ${key}`);
    }
    metrics[cleanKey] = val;
  }
  return metrics;
}

function validateSafeRelativeDatasetPath(rawPath: string): string {
  if (
    !rawPath ||
    rawPath !== rawPath.trim() ||
    /[\x00-\x1f\x7f]/.test(rawPath) ||
    isAbsolute(rawPath) ||
    win32.isAbsolute(rawPath) ||
    /^[a-zA-Z]:/.test(rawPath) ||
    rawPath.startsWith('\\\\') ||
    rawPath.startsWith('/')
  ) {
    throw new ResearchExperimentError('unsafe-path', 'relativePath de dataset inválida.');
  }
  const normalized = rawPath.replace(/\\/g, '/');
  const segments = normalized.split('/');
  for (const seg of segments) {
    const trimmedSeg = seg.trim();
    if (!trimmedSeg || trimmedSeg === '.' || trimmedSeg === '..') {
      throw new ResearchExperimentError('unsafe-path', 'relativePath de dataset no puede salir de la raíz.');
    }
    const lower = trimmedSeg.toLowerCase();
    if (
      FORBIDDEN_SEGMENTS.has(lower) ||
      lower === '.env' ||
      lower.startsWith('.env.') ||
      ['.npmrc', '.netrc', '.pypirc', 'id_rsa', 'id_ed25519'].includes(lower) ||
      /\.(pem|key|p12|pfx)$/.test(lower)
    ) {
      throw new ResearchExperimentError('unsafe-path', 'relativePath apunta a una ruta sensible bloqueada.');
    }
  }
  return segments.join('/');
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(v => canonicalJson(v)).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    const keys = Object.keys(rec).sort();
    return `{${keys.map(k => `${JSON.stringify(k)}:${canonicalJson(rec[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function computeReproducibilityDigest(exp: {
  hypothesis: string;
  method: string;
  seed: string | number | null;
  parameters: ExperimentParameters;
  environment: ExperimentEnvironmentSpec;
  datasets: ExperimentDatasetVersion[];
  transformations: ExperimentTransformationStep[];
}): string {
  const payload = canonicalJson({
    hypothesis: exp.hypothesis,
    method: exp.method,
    seed: exp.seed,
    parameters: exp.parameters,
    environment: exp.environment,
    datasets: exp.datasets.map(d => ({ label: d.label, version: d.version, sha256: d.sha256 })),
    transformations: exp.transformations.map(t => ({
      order: t.order,
      name: t.name,
      inputSha256s: [...t.inputSha256s].sort(),
      outputSha256: t.outputSha256,
      parameters: t.parameters,
      seed: t.seed ?? null,
      scriptRef: t.scriptRef ?? null,
      lineageSha256: t.lineageSha256,
    })),
  });
  return createHash('sha256').update(payload).digest('hex');
}

function isValidParameterRecord(value: unknown): value is ExperimentParameters {
  if (!isRecord(value)) return false;
  return Object.values(value).every(
    v => v === null || typeof v === 'boolean' || typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v)),
  );
}

function isValidSeedValue(value: unknown): boolean {
  return value === undefined || value === null || typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));
}

function isValidPersistedState(value: unknown): value is PersistedResearchExperimentsState {
  if (!isRecord(value)) return false;
  if (value.format !== STATE_FORMAT || value.version !== researchExperimentSchemaVersion) return false;
  if (!isIsoDate(value.updatedAt) || !Array.isArray(value.experiments)) return false;
  for (const exp of value.experiments) {
    if (!isRecord(exp)) return false;
    if (typeof exp.experimentId !== 'string' || !exp.experimentId.trim()) return false;
    if (typeof exp.projectId !== 'string' || !exp.projectId.trim()) return false;
    if (typeof exp.title !== 'string' || typeof exp.hypothesis !== 'string' || typeof exp.method !== 'string') return false;
    if (!VALID_STATUSES.has(exp.status as ExperimentStatus)) return false;
    if (exp.seed !== null && typeof exp.seed !== 'string' && !(typeof exp.seed === 'number' && Number.isFinite(exp.seed))) return false;
    if (!isValidParameterRecord(exp.parameters)) return false;
    if (!isRecord(exp.environment) || typeof exp.environment.runtime !== 'string' || !isRecord(exp.environment.dependencies)) return false;
    if (!Object.values(exp.environment.dependencies).every(v => typeof v === 'string')) return false;
    if (exp.environment.os !== undefined && typeof exp.environment.os !== 'string') return false;
    if (exp.environment.hardwareNotes !== undefined && typeof exp.environment.hardwareNotes !== 'string') return false;
    if (typeof exp.reproducibilityDigest !== 'string' || !SHA256_RE.test(exp.reproducibilityDigest)) return false;
    if (!isIsoDate(exp.createdAt) || !isIsoDate(exp.updatedAt)) return false;
    if (!Array.isArray(exp.datasets) || !Array.isArray(exp.transformations) || !Array.isArray(exp.results)) return false;
    const knownLineageShas = new Set<string>();
    const seenDatasetVersions = new Set<string>();
    for (const d of exp.datasets) {
      if (!isRecord(d) || typeof d.datasetId !== 'string' || typeof d.label !== 'string' || typeof d.version !== 'string') return false;
      const dsKey = JSON.stringify([d.label, d.version]);
      if (seenDatasetVersions.has(dsKey)) return false;
      seenDatasetVersions.add(dsKey);
      if (typeof d.sha256 !== 'string' || !SHA256_RE.test(d.sha256) || !isIsoDate(d.recordedAt)) return false;
      if (d.byteSize !== undefined && (typeof d.byteSize !== 'number' || !Number.isFinite(d.byteSize) || d.byteSize < 0)) return false;
      if (d.relativePath !== undefined && d.relativePath !== null && typeof d.relativePath !== 'string') return false;
      if (d.artifactId !== undefined && d.artifactId !== null && typeof d.artifactId !== 'string') return false;
      knownLineageShas.add(d.sha256);
    }
    for (let idx = 0; idx < exp.transformations.length; idx++) {
      const t = exp.transformations[idx];
      if (!isRecord(t) || typeof t.stepId !== 'string' || typeof t.order !== 'number' || t.order !== idx + 1) return false;
      if (typeof t.name !== 'string' || typeof t.description !== 'string' || !Array.isArray(t.inputSha256s) || t.inputSha256s.length === 0) return false;
      if (!t.inputSha256s.every(h => typeof h === 'string' && SHA256_RE.test(h) && knownLineageShas.has(h))) return false;
      if (typeof t.outputSha256 !== 'string' || !SHA256_RE.test(t.outputSha256)) return false;
      if (typeof t.lineageSha256 !== 'string' || !SHA256_RE.test(t.lineageSha256) || !isValidParameterRecord(t.parameters)) return false;
      if (!isValidSeedValue(t.seed)) return false;
      if (t.scriptRef !== undefined && t.scriptRef !== null && typeof t.scriptRef !== 'string') return false;
      if (!isIsoDate(t.recordedAt)) return false;
      knownLineageShas.add(t.outputSha256);
    }
    const recomputedDigest = computeReproducibilityDigest(exp as unknown as ResearchExperimentRecord);
    if (recomputedDigest !== exp.reproducibilityDigest) return false;
    for (const r of exp.results) {
      if (!isRecord(r) || typeof r.resultId !== 'string' || !isIsoDate(r.recordedAt)) return false;
      if (!VALID_VERDICTS.has(r.verdict as ExperimentVerdict) || !isRecord(r.metrics)) return false;
      if (!Object.values(r.metrics).every(v => typeof v === 'number' && Number.isFinite(v))) return false;
      if (!Array.isArray(r.outputArtifactSha256s) || !r.outputArtifactSha256s.every(h => typeof h === 'string' && SHA256_RE.test(h))) return false;
      if (typeof r.notes !== 'string') return false;
    }
  }
  return true;
}

export class ResearchExperimentService implements ResearchExperimentApi {
  readonly statePath: string;
  private readonly nowOption?: () => Date;
  private readonly resolveProjectRoot?: (projectId: string) => string | null;
  private state: PersistedResearchExperimentsState;

  constructor(dataRoot: string, options: ResearchExperimentServiceOptions = {}) {
    if (typeof dataRoot !== 'string' || !dataRoot.trim()) {
      throw new ResearchExperimentError('invalid-input', 'Se requiere una carpeta dataRoot válida.');
    }
    ensurePlainDirectory(dataRoot);
    this.nowOption = options.now;
    this.resolveProjectRoot = options.resolveProjectRoot;
    this.statePath = join(resolve(dataRoot), 'research-experiments-v1.json');
    this.state = this.loadState();
  }

  private nowIso(): string {
    const now = this.nowOption ? this.nowOption() : new Date();
    if (!Number.isFinite(now.getTime())) {
      throw new ResearchExperimentError('invalid-input', 'Reloj de servicio inválido.');
    }
    return now.toISOString();
  }

  private loadState(): PersistedResearchExperimentsState {
    assertNoSymlinkSegments(this.statePath, { allowMissingSuffix: true });
    let stat;
    try {
      stat = lstatSync(this.statePath, { bigint: true, throwIfNoEntry: false });
    } catch (error) {
      throw new ResearchExperimentError('unsafe-state', `Error inspeccionando cuaderno de experimentos: ${redactHostPaths(error instanceof Error ? error.message : String(error))}`);
    }
    if (!stat) {
      return {
        format: STATE_FORMAT,
        version: researchExperimentSchemaVersion,
        updatedAt: this.nowIso(),
        experiments: [],
      };
    }
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1n) {
      throw new ResearchExperimentError('unsafe-state', 'El archivo de experimentos debe ser un archivo regular único sin enlaces.');
    }
    let raw: string;
    try {
      raw = readBoundedFileByFd(this.statePath, maxProjectStateBytes).toString('utf8');
    } catch (error) {
      throw new ResearchExperimentError('unsafe-state', `Lectura insegura del estado: ${redactHostPaths(error instanceof Error ? error.message : String(error))}`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new ResearchExperimentError('incompatible-store', 'El estado de experimentos está corrupto (JSON inválido).');
    }
    if (!isValidPersistedState(parsed)) {
      throw new ResearchExperimentError('incompatible-store', 'Esquema incompatible en el almacén de experimentos.');
    }
    return parsed;
  }

  private saveState(): void {
    assertNoSymlinkSegments(this.statePath, { allowMissingSuffix: true });
    writeProjectState(this.statePath, this.state);
  }

  private findExperimentOrThrow(experimentId: string): ResearchExperimentRecord {
    const id = cleanIdentity(experimentId, 'experimentId');
    const found = this.state.experiments.find(e => e.experimentId === id);
    if (!found) throw new ResearchExperimentError('not-found', `Experimento no encontrado: ${id}`);
    return found;
  }

  async getSnapshot(projectId?: string): Promise<ResearchExperimentsSnapshot> {
    const filterPid = projectId !== undefined ? cleanIdentity(projectId, 'projectId') : null;
    const experiments = this.state.experiments
      .filter(e => !filterPid || e.projectId === filterPid)
      .map(e => structuredClone(e));
    return {
      schemaVersion: researchExperimentSchemaVersion,
      statePath: this.statePath,
      updatedAt: this.state.updatedAt,
      totalCount: experiments.length,
      experiments,
    };
  }

  async getExperiment(experimentId: string): Promise<ResearchExperimentRecord> {
    return structuredClone(this.findExperimentOrThrow(experimentId));
  }

  async createExperiment(input: CreateExperimentInput): Promise<ResearchExperimentRecord> {
    if (!isRecord(input as unknown)) throw new ResearchExperimentError('invalid-input', 'Entrada de experimento inválida.');
    const projectId = cleanIdentity(input.projectId, 'projectId');
    const title = sanitizeText(input.title, 180);
    const hypothesis = sanitizeText(input.hypothesis, 1200);
    const method = sanitizeText(input.method, 1200);
    if (!title || !hypothesis || !method) {
      throw new ResearchExperimentError('invalid-input', 'Se requieren title, hypothesis y method.');
    }
    const status: ExperimentStatus = input.status ?? 'draft';
    if (!VALID_STATUSES.has(status)) throw new ResearchExperimentError('invalid-input', 'status inválido.');
    const seed = validateSeed(input.seed);
    const parameters = validateParameters(input.parameters);
    const environment = validateEnvironment(input.environment);
    const now = this.nowIso();

    const record: ResearchExperimentRecord = {
      experimentId: `exp-${randomUUID()}`,
      projectId,
      title,
      hypothesis,
      method,
      status,
      seed,
      parameters,
      environment,
      datasets: [],
      transformations: [],
      results: [],
      reproducibilityDigest: '',
      createdAt: now,
      updatedAt: now,
    };
    record.reproducibilityDigest = computeReproducibilityDigest(record);
    this.state.experiments.push(record);
    this.state.updatedAt = now;
    this.saveState();
    return structuredClone(record);
  }

  async registerDataset(input: RegisterDatasetInput): Promise<ResearchExperimentRecord> {
    if (!isRecord(input as unknown)) throw new ResearchExperimentError('invalid-input', 'Entrada de dataset inválida.');
    const exp = this.findExperimentOrThrow(input.experimentId);
    const label = sanitizeText(input.label, 120);
    const version = sanitizeText(input.version, 60);
    if (!label || !version) throw new ResearchExperimentError('invalid-input', 'Se requieren label y version del dataset.');
    if (exp.datasets.some(d => d.label === label && d.version === version)) {
      throw new ResearchExperimentError('invalid-input', `Ya existe el dataset "${label}" versión "${version}" en este experimento.`);
    }

    let relativePath: string | null = null;
    let computedSha: string | null = null;
    let byteSize: number | undefined = typeof input.byteSize === 'number' && Number.isFinite(input.byteSize) && input.byteSize >= 0
      ? Math.trunc(input.byteSize)
      : undefined;

    if (input.relativePath !== undefined && input.relativePath.trim() !== '') {
      relativePath = validateSafeRelativeDatasetPath(input.relativePath);
      const root = this.resolveProjectRoot?.(exp.projectId);
      if (!root || !root.trim()) {
        throw new ResearchExperimentError('unsafe-path', 'El proyecto no tiene una raíz local autorizada para verificar datasets.');
      }
      const candidate = resolve(root, relativePath);
      if (!isPathWithinRoot(root, candidate, { allowRoot: false })) {
        throw new ResearchExperimentError('unsafe-path', 'El dataset está fuera de la raíz del proyecto.');
      }
      let hashed: { size: number; sha256: string };
      try {
        hashed = hashBoundedFileByFd(relativePath, MAX_DATASET_HASH_BYTES, { projectRoot: root });
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | null)?.code;
        if (code === 'ENOENT') throw new ResearchExperimentError('not-found', `Dataset no encontrado en proyecto: ${relativePath}`);
        if (code === 'ERR_UNSAFE_FILE') throw new ResearchExperimentError('unsafe-path', 'Dataset bloqueado por política sin enlaces simbólicos.');
        throw new ResearchExperimentError('unsafe-path', redactHostPaths(error instanceof Error ? error.message : String(error), [root]));
      }
      computedSha = hashed.sha256.toLowerCase();
      byteSize = hashed.size;
      if (input.sha256 !== undefined) {
        const expected = validateSha256(input.sha256, 'sha256');
        if (expected !== computedSha) {
          throw new ResearchExperimentError('invalid-input', 'La huella SHA-256 proporcionada no coincide con el archivo en disco.');
        }
      }
    } else {
      computedSha = validateSha256(input.sha256, 'sha256');
    }

    const artifactId = input.artifactId ? sanitizeText(input.artifactId, 120) : null;
    const now = this.nowIso();
    const dataset: ExperimentDatasetVersion = {
      datasetId: `eds-${randomUUID()}`,
      label,
      version,
      sha256: computedSha,
      ...(byteSize !== undefined ? { byteSize } : {}),
      relativePath,
      artifactId,
      recordedAt: now,
    };

    exp.datasets.push(dataset);
    exp.updatedAt = now;
    exp.reproducibilityDigest = computeReproducibilityDigest(exp);
    this.state.updatedAt = now;
    this.saveState();
    return structuredClone(exp);
  }

  async recordTransformation(input: RecordTransformationInput): Promise<ResearchExperimentRecord> {
    if (!isRecord(input as unknown)) throw new ResearchExperimentError('invalid-input', 'Entrada de transformación inválida.');
    const exp = this.findExperimentOrThrow(input.experimentId);
    const name = sanitizeText(input.name, 140);
    const description = sanitizeText(input.description, 600);
    if (!name || !description) throw new ResearchExperimentError('invalid-input', 'Se requieren name y description.');
    if (!Array.isArray(input.inputSha256s) || input.inputSha256s.length === 0) {
      throw new ResearchExperimentError('lineage-error', 'La transformación debe declarar al menos un inputSha256.');
    }

    const knownShas = new Set<string>([
      ...exp.datasets.map(d => d.sha256),
      ...exp.transformations.map(t => t.outputSha256),
    ]);
    const normalizedInputs = input.inputSha256s.map((sha, idx) => validateSha256(sha, `inputSha256s[${idx}]`));
    for (const sha of normalizedInputs) {
      if (!knownShas.has(sha)) {
        throw new ResearchExperimentError('lineage-error', `El inputSha256 ${sha.slice(0, 12)} no pertenece al linaje del experimento.`);
      }
    }

    const outputSha256 = validateSha256(input.outputSha256, 'outputSha256');
    const parameters = validateParameters(input.parameters);
    const seed = input.seed !== undefined ? validateSeed(input.seed) : exp.seed;
    const scriptRef = input.scriptRef ? sanitizeText(input.scriptRef, 180) : null;
    const order = exp.transformations.length + 1;
    const prevDigest = exp.reproducibilityDigest;
    const lineageSha256 = createHash('sha256')
      .update(canonicalJson({ prevDigest, order, name, inputSha256s: [...normalizedInputs].sort(), outputSha256, parameters, seed, scriptRef }))
      .digest('hex');

    const now = this.nowIso();
    const step: ExperimentTransformationStep = {
      stepId: `etr-${randomUUID()}`,
      order,
      name,
      description,
      inputSha256s: normalizedInputs,
      outputSha256,
      parameters,
      seed,
      scriptRef,
      lineageSha256,
      recordedAt: now,
    };

    exp.transformations.push(step);
    if (exp.status === 'draft') exp.status = 'running';
    exp.updatedAt = now;
    exp.reproducibilityDigest = computeReproducibilityDigest(exp);
    this.state.updatedAt = now;
    this.saveState();
    return structuredClone(exp);
  }

  async recordResult(input: RecordExperimentResultInput): Promise<ResearchExperimentRecord> {
    if (!isRecord(input as unknown)) throw new ResearchExperimentError('invalid-input', 'Entrada de resultado inválida.');
    const exp = this.findExperimentOrThrow(input.experimentId);
    if (!VALID_VERDICTS.has(input.verdict)) throw new ResearchExperimentError('invalid-input', 'Veredicto inválido.');
    const metrics = validateMetrics(input.metrics);
    const outputArtifactSha256s = Array.isArray(input.outputArtifactSha256s)
      ? input.outputArtifactSha256s.map((h, i) => validateSha256(h, `outputArtifactSha256s[${i}]`))
      : [];
    const notes = sanitizeText(input.notes ?? '', 800);
    const now = this.nowIso();

    const entry: ExperimentResultEntry = {
      resultId: `eres-${randomUUID()}`,
      recordedAt: now,
      verdict: input.verdict,
      metrics,
      outputArtifactSha256s,
      notes,
    };
    exp.results.push(entry);
    if (input.markCompleted) exp.status = 'completed';
    else if (exp.status === 'draft') exp.status = 'running';
    exp.updatedAt = now;
    this.state.updatedAt = now;
    this.saveState();
    return structuredClone(exp);
  }

  async verifyDatasetsIntegrity(experimentId: string): Promise<DatasetIntegrityCheckResult> {
    const exp = this.findExperimentOrThrow(experimentId);
    const root = this.resolveProjectRoot?.(exp.projectId) ?? null;
    const items: DatasetIntegrityItem[] = [];

    for (const d of exp.datasets) {
      if (!d.relativePath) {
        items.push({
          datasetId: d.datasetId,
          label: d.label,
          version: d.version,
          relativePath: null,
          expectedSha256: d.sha256,
          actualSha256: null,
          status: 'unlinked',
        });
        continue;
      }
      const rel = validateSafeRelativeDatasetPath(d.relativePath);
      if (!root) {
        items.push({
          datasetId: d.datasetId,
          label: d.label,
          version: d.version,
          relativePath: rel,
          expectedSha256: d.sha256,
          actualSha256: null,
          status: 'missing',
        });
        continue;
      }
      const candidate = resolve(root, rel);
      if (!isPathWithinRoot(root, candidate, { allowRoot: false })) {
        throw new ResearchExperimentError('unsafe-path', 'Dataset vinculado fuera de la raíz autorizada.');
      }
      try {
        const current = hashBoundedFileByFd(rel, MAX_DATASET_HASH_BYTES, { projectRoot: root });
        const actual = current.sha256.toLowerCase();
        items.push({
          datasetId: d.datasetId,
          label: d.label,
          version: d.version,
          relativePath: rel,
          expectedSha256: d.sha256,
          actualSha256: actual,
          status: actual === d.sha256 ? 'intact' : 'modified',
        });
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | null)?.code;
        if (code === 'ENOENT') {
          items.push({
            datasetId: d.datasetId,
            label: d.label,
            version: d.version,
            relativePath: rel,
            expectedSha256: d.sha256,
            actualSha256: null,
            status: 'missing',
          });
        } else {
          throw new ResearchExperimentError('unsafe-path', redactHostPaths(error instanceof Error ? error.message : String(error), [root]));
        }
      }
    }

    const allIntact = items.length > 0 && items.every(item => item.status === 'intact');
    return {
      experimentId: exp.experimentId,
      checkedAt: this.nowIso(),
      allIntact,
      items,
    };
  }

  async compareExperiments(experimentIdA: string, experimentIdB: string): Promise<ExperimentComparisonResult> {
    const expA = this.findExperimentOrThrow(experimentIdA);
    const expB = this.findExperimentOrThrow(experimentIdB);

    const environmentDiffs: string[] = [];
    if (expA.environment.runtime !== expB.environment.runtime) {
      environmentDiffs.push(`runtime: "${expA.environment.runtime}" vs "${expB.environment.runtime}"`);
    }
    if ((expA.environment.os ?? '') !== (expB.environment.os ?? '')) {
      environmentDiffs.push(`os: "${expA.environment.os ?? ''}" vs "${expB.environment.os ?? ''}"`);
    }
    if ((expA.environment.hardwareNotes ?? '') !== (expB.environment.hardwareNotes ?? '')) {
      environmentDiffs.push(`hardwareNotes: "${expA.environment.hardwareNotes ?? ''}" vs "${expB.environment.hardwareNotes ?? ''}"`);
    }
    const depKeys = new Set([...Object.keys(expA.environment.dependencies), ...Object.keys(expB.environment.dependencies)]);
    for (const dep of [...depKeys].sort()) {
      const va = expA.environment.dependencies[dep];
      const vb = expB.environment.dependencies[dep];
      if (va !== vb) environmentDiffs.push(`dep(${dep}): "${va ?? 'ausente'}" vs "${vb ?? 'ausente'}"`);
    }

    const paramKeys = new Set([...Object.keys(expA.parameters), ...Object.keys(expB.parameters)]);
    const parameterDiffs: Array<{ key: string; valueA: ExperimentParameterValue | undefined; valueB: ExperimentParameterValue | undefined }> = [];
    for (const key of [...paramKeys].sort()) {
      if (expA.parameters[key] !== expB.parameters[key]) {
        parameterDiffs.push({ key, valueA: expA.parameters[key], valueB: expB.parameters[key] });
      }
    }

    const indexDatasets = (list: ExperimentDatasetVersion[]) => {
      const map = new Map<string, ExperimentDatasetVersion>();
      for (const d of list) {
        map.set(JSON.stringify([d.label, d.version]), d);
      }
      return map;
    };
    const dsA = indexDatasets(expA.datasets);
    const dsB = indexDatasets(expB.datasets);
    const allDsKeys = new Set([...dsA.keys(), ...dsB.keys()]);
    const datasetDiffs: ExperimentComparisonResult['datasetDiffs'] = [];
    for (const key of [...allDsKeys].sort()) {
      const a = dsA.get(key);
      const b = dsB.get(key);
      if (!a || !b || a.sha256 !== b.sha256 || a.version !== b.version) {
        datasetDiffs.push({
          label: (a ?? b)!.label,
          sha256A: a?.sha256 ?? null,
          sha256B: b?.sha256 ?? null,
          versionA: a?.version ?? null,
          versionB: b?.version ?? null,
        });
      }
    }

    const txByOrderA = new Map(expA.transformations.map(t => [t.order, t]));
    const txByOrderB = new Map(expB.transformations.map(t => [t.order, t]));
    const allOrders = [...new Set([...txByOrderA.keys(), ...txByOrderB.keys()])].sort((a, b) => a - b);
    const transformationDiffs: ExperimentComparisonResult['transformationDiffs'] = [];
    for (const order of allOrders) {
      const ta = txByOrderA.get(order);
      const tb = txByOrderB.get(order);
      if (!ta || !tb || ta.lineageSha256 !== tb.lineageSha256 || ta.name !== tb.name) {
        transformationDiffs.push({
          order,
          nameA: ta?.name ?? null,
          nameB: tb?.name ?? null,
          lineageA: ta?.lineageSha256 ?? null,
          lineageB: tb?.lineageSha256 ?? null,
        });
      }
    }

    const collectLatestMetrics = (results: ExperimentResultEntry[]): Record<string, number> => {
      const merged: Record<string, number> = {};
      for (const res of results) {
        for (const [k, v] of Object.entries(res.metrics)) {
          merged[k] = v;
        }
      }
      return merged;
    };
    const latestA = collectLatestMetrics(expA.results);
    const latestB = collectLatestMetrics(expB.results);
    const metricKeys = new Set([...Object.keys(latestA), ...Object.keys(latestB)]);
    const metricDeltas: ExperimentMetricDelta[] = [...metricKeys].sort().map(metric => {
      const valueA = metric in latestA ? latestA[metric]! : null;
      const valueB = metric in latestB ? latestB[metric]! : null;
      return {
        metric,
        valueA,
        valueB,
        delta: valueA !== null && valueB !== null ? Number((valueB - valueA).toFixed(8)) : null,
      };
    });

    return {
      experimentIdA: expA.experimentId,
      experimentIdB: expB.experimentId,
      seedEqual: expA.seed === expB.seed,
      environmentDiffs,
      parameterDiffs,
      datasetDiffs,
      transformationDiffs,
      metricDeltas,
      identicalReproducibilityDigest: expA.reproducibilityDigest === expB.reproducibilityDigest,
    };
  }

  async exportNotebookMarkdown(experimentId: string): Promise<string> {
    const exp = this.findExperimentOrThrow(experimentId);
    const root = this.resolveProjectRoot?.(exp.projectId) ?? null;
    const roots = root ? [root] : [];
    const md = (s: string) => sanitizeMarkdownInline(s, roots);

    const lines: string[] = [
      `# Cuaderno de Experimento · ${md(exp.title)}`,
      '',
      `- **ID:** ${md(exp.experimentId)}`,
      `- **Proyecto:** ${md(exp.projectId)}`,
      `- **Estado:** ${exp.status}`,
      `- **Digest de reproducibilidad:** ${exp.reproducibilityDigest}`,
      `- **Seed:** ${exp.seed === null ? 'ninguna' : md(String(exp.seed))}`,
      `- **Entorno:** ${md(exp.environment.runtime)}${exp.environment.os ? ` (${md(exp.environment.os)})` : ''}`,
      '',
      '## Hipótesis',
      md(exp.hypothesis),
      '',
      '## Método',
      md(exp.method),
      '',
      '## Parámetros',
      ...Object.keys(exp.parameters).sort().map(k => `- **${md(k)}**: ${md(String(exp.parameters[k]))}`),
      ...(Object.keys(exp.parameters).length === 0 ? ['- (sin parámetros explícitos)'] : []),
      '',
      '## Dependencias',
      ...Object.keys(exp.environment.dependencies).sort().map(d => `- **${md(d)}**: ${md(exp.environment.dependencies[d]!)}`),
      ...(Object.keys(exp.environment.dependencies).length === 0 ? ['- (ninguna)'] : []),
      '',
      '## Versiones de Datos',
      ...exp.datasets.map(d =>
        `- **${md(d.label)}** (${md(d.version)}) · SHA-256: ${d.sha256}${d.relativePath ? ` · ruta: ${md(d.relativePath)}` : ''}`,
      ),
      ...(exp.datasets.length === 0 ? ['- (sin datasets registrados)'] : []),
      '',
      '## Cadena de Transformaciones',
      ...exp.transformations.map(t =>
        `${t.order}. **${md(t.name)}** — ${md(t.description)} · salida: ${t.outputSha256.slice(0, 16)} · linaje: ${t.lineageSha256.slice(0, 16)}`,
      ),
      ...(exp.transformations.length === 0 ? ['- (sin transformaciones registradas)'] : []),
      '',
      '## Resultados',
      ...exp.results.map(r => {
        const metricsStr = Object.keys(r.metrics).sort().map(m => `${md(m)}=${r.metrics[m]}`).join(', ');
        return `- [${md(r.recordedAt)}] Veredicto **${r.verdict}** · métricas: ${metricsStr}${r.notes ? ` · ${md(r.notes)}` : ''}`;
      }),
      ...(exp.results.length === 0 ? ['- (sin resultados registrados)'] : []),
      '',
    ];
    return lines.join('\n');
  }
}
