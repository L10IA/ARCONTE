import { execFile } from 'node:child_process';
import { systemTaskkillPath } from '../../agents/src/process-tree.ts';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename, isAbsolute, join, resolve } from 'node:path';
import {
  coordinatedReleaseSchemaVersion,
  CoordinatedReleaseError,
  type CoordinatedCompatibilityConflict,
  type CoordinatedCompatibilityResult,
  type CoordinatedDeliverySet,
  type CoordinatedRepoPin,
  type CoordinatedReleaseSnapshot,
  type CreateCoordinatedDeliverySetInput,
  type EvaluateExtendedCoherenceInput,
  type ExtendedCoherenceAsset,
  type ExtendedCoherenceAssetKind,
  type ExtendedCoherenceDivergence,
  type ExtendedCoherenceReport,
} from '../../contracts/src/coordinated-release.ts';
import { assertPlainDirectory, assertPlainFile, writeProjectState } from '../../storage/src/acp-workspace-store.ts';
import { inspectImageBuffer } from './image-capability.ts';
import { resolveGitExecutable, SAFE_GIT_BASE_ARGS } from './project-git.ts';
import {
  assertLocalPath,
  assertNoSymlinkSegments,
  buildCleanGitEnv,
  ensurePlainDirectory,
  hashAndReadBoundedFileByFd,
  hashBoundedFileByFd,
  isPathWithinRoot,
  assertCanonicalProjectPath,
  isSensitiveProjectPath,
} from './security-primitives.ts';

const STATE_FORMAT = 'arconte-coordinated-release' as const;
const MAX_ARTIFACT_HASH_BYTES = 64 * 1024 * 1024;
const MAX_COHERENCE_ASSET_BYTES = 10 * 1024 * 1024;
const VALID_ASSET_KINDS = new Set<ExtendedCoherenceAssetKind>([
  'code',
  'content',
  'document',
  'image',
  'instruction',
]);

export interface CoordinatedReleaseServiceOptions {
  now?: () => Date;
}

interface PersistedCoordinatedReleaseState {
  format: typeof STATE_FORMAT;
  version: typeof coordinatedReleaseSchemaVersion;
  updatedAt: string | null;
  deliverySets: CoordinatedDeliverySet[];
  coherenceReports: ExtendedCoherenceReport[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every(v => typeof v === 'string');
}

function isValidRepoPin(value: unknown): value is CoordinatedRepoPin {
  return (
    isRecord(value) &&
    typeof value.repoId === 'string' &&
    value.repoId.length > 0 &&
    typeof value.repoPath === 'string' &&
    value.repoPath.length > 0 &&
    typeof value.branch === 'string' &&
    value.branch.length > 0 &&
    typeof value.commitSha === 'string' &&
    /^[a-f0-9]{40}$/i.test(value.commitSha) &&
    typeof value.dirty === 'boolean' &&
    isStringRecord(value.artifactSha256s) &&
    (value.contractVersion === null || typeof value.contractVersion === 'string') &&
    isStringRecord(value.dependsOnContracts) &&
    typeof value.capturedAt === 'string'
  );
}

function isValidDeliverySet(value: unknown): value is CoordinatedDeliverySet {
  return (
    isRecord(value) &&
    value.schemaVersion === coordinatedReleaseSchemaVersion &&
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    typeof value.name === 'string' &&
    typeof value.version === 'string' &&
    typeof value.createdAt === 'string' &&
    typeof value.updatedAt === 'string' &&
    Array.isArray(value.repos) &&
    value.repos.length > 0 &&
    value.repos.every(isValidRepoPin) &&
    (value.lastCompatibility === null || isRecord(value.lastCompatibility)) &&
    (value.notes === null || typeof value.notes === 'string')
  );
}

function isValidCoherenceReport(value: unknown): value is ExtendedCoherenceReport {
  return (
    isRecord(value) &&
    value.schemaVersion === coordinatedReleaseSchemaVersion &&
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    typeof value.scopeId === 'string' &&
    typeof value.evaluatedAt === 'string' &&
    typeof value.rootDir === 'string' &&
    typeof value.coherent === 'boolean' &&
    typeof value.assetCount === 'number' &&
    isStringRecord(value.assetSha256s) &&
    Array.isArray(value.divergences) &&
    typeof value.summary === 'string'
  );
}

function optionalText(value: unknown, maxChars: number, fieldName: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new CoordinatedReleaseError('invalid-input', `El campo ${fieldName} debe ser texto.`);
  }
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > maxChars) {
    throw new CoordinatedReleaseError('invalid-input', `El campo ${fieldName} excede ${maxChars} caracteres.`);
  }
  return trimmed;
}

function optionalPositiveDimension(value: unknown, fieldName: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 65536) {
    throw new CoordinatedReleaseError('invalid-input', `El campo ${fieldName} debe ser un entero positivo.`);
  }
  return value;
}

