import { randomUUID } from 'node:crypto';
import { lstatSync, readdirSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { CapabilityManifestError, type CapabilityManifest, type CapabilityProvenance } from '../../contracts/src/capability.ts';
import type { ActivationProposal, ForgeAcquisitionRecord, ForgeAcquisitionSnapshot, ForgePrototypeRunner, ForgeQaRunner, StartForgeAcquisitionInput } from '../../contracts/src/forge-acquisition.ts';
import { qaOutcomes, type QaEvidenceRecord } from '../../contracts/src/qa.ts';
import { maxProjectStateBytes, writeProjectState } from '../../storage/src/acp-workspace-store.ts';
import { computePackageFilesDigest, ForgeManifestRegistry, validateCapabilityManifest } from './forge-manifest-registry.ts';
import { evaluateCapabilityLicensingAndProvenance } from './license-analyzer.ts';
import { assertNoSymlinkSegments, copyFileAtomicByFd, ensurePlainDirectory, isLocalAbsolutePath, isPathWithinRoot, readBoundedFileByFd } from './security-primitives.ts';

const LIMIT = 64 * 1024 * 1024;
const FORMAT = 'arconte-forge-acquisitions';
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const errorCode = (e: unknown): string | undefined => (e as NodeJS.ErrnoException | null)?.code;
const nonempty = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
function relativeFile(value: string): string {
  if (!nonempty(value) || value !== value.trim() || /[\0:]/.test(value) || isAbsolute(value) || value.startsWith('\\') || value.startsWith('/')) {
    throw new Error('Ruta relativa de archivo inválida.');
  }
  const normalized = value.replaceAll('\\', '/');
  if (normalized.split('/').some(p => !p || p === '.' || p === '..' || FORBIDDEN_KEYS.has(p))) {
    throw new Error('Ruta relativa de archivo inválida.');
  }
  return normalized;
}
function safeFile(root: string, file: string): string {
  const path = resolve(root, ...relativeFile(file).split('/'));
  assertNoSymlinkSegments(path, { allowMissingSuffix: true });
  if (!isPathWithinRoot(root, path)) throw new Error('Archivo fuera de la raíz autorizada.');
  return path;
}
function scan(root: string): string[] {
  assertNoSymlinkSegments(root);
  if (!lstatSync(root).isDirectory()) throw new Error('Workspace inválido.');
  const files: string[] = [];
  const walk = (dir: string, prefix: string) => {
    for (const name of readdirSync(dir)) {
      const rel = prefix ? `${prefix}/${name}` : name;
      const path = safeFile(root, rel); const stat = lstatSync(path);
      if (stat.isSymbolicLink()) throw new Error('Enlace simbólico en workspace.');
      if (stat.isDirectory()) walk(path, rel);
      else if (stat.isFile() && stat.nlink === 1) files.push(rel);
      else throw new Error('Archivo especial o hardlink en workspace.');
    }
  };
  walk(root, ''); return files.sort();
}
function validateRequest(request: StartForgeAcquisitionInput): void {
  if (!plain(request) || !/^[a-z0-9][a-z0-9._-]{1,63}$/.test(request.capabilityId) || !/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(request.version) || !nonempty(request.name) || !nonempty(request.goal) || !Array.isArray(request.examples) || !request.examples.length || !request.examples.every(nonempty) || !Array.isArray(request.acceptanceCriteria) || !request.acceptanceCriteria.length) throw new Error('Solicitud de adquisición inválida.');
  const ids = new Set<string>();
  let hasMandatory = false;
  for (const c of request.acceptanceCriteria) {
    if (!plain(c) || !nonempty(c.id) || ids.has(c.id) || !nonempty(c.title) || typeof c.mandatory !== 'boolean' || !nonempty(c.verificationMethod)) throw new Error('Criterio de aceptación inválido o duplicado.');
    if (c.mandatory) hasMandatory = true;
    ids.add(c.id);
  }
  if (!hasMandatory) throw new Error('Debe existir al menos un criterio de aceptación obligatorio.');
  const s = request.source;
  if (!plain(s) || !plain(s.licensing) || !plain(s.runtime) || !Array.isArray(s.actions) || !plain(s.permissions) || s.permissions.allowPrivilegeEscalation !== false || s.permissions.allowPowerControl !== false || !plain(s.uiExtensions) || s.uiExtensions.injectsIntoPrivilegedRenderer !== false || !plain(s.lifecycle) || !Array.isArray(s.authors) || !s.authors.every(x => typeof x === 'string') || typeof s.location !== 'string' || typeof s.commitOrHash !== 'string' || !['local-workspace','git-repository','archive-file','built-in-forge','imported-untrusted'].includes(s.sourceKind) || (s.binaryAnalysisOnly !== undefined && typeof s.binaryAnalysisOnly !== 'boolean') || (request.overwriteDraft !== undefined && typeof request.overwriteDraft !== 'boolean')) throw new Error('Fuente de adquisición inválida.');
  if ((s.sourceDir === undefined) !== (s.sourceFiles === undefined) || (s.sourceDir !== undefined && (!isLocalAbsolutePath(s.sourceDir) || !Array.isArray(s.sourceFiles) || !s.sourceFiles.length || !s.sourceFiles.every(nonempty)))) throw new Error('sourceDir y sourceFiles deben declararse juntos.');
  if (s.sourceFiles) s.sourceFiles.forEach(relativeFile);
  if (typeof s.licensing.spdxExpression !== 'string' || !Array.isArray(s.licensing.notices) || !s.licensing.notices.every(x => typeof x === 'string') || !Array.isArray(s.licensing.dependencies) || s.licensing.dependencies.some(d => !plain(d) || typeof d.license !== 'string') || typeof s.licensing.attributionPreserved !== 'boolean' || typeof s.licensing.compatibilityResolved !== 'boolean') throw new Error('Licencia inválida.');
}
function validateQaEvidenceArray(
  evidence: unknown,
  criteria: Set<string>,
  expectedRunId: string,
): Record<string, string> {
  if (!Array.isArray(evidence)) throw new Error('Evidencia QA inválida.');
  const seen = new Set<string>();
  const mergedArtifactSha256s: Record<string, string> = {};
  for (const e of evidence) {
    if (
      !plain(e) ||
      e.schemaVersion !== 1 ||
      !nonempty(e.id) ||
      !nonempty(e.planId) ||
      !nonempty(e.caseId) ||
      !nonempty(e.snapshot) ||
      !nonempty(e.criterionId) ||
      !criteria.has(e.criterionId) ||
      seen.has(e.criterionId) ||
      e.runId !== expectedRunId ||
      typeof e.outcome !== 'string' ||
      !(qaOutcomes as readonly string[]).includes(e.outcome) ||
      !Array.isArray(e.artifactIds) ||
      !e.artifactIds.every(nonempty) ||
      !plain(e.artifactSha256s) ||
      !nonempty(e.recordedAt) ||
      !Number.isFinite(Date.parse(e.recordedAt)) ||
      typeof e.satisfiesCriterion !== 'boolean' ||
      (e.stale !== undefined && typeof e.stale !== 'boolean')
    ) {
      throw new Error('Evidencia QA inválida.');
    }
    for (const [k, v] of Object.entries(e.artifactSha256s)) {
      if (FORBIDDEN_KEYS.has(k) || !nonempty(k) || typeof v !== 'string' || !SHA256_HEX_RE.test(v.trim())) {
        throw new Error('Hash de artefacto QA inválido.');
      }
      const normHash = v.trim().toLowerCase();
      if (Object.prototype.hasOwnProperty.call(mergedArtifactSha256s, k) && mergedArtifactSha256s[k] !== normHash) {
        throw new Error('Conflicto de hash SHA-256 en artifactSha256s.');
      }
      mergedArtifactSha256s[k] = normHash;
    }
    seen.add(e.criterionId);
  }
  return mergedArtifactSha256s;
}

function provenance(input: StartForgeAcquisitionInput): CapabilityProvenance {
  const s = input.source;
  return { sourceKind: s.sourceKind, location: s.location, commitOrHash: s.commitOrHash, authors: s.authors, adaptationMethod: s.adaptationMethod ?? (s.sourceKind === 'built-in-forge' ? 'Construcción propia' : 'Adaptación controlada'), ...(s.binaryAnalysisOnly !== undefined ? { binaryAnalysisOnly: s.binaryAnalysisOnly } : {}) };
}
export interface ForgeAcquisitionServiceOptions { registry?: ForgeManifestRegistry; prototypeRunner?: ForgePrototypeRunner; qaRunner?: ForgeQaRunner; now?: () => Date; maxPackageBytes?: number }
interface State { format: typeof FORMAT; version: 1; updatedAt: string; acquisitions: ForgeAcquisitionRecord[] }
export class ForgeAcquisitionService {
  readonly dataRoot: string; readonly acquisitionsDir: string; readonly statePath: string;
  private readonly registry: ForgeManifestRegistry; private readonly options: ForgeAcquisitionServiceOptions;
  private readonly maxPackageBytes: number;
  constructor(dataRoot: string, options: ForgeAcquisitionServiceOptions = {}) {
    if (!isLocalAbsolutePath(dataRoot) || dataRoot.trim().split(/[/\\]+/).includes('..')) throw new Error('dataRoot debe ser local y absoluto.');
    if (options.maxPackageBytes !== undefined && (!Number.isInteger(options.maxPackageBytes) || options.maxPackageBytes < 1 || options.maxPackageBytes > LIMIT)) throw new Error('maxPackageBytes inválido.');
    assertNoSymlinkSegments(dataRoot.trim(), { allowMissingSuffix: true });
    this.dataRoot = resolve(dataRoot.trim()); this.acquisitionsDir = join(this.dataRoot, 'forge', 'acquisitions'); this.statePath = join(this.acquisitionsDir, 'acquisitions-v1.json');
    this.options = options; this.maxPackageBytes = options.maxPackageBytes ?? LIMIT; this.registry = options.registry ?? new ForgeManifestRegistry(this.dataRoot);
  }
  private time(): string { return (this.options.now?.() ?? new Date()).toISOString(); }
  private load(): State {
    let raw: Buffer;
    try {
      raw = readBoundedFileByFd(this.statePath, maxProjectStateBytes, { projectRoot: this.acquisitionsDir });
    } catch (error) {
      const code = errorCode(error);
      if (code === 'ENOENT') return { format: FORMAT, version: 1, updatedAt: this.time(), acquisitions: [] };
      if (code === 'ERR_FILE_TOO_LARGE') throw new CapabilityManifestError('incompatible-store', 'Estado de adquisiciones excede el límite permitido.');
      throw new CapabilityManifestError('unsafe-path', `Estado de adquisiciones inseguro: ${error instanceof Error ? error.message : String(error)}`);
    }
    let state: State;
    try { state = JSON.parse(raw.toString('utf8')) as State; } catch { throw new CapabilityManifestError('incompatible-store', 'Estado de adquisiciones ilegible.'); }
    try {
      if (!plain(state) || state.format !== FORMAT || state.version !== 1 || !nonempty(state.updatedAt) || !Number.isFinite(Date.parse(state.updatedAt)) || !Array.isArray(state.acquisitions)) throw new Error();
      const ids = new Set<string>();
      for (const r of state.acquisitions) {
        if (!plain(r) || !nonempty(r.id) || !/^[0-9a-f-]{36}$/i.test(r.id) || ids.has(r.id) || !['running','blocked','qa-blocked','reused','proposed'].includes(r.status) || !plain(r.duplicateCheck) || typeof r.duplicateCheck.found !== 'boolean' || !Array.isArray(r.qaEvidence) || !nonempty(r.createdAt) || !Number.isFinite(Date.parse(r.createdAt)) || !nonempty(r.updatedAt) || !Number.isFinite(Date.parse(r.updatedAt)) || (r.workspaceDir !== null && r.workspaceDir !== join(this.acquisitionsDir, r.id, 'workspace')) || (r.proposal !== null && r.status !== 'proposed')) throw new Error();
        ids.add(r.id); validateRequest(r.request);
        if (r.status === 'proposed') {
          if (r.workspaceDir !== join(this.acquisitionsDir, r.id, 'workspace') || !plain(r.proposal) || r.proposal.acquisitionId !== r.id || r.proposal.capabilityId !== r.request.capabilityId || r.proposal.version !== r.request.version || r.proposal.releaseStatus !== 'verified') throw new Error();
          const m = validateCapabilityManifest(r.proposal.manifest);
          if (m.identity.id !== r.request.capabilityId || m.identity.version !== r.request.version || !m.qaEvidence.passed || !m.qaEvidence.mandatoryChecksPassed || m.qaEvidence.examinedVersion !== r.request.version || m.qaEvidence.examinedPackageSha256 !== m.distribution.packageSha256 || !plain(r.proposal.digests) || r.proposal.digests.packageSha256 !== m.distribution.packageSha256 || !isDeepStrictEqual(r.proposal.digests.fileSha256s, m.distribution.fileSha256s) || !isDeepStrictEqual(r.proposal.effectivePermissions, m.permissions) || r.proposal.runId !== m.qaEvidence.runId) throw new Error();
          const mergedFromDisk = validateQaEvidenceArray(r.qaEvidence, new Set(r.request.acceptanceCriteria.map(c => c.id)), m.qaEvidence.runId);
          if (!isDeepStrictEqual(mergedFromDisk, m.qaEvidence.artifactSha256s) || !isDeepStrictEqual(r.proposal.qaEvidence, r.qaEvidence) || r.request.acceptanceCriteria.some(c => c.mandatory && !r.qaEvidence.some(e => e.criterionId === c.id && e.outcome === 'passed' && e.satisfiesCriterion && !e.stale && e.runId === m.qaEvidence.runId))) throw new Error();
        }
      }
    } catch { throw new CapabilityManifestError('incompatible-store', 'Estado de adquisiciones incompatible o alterado.'); }
    return state;
  }
  private save(record: ForgeAcquisitionRecord): void {
    const state = this.load(); const index = state.acquisitions.findIndex(r => r.id === record.id);
    record.updatedAt = this.time(); state.updatedAt = record.updatedAt;
    if (index < 0) state.acquisitions.push(structuredClone(record)); else state.acquisitions[index] = structuredClone(record);
    ensurePlainDirectory(this.acquisitionsDir); writeProjectState(this.statePath, state);
  }
  async getSnapshot(): Promise<ForgeAcquisitionSnapshot> {
    const state = this.load();
    return structuredClone({ schemaVersion: 1, statePath: this.statePath, updatedAt: state.updatedAt,
      acquisitions: state.acquisitions, runnersAvailable: !!this.options.prototypeRunner && !!this.options.qaRunner });
  }
  async startAcquisition(input: StartForgeAcquisitionInput): Promise<ForgeAcquisitionRecord> {
    const request = structuredClone(input); validateRequest(request);
    // Sin ejecutores la adquisición no puede terminar: se rechaza antes de guardar el registro o crear
    // el workspace, para no dejar en disco un registro bloqueado y una carpeta vacía por cada intento.
    const prototypeRunner = this.options.prototypeRunner; const qaRunner = this.options.qaRunner;
    // El error conserva su texto hasta la interfaz: quien lo intenta debe saber que la función no está conectada.
    if (!prototypeRunner) throw new CapabilityManifestError('qa-required', 'La adquisición de capacidades no está disponible en esta versión: falta el ejecutor de prototipos (Falta prototypeRunner.).');
    if (!qaRunner) throw new CapabilityManifestError('qa-required', 'La adquisición de capacidades no está disponible en esta versión: falta el ejecutor de calidad (Falta qaRunner.).');
    const id = randomUUID(); const now = this.time();
    const record: ForgeAcquisitionRecord = { id, status: 'running', request, duplicateCheck: { found: false, version: null, status: null }, strategy: null, strategyJustification: null, licenseEvaluation: null, workspaceDir: null, qaEvidence: [], proposal: null, error: null, createdAt: now, updatedAt: now };
    this.save(record);
    try {
      const snapshot = await this.registry.getSnapshot();
      const existing = snapshot.capabilities.find(c => c.id === request.capabilityId)?.releases.find(r => r.manifest.identity.version === request.version && (r.status === 'active' || r.status === 'verified'));
      if (existing) { record.duplicateCheck = { found: true, version: existing.manifest.identity.version, status: existing.status }; record.strategy = 'reuse-existing'; record.strategyJustification = 'Ya existe esta versión verificada o activa.'; record.status = 'reused'; this.save(record); return structuredClone(record); }
      const sameVersion = snapshot.capabilities.find(c => c.id === request.capabilityId)?.releases.find(r => r.manifest.identity.version === request.version);
      if (sameVersion) {
        record.duplicateCheck = { found: true, version: sameVersion.manifest.identity.version, status: sameVersion.status };
        if (sameVersion.status !== 'draft' || !request.overwriteDraft) throw new Error('La versión ya existe y no puede sustituirse sin overwriteDraft para un borrador.');
      }
      const prov = provenance(request); record.licenseEvaluation = evaluateCapabilityLicensingAndProvenance(prov, request.source.licensing);
      if (!record.licenseEvaluation.canDistribute || record.licenseEvaluation.distributionBlocked) { record.status = 'blocked'; record.error = record.licenseEvaluation.issues.map(i => i.detail).join(' '); this.save(record); return structuredClone(record); }
      record.strategy = request.source.sourceKind === 'built-in-forge' ? 'build-new' : request.source.sourceKind === 'imported-untrusted' ? 'adapt-wrapper' : 'adopt-oss';
      record.strategyJustification = record.strategy === 'build-new' ? 'Construcción propia de FORJA.' : record.strategy === 'adapt-wrapper' ? 'Fuente importada requiere adaptación mediante wrapper.' : 'Fuente disponible con licencia y procedencia evaluadas.';
      const workspace = join(this.acquisitionsDir, id, 'workspace');
      if (!isPathWithinRoot(this.acquisitionsDir, workspace)) throw new Error('Workspace fuera de adquisiciones.');
      ensurePlainDirectory(workspace); record.workspaceDir = workspace; this.save(record);
      const source = request.source;
      if (source.sourceDir && source.sourceFiles) {
        assertNoSymlinkSegments(source.sourceDir); if (!lstatSync(source.sourceDir).isDirectory()) throw new Error('sourceDir no es directorio.');
        const seen = new Set<string>(); let copiedTotal = 0;
        for (const file of source.sourceFiles) {
          const rel = relativeFile(file); const key = process.platform === 'win32' ? rel.toLowerCase() : rel;
          if (seen.has(key)) throw new Error('Archivo fuente duplicado.'); seen.add(key);
          const from = safeFile(source.sourceDir, rel); const stat = lstatSync(from);
          if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || copiedTotal + stat.size > this.maxPackageBytes) throw new Error('Archivo fuente inseguro o límite excedido.');
          const to = safeFile(workspace, rel); ensurePlainDirectory(dirname(to)); copyFileAtomicByFd(from, to, this.maxPackageBytes - copiedTotal);
          copiedTotal += lstatSync(to).size;
          if (copiedTotal > this.maxPackageBytes) throw new Error('Archivo fuente excede el límite acumulado.');
        }
      }
      const context = { acquisitionId: id, workspaceDir: workspace, request: structuredClone(request) };
      const prototype = await prototypeRunner(context);
      const files = scan(workspace);
      if (!prototype || !Array.isArray(prototype.packageFiles) || !prototype.packageFiles.length) throw new Error('El prototipo debe declarar archivos.');
      const declared = prototype.packageFiles.map(relativeFile).sort();
      const declKeys = new Set<string>();
      for (const rel of declared) {
        const key = process.platform === 'win32' ? rel.toLowerCase() : rel;
        if (declKeys.has(key)) throw new Error('Archivo duplicado en packageFiles.');
        declKeys.add(key);
      }
      if (JSON.stringify(files) !== JSON.stringify(declared)) throw new Error('El workspace no coincide con los archivos declarados.');
      if (source.sourceFiles?.some(file => !declared.includes(relativeFile(file)))) throw new Error('Falta un archivo fuente declarado tras el prototipo.');
      const digests = computePackageFilesDigest(workspace, declared, this.maxPackageBytes);
      const qa = await qaRunner({ ...context, request: structuredClone(request), packageFiles: [...declared], digests: structuredClone(digests) });
      if (!qa || !nonempty(qa.runId) || !Array.isArray(qa.evidence)) throw new Error('Resultado QA inválido.');
      const mergedArtifactSha256s = validateQaEvidenceArray(qa.evidence, new Set(request.acceptanceCriteria.map(c => c.id)), qa.runId);
      if (JSON.stringify(scan(workspace)) !== JSON.stringify(declared) || JSON.stringify(computePackageFilesDigest(workspace, declared, this.maxPackageBytes)) !== JSON.stringify(digests)) throw new Error('El paquete cambió durante QA.');
      record.qaEvidence = structuredClone(qa.evidence as QaEvidenceRecord[]);
      if (request.acceptanceCriteria.some(c => c.mandatory && !record.qaEvidence.some(e => e.criterionId === c.id && e.outcome === 'passed' && e.satisfiesCriterion && !e.stale))) { record.status = 'qa-blocked'; record.error = 'QA obligatorio no aprobado.'; this.save(record); return structuredClone(record); }
      const manifest: CapabilityManifest = { schemaVersion: 1, identity: { id: request.capabilityId, version: request.version, arconteContractVersion: '1.0', name: request.name }, provenance: prov, licensing: source.licensing, runtime: source.runtime, actions: source.actions, permissions: source.permissions, uiExtensions: source.uiExtensions, lifecycle: source.lifecycle, qaEvidence: { examinedVersion: request.version, examinedPackageSha256: digests.packageSha256, runId: qa.runId, passed: true, mandatoryChecksPassed: true, artifactSha256s: mergedArtifactSha256s }, distribution: { updatePolicy: 'manual-approval', packageFiles: declared, packageSha256: digests.packageSha256, fileSha256s: digests.fileSha256s } };
      const result = await this.registry.registerCapabilityRelease({ manifest, packageDir: workspace });
      if (result.release.status !== 'verified') throw new Error('El registro no produjo una versión verificada.');
      const proposal: ActivationProposal = { acquisitionId: id, capabilityId: request.capabilityId, version: request.version, origin: prov, licensing: source.licensing, effectivePermissions: result.release.manifest.permissions, digests, qaEvidence: record.qaEvidence, runId: qa.runId, rollbackStrategy: source.lifecycle.rollbackStrategy, disableStrategy: source.lifecycle.disableStrategy, previousSafeVersion: source.lifecycle.previousSafeVersion, strategy: record.strategy, manifest: result.release.manifest, releaseStatus: result.release.status };
      record.proposal = proposal; record.status = 'proposed'; this.save(record); return structuredClone(record);
    } catch (error) { record.status = 'blocked'; record.error = error instanceof Error ? error.message : 'Error de adquisición.'; this.save(record); return structuredClone(record); }
  }
}
