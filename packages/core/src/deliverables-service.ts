import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  renameSync,
  rmdirSync,
  unlinkSync,
} from 'node:fs';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  assertNoSymlinkSegments,
  hashAndReadBoundedFileByFd,
  writeBytesAtomic,
  readBoundedFileByFd,
  ensurePlainDirectory,
} from './security-primitives.ts';
import {
  deliverableFormats,
  deliverableMaxBytes,
  type CheckDeliverableSourcesInput,
  type CheckDeliverableSourcesResult,
  type CreateDeliverableInput,
  type DeliverableFormat,
  type DeliverableOutcomeRecord,
  type DeliverableOutcomeStatus,
  type DeliverableProvenance,
  type DeliverableRecord,
  type DeliverablesApi,
  type DeliverablesSnapshot,
  type ProjectDeliverableSummary,
  type DeliverableSourceWatch,
  type DeliverableVersion,
  type LinkDeliverableSourceInput,
  type ReadDeliverableResult,
  type RecordDeliverableOutcomeInput,
  type RestoreDeliverableVersionInput,
  type SaveDeliverableEditInput,
  type SaveDeliverableEditResult,
} from '../../contracts/src/deliverables.ts';
import type { StructuredTextDiff } from '../../contracts/src/workflow-studio.ts';
import {
  assertPlainDirectory,
  assertPlainFile,
  maxProjectStateBytes,
  readAcpWorkspaceSources,
  writeProjectState,
} from '../../storage/src/acp-workspace-store.ts';
import type { Task } from '../../contracts/src/task.ts';
import { openTaskDatabase } from '../../storage/src/open-database.ts';
import { OrganizationStore } from '../../storage/src/organization-store.ts';
import { OrganizationService } from './organization-service.ts';
import { normalizeComparisonPath, sha256Buffer } from './forge-paths.ts';
import type { PolicyBrokerService } from './policy-broker-service.ts';
import {
  computeStructuredTextDiff,
  readBoundedProjectFile,
  type WorkflowProjectInfo,
} from './workflow-studio-service.ts';

const EXTENSION_TO_FORMAT: Record<string, DeliverableFormat> = {
  '.md': 'markdown',
  '.markdown': 'markdown',
  '.txt': 'text',
  '.json': 'json',
  '.csv': 'csv',
};

const FORMAT_SET = new Set<DeliverableFormat>(deliverableFormats);
const OUTCOME_STATUS_SET = new Set<DeliverableOutcomeStatus>(['pending', 'met', 'missed', 'inconclusive']);
const WATCHED_SOURCE_MAX_BYTES = 2 * 1024 * 1024;
const PROVENANCE_KINDS = new Set([
  'user-authored',
  'agent-generated',
  'hybrid-edited',
  'imported-untrusted',
]);

export interface SourceChangeTask {
  key: string;
  projectId: string;
  deliverableId: string;
  sourceId: string;
  relativePath: string;
  previousSha256: string;
  currentSha256: string;
  title: string;
}

export function saveProjectDriftTask(dataRoot: string, input: SourceChangeTask, tasks: Task[]) {
  const acp = readAcpWorkspaceSources(dataRoot);
  const catalog = new OrganizationService(new OrganizationStore(dataRoot));
  try {
    const snapshot = catalog.syncSources({ tasks, acpProjects: acp.projects, acpTasks: acp.tasks });
    const project = snapshot.entities.find(e => e.kind === 'project' && !e.archivedAt &&
      (e.source?.provider === 'acp-v1' ? e.source.nativeId : e.id) === input.projectId);
    if (!project) throw new Error('El proyecto de la fuente ya no está disponible en Organización.');
    const id = 'source-change-' + input.key;
    let saved!: Task;
    let inserted = false;
    catalog.createProjectTask({ projectId: project.id, expectedRevision: project.revision, title: input.title }, scope => {
      const db = openTaskDatabase(join(dataRoot, 'arconte.sqlite'));
      try {
        const result = db.prepare('INSERT INTO tasks(id, title, workspaceId, createdAt) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING')
          .run(id, scope.title, scope.workspaceId, new Date().toISOString());
        inserted = result.changes === 1;
        const row = db.prepare('SELECT 1 AS schemaVersion, id, title, workspaceId, createdAt FROM tasks WHERE id=? AND workspaceId=?')
          .get(id, scope.workspaceId);
        if (!row) throw new Error('La tarea de revisión pertenece a otro proyecto.');
        saved = row as unknown as Task;
        return saved;
      } finally {
        db.close();
      }
    });
    return { id: saved.id, title: saved.title, inserted };
  } finally {
    catalog.close();
  }
}

interface WatchedSource extends DeliverableSourceWatch {
  pendingTask?: SourceChangeTask;
  pendingTaskError?: string;
  queuedTasks?: SourceChangeTask[];
  taskReferences?: Array<SourceChangeTask & { taskId: string }>;
}

function sourceChangeKey(projectId: string, deliverableId: string, watch: DeliverableSourceWatch, previous: string, current: string) {
  return sha256Buffer(Buffer.from(JSON.stringify([projectId, deliverableId, watch.id, watch.relativePath, previous, current])));
}

function restoreWatch(record: DeliverableRecord, watch: WatchedSource): WatchedSource {
  if (watch.taskReferences || !watch.driftTaskId || !watch.driftTaskTitle) return watch;
  const legacyPair = /^([0-9a-f]{64})->([0-9a-f]{64})$/.exec(watch.lastNotifiedDriftKey ?? '');
  if (!legacyPair) return watch;
  const previousSha256 = legacyPair[1]!, currentSha256 = legacyPair[2]!;
  const key = sourceChangeKey(record.projectId, record.id, watch, previousSha256, currentSha256);
  return { ...watch, lastNotifiedDriftKey: key, taskReferences: [{
    key, projectId: record.projectId, deliverableId: record.id, sourceId: watch.id, relativePath: watch.relativePath,
    previousSha256, currentSha256, title: watch.driftTaskTitle, taskId: watch.driftTaskId,
  }] };
}