function inspectRegularFileStatus(absPath: string, label: string): 'missing' | 'regular' {
  assertNoSymlinkSegments(absPath, { allowMissingSuffix: true });
  const stat = lstatSync(absPath, { throwIfNoEntry: false });
  if (!stat) return 'missing';
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`${label} debe ser un archivo regular sin enlaces simbólicos.`);
  }
  return 'regular';
}

function requireNonEmptyText(value: unknown, maxChars: number, fieldName: string): string {
  if (typeof value !== 'string') {
    throw new CoordinatedReleaseError('invalid-input', `El campo ${fieldName} es obligatorio.`);
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxChars) {
    throw new CoordinatedReleaseError(
      'invalid-input',
      `El campo ${fieldName} debe tener entre 1 y ${maxChars} caracteres.`,
    );
  }
  return trimmed;
}

function validateRelativeAssetPath(relPath: unknown, label: string): string {
  if (typeof relPath !== 'string') {
    throw new CoordinatedReleaseError('unsafe-path', `${label} debe ser una cadena válida.`);
  }
  const trimmed = relPath.trim();
  try {
    assertLocalPath(trimmed);
  } catch {
    throw new CoordinatedReleaseError('unsafe-path', `${label} es inválido o usa un prefijo no permitido.`);
  }
  if (isAbsolute(trimmed) || /^[a-z]:/i.test(trimmed) || /^[/\\]/.test(trimmed)) {
    throw new CoordinatedReleaseError('unsafe-path', `${label} debe ser una ruta relativa.`);
  }
  const segments = trimmed.split(/[/\\]+/).filter(Boolean);
  if (segments.length === 0 || segments.includes('..')) {
    throw new CoordinatedReleaseError('unsafe-path', `${label} no puede contener traversal ('..').`);
  }
  if (isSensitiveProjectPath(segments.join('/'))) {
    throw new CoordinatedReleaseError('unsafe-path', `${label} apunta a una ruta reservada del repositorio.`);
  }
  return segments.join('/');
}

function validatePlainDirectoryPath(dirPath: string, label: string): string {
  try {
    assertLocalPath(dirPath);
    const abs = resolve(dirPath);
    assertNoSymlinkSegments(abs);
    const stat = lstatSync(abs);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new Error(`${label} debe ser un directorio real sin enlaces simbólicos.`);
    }
    return abs;
  } catch (error) {
    throw new CoordinatedReleaseError(
      'unsafe-path',
      error instanceof Error ? error.message : `${label} no es una ruta local segura.`,
    );
  }
}

const GIT_FILTER_PROGRAM_KEY = /^filter\.(.+)\.(?:clean|smudge|process)$/;

/** `GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_n` existen desde Git 2.31. Una salida que no se entiende cuenta como no compatible. */
export function gitVersionSupportsConfigEnv(versionText: string): boolean {
  const match = /^git version (\d+)\.(\d+)/.exec(versionText.trim());
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return major > 2 || (major === 2 && minor >= 31);
}

function execGit(gitExe: string, repoPath: string, args: readonly string[], extraEnv: Record<string, string> = {}): Promise<string> {
  return new Promise((resolveCommand, rejectCommand) => {
    let timedOut = false;
    const env = { ...buildCleanGitEnv(), ...extraEnv };
    const child = execFile(gitExe, [...SAFE_GIT_BASE_ARGS, '-C', repoPath, ...args], {
      encoding: 'utf8', shell: false, windowsHide: true, maxBuffer: 1024 * 1024, env,
    }, (error, stdout) => {
      clearTimeout(timer);
      if (timedOut) return;
      if (error) rejectCommand(error);
      else resolveCommand(stdout);
    });
    child.stdin?.end();
    const timer = setTimeout(() => {
      timedOut = true;
      const finish = () => {
        child.kill('SIGKILL');
        child.stdout?.destroy();
        child.stderr?.destroy();
        rejectCommand(new Error('Git superó el tiempo límite de inspección.'));
      };
      if (process.platform === 'win32' && child.pid && child.exitCode === null && child.signalCode === null) {
        execFile(systemTaskkillPath(), ['/PID', String(child.pid), '/T', '/F'], {
          shell: false, windowsHide: true, timeout: 3000, env,
        }, finish);
      } else {
        finish();
      }
    }, 5000);
  });
}

/**
 * Los filtros de `.gitattributes` (`filter.<n>.clean/smudge/process`) también son programas:
 * `git status` los ejecuta al comparar contenido. Leer la configuración no ejecuta nada, así que
 * se enumeran y se anulan uno a uno (programa vacío = sin filtro; `required=false` evita el aborto).
 *
 * Las anulaciones van por `GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_n`, no por `-c`: `-c` parte la clave
 * en el primer «=», y un filtro llamado `x=y` quedaría vivo. Efecto conocido: un repositorio con
 * Git LFS puede aparecer con cambios (se compara el archivo sin pasar por el filtro); falla hacia
 * «sucio», nunca hacia ejecutar un programa del repositorio.
 */
async function neutralizedFilterEnv(gitExe: string, repoPath: string): Promise<Record<string, string>> {
  let listed = '';
  try {
    listed = await execGit(gitExe, repoPath, ['config', '--null', '--name-only', '--get-regexp', '^filter\\..*\\.(clean|smudge|process)$']);
  } catch (error) {
    // Código 1 = no hay filtros declarados. Cualquier otro fallo se trata como error de Git.
    if ((error as { code?: unknown } | null)?.code === 1) return {};
    throw error;
  }
  const names = new Set<string>();
  for (const key of listed.split('\0')) {
    if (!key) continue;
    const match = GIT_FILTER_PROGRAM_KEY.exec(key);
    // Una clave que no se sabe anular cierra el paso: es preferible no leer el repositorio.
    if (!match?.[1]) throw new Error('El repositorio declara un filtro de Git que ARCONTE no puede anular.');
    names.add(match[1]);
  }
  if (names.size === 0) return {};
  // Un Git anterior a 2.31 ignora GIT_CONFIG_COUNT sin avisar y ejecutaría los filtros.
  if (!gitVersionSupportsConfigEnv(await execGit(gitExe, repoPath, ['--version']))) {
    throw new Error('El repositorio declara filtros de Git y este Git es anterior a 2.31: no se pueden anular con seguridad.');
  }
  const env: Record<string, string> = {};
  let index = 0;
  for (const name of names) {
    for (const [variable, value] of [['clean', ''], ['smudge', ''], ['process', ''], ['required', 'false']] as const) {
      env[`GIT_CONFIG_KEY_${index}`] = `filter.${name}.${variable}`;
      env[`GIT_CONFIG_VALUE_${index}`] = value;
      index += 1;
    }
  }
  if (index > 0) env.GIT_CONFIG_COUNT = String(index);
  return env;
}

async function runGitSafe(repoPath: string, args: readonly string[]): Promise<string> {
  const gitExe = resolveGitExecutable(repoPath);
  if (!gitExe) {
    throw new CoordinatedReleaseError('git-error', `No se encontró un ejecutable Git seguro para ${repoPath}.`);
  }
  try {
    return await execGit(gitExe, repoPath, args, await neutralizedFilterEnv(gitExe, repoPath));
  } catch (error) {
    throw new CoordinatedReleaseError(
      'git-error',
      error instanceof Error ? `Fallo Git en ${repoPath}: ${error.message}` : `Fallo Git en ${repoPath}.`,
    );
  }
}

function normalizeFsPath(p: string): string {
  const canonical = realpathSync.native(p);
  return process.platform === 'win32' ? canonical.toLowerCase() : canonical;
}