export interface DeliverablesServiceOptions {
  policyBroker?: PolicyBrokerService;
  getProjects?: () => readonly WorkflowProjectInfo[];
  createDraftTask?: (input: SourceChangeTask) => Promise<{ id: string; title: string; inserted?: boolean }> | { id: string; title: string; inserted?: boolean };
  replaceFile?: typeof renameSync;
  now?: () => Date;
}

interface PersistedDeliverablesState {
  version: 1;
  updatedAt: string;
  deliverables: DeliverableRecord[];
}

function cleanupOrphanSnapshot(snapshotPath: string): void {
  try {
    unlinkSync(snapshotPath);
  } catch {
    /* Best-effort cleanup. */
  }
  try {
    rmdirSync(dirname(snapshotPath));
  } catch {
    /* Only remove directory when empty. */
  }
}

function validateBoundedText(content: unknown): { text: string; byteLength: number; sha256: string } {
  if (typeof content !== 'string') {
    throw new Error('[deliverables:invalid-content] El contenido del entregable debe ser texto UTF-8.');
  }
  if (!content.isWellFormed() || content.includes('\0')) {
    throw new Error('[deliverables:invalid-content] El contenido contiene caracteres de control nulos o UTF-16 malformado.');
  }
  const buf = Buffer.from(content, 'utf8');
  if (buf.byteLength > deliverableMaxBytes) {
    throw new Error(
      `[deliverables:size-limit] El entregable supera el límite acotado de ${deliverableMaxBytes} bytes (256 KB UTF-8).`,
    );
  }
  return { text: content, byteLength: buf.byteLength, sha256: sha256Buffer(buf) };
}

function readSafeUtf8File(filePath: string): { text: string; sha256: string; raw: Buffer } {
  let file;
  try {
    file = hashAndReadBoundedFileByFd(filePath, deliverableMaxBytes);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ERR_FILE_TOO_LARGE') {
      throw new Error(`[deliverables:size-limit] El archivo en disco supera los ${deliverableMaxBytes} bytes permitidos.`, { cause: error });
    }
    if (code === 'ERR_UNSAFE_FILE') throw new Error('El entregable debe ser un archivo regular (sin enlaces simbólicos).', { cause: error });
    throw error;
  }
  const raw = file.content;
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw);
  } catch {
    throw new Error('[deliverables:invalid-content] El archivo no es texto UTF-8 válido.');
  }
  if (text.includes('\0')) {
    throw new Error('[deliverables:invalid-content] El archivo contiene bytes nulos.');
  }
  return { text, sha256: file.sha256, raw };
}

function validateProvenance(provenance: DeliverableProvenance): DeliverableProvenance {
  if (!provenance || !PROVENANCE_KINDS.has(provenance.kind)) {
    throw new Error('[deliverables:invalid-provenance] Tipo de procedencia inválido.');
  }
  if (provenance.authority !== 'local-authored' && provenance.authority !== 'imported-untrusted') {
    throw new Error('[deliverables:invalid-provenance] Autoridad de procedencia inválida.');
  }
  const sourceNote = provenance.sourceNote?.trim();
  if (!sourceNote || sourceNote.length > 500) {
    throw new Error('[deliverables:invalid-provenance] Toda edición requiere una nota de procedencia (1–500 caracteres).');
  }
  return {
    kind: provenance.kind,
    agentId: provenance.agentId ?? null,
    model: provenance.model?.trim() || null,
    sourceRunId: provenance.sourceRunId?.trim() || null,
    sourceNote,
    authority: provenance.authority,
  };
}

export class DeliverablesService implements DeliverablesApi {
  readonly dataRoot: string;
  readonly statePath: string;
  readonly snapshotsDir: string;
  private checking: Promise<unknown> = Promise.resolve();
  private readonly options: DeliverablesServiceOptions;
  private readonly now: () => Date;

  constructor(dataRoot: string, options: DeliverablesServiceOptions = {}) {
    if (!dataRoot || !isAbsolute(dataRoot)) {
      throw new Error('DeliverablesService requiere una ruta dataRoot absoluta.');
    }
    this.dataRoot = dataRoot;
    this.options = options;
    this.now = options.now ?? (() => new Date());
    this.statePath = join(dataRoot, 'deliverables', 'deliverables-v1.json');
    this.snapshotsDir = join(dataRoot, 'deliverables', 'snapshots');
  }