async function inspectGitState(repoPath: string): Promise<{ branch: string; commitSha: string; dirty: boolean }> {
  const topLevelRaw = (await runGitSafe(repoPath, ['rev-parse', '--show-toplevel'])).trim();
  if (!topLevelRaw) {
    throw new CoordinatedReleaseError('git-error', `No se pudo resolver la raíz Git para ${repoPath}.`);
  }
  try {
    assertLocalPath(topLevelRaw);
    assertNoSymlinkSegments(topLevelRaw);
    if (normalizeFsPath(topLevelRaw) !== normalizeFsPath(repoPath)) {
      throw new CoordinatedReleaseError(
        'git-error',
        `La ruta '${repoPath}' es una subcarpeta y no la raíz real del repositorio Git ('${topLevelRaw}').`,
      );
    }
  } catch (error) {
    if (error instanceof CoordinatedReleaseError) throw error;
    throw new CoordinatedReleaseError(
      'git-error',
      error instanceof Error ? error.message : `Raíz Git inválida para ${repoPath}.`,
    );
  }
  const branch = (await runGitSafe(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
  const commitSha = (await runGitSafe(repoPath, ['rev-parse', '--verify', 'HEAD'])).trim().toLowerCase();
  if (!/^[a-f0-9]{40}$/.test(commitSha)) {
    throw new CoordinatedReleaseError('git-error', `HEAD inválido en repositorio ${repoPath}.`);
  }
  const statusOut = await runGitSafe(repoPath, ['status', '--porcelain']);
  const dirty = statusOut.trim().length > 0;
  return { branch, commitSha, dirty };
}

function checkSiblingContracts(
  repos: readonly Pick<CoordinatedRepoPin, 'repoId' | 'contractVersion' | 'dependsOnContracts'>[],
): CoordinatedCompatibilityConflict[] {
  const contractsByRepo = new Map<string, string | null>();
  for (const r of repos) {
    contractsByRepo.set(r.repoId, r.contractVersion);
  }
  const conflicts: CoordinatedCompatibilityConflict[] = [];
  for (const r of repos) {
    for (const [targetRepoId, expectedContract] of Object.entries(r.dependsOnContracts)) {
      if (!contractsByRepo.has(targetRepoId)) {
        conflicts.push({
          kind: 'contract-incompatible',
          repoId: r.repoId,
          detail: `Depende del contrato de '${targetRepoId}' (${expectedContract}), pero ese repositorio no integra el conjunto.`,
        });
        continue;
      }
      const actualContract = contractsByRepo.get(targetRepoId);
      if (actualContract !== expectedContract) {
        conflicts.push({
          kind: 'contract-incompatible',
          repoId: r.repoId,
          detail: `Contrato incompatible con '${targetRepoId}': esperado '${expectedContract}', actual '${actualContract ?? 'ninguno'}'.`,
        });
      }
    }
  }
  return conflicts;
}

/**
 * E7-4 + E7-6: Entregas coordinadas multi-repositorio y verificación de
 * coherencia ampliada sobre código, contenido, documentos, imágenes e instrucciones.
 */
export class CoordinatedReleaseService {
  private readonly governanceDir: string;
  private readonly statePath: string;
  private readonly now: () => Date;

  constructor(dataRoot: string, options: CoordinatedReleaseServiceOptions = {}) {
    try {
      assertLocalPath(dataRoot);
      ensurePlainDirectory(dataRoot);
      this.governanceDir = join(resolve(dataRoot), 'governance');
      ensurePlainDirectory(this.governanceDir);
    } catch (error) {
      throw new CoordinatedReleaseError(
        'unsafe-path',
        error instanceof Error ? error.message : 'dataRoot inválido para entregas coordinadas.',
      );
    }
    this.statePath = join(this.governanceDir, 'coordinated-release-v1.json');
    this.now = options.now ?? (() => new Date());
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private loadState(): PersistedCoordinatedReleaseState {
    try {
      assertPlainDirectory(this.governanceDir);
      assertPlainFile(this.statePath);
    } catch (error) {
      throw new CoordinatedReleaseError(
        'unsafe-path',
        error instanceof Error ? error.message : 'El almacén de entregas coordinadas no es seguro.',
      );
    }

    if (!existsSync(this.statePath)) {
      return {
        format: STATE_FORMAT,
        version: coordinatedReleaseSchemaVersion,
        updatedAt: null,
        deliverySets: [],
        coherenceReports: [],
      };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.statePath, 'utf8'));
    } catch {
      throw new CoordinatedReleaseError('incompatible-store', 'El estado de entregas coordinadas está corrupto.');
    }

    if (
      !isRecord(parsed) ||
      parsed.format !== STATE_FORMAT ||
      parsed.version !== coordinatedReleaseSchemaVersion ||
      !Array.isArray(parsed.deliverySets) ||
      !Array.isArray(parsed.coherenceReports) ||
      !parsed.deliverySets.every(isValidDeliverySet) ||
      !parsed.coherenceReports.every(isValidCoherenceReport)
    ) {
      throw new CoordinatedReleaseError(
        'incompatible-store',
        'Versión o formato de almacén de entregas coordinadas incompatible.',
      );
    }

    const seenSetIds = new Set<string>();
    for (const setItem of parsed.deliverySets) {
      if (seenSetIds.has(setItem.id)) {
        throw new CoordinatedReleaseError('incompatible-store', 'Entregas coordinadas duplicadas en el almacén.');
      }
      seenSetIds.add(setItem.id);
    }

    return parsed as unknown as PersistedCoordinatedReleaseState;
  }

  private saveState(state: PersistedCoordinatedReleaseState): void {
    state.updatedAt = this.nowIso();
    try {
      writeProjectState(this.statePath, state);
    } catch (error) {
      throw new CoordinatedReleaseError(
        'unsafe-path',
        error instanceof Error ? error.message : 'No se pudo guardar el estado de entregas coordinadas.',
      );
    }
  }

  async getSnapshot(): Promise<CoordinatedReleaseSnapshot> {
    const state = this.loadState();
    return structuredClone({
      schemaVersion: coordinatedReleaseSchemaVersion,
      statePath: this.statePath,
      updatedAt: state.updatedAt ?? this.nowIso(),
      deliverySets: state.deliverySets,
      coherenceReports: state.coherenceReports,
    });
  }

  async createCoordinatedDeliverySet(input: CreateCoordinatedDeliverySetInput): Promise<CoordinatedDeliverySet> {
    if (!isRecord(input) || !Array.isArray(input.repos) || input.repos.length === 0) {
      throw new CoordinatedReleaseError('invalid-input', 'Se requiere al menos un repositorio para la entrega coordinada.');
    }
    const releaseId = requireNonEmptyText(input.releaseId, 180, 'releaseId');
    const name = requireNonEmptyText(input.name, 180, 'name');
    const version = requireNonEmptyText(input.version, 120, 'version');

    if (this.loadState().deliverySets.some(d => d.id === releaseId)) {
      throw new CoordinatedReleaseError('invalid-input', `Ya existe una entrega coordinada con id '${releaseId}'.`);
    }

    const seenRepoIds = new Set<string>();
    const pins: CoordinatedRepoPin[] = [];
    const conflicts: CoordinatedCompatibilityConflict[] = [];
    const timestamp = this.nowIso();

    for (const spec of input.repos) {
      if (!isRecord(spec)) {
        throw new CoordinatedReleaseError('invalid-input', 'Especificación de repositorio inválida.');
      }
      const repoId = requireNonEmptyText(spec.repoId, 180, 'repo.repoId');
      if (seenRepoIds.has(repoId)) {
        throw new CoordinatedReleaseError('invalid-input', `repoId duplicado en la entrega: ${repoId}`);
      }
      seenRepoIds.add(repoId);

      const repoRoot = validatePlainDirectoryPath(
        requireNonEmptyText(spec.repoPath, 4000, 'repo.repoPath'),
        `repoPath (${repoId})`,
      );
      const gitState = await inspectGitState(repoRoot);

      const expectedBranch = optionalText(spec.expectedBranch, 240, `expectedBranch (${repoId})`);
      const expectedCommitRaw = optionalText(spec.expectedCommitSha, 64, `expectedCommitSha (${repoId})`);
      const expectedCommit = expectedCommitRaw?.toLowerCase();
      if (expectedCommit !== undefined && !/^[a-f0-9]{40}$/.test(expectedCommit)) {
        throw new CoordinatedReleaseError(
          'invalid-input',
          `expectedCommitSha inválido para '${repoId}' (se esperan 40 hexadecimales).`,
        );
      }

      if (expectedBranch !== undefined && gitState.branch !== expectedBranch) {
        conflicts.push({
          kind: 'branch-mismatch',
          repoId,
          detail: `Rama esperada '${expectedBranch}', actual '${gitState.branch}'.`,
        });
      }
      if (expectedCommit !== undefined && gitState.commitSha !== expectedCommit) {
        conflicts.push({
          kind: 'commit-moved',
          repoId,
          detail: `Commit esperado '${expectedCommit}', actual '${gitState.commitSha}'.`,
        });
      }
      if ((spec.requiredClean ?? true) && gitState.dirty) {
        conflicts.push({
          kind: 'dirty-repo',
          repoId,
          detail: `El repositorio '${repoId}' tiene cambios sin confirmar en el árbol de trabajo.`,
        });
      }

      const artifactSha256s: Record<string, string> = {};
      if (spec.artifactPaths !== undefined && !Array.isArray(spec.artifactPaths)) {
        throw new CoordinatedReleaseError('invalid-input', `artifactPaths debe ser un arreglo en '${repoId}'.`);
      }
      for (const rawArtifactPath of spec.artifactPaths ?? []) {
        const relArtifact = validateRelativeAssetPath(rawArtifactPath, `artifactPath (${repoId})`);
        const absArtifact = resolve(repoRoot, relArtifact);
        if (!isPathWithinRoot(repoRoot, absArtifact)) {
          throw new CoordinatedReleaseError(
            'unsafe-path',
            `El artefacto '${relArtifact}' escapa del repositorio '${repoId}'.`,
          );
        }
        try {
          assertCanonicalProjectPath(repoRoot, absArtifact);
        } catch {
          throw new CoordinatedReleaseError('unsafe-path', `El artefacto '${relArtifact}' usa un alias del sistema de archivos.`);
        }
        let status: 'missing' | 'regular';
        try {
          status = inspectRegularFileStatus(absArtifact, `artifactPath (${relArtifact})`);
        } catch (error) {
          throw new CoordinatedReleaseError(
            'unsafe-path',
            error instanceof Error ? error.message : `Artefacto no seguro: ${relArtifact}`,
          );
        }
        if (status === 'missing') {
          conflicts.push({
            kind: 'missing-artifact',
            repoId,
            detail: `Falta el artefacto declarado '${relArtifact}'.`,
          });
          artifactSha256s[relArtifact] = '';
          continue;
        }
        try {
          const hashed = hashBoundedFileByFd(absArtifact, MAX_ARTIFACT_HASH_BYTES, { projectRoot: repoRoot });
          artifactSha256s[relArtifact] = hashed.sha256.toLowerCase();
        } catch (error) {
          throw new CoordinatedReleaseError(
            'unsafe-path',
            error instanceof Error ? error.message : `Artefacto no seguro: ${relArtifact}`,
          );
        }
      }

      const dependsOnContracts: Record<string, string> = {};
      if (isRecord(spec.dependsOnContracts)) {
        for (const [depRepo, depVer] of Object.entries(spec.dependsOnContracts)) {
          dependsOnContracts[requireNonEmptyText(depRepo, 180, 'dependsOnContracts key')] = requireNonEmptyText(
            depVer,
            120,
            `dependsOnContracts[${depRepo}]`,
          );
        }
      }

      pins.push({
        repoId,
        repoPath: repoRoot,
        branch: expectedBranch ?? gitState.branch,
        commitSha: expectedCommit ?? gitState.commitSha,
        dirty: gitState.dirty,
        artifactSha256s,
        contractVersion: optionalText(spec.contractVersion, 120, `contractVersion (${repoId})`) ?? null,
        dependsOnContracts,
        capturedAt: timestamp,
      });
    }

    conflicts.push(...checkSiblingContracts(pins));

    const lastCompatibility: CoordinatedCompatibilityResult = {
      releaseId,
      version,
      compatible: conflicts.length === 0,
      verifiedAt: timestamp,
      conflicts,
      summary:
        conflicts.length === 0
          ? `Conjunto '${releaseId}' (${version}) capturado y compatible en ${pins.length} repositorio(s).`
          : `Conjunto '${releaseId}' (${version}) con ${conflicts.length} conflicto(s) inicial(es).`,
    };

    const deliverySet: CoordinatedDeliverySet = {
      schemaVersion: coordinatedReleaseSchemaVersion,
      id: releaseId,
      name,
      version,
      createdAt: timestamp,
      updatedAt: timestamp,
      repos: pins,
      lastCompatibility,
      notes: optionalText(input.notes, 2000, 'notes') ?? null,
    };

    const state = this.loadState();
    if (state.deliverySets.some(d => d.id === releaseId)) {
      throw new CoordinatedReleaseError('invalid-input', `Ya existe una entrega coordinada con id '${releaseId}'.`);
    }
    state.deliverySets.push(deliverySet);
    this.saveState(state);
    return structuredClone(deliverySet);
  }

  async verifyCoordinatedCompatibility(
    releaseId: string,
    options: { requiredClean?: boolean } = {},
  ): Promise<CoordinatedCompatibilityResult> {
    const id = requireNonEmptyText(releaseId, 180, 'releaseId');
    const deliverySet = this.loadState().deliverySets.find(d => d.id === id);
    if (!deliverySet) {
      throw new CoordinatedReleaseError('not-found', `Entrega coordinada no encontrada: ${id}`);
    }

    const requiredClean = options.requiredClean ?? true;
    const conflicts: CoordinatedCompatibilityConflict[] = [];

    for (const pin of deliverySet.repos) {
      let safeRepoRoot: string;
      try {
        safeRepoRoot = validatePlainDirectoryPath(pin.repoPath, `repoPath (${pin.repoId})`);
      } catch (error) {
        conflicts.push({
          kind: 'unsafe-repo',
          repoId: pin.repoId,
          detail: error instanceof Error ? error.message : 'Directorio de repositorio inválido o con enlace simbólico.',
        });
        continue;
      }

      let liveGit: { branch: string; commitSha: string; dirty: boolean };
      try {
        liveGit = await inspectGitState(safeRepoRoot);
      } catch (error) {
        conflicts.push({
          kind: 'unsafe-repo',
          repoId: pin.repoId,
          detail: error instanceof Error ? error.message : 'Error al inspeccionar Git del repositorio.',
        });
        continue;
      }

      if (liveGit.branch !== pin.branch) {
        conflicts.push({
          kind: 'branch-mismatch',
          repoId: pin.repoId,
          detail: `Rama fijada '${pin.branch}', actual '${liveGit.branch}'.`,
        });
      }
      if (liveGit.commitSha !== pin.commitSha) {
        conflicts.push({
          kind: 'commit-moved',
          repoId: pin.repoId,
          detail: `Commit fijado '${pin.commitSha.slice(0, 12)}', actual '${liveGit.commitSha.slice(0, 12)}'.`,
        });
      }
      if (requiredClean && liveGit.dirty) {
        conflicts.push({
          kind: 'dirty-repo',
          repoId: pin.repoId,
          detail: `El repositorio '${pin.repoId}' contiene cambios locales sin confirmar.`,
        });
      }

      for (const [relArtifact, pinnedHash] of Object.entries(pin.artifactSha256s)) {
        let absArtifact: string;
        let status: 'missing' | 'regular';
        try {
          const validRel = validateRelativeAssetPath(relArtifact, `artifactPath (${pin.repoId})`);
          absArtifact = resolve(safeRepoRoot, validRel);
          if (!isPathWithinRoot(safeRepoRoot, absArtifact)) {
            throw new Error(`El artefacto '${validRel}' escapa de la raíz del repositorio.`);
          }
          assertCanonicalProjectPath(safeRepoRoot, absArtifact);
          status = inspectRegularFileStatus(absArtifact, `artifactPath (${validRel})`);
        } catch (error) {
          conflicts.push({
            kind: 'unsafe-repo',
            repoId: pin.repoId,
            detail: error instanceof Error ? error.message : `Artefacto no seguro: ${relArtifact}`,
          });
          continue;
        }

        if (status === 'missing') {
          conflicts.push({
            kind: 'missing-artifact',
            repoId: pin.repoId,
            detail: `Falta el artefacto fijado '${relArtifact}'.`,
          });
          continue;
        }

        try {
          const current = hashBoundedFileByFd(absArtifact, MAX_ARTIFACT_HASH_BYTES, { projectRoot: safeRepoRoot });
          if (!pinnedHash || current.sha256.toLowerCase() !== pinnedHash) {
            conflicts.push({
              kind: 'artifact-mismatch',
              repoId: pin.repoId,
              detail: `El artefacto '${relArtifact}' cambió su SHA-256 (${current.sha256.slice(0, 12)} != ${pinnedHash.slice(0, 12) || 'faltante'}).`,
            });
          }
        } catch (error) {
          const code = (error as NodeJS.ErrnoException | null)?.code;
          conflicts.push({
            kind: code === 'ENOENT' ? 'missing-artifact' : 'unsafe-repo',
            repoId: pin.repoId,
            detail: error instanceof Error ? error.message : `Error al verificar '${relArtifact}'.`,
          });
        }
      }
    }

    conflicts.push(...checkSiblingContracts(deliverySet.repos));

    const verifiedAt = this.nowIso();
    const result: CoordinatedCompatibilityResult = {
      releaseId: deliverySet.id,
      version: deliverySet.version,
      compatible: conflicts.length === 0,
      verifiedAt,
      conflicts,
      summary:
        conflicts.length === 0
          ? `Entrega '${deliverySet.id}' (${deliverySet.version}) compatible en los ${deliverySet.repos.length} repositorio(s).`
          : `Entrega '${deliverySet.id}' (${deliverySet.version}) incompatible: ${conflicts.length} conflicto(s) detectado(s).`,
    };

    const state = this.loadState();
    const currentDelivery = state.deliverySets.find(d => d.id === id);
    if (!currentDelivery) throw new CoordinatedReleaseError('not-found', `Entrega coordinada no encontrada: ${id}`);
    currentDelivery.lastCompatibility = result;
    currentDelivery.updatedAt = verifiedAt;
    this.saveState(state);
    return structuredClone(result);
  }

  async evaluateExtendedCoherence(input: EvaluateExtendedCoherenceInput): Promise<ExtendedCoherenceReport> {
    if (!isRecord(input) || !Array.isArray(input.assets) || input.assets.length === 0) {
      throw new CoordinatedReleaseError('invalid-input', 'Se requiere al menos un activo para evaluar coherencia.');
    }

    const scopeId = requireNonEmptyText(input.scopeId, 180, 'scopeId');
    const rootDir = validatePlainDirectoryPath(requireNonEmptyText(input.rootDir, 4000, 'rootDir'), 'rootDir');
    const defaultExpectedVersion = optionalText(input.expectedVersion, 120, 'expectedVersion');

    const seenAssetIds = new Set<string>();
    const validatedAssets: ExtendedCoherenceAsset[] = [];
    for (const asset of input.assets) {
      if (!isRecord(asset) || !VALID_ASSET_KINDS.has(asset.kind)) {
        throw new CoordinatedReleaseError('invalid-input', 'Activo de coherencia inválido o familia desconocida.');
      }
      const assetId = requireNonEmptyText(asset.id, 180, 'asset.id');
      if (seenAssetIds.has(assetId)) {
        throw new CoordinatedReleaseError('invalid-input', `Identificador de activo duplicado: ${assetId}`);
      }
      optionalText(asset.expectedVersion, 120, `asset(${assetId}).expectedVersion`);
      optionalPositiveDimension(asset.expectedMinWidth, `asset(${assetId}).expectedMinWidth`);
      optionalPositiveDimension(asset.expectedMinHeight, `asset(${assetId}).expectedMinHeight`);
      if (
        asset.referencedIds !== undefined &&
        (!Array.isArray(asset.referencedIds) || !asset.referencedIds.every(r => typeof r === 'string' && r.trim().length > 0))
      ) {
        throw new CoordinatedReleaseError('invalid-input', `referencedIds inválido en activo '${assetId}'.`);
      }
      seenAssetIds.add(assetId);
      validatedAssets.push(asset);
    }

    const assetSha256s: Record<string, string> = {};
    const divergences: ExtendedCoherenceDivergence[] = [];
    const failedAssetIds = new Set<string>();

    for (const asset of validatedAssets) {
      let relPath: string;
      let absPath: string;
      let fileStatus: 'missing' | 'regular';
      try {
        relPath = validateRelativeAssetPath(asset.relativePath, `relativePath (${asset.id})`);
        absPath = resolve(rootDir, relPath);
        if (!isPathWithinRoot(rootDir, absPath)) {
          throw new Error(`La ruta '${relPath}' escapa de rootDir.`);
        }
        assertCanonicalProjectPath(rootDir, absPath);
        fileStatus = inspectRegularFileStatus(absPath, `relativePath (${relPath})`);
      } catch (error) {
        failedAssetIds.add(asset.id);
        divergences.push({
          kind: 'unsafe-asset',
          assetId: asset.id,
          assetKind: asset.kind,
          detail: error instanceof Error ? error.message : `Ruta insegura para activo '${asset.id}'.`,
        });
        continue;
      }

      if (fileStatus === 'missing') {
        failedAssetIds.add(asset.id);
        divergences.push({
          kind: 'missing-asset',
          assetId: asset.id,
          assetKind: asset.kind,
          detail: `No existe el activo '${relPath}'.`,
        });
        continue;
      }

      let readResult: { content: Buffer; sha256: string };
      try {
        readResult = hashAndReadBoundedFileByFd(absPath, MAX_COHERENCE_ASSET_BYTES, { projectRoot: rootDir });
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | null)?.code;
        failedAssetIds.add(asset.id);
        divergences.push({
          kind: code === 'ENOENT' ? 'missing-asset' : 'unsafe-asset',
          assetId: asset.id,
          assetKind: asset.kind,
          detail: error instanceof Error ? error.message : `No se pudo leer '${relPath}'.`,
        });
        continue;
      }

      assetSha256s[asset.id] = readResult.sha256.toLowerCase();

      if (asset.kind === 'image') {
        try {
          const inspected = inspectImageBuffer(readResult.content, basename(absPath));
          if (
            (asset.expectedMinWidth !== undefined && inspected.width < asset.expectedMinWidth) ||
            (asset.expectedMinHeight !== undefined && inspected.height < asset.expectedMinHeight)
          ) {
            divergences.push({
              kind: 'image-bounds',
              assetId: asset.id,
              assetKind: asset.kind,
              detail: `Dimensiones ${inspected.width}x${inspected.height} por debajo del mínimo ${asset.expectedMinWidth ?? 0}x${asset.expectedMinHeight ?? 0}.`,
            });
          }
        } catch (error) {
          failedAssetIds.add(asset.id);
          divergences.push({
            kind: 'corrupt-image',
            assetId: asset.id,
            assetKind: asset.kind,
            detail: error instanceof Error ? error.message : `Imagen corrupta en '${relPath}'.`,
          });
        }
      } else {
        const text = readResult.content.toString('utf8');
        const expectedVersion =
          optionalText(asset.expectedVersion, 120, `asset(${asset.id}).expectedVersion`) ?? defaultExpectedVersion;
        if (expectedVersion && !text.includes(expectedVersion)) {
          divergences.push({
            kind: 'version-mismatch',
            assetId: asset.id,
            assetKind: asset.kind,
            detail: `El activo '${relPath}' (${asset.kind}) no declara la versión esperada '${expectedVersion}'.`,
          });
        }
      }
    }

    // Validar referencias cruzadas después de inspeccionar la existencia/seguridad de todos los activos.
    for (const asset of validatedAssets) {
      if (asset.referencedIds === undefined) continue;
      for (const refId of asset.referencedIds) {
        if (!seenAssetIds.has(refId) || failedAssetIds.has(refId)) {
          divergences.push({
            kind: 'broken-reference',
            assetId: asset.id,
            assetKind: asset.kind,
            detail: `Referencia rota en '${asset.id}' hacia '${refId}'.`,
          });
        }
      }
    }

    const evaluatedAt = this.nowIso();
    const coherent = divergences.length === 0;
    const report: ExtendedCoherenceReport = {
      schemaVersion: coordinatedReleaseSchemaVersion,
      id: randomUUID(),
      scopeId,
      evaluatedAt,
      rootDir,
      coherent,
      assetCount: validatedAssets.length,
      assetSha256s,
      divergences,
      summary: coherent
        ? `Coherencia ampliada verificada sin divergencias en ${validatedAssets.length} activo(s) de '${scopeId}'.`
        : `Coherencia ampliada con ${divergences.length} divergencia(s) en '${scopeId}'.`,
    };

    const state = this.loadState();
    state.coherenceReports.push(report);
    this.saveState(state);
    return structuredClone(report);
  }
}