  private loadState(): PersistedDeliverablesState {
    assertPlainDirectory(this.dataRoot);
    const dir = join(this.dataRoot, 'deliverables');
    assertNoSymlinkSegments(this.statePath, { allowMissingSuffix: true });
    if (existsSync(dir)) assertPlainDirectory(dir);
    assertPlainFile(this.statePath);

    if (!existsSync(this.statePath)) {
      const empty: PersistedDeliverablesState = {
        version: 1,
        updatedAt: this.now().toISOString(),
        deliverables: [],
      };
      mkdirSync(dir, { recursive: true });
      writeProjectState(this.statePath, empty);
      return empty;
    }

    const stored = readBoundedFileByFd(this.statePath, maxProjectStateBytes, { projectRoot: this.dataRoot });
    const parsed = JSON.parse(stored.toString('utf8')) as Partial<PersistedDeliverablesState>;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.deliverables)) {
      throw new Error('El estado de entregables M4 guardado es incompatible; se conserva sin modificar.');
    }
    return {
      version: 1,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : this.now().toISOString(),
      deliverables: parsed.deliverables.map(item => ({
        ...item,
        watchedSources: Array.isArray(item.watchedSources) ? item.watchedSources.map(w => restoreWatch(item, w)) : [],
        outcomes: Array.isArray(item.outcomes) ? item.outcomes : [],
      })),
    };
  }

  private saveState(state: PersistedDeliverablesState): DeliverablesSnapshot {
    state.updatedAt = this.now().toISOString();
    const dir = join(this.dataRoot, 'deliverables');
    mkdirSync(dir, { recursive: true });
    assertPlainDirectory(dir);
    writeProjectState(this.statePath, state, this.options.replaceFile);
    return structuredClone({
      statePath: this.statePath,
      updatedAt: state.updatedAt,
      deliverables: state.deliverables,
    });
  }

  private resolveProjectRoot(projectId: string, explicitRoot?: string): string {
    let registeredRoot: string | null = null;
    const custom = this.options.getProjects?.() ?? [];
    const fromCustom = custom.find(p => p.id === projectId && p.root);
    if (fromCustom?.root) {
      registeredRoot = resolve(fromCustom.root);
    } else {
      try {
        const acp = readAcpWorkspaceSources(this.dataRoot).projects.find(p => p.id === projectId);
        if (acp?.root) registeredRoot = resolve(acp.root);
      } catch {
        /* Ignore unreadable ACP workspace if custom/explicit project root is used. */
      }
    }

    const candidate = explicitRoot?.trim();
    if (candidate) {
      if (!isAbsolute(candidate) || candidate.includes('\0')) {
        throw new Error('La carpeta del proyecto debe ser una ruta absoluta.');
      }
      const resolvedExplicit = resolve(candidate);
      if (
        registeredRoot &&
        normalizeComparisonPath(resolvedExplicit) !== normalizeComparisonPath(registeredRoot)
      ) {
        throw new Error(
          `[deliverables:project-root-mismatch] La carpeta indicada no coincide con la raíz registrada para el proyecto ${projectId}.`,
        );
      }
      assertPlainDirectory(resolvedExplicit);
      return resolvedExplicit;
    }

    if (registeredRoot) {
      assertPlainDirectory(registeredRoot);
      return registeredRoot;
    }
    throw new Error(`No se encontró una carpeta raíz válida para el proyecto ${projectId}.`);
  }

  private resolveSafeDeliverablePath(
    projectRoot: string,
    requestedRelative: string,
    requestedFormat?: DeliverableFormat,
  ): { absPath: string; relPath: string; format: DeliverableFormat } {
    const raw = requestedRelative?.trim();
    if (!raw || raw.includes('\0') || raw.includes(':') || isAbsolute(raw)) {
      throw new Error(
        '[deliverables:unsafe-path] Usa una ruta relativa dentro de la carpeta del proyecto (sin rutas absolutas ni unidades).',
      );
    }
    const segments = raw.replaceAll('\\', '/').split('/').filter(Boolean);
    if (segments.length === 0 || segments.some(seg => seg === '.' || seg === '..')) {
      throw new Error('[deliverables:unsafe-path] La ruta del entregable no puede contener "." ni "..".');
    }

    assertPlainDirectory(projectRoot);
    const absPath = resolve(projectRoot, ...segments);
    const within = relative(projectRoot, absPath);
    if (!within || within === '..' || within.startsWith('..' + sep) || isAbsolute(within)) {
      throw new Error('[deliverables:unsafe-path] La ruta queda fuera de la carpeta del proyecto.');
    }

    const ext = extname(absPath).toLowerCase();
    const detectedFormat = EXTENSION_TO_FORMAT[ext];
    if (!detectedFormat) {
      throw new Error(
        `[deliverables:unsupported-format] Extensión "${ext || 'sin extensión'}" no permitida. Usa .md, .txt, .json o .csv.`,
      );
    }
    if (requestedFormat !== undefined) {
      if (!FORMAT_SET.has(requestedFormat)) {
        throw new Error(`Formato de entregable inválido: ${String(requestedFormat)}`);
      }
      if (requestedFormat !== detectedFormat) {
        throw new Error(
          `[deliverables:format-mismatch] La extensión "${ext}" no coincide con el formato declarado "${requestedFormat}".`,
        );
      }
    }

    assertNoSymlinkSegments(absPath, { allowMissingSuffix: true });
    return {
      absPath,
      relPath: segments.join('/'),
      format: requestedFormat ?? detectedFormat,
    };
  }

  private async enforceWriteAuthority(
    projectId: string,
    absPath: string,
    provenance: DeliverableProvenance,
    capability: 'file-read' | 'file-write' = 'file-write',
  ): Promise<void> {
    if (provenance.authority === 'imported-untrusted' || provenance.kind === 'imported-untrusted') {
      throw new Error(
        '[deliverables:untrusted-authority] El texto o procedencia imported-untrusted no puede crear, importar ni modificar entregables.',
      );
    }
    if (provenance.agentId !== null || provenance.kind !== 'user-authored') {
      if (!provenance.agentId) {
        throw new Error(
          `[deliverables:invalid-provenance] Una operación "${provenance.kind}" requiere indicar agentId.`,
        );
      }
      if (this.options.policyBroker) {
        const decision = await this.options.policyBroker.evaluateAccess({
          projectId,
          agentId: provenance.agentId,
          capability,
          targetPath: absPath,
          authority: provenance.authority,
        });
        if (!decision.allowed) {
          throw new Error(`[deliverables:permission-denied] ${decision.reason}`);
        }
      }
    }
  }

  private writeImmutableSnapshot(deliverableId: string, version: number, content: string): string {
    const baseDir = join(this.dataRoot, 'deliverables');
    mkdirSync(baseDir, { recursive: true });
    assertPlainDirectory(baseDir);
    mkdirSync(this.snapshotsDir, { recursive: true });
    assertPlainDirectory(this.snapshotsDir);
    const targetDir = join(this.snapshotsDir, deliverableId);
    ensurePlainDirectory(targetDir);

    const snapshotPath = join(targetDir, `v${version}.txt`);
    if (existsSync(snapshotPath)) {
      throw new Error(`El snapshot inmutable v${version} ya existe para el entregable ${deliverableId}.`);
    }
    writeBytesAtomic(snapshotPath, content);
    return snapshotPath;
  }

  private findDeliverable(state: PersistedDeliverablesState, deliverableId: string): DeliverableRecord {
    const found = state.deliverables.find(d => d.id === deliverableId);
    if (!found) {
      throw new Error(`[deliverables:not-found] Entregable no encontrado: ${deliverableId}`);
    }
    return found;
  }

  async listProjectSummaries(projectId: string): Promise<ProjectDeliverableSummary[]> {
    if (typeof projectId !== 'string' || !projectId || projectId.trim() !== projectId) {
      throw new Error('Selecciona un proyecto válido para consultar los entregables.');
    }
    return this.loadState().deliverables.filter(row => row.projectId === projectId).map(row => {
      const sources = row.watchedSources;
      return {
        id: row.id, projectId, title: row.title, currentVersion: row.currentVersion,
        sourceStatus: sources.some(item => item.status === 'missing') ? 'missing'
          : sources.some(item => item.status === 'changed') ? 'changed'
          : sources.length ? 'in-sync' : null,
      };
    });
  }

  async getSnapshot(projectId?: string): Promise<DeliverablesSnapshot> {
    const state = this.loadState();
    const deliverables = projectId
      ? state.deliverables.filter(d => d.projectId === projectId)
      : state.deliverables;
    return structuredClone({
      statePath: this.statePath,
      updatedAt: state.updatedAt,
      deliverables,
    });
  }

  async createDeliverable(
    input: CreateDeliverableInput,
  ): Promise<{ snapshot: DeliverablesSnapshot; deliverable: DeliverableRecord }> {
    const projectId = input.projectId?.trim();
    const title = input.title?.trim();
    if (!projectId) throw new Error('Indica el proyecto para el entregable.');
    if (!title || title.length > 200) {
      throw new Error('Indica un título válido (1–200 caracteres) para el entregable.');
    }

    const provenance = validateProvenance(input.provenance);
    const projectRoot = this.resolveProjectRoot(projectId, input.projectRoot);
    const { absPath, relPath, format } = this.resolveSafeDeliverablePath(
      projectRoot,
      input.relativePath,
      input.format,
    );

    let text: string;
    let byteLength: number;
    let sha256: string;
    let createdDiskFile = false;

    await this.enforceWriteAuthority(
      projectId,
      absPath,
      provenance,
      input.importFromDisk ? 'file-read' : 'file-write',
    );

    const state = this.loadState();
    if (
      state.deliverables.some(
        d =>
          d.projectId === projectId &&
          (process.platform === 'win32'
            ? d.relativePath.toLowerCase() === relPath.toLowerCase()
            : d.relativePath === relPath),
      )
    ) {
      throw new Error(`Ya existe un entregable registrado para "${relPath}" en este proyecto.`);
    }

    if (input.importFromDisk) {
      if (!existsSync(absPath)) {
        throw new Error(`No existe el archivo a importar en disco: ${relPath}`);
      }
      const loaded = readSafeUtf8File(absPath);
      const checked = validateBoundedText(loaded.text);
      text = checked.text;
      byteLength = checked.byteLength;
      sha256 = loaded.sha256;
    } else {
      if (existsSync(absPath)) {
        throw new Error(
          `El archivo "${relPath}" ya existe en disco; usa importFromDisk=true para registrarlo sin sobrescribirlo.`,
        );
      }
      const checked = validateBoundedText(input.content ?? '');
      text = checked.text;
      byteLength = checked.byteLength;
      sha256 = checked.sha256;

      const parentDir = dirname(absPath);
      ensurePlainDirectory(parentDir);
      writeBytesAtomic(absPath, text, { replaceFile: this.options.replaceFile });
      createdDiskFile = true;
    }

    const id = `del-${Date.now()}-${randomUUID().slice(0, 6)}`;
    const nowIso = this.now().toISOString();
    let snapshotPath: string | null = null;
    try {
      snapshotPath = this.writeImmutableSnapshot(id, 1, text);

      const versionEntry: DeliverableVersion = {
        version: 1,
        createdAt: nowIso,
        author: input.author?.trim() || provenance.agentId || 'usuario',
        summary: input.summary?.trim() || (input.importFromDisk ? 'Registro inicial desde disco' : 'Creación inicial'),
        contentSha256: sha256,
        byteLength,
        provenance,
        snapshotPath,
      };

      const deliverable: DeliverableRecord = {
        id,
        projectId,
        taskId: input.taskId?.trim() || null,
        workflowRunId: input.workflowRunId?.trim() || null,
        title,
        relativePath: relPath,
        format,
        currentVersion: 1,
        currentSha256: sha256,
        versions: [versionEntry],
        watchedSources: [],
        outcomes: [],
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      state.deliverables.unshift(deliverable);
      const snapshot = this.saveState(state);
      return { snapshot, deliverable: structuredClone(deliverable) };
    } catch (error) {
      if (snapshotPath) cleanupOrphanSnapshot(snapshotPath);
      if (createdDiskFile) {
        try {
          unlinkSync(absPath);
        } catch {
          /* Best-effort rollback of newly created disk file. */
        }
      }
      throw error;
    }
  }

  /**
   * Internal-only artifact persistence for ARCONTE-managed workflow deliverables (e.g. EGM stage reports).
   * Restricted to `.arconte/egm/` inside the registered project root and NEVER exposed in the IPC whitelist.
   */
  async recordWorkflowDeliverable(
    input: CreateDeliverableInput,
  ): Promise<{ snapshot: DeliverablesSnapshot; deliverable: DeliverableRecord }> {
    const projectId = input.projectId?.trim();
    const title = input.title?.trim();
    if (!projectId) throw new Error('Indica el proyecto para el entregable.');
    if (!title || title.length > 200) {
      throw new Error('Indica un título válido (1–200 caracteres) para el entregable.');
    }

    const provenance = validateProvenance(input.provenance);
    if (provenance.authority !== 'local-authored' || provenance.kind === 'imported-untrusted') {
      throw new Error(
        '[deliverables:untrusted-authority] No se permite registrar entregables de flujo con procedencia imported-untrusted.',
      );
    }

    const projectRoot = this.resolveProjectRoot(projectId, input.projectRoot);
    const { absPath, relPath, format } = this.resolveSafeDeliverablePath(
      projectRoot,
      input.relativePath,
      input.format ?? 'markdown',
    );
    if (!relPath.startsWith('.arconte/egm/') || format !== 'markdown') {
      throw new Error(
        '[deliverables:unsafe-path] Los entregables internos de flujo deben ubicarse bajo .arconte/egm/*.md.',
      );
    }

    const state = this.loadState();
    if (
      state.deliverables.some(
        d =>
          d.projectId === projectId &&
          (process.platform === 'win32'
            ? d.relativePath.toLowerCase() === relPath.toLowerCase()
            : d.relativePath === relPath),
      )
    ) {
      throw new Error(`Ya existe un entregable registrado para "${relPath}" en este proyecto.`);
    }
    if (existsSync(absPath)) {
      throw new Error(`El entregable "${relPath}" ya existe en disco.`);
    }

    const checked = validateBoundedText(input.content ?? '');
    const parentDir = dirname(absPath);
    ensurePlainDirectory(parentDir);

    const id = `del-${Date.now()}-${randomUUID().slice(0, 6)}`;
    const nowIso = this.now().toISOString();
    let snapshotPath: string | null = null;
    let createdDiskFile = false;
    try {
      writeBytesAtomic(absPath, checked.text, { replaceFile: this.options.replaceFile });
      createdDiskFile = true;
      snapshotPath = this.writeImmutableSnapshot(id, 1, checked.text);

      const versionEntry: DeliverableVersion = {
        version: 1,
        createdAt: nowIso,
        author: input.author?.trim() || provenance.agentId || 'arconte',
        summary: input.summary?.trim() || 'Generado por flujo EGM',
        contentSha256: checked.sha256,
        byteLength: checked.byteLength,
        provenance,
        snapshotPath,
      };

      const deliverable: DeliverableRecord = {
        id,
        projectId,
        taskId: input.taskId?.trim() || null,
        workflowRunId: input.workflowRunId?.trim() || null,
        title,
        relativePath: relPath,
        format,
        currentVersion: 1,
        currentSha256: checked.sha256,
        versions: [versionEntry],
        watchedSources: [],
        outcomes: [],
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      state.deliverables.unshift(deliverable);
      const snapshot = this.saveState(state);
      return { snapshot, deliverable: structuredClone(deliverable) };
    } catch (error) {
      if (snapshotPath) cleanupOrphanSnapshot(snapshotPath);
      if (createdDiskFile) {
        try {
          unlinkSync(absPath);
        } catch {
          /* Best-effort rollback of newly created disk file. */
        }
      }
      throw error;
    }
  }

  async readDeliverableContent(deliverableId: string): Promise<ReadDeliverableResult> {
    const state = this.loadState();
    const deliverable = this.findDeliverable(state, deliverableId);
    const projectRoot = this.resolveProjectRoot(deliverable.projectId);
    const { absPath } = this.resolveSafeDeliverablePath(
      projectRoot,
      deliverable.relativePath,
      deliverable.format,
    );

    if (!existsSync(absPath)) {
      const latestSnap = deliverable.versions.at(-1)?.snapshotPath;
      const fallback = latestSnap && existsSync(latestSnap) ? readSafeUtf8File(latestSnap).text : '';
      return {
        deliverable: structuredClone(deliverable),
        content: fallback,
        diskMatchesVersion: false,
        currentDiskSha256: null,
      };
    }

    const disk = readSafeUtf8File(absPath);
    return {
      deliverable: structuredClone(deliverable),
      content: disk.text,
      diskMatchesVersion: disk.sha256 === deliverable.currentSha256,
      currentDiskSha256: disk.sha256,
    };
  }

  async saveBoundedEdit(input: SaveDeliverableEditInput): Promise<SaveDeliverableEditResult> {
    const provenance = validateProvenance(input.provenance);
    const summary = input.summary?.trim();
    if (!summary || summary.length > 300) {
      throw new Error('Indica un resumen breve de la edición (1–300 caracteres).');
    }

    const record = this.findDeliverable(this.loadState(), input.deliverableId);
    const projectRoot = this.resolveProjectRoot(record.projectId);
    const { absPath } = this.resolveSafeDeliverablePath(
      projectRoot,
      record.relativePath,
      record.format,
    );
    await this.enforceWriteAuthority(record.projectId, absPath, provenance);

    const state = this.loadState();
    const deliverable = this.findDeliverable(state, input.deliverableId);
    if (deliverable.currentVersion !== input.expectedVersion) {
      throw new Error(
        `[deliverables:stale-version] Versión obsoleta: se esperaba v${input.expectedVersion}, pero la versión actual es v${deliverable.currentVersion}.`,
      );
    }

    if (!existsSync(absPath)) {
      throw new Error(
        `[deliverables:disk-drift] El archivo "${deliverable.relativePath}" ya no existe en disco.`,
      );
    }
    const disk = readSafeUtf8File(absPath);
    const requiredDiskSha = input.expectedDiskSha256?.trim() || deliverable.currentSha256;
    if (disk.sha256 !== requiredDiskSha) {
      throw new Error(
        `[deliverables:disk-drift] Se detectó cambio externo en disco en "${deliverable.relativePath}" (SHA-256 esperado ${requiredDiskSha.slice(0, 12)}, actual ${disk.sha256.slice(0, 12)}).`,
      );
    }

    let nextRaw: string;
    if (input.mode === 'replace-content') {
      if (typeof input.content !== 'string') {
        throw new Error('El modo replace-content requiere el campo content.');
      }
      nextRaw = input.content;
    } else if (input.mode === 'patch-range') {
      const startLine = input.startLine;
      const endLine = input.endLine;
      if (
        typeof startLine !== 'number' ||
        typeof endLine !== 'number' ||
        !Number.isInteger(startLine) ||
        !Number.isInteger(endLine) ||
        typeof input.replacement !== 'string'
      ) {
        throw new Error('El modo patch-range requiere startLine, endLine enteros y replacement.');
      }
      const normalizedCurrent = disk.text.replace(/\r\n|\r/g, '\n');
      const lines = normalizedCurrent === '' ? [] : normalizedCurrent.split('\n');
      if (startLine < 1 || endLine < startLine || endLine > lines.length) {
        throw new Error(
          `[deliverables:invalid-range] Rango de líneas [${startLine}, ${endLine}] fuera de límites (1..${lines.length}).`,
        );
      }
      const replacementLines = input.replacement.replace(/\r\n|\r/g, '\n').split('\n');
      const patched = [
        ...lines.slice(0, startLine - 1),
        ...replacementLines,
        ...lines.slice(endLine),
      ];
      nextRaw = patched.join('\n');
    } else {
      throw new Error(`Modo de edición desconocido: ${String(input.mode)}`);
    }

    const checked = validateBoundedText(nextRaw);
    const previousVersion = deliverable.versions.at(-1);
    const previousText =
      previousVersion && existsSync(previousVersion.snapshotPath)
        ? readSafeUtf8File(previousVersion.snapshotPath).text
        : disk.text;
    const diff = computeStructuredTextDiff(previousText, checked.text, deliverable.relativePath);

    const nextVersionNumber = deliverable.currentVersion + 1;
    const nowIso = this.now().toISOString();
    const snapshotPath = this.writeImmutableSnapshot(deliverable.id, nextVersionNumber, checked.text);
    let diskUpdated = false;
    try {
      writeBytesAtomic(absPath, checked.text, { replaceFile: this.options.replaceFile });
      diskUpdated = true;

      const versionEntry: DeliverableVersion = {
        version: nextVersionNumber,
        createdAt: nowIso,
        author: input.author?.trim() || provenance.agentId || 'usuario',
        summary,
        contentSha256: checked.sha256,
        byteLength: checked.byteLength,
        provenance,
        snapshotPath,
      };

      deliverable.versions.push(versionEntry);
      deliverable.currentVersion = nextVersionNumber;
      deliverable.currentSha256 = checked.sha256;
      deliverable.updatedAt = nowIso;

      const snapshot = this.saveState(state);
      return {
        snapshot,
        deliverable: structuredClone(deliverable),
        diff,
      };
    } catch (error) {
      if (diskUpdated) {
        try {
          writeBytesAtomic(absPath, disk.raw);
        } catch {
          /* Best-effort rollback of target disk file. */
        }
      }
      cleanupOrphanSnapshot(snapshotPath);
      throw error;
    }
  }

  async getVersionContent(
    deliverableId: string,
    version: number,
  ): Promise<{ version: DeliverableVersion; content: string }> {
    const state = this.loadState();
    const deliverable = this.findDeliverable(state, deliverableId);
    const entry = deliverable.versions.find(v => v.version === version);
    if (!entry) {
      throw new Error(`La versión v${version} no existe para el entregable ${deliverableId}.`);
    }
    const expected = join(this.snapshotsDir, deliverable.id, 'v' + version + '.txt');
    if (relative(expected, entry.snapshotPath)) throw new Error('La ruta del snapshot no corresponde a la versión.');
    const raw = readBoundedProjectFile(this.snapshotsDir, expected, deliverableMaxBytes);
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw);
    if (sha256Buffer(raw) !== entry.contentSha256) {
      throw new Error(`El snapshot v${version} perdió integridad SHA-256.`);
    }
    return { version: structuredClone(entry), content: text };
  }

  async compareVersions(
    deliverableId: string,
    fromVersion: number,
    toVersion: number,
  ): Promise<StructuredTextDiff> {
    const fromData = await this.getVersionContent(deliverableId, fromVersion);
    const toData = await this.getVersionContent(deliverableId, toVersion);
    const state = this.loadState();
    const deliverable = this.findDeliverable(state, deliverableId);
    return computeStructuredTextDiff(fromData.content, toData.content, deliverable.relativePath);
  }

  private resolveSafeWatchedSourcePath(
    projectRoot: string,
    requestedRelative: string,
  ): { absPath: string; relPath: string } {
    const raw = requestedRelative?.trim();
    if (!raw || raw.includes('\0') || raw.includes(':') || isAbsolute(raw)) {
      throw new Error(
        '[deliverables:unsafe-source-path] Usa una ruta relativa dentro de la carpeta del proyecto para fuentes vigiladas.',
      );
    }
    const segments = raw.replaceAll('\\', '/').split('/').filter(Boolean);
    if (segments.length === 0 || segments.some(seg => seg === '.' || seg === '..')) {
      throw new Error('[deliverables:unsafe-source-path] La fuente vigilada no puede contener "." ni "..".');
    }
    assertPlainDirectory(projectRoot);
    const absPath = resolve(projectRoot, ...segments);
    const within = relative(projectRoot, absPath);
    if (!within || within === '..' || within.startsWith('..' + sep) || isAbsolute(within)) {
      throw new Error('[deliverables:unsafe-source-path] La fuente vigilada queda fuera de la carpeta del proyecto.');
    }
    assertNoSymlinkSegments(absPath, { allowMissingSuffix: true });
    return { absPath, relPath: segments.join('/') };
  }

  private readWatchedSourceBytes(
    projectRoot: string,
    relPath: string,
  ): { exists: true; sha256: string; relPath: string } | { exists: false; relPath: string } {
    const { absPath, relPath: normRel } = this.resolveSafeWatchedSourcePath(projectRoot, relPath);
    try {
      const raw = readBoundedProjectFile(projectRoot, absPath, WATCHED_SOURCE_MAX_BYTES);
      return { exists: true, sha256: sha256Buffer(raw), relPath: normRel };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { exists: false, relPath: normRel };
      throw error;
    }
  }

  async linkWatchedSource(
    input: LinkDeliverableSourceInput,
  ): Promise<{ snapshot: DeliverablesSnapshot; deliverable: DeliverableRecord }> {
    if (input.authority === 'imported-untrusted') {
      throw new Error(
        '[deliverables:untrusted-rejected] El historial importado (imported-untrusted) no puede vincular fuentes vigiladas.',
      );
    }
    const state = this.loadState();
    const deliverable = this.findDeliverable(state, input.deliverableId);
    const projectRoot = this.resolveProjectRoot(deliverable.projectId);
    const { relPath } = this.resolveSafeWatchedSourcePath(projectRoot, input.relativePath);
    const read = this.readWatchedSourceBytes(projectRoot, relPath);
    if (!read.exists) {
      throw new Error(`[deliverables:source-missing] No existe el archivo fuente "${relPath}" en el proyecto.`);
    }

    const dupKey = process.platform === 'win32' ? relPath.toLowerCase() : relPath;
    if (
      deliverable.watchedSources.some(
        w => (process.platform === 'win32' ? w.relativePath.toLowerCase() : w.relativePath) === dupKey,
      )
    ) {
      throw new Error(`[deliverables:source-already-linked] La fuente "${relPath}" ya está vinculada a este entregable.`);
    }

    const nowIso = this.now().toISOString();
    deliverable.watchedSources.push({
      id: `watch-${Date.now()}-${randomUUID().slice(0, 6)}`,
      relativePath: relPath,
      lastObservedSha256: read.sha256,
      lastCheckedAt: nowIso,
      status: 'in-sync',
      previousSha256: null,
      driftTaskId: null,
      driftTaskTitle: null,
      lastNotifiedDriftKey: null,
    });
    deliverable.updatedAt = nowIso;

    const snapshot = this.saveState(state);
    return { snapshot, deliverable: structuredClone(deliverable) };
  }

  async checkWatchedSources(input: CheckDeliverableSourcesInput): Promise<CheckDeliverableSourcesResult> {
    if (input.authority === 'imported-untrusted') {
      throw new Error(
        '[deliverables:untrusted-rejected] El historial importado (imported-untrusted) no puede comprobar fuentes vigiladas.',
      );
    }
    const check = this.checking.then(() => this.checkSources(input.deliverableId));
    this.checking = check.catch(() => {});
    return check;
  }

  private async checkSources(deliverableId: string): Promise<CheckDeliverableSourcesResult> {
    let state = this.loadState();
    let deliverable = this.findDeliverable(state, deliverableId);
    const projectRoot = this.resolveProjectRoot(deliverable.projectId);
    const nowIso = this.now().toISOString();

    let checkedCount = 0;
    let changedCount = 0;
    let missingCount = 0;
    const createdTasks: CheckDeliverableSourcesResult['createdTasks'] = [];

    for (const watch of deliverable.watchedSources as WatchedSource[]) {
      checkedCount += 1;
      const read = this.readWatchedSourceBytes(projectRoot, watch.relativePath);
      watch.lastCheckedAt = nowIso;
      if (!read.exists) {
        watch.status = 'missing';
        missingCount += 1;
        continue;
      }
      const previousSha256 = watch.lastObservedSha256;
      if (read.sha256 === previousSha256) {
        if (watch.status !== 'changed') watch.status = 'in-sync';
        continue;
      }

      const key = sourceChangeKey(deliverable.projectId, deliverable.id, watch, previousSha256, read.sha256);
      watch.previousSha256 = previousSha256;
      watch.lastObservedSha256 = read.sha256;
      watch.status = 'changed';
      changedCount += 1;
      const existing = watch.taskReferences?.find(ref => ref.key === key);
      if (existing) {
        watch.lastNotifiedDriftKey = key;
        watch.driftTaskId = existing.taskId;
        watch.driftTaskTitle = existing.title;
        continue;
      }
      const title = ('Revisar "' + deliverable.title + '" por cambio en ' + watch.relativePath +
        ' (' + previousSha256.slice(0, 8) + '→' + read.sha256.slice(0, 8) + ')').slice(0, 180);
      const change = {
        key, projectId: deliverable.projectId, deliverableId, sourceId: watch.id, relativePath: watch.relativePath,
        previousSha256, currentSha256: read.sha256, title,
      };
      if (!watch.pendingTask) watch.pendingTask = change;
      else if (watch.pendingTask.key !== key && !watch.queuedTasks?.some(task => task.key === key)) {
        (watch.queuedTasks ??= []).push(change);
      }
    }

    if (checkedCount > 0) {
      deliverable.updatedAt = nowIso;
    }
    // Persiste todas las observaciones antes de ceder el control a Organización.
    let snapshot = this.saveState(state);
    for (const source of deliverable.watchedSources as WatchedSource[]) {
      let pending = source.pendingTask;
      while (pending) {
        let task: { id: string; title: string; inserted?: boolean } | undefined;
        let reason = '';
        try {
          if (!this.options.createDraftTask) throw new Error('La creación de tareas de proyecto no está conectada.');
          task = await this.options.createDraftTask(pending);
        } catch (error) {
          reason = (error instanceof Error ? error.message : String(error)).slice(0, 500);
        }
        state = this.loadState();
        deliverable = this.findDeliverable(state, deliverableId);
        const current = deliverable.watchedSources.find(w => w.id === source.id) as WatchedSource | undefined;
        if (!current || current.pendingTask?.key !== pending.key) throw new Error('Cambió la fuente pendiente de registrar.');
        if (!task) {
          current.pendingTaskError = reason || 'No se pudo registrar la tarea en Organización.';
          current.driftTaskId = null;
          current.driftTaskTitle = 'Pendiente · ' + pending.title + ' · ' + current.pendingTaskError;
          snapshot = this.saveState(state);
          break;
        }
        current.driftTaskId = task.id;
        current.driftTaskTitle = task.title;
        current.lastNotifiedDriftKey = pending.key;
        (current.taskReferences ??= []).push({ ...pending, taskId: task.id });
        if (task.inserted !== false) createdTasks.push({ ...pending, id: task.id, title: task.title });
        delete current.pendingTaskError;
        pending = current.queuedTasks?.shift();
        if (pending) current.pendingTask = pending;
        else { delete current.pendingTask; delete current.queuedTasks; }
        snapshot = this.saveState(state);
      }
    }
    return {
      snapshot,
      deliverable: structuredClone(deliverable),
      checkedCount,
      changedCount,
      missingCount,
      createdTasks,
    };
  }

  async recordOutcome(input: RecordDeliverableOutcomeInput): Promise<{
    snapshot: DeliverablesSnapshot;
    deliverable: DeliverableRecord;
    outcome: DeliverableOutcomeRecord;
  }> {
    if (input.authority === 'imported-untrusted') {
      throw new Error(
        '[deliverables:untrusted-rejected] El historial importado (imported-untrusted) no puede registrar métricas de resultado.',
      );
    }
    const metricName = input.metricName?.trim();
    const baselineValue = input.baselineValue?.trim();
    const targetValue = input.targetValue?.trim();
    const checkDate = input.checkDate?.trim();
    const unit = input.unit?.trim().slice(0, 40) ?? '';
    const notes = input.notes?.trim().slice(0, 500) ?? '';
    const measuredValue =
      typeof input.measuredValue === 'string' && input.measuredValue.trim()
        ? input.measuredValue.trim().slice(0, 80)
        : null;
    const status: DeliverableOutcomeStatus = input.status ?? 'pending';

    if (!metricName || metricName.length > 120) {
      throw new Error('[deliverables:invalid-outcome] Indica el nombre de la métrica (1–120 caracteres).');
    }
    if (!baselineValue || baselineValue.length > 80) {
      throw new Error('[deliverables:invalid-outcome] Indica el valor inicial (1–80 caracteres).');
    }
    if (!targetValue || targetValue.length > 80) {
      throw new Error('[deliverables:invalid-outcome] Indica el objetivo esperado (1–80 caracteres).');
    }
    if (!checkDate || !/^\d{4}-\d{2}-\d{2}$/.test(checkDate)) {
      throw new Error('[deliverables:invalid-outcome] Usa formato YYYY-MM-DD para la fecha de comprobación.');
    }
    if (!OUTCOME_STATUS_SET.has(status)) {
      throw new Error(`[deliverables:invalid-outcome] Estado de métrica inválido: ${String(status)}`);
    }

    const state = this.loadState();
    const deliverable = this.findDeliverable(state, input.deliverableId);
    const nowIso = this.now().toISOString();

    let outcome: DeliverableOutcomeRecord;
    if (input.outcomeId?.trim()) {
      const existing = deliverable.outcomes.find(o => o.id === input.outcomeId!.trim());
      if (!existing) {
        throw new Error(`[deliverables:outcome-not-found] Métrica no encontrada: ${input.outcomeId}`);
      }
      existing.metricName = metricName;
      existing.unit = unit;
      existing.baselineValue = baselineValue;
      existing.targetValue = targetValue;
      existing.checkDate = checkDate;
      existing.measuredValue = measuredValue;
      existing.measuredAt = measuredValue !== null ? nowIso : existing.measuredAt;
      existing.status = status;
      existing.notes = notes;
      existing.updatedAt = nowIso;
      outcome = existing;
    } else {
      if (deliverable.outcomes.length >= 50) {
        throw new Error('[deliverables:outcome-limit] Máximo 50 métricas por entregable.');
      }
      outcome = {
        id: `out-${Date.now()}-${randomUUID().slice(0, 6)}`,
        metricName,
        unit,
        baselineValue,
        targetValue,
        checkDate,
        measuredValue,
        measuredAt: measuredValue !== null ? nowIso : null,
        status,
        notes,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      deliverable.outcomes.push(outcome);
    }

    deliverable.updatedAt = nowIso;
    const snapshot = this.saveState(state);
    return {
      snapshot,
      deliverable: structuredClone(deliverable),
      outcome: structuredClone(outcome),
    };
  }

  async restoreVersion(input: RestoreDeliverableVersionInput): Promise<SaveDeliverableEditResult> {
    const targetData = await this.getVersionContent(input.deliverableId, input.targetVersion);
    const summary =
      input.summary?.trim() || `Restauración a v${input.targetVersion} (${targetData.version.contentSha256.slice(0, 12)})`;
    return this.saveBoundedEdit({
      deliverableId: input.deliverableId,
      expectedVersion: input.expectedVersion,
      expectedDiskSha256: input.expectedDiskSha256,
      mode: 'replace-content',
      content: targetData.content,
      summary,
      author: input.author?.trim() || 'usuario',
      provenance: {
        kind: 'user-authored',
        agentId: null,
        model: null,
        sourceRunId: null,
        sourceNote: `Restauración explícita desde v${input.targetVersion}`,
        authority: 'local-authored',
      },
    });
  }
}
