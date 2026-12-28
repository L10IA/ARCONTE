import {
  assertNoSymlinkSegments,
  copyFileAtomicByFd,
  ensurePlainDirectory,
  hashBoundedFileByFd,
  isLocalAbsolutePath,
  isUncOrDevicePath,
  readBoundedFileByFd,
  writeBytesAtomic,
} from './security-primitives.ts';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, unlinkSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import {
  arconteHubAllowedFileExtensions,
  arconteHubAuthority,
  arconteHubCapabilities,
  ArconteHubError,
  arconteHubLimits,
  arconteHubProtocolVersion,
  arconteHubSchemaVersion,
  type CancelArconteHubTransferResult,
  type ArconteHubAllowedFileExtension,
  type ArconteHubApi,
  type ArconteHubFileItem,
  type ArconteHubFileMode,
  type ArconteHubPendingPreview,
  type ArconteHubProjectInfo,
  type ArconteHubQueryInput,
  type ArconteHubQueryResult,
  type ArconteHubReceivedItem,
  type ArconteHubSnapshot,
  type ArconteHubTaskInput,
  type ArconteHubTextItem,
  type ArconteHubTextKind,
  type ArconteHubTransferResult,
  type ArconteHubWorkflowInput,
  type ArconteHubWorkStatusItem,
  type PreviewTextTransferInput,
  type ReceiveFileTransferInput,
  type ReceiveTextTransferInput,
} from '../../contracts/src/arconte-hub.ts';
import { assertPlainDirectory, assertPlainFile } from '../../storage/src/acp-workspace-store.ts';

const STATE_FORMAT = 'arconte-local-bridge' as const;
const MAX_STATE_BYTES = 8 * 1024 * 1024;
const VALID_TEXT_KINDS = new Set<ArconteHubTextKind>(['text', 'markdown', 'link']);
const VALID_FILE_MODES = new Set<ArconteHubFileMode>(['reference', 'copy']);
const ALLOWED_EXTENSIONS = new Set<string>(arconteHubAllowedFileExtensions);
const SAFE_REQUEST_ID_PATTERN = /^[a-zA-Z0-9._-]+$/;
const UNSAFE_LINK_SCHEME_PATTERN = /^(?:javascript|vbscript|data):/i;
const COMPLETED_STATUSES = new Set(['completed', 'succeeded', 'approved', 'done']);
const TERMINAL_STOPPED_STATUSES = new Set(['cancelled', 'failed']);

interface PersistedArconteHubState {
  format: typeof STATE_FORMAT;
  version: 1;
  enabled: boolean;
  updatedAt: string | null;
  items: ArconteHubReceivedItem[];
}

export interface ArconteHubServiceOptions {
  enabled?: boolean;
  projects?: readonly ArconteHubProjectInfo[];
  getProjects?: () => readonly ArconteHubProjectInfo[] | Promise<readonly ArconteHubProjectInfo[]>;
  getTasks?: () => readonly ArconteHubTaskInput[] | Promise<readonly ArconteHubTaskInput[]>;
  getWorkflows?: () => readonly ArconteHubWorkflowInput[] | Promise<readonly ArconteHubWorkflowInput[]>;
  now?: () => Date;
}

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function foldSearch(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function normalizeRequestId(requestId: unknown): string {
  if (typeof requestId !== 'string') {
    throw new ArconteHubError('invalid-input', 'Indica un requestId válido.');
  }
  const trimmed = requestId.trim();
  if (!trimmed || trimmed.length > 120 || !SAFE_REQUEST_ID_PATTERN.test(trimmed)) {
    throw new ArconteHubError(
      'invalid-input',
      'El requestId debe contener entre 1 y 120 caracteres seguros (letras, números, ".", "_" o "-").',
    );
  }
  return trimmed;
}

function normalizeOptionalText(value: unknown, maxChars: number, label: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new ArconteHubError('invalid-input', `El campo ${label} debe ser texto.`);
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxChars) {
    throw new ArconteHubError('invalid-input', `El campo ${label} supera el máximo de ${maxChars} caracteres.`);
  }
  return trimmed;
}

function mapWaitReasonToStatus(waitReason: string | null | undefined): string | null {
  switch (waitReason?.trim()) {
    case 'permission':
      return 'waiting-permission';
    case 'user-input':
      return 'waiting-input';
    case 'quota':
      return 'waiting-quota';
    case 'connection':
      return 'waiting-connection';
    default:
      return null;
  }
}

function classifyWorkStatus(status: string): { incompleteWork: boolean; completed: boolean; waiting: boolean } {
  if (COMPLETED_STATUSES.has(status)) {
    return { incompleteWork: false, completed: true, waiting: false };
  }
  if (TERMINAL_STOPPED_STATUSES.has(status)) {
    return { incompleteWork: false, completed: false, waiting: false };
  }
  return {
    incompleteWork: true,
    completed: false,
    waiting: status.startsWith('waiting-'),
  };
}

function normalizeTaskItem(task: ArconteHubTaskInput): ArconteHubWorkStatusItem {
  const waitReason = task.waitReason?.trim() || null;
  const mappedWait = mapWaitReasonToStatus(waitReason);
  const rawStatus = (task.status ?? task.state ?? 'ready').trim() || 'ready';
  const status = mappedWait ?? rawStatus;
  const flags = classifyWorkStatus(status);
  return {
    id: task.id,
    kind: 'task',
    projectId: task.projectId,
    title: task.title,
    status,
    stage: null,
    waitReason,
    ...flags,
    updatedAt: task.updatedAt ?? task.createdAt ?? null,
  };
}

function normalizeWorkflowItem(workflow: ArconteHubWorkflowInput): ArconteHubWorkStatusItem {
  const waitReason = workflow.waitReason?.trim() || null;
  const stage = workflow.stage?.trim() || null;
  const mappedWait = stage !== 'approved' ? mapWaitReasonToStatus(waitReason) : null;
  const explicitStatus = (workflow.status ?? workflow.state)?.trim() || null;
  const status = mappedWait ?? explicitStatus ?? stage ?? 'plan';
  const flags = classifyWorkStatus(status);
  return {
    id: workflow.id,
    kind: 'workflow',
    projectId: workflow.projectId,
    title: workflow.title,
    status,
    stage,
    waitReason,
    ...flags,
    updatedAt: workflow.updatedAt ?? workflow.createdAt ?? null,
  };
}

export class ArconteHubService implements ArconteHubApi {
  readonly dataRoot: string;
  readonly hubDir: string;
  readonly statePath: string;
  readonly filesDir: string;
  private readonly options: ArconteHubServiceOptions;
  private readonly pendingPreviews = new Map<string, ArconteHubPendingPreview>();

  constructor(dataRoot: string, options: ArconteHubServiceOptions = {}) {
    if (!isLocalAbsolutePath(dataRoot)) {
      throw new ArconteHubError('invalid-input', 'ArconteHubService requiere una ruta dataRoot absoluta.');
    }
    this.dataRoot = resolve(dataRoot);
    this.hubDir = join(this.dataRoot, 'local-bridge');
    this.statePath = join(this.hubDir, 'local-bridge-v1.json');
    this.filesDir = join(this.hubDir, 'files');
    this.options = options;
  }

  private nowIso(): string {
    return (this.options.now ? this.options.now() : new Date()).toISOString();
  }

  private defaultState(): PersistedArconteHubState {
    return {
      format: STATE_FORMAT,
      version: 1,
      enabled: Boolean(this.options.enabled ?? false),
      updatedAt: null,
      items: [],
    };
  }

  private parseStateFile(filePath: string): PersistedArconteHubState {
    assertNoSymlinkSegments(filePath);
    assertPlainFile(filePath);

    let parsed: unknown;
    try {
      const content = readBoundedFileByFd(filePath, MAX_STATE_BYTES).toString('utf8');
      parsed = JSON.parse(content);
    } catch (error) {
      throw new ArconteHubError(
        'incompatible-store',
        `Estado del puente local ilegible: ${error instanceof Error ? error.message : 'JSON inválido'}.`,
      );
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new ArconteHubError('incompatible-store', 'Estado del puente local incompatible.');
    }
    const candidate = parsed as Partial<PersistedArconteHubState>;
    if (
      typeof candidate.format !== 'string' ||
      candidate.format !== STATE_FORMAT ||
      candidate.version !== 1 ||
      typeof candidate.enabled !== 'boolean' ||
      !Array.isArray(candidate.items)
    ) {
      throw new ArconteHubError('incompatible-store', 'Formato de estado del puente local incompatible.');
    }

    // Fail-closed: toda entrada cargada desde disco conserva authority 'imported-untrusted' y agentTriggered false.
    const items: ArconteHubReceivedItem[] = candidate.items.map(entry => {
      if (
        !entry ||
        typeof entry !== 'object' ||
        Array.isArray(entry) ||
        typeof entry.id !== 'string' ||
        typeof entry.requestId !== 'string' ||
        typeof entry.projectId !== 'string' ||
        (entry.entryType !== 'text-draft' && entry.entryType !== 'file-transfer')
      ) {
        throw new ArconteHubError('incompatible-store', 'Elemento guardado en puente local incompatible.');
      }
      return {
        ...entry,
        authority: arconteHubAuthority,
        agentTriggered: false as const,
      };
    });

    return {
      format: STATE_FORMAT,
      version: 1,
      enabled: candidate.enabled,
      updatedAt: typeof candidate.updatedAt === 'string' ? candidate.updatedAt : null,
      items,
    };
  }

  private readStateWithoutWriting(): PersistedArconteHubState {
    assertNoSymlinkSegments(this.dataRoot);
    assertPlainDirectory(this.dataRoot);
    if (!existsSync(this.hubDir)) {
      return this.defaultState();
    }
    assertNoSymlinkSegments(this.hubDir);
    assertPlainDirectory(this.hubDir);
    if (!existsSync(this.statePath)) {
      return this.defaultState();
    }
    return this.parseStateFile(this.statePath);
  }

  private saveState(state: PersistedArconteHubState): PersistedArconteHubState {
    assertNoSymlinkSegments(this.dataRoot);
    assertPlainDirectory(this.dataRoot);
    ensurePlainDirectory(this.hubDir);
    assertPlainDirectory(this.hubDir);
    state.format = STATE_FORMAT;
    state.updatedAt = this.nowIso();
    const serialized = JSON.stringify(state, null, 2) + '\n';
    // «false» ocupa un byte más que «true». Reservarlo permite revocar incluso al límite.
    if (Buffer.byteLength(serialized) + (state.enabled ? 1 : 0) > MAX_STATE_BYTES) {
      throw new ArconteHubError('payload-too-large', 'El historial del puente local alcanzó el límite de 8 MiB.');
    }
    writeBytesAtomic(this.statePath, serialized);
    return state;
  }

  private async resolveKnownProjects(): Promise<ArconteHubProjectInfo[]> {
    const dynamic = this.options.getProjects ? await Promise.resolve(this.options.getProjects()) : [];
    const staticProjects = this.options.projects ?? [];
    const byId = new Map<string, ArconteHubProjectInfo>();

    for (const candidate of [...dynamic, ...staticProjects]) {
      if (!candidate || typeof candidate.id !== 'string' || typeof candidate.name !== 'string') continue;
      const id = candidate.id.trim();
      const name = candidate.name.trim();
      if (!id || !name) continue;
      const existing = byId.get(id);
      if (!existing) {
        byId.set(id, {
          id,
          name,
          root: typeof candidate.root === 'string' && candidate.root.trim() ? candidate.root : null,
          ...(candidate.registry === 'workspace' || candidate.registry === 'organization'
            ? { registry: candidate.registry } : {}),
        });
      } else if (!existing.root && typeof candidate.root === 'string' && candidate.root.trim()) {
        byId.set(id, { ...existing, root: candidate.root });
      }
    }

    return [...byId.values()];
  }

  private requireKnownProject(projects: readonly ArconteHubProjectInfo[], projectId: unknown): ArconteHubProjectInfo {
    if (typeof projectId !== 'string' || !projectId.trim()) {
      throw new ArconteHubError('invalid-input', 'Indica un projectId válido.');
    }
    const id = projectId.trim();
    const match = projects.find(p => p.id === id);
    if (!match) {
      throw new ArconteHubError('project-not-found', `El proyecto "${id}" no existe en los proyectos autorizados de ARCONTE.`);
    }
    return match;
  }

  private assertEnabled(state: PersistedArconteHubState): void {
    if (!state.enabled) {
      throw new ArconteHubError(
        'connector-disabled',
        'El conector puente local está deshabilitado o revocado. Actívalo antes de recibir o consultar información.',
      );
    }
  }

  private buildSnapshot(state: PersistedArconteHubState, knownProjects: ArconteHubProjectInfo[]): ArconteHubSnapshot {
    return {
      schemaVersion: arconteHubSchemaVersion,
      protocolVersion: arconteHubProtocolVersion,
      statePath: this.statePath,
      filesDir: this.filesDir,
      enabled: state.enabled,
      updatedAt: state.updatedAt,
      capabilities: [...arconteHubCapabilities],
      limits: arconteHubLimits,
      authority: arconteHubAuthority,
      agentTriggered: false,
      knownProjects,
      pendingPreviews: [...this.pendingPreviews.values()],
      items: state.items.map(item => ({ ...item, authority: arconteHubAuthority, agentTriggered: false })),
    };
  }

  private validateTextPayload(
    input: PreviewTextTransferInput | ReceiveTextTransferInput,
    projects: readonly ArconteHubProjectInfo[],
  ): {
    requestId: string;
    project: ArconteHubProjectInfo;
    kind: ArconteHubTextKind;
    title: string | null;
    content: string;
    byteLength: number;
    digest: string;
  } {
    const requestId = normalizeRequestId(input.requestId);
    const project = this.requireKnownProject(projects, input.projectId);
    if (!VALID_TEXT_KINDS.has(input.kind)) {
      throw new ArconteHubError('invalid-input', `Tipo de texto no soportado: ${String(input.kind)}.`);
    }
    const title = normalizeOptionalText(input.title, arconteHubLimits.maxTitleChars, 'title');
    if (typeof input.content !== 'string' || input.content.trim().length === 0) {
      throw new ArconteHubError('invalid-input', 'El contenido a transferir no puede estar vacío.');
    }
    if (input.kind === 'link' && UNSAFE_LINK_SCHEME_PATTERN.test(input.content.trim())) {
      throw new ArconteHubError('invalid-input', 'El esquema del enlace recibido no está permitido.');
    }
    const byteLength = Buffer.byteLength(input.content, 'utf8');
    if (byteLength > arconteHubLimits.maxTextBytes) {
      throw new ArconteHubError(
        'payload-too-large',
        `El texto supera el límite de ${arconteHubLimits.maxTextBytes} bytes (${byteLength} bytes).`,
      );
    }
    return {
      requestId,
      project,
      kind: input.kind,
      title,
      content: input.content,
      byteLength,
      digest: sha256(input.content),
    };
  }

  async getSnapshot(): Promise<ArconteHubSnapshot> {
    const state = this.readStateWithoutWriting();
    const projects = await this.resolveKnownProjects();
    return this.buildSnapshot(state, projects);
  }

  async setConnectorEnabled(enabled: boolean): Promise<ArconteHubSnapshot> {
    if (typeof enabled !== 'boolean') {
      throw new ArconteHubError('invalid-input', 'El estado del conector debe ser booleano.');
    }
    const state = this.readStateWithoutWriting();
    state.enabled = enabled;
    if (!enabled) {
      this.pendingPreviews.clear();
    }
    this.saveState(state);
    const projects = await this.resolveKnownProjects();
    return this.buildSnapshot(state, projects);
  }

  async previewTextTransfer(input: PreviewTextTransferInput): Promise<ArconteHubPendingPreview> {
    const projects = await this.resolveKnownProjects();
    this.assertEnabled(this.readStateWithoutWriting());
    const validated = this.validateTextPayload(input, projects);

    const preview: ArconteHubPendingPreview = {
      requestId: validated.requestId,
      projectId: validated.project.id,
      projectName: validated.project.name,
      kind: validated.kind,
      title: validated.title,
      content: validated.content,
      byteLength: validated.byteLength,
      sha256: validated.digest,
      authority: arconteHubAuthority,
      agentTriggered: false,
      persistedToDisk: false,
      createdAt: this.nowIso(),
    };
    this.pendingPreviews.set(validated.requestId, preview);
    return preview;
  }

  async cancelTransfer(requestId: string): Promise<CancelArconteHubTransferResult> {
    const normalizedId = normalizeRequestId(requestId);
    const cancelled = this.pendingPreviews.delete(normalizedId);
    const state = this.readStateWithoutWriting();
    const projects = await this.resolveKnownProjects();
    return {
      requestId: normalizedId,
      cancelled,
      persistedToDisk: false,
      snapshot: this.buildSnapshot(state, projects),
    };
  }

  async receiveTextTransfer(input: ReceiveTextTransferInput): Promise<ArconteHubTransferResult> {
    const requestId = normalizeRequestId(input.requestId);
    const projects = await this.resolveKnownProjects();
    // No conservar una instantánea anterior a un envío paralelo o una revocación.
    const state = this.readStateWithoutWriting();
    this.assertEnabled(state);

    const existing = state.items.find(entry => entry.requestId === requestId);
    const validated = this.validateTextPayload(input, projects);
    if (existing) {
      if (existing.entryType !== 'text-draft' || existing.projectId !== validated.project.id ||
          existing.sha256 !== validated.digest || existing.kind !== validated.kind) {
        throw new ArconteHubError('invalid-input', 'El identificador ya corresponde a otro envío.');
      }
      this.pendingPreviews.delete(requestId);
      return {
        item: { ...existing, authority: arconteHubAuthority, agentTriggered: false },
        deduplicated: true,
        authority: arconteHubAuthority,
        agentTriggered: false,
        snapshot: this.buildSnapshot(state, projects),
      };
    }

    const item: ArconteHubTextItem = {
      id: `bridge-txt-${randomUUID()}`,
      requestId: validated.requestId,
      entryType: 'text-draft',
      projectId: validated.project.id,
      projectName: validated.project.name,
      kind: validated.kind,
      title: validated.title,
      content: validated.content,
      byteLength: validated.byteLength,
      sha256: validated.digest,
      authority: arconteHubAuthority,
      agentTriggered: false,
      createdAt: this.nowIso(),
    };

    this.pendingPreviews.delete(requestId);
    state.items.push(item);
    this.saveState(state);

    return {
      item,
      deduplicated: false,
      authority: arconteHubAuthority,
      agentTriggered: false,
      snapshot: this.buildSnapshot(state, projects),
    };
  }

  async receiveFileTransfer(input: ReceiveFileTransferInput): Promise<ArconteHubTransferResult> {
    const requestId = normalizeRequestId(input.requestId);
    if (!VALID_FILE_MODES.has(input.mode)) {
      throw new ArconteHubError('invalid-input', `Modo de transferencia de archivo inválido: ${String(input.mode)}.`);
    }
    const projects = await this.resolveKnownProjects();
    // No conservar una instantánea anterior a un envío paralelo o una revocación.
    const state = this.readStateWithoutWriting();
    this.assertEnabled(state);

    const existing = state.items.find(entry => entry.requestId === requestId);
    const project = this.requireKnownProject(projects, input.projectId);
    if (existing) {
      if (existing.entryType !== 'file-transfer' || existing.projectId !== project.id || existing.mode !== input.mode ||
          typeof input.sourcePath !== 'string' || existing.sourcePath !== resolve(input.sourcePath.trim())) {
        throw new ArconteHubError('invalid-input', 'El identificador ya corresponde a otro envío.');
      }
      return {
        item: { ...existing, authority: arconteHubAuthority, agentTriggered: false },
        deduplicated: true,
        authority: arconteHubAuthority,
        agentTriggered: false,
        snapshot: this.buildSnapshot(state, projects),
      };
    }

    const note = normalizeOptionalText(input.note, arconteHubLimits.maxNoteChars, 'note');

    if (typeof input.sourcePath !== 'string' || !input.sourcePath.trim() || input.sourcePath.includes('\0') || /[\r\n]/.test(input.sourcePath)) {
      throw new ArconteHubError('invalid-input', 'Indica una ruta sourcePath válida.');
    }
    const trimmedSource = input.sourcePath.trim();
    if (isUncOrDevicePath(trimmedSource)) {
      throw new ArconteHubError('unsafe-source', 'No se permiten rutas UNC o espacios de dispositivo en el origen.');
    }
    if (!isLocalAbsolutePath(trimmedSource)) {
      throw new ArconteHubError('invalid-input', 'La ruta sourcePath debe ser absoluta.');
    }

    const resolvedSource = resolve(trimmedSource);
    try {
      assertNoSymlinkSegments(resolvedSource, { allowMissingSuffix: true });
    } catch {
      throw new ArconteHubError('unsafe-source', 'No se permiten enlaces simbólicos o junctions en la ruta de origen.');
    }

    let stat;
    try {
      stat = lstatSync(resolvedSource);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new ArconteHubError('not-found', `El archivo de origen no existe: ${resolvedSource}`);
      }
      throw error;
    }

    if (stat.isSymbolicLink()) {
      throw new ArconteHubError('unsafe-source', `No se permiten enlaces simbólicos en el origen: ${resolvedSource}`);
    }
    if (!stat.isFile()) {
      throw new ArconteHubError('unsafe-source', `El origen debe ser un archivo regular: ${resolvedSource}`);
    }

    const extension = extname(resolvedSource).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(extension)) {
      throw new ArconteHubError(
        'unsupported-extension',
        `Extensión no admitida (${extension || 'sin extensión'}). Permitidas: ${arconteHubAllowedFileExtensions.join(', ')}.`,
      );
    }

    if (stat.size > arconteHubLimits.maxFileBytes) {
      throw new ArconteHubError(
        'payload-too-large',
        `El archivo supera el límite máximo de ${arconteHubLimits.maxFileBytes} bytes (${stat.size} bytes).`,
      );
    }

    const sourceBuffer = readFileSync(resolvedSource);
    if (sourceBuffer.length > arconteHubLimits.maxFileBytes) {
      throw new ArconteHubError(
        'payload-too-large',
        `El archivo supera el límite máximo de ${arconteHubLimits.maxFileBytes} bytes.`,
      );
    }
    const sourceDigest = sha256(sourceBuffer);
    const fileName = basename(resolvedSource);

    let storedPath: string | null = null;
    if (input.mode === 'copy') {
      assertNoSymlinkSegments(this.dataRoot);
      assertPlainDirectory(this.dataRoot);
      ensurePlainDirectory(this.hubDir);
      ensurePlainDirectory(this.filesDir);
      assertPlainDirectory(this.hubDir);
      assertPlainDirectory(this.filesDir);

      const candidateTarget = resolve(this.filesDir, `${requestId}-${fileName}`);
      if (dirname(candidateTarget) !== resolve(this.filesDir)) {
        throw new ArconteHubError('unsafe-source', 'Nombre de archivo destino inválido.');
      }
      assertPlainFile(candidateTarget);
      if (existsSync(candidateTarget)) {
        throw new ArconteHubError('unsafe-source', 'Ya existe un archivo con ese identificador de envío.');
      }
      copyFileAtomicByFd(resolvedSource, candidateTarget, arconteHubLimits.maxFileBytes);
      assertPlainFile(candidateTarget);

      const copiedDigest = hashBoundedFileByFd(candidateTarget, arconteHubLimits.maxFileBytes).sha256;
      if (copiedDigest !== sourceDigest) {
        try {
          unlinkSync(candidateTarget);
        } catch {
          /* Best effort cleanup of corrupted copy. */
        }
        throw new ArconteHubError(
          'integrity-mismatch',
          'La verificación SHA-256 del archivo copiado no coincide con el origen.',
        );
      }
      storedPath = candidateTarget;
    }

    const item: ArconteHubFileItem = {
      id: `bridge-file-${randomUUID()}`,
      requestId,
      entryType: 'file-transfer',
      projectId: project.id,
      projectName: project.name,
      mode: input.mode,
      sourcePath: resolvedSource,
      storedPath,
      fileName,
      extension: extension as ArconteHubAllowedFileExtension,
      byteLength: sourceBuffer.length,
      sha256: sourceDigest,
      note,
      authority: arconteHubAuthority,
      agentTriggered: false,
      createdAt: this.nowIso(),
    };

    state.items.push(item);
    try {
      this.saveState(state);
    } catch (error) {
      if (storedPath) {
        try { unlinkSync(storedPath); } catch { /* Conservar el error de persistencia. */ }
      }
      throw error;
    }

    return {
      item,
      deduplicated: false,
      authority: arconteHubAuthority,
      agentTriggered: false,
      snapshot: this.buildSnapshot(state, projects),
    };
  }

  async queryFromHub(input: ArconteHubQueryInput = {}): Promise<ArconteHubQueryResult> {
    const state = this.readStateWithoutWriting();
    this.assertEnabled(state);

    let limit: number = arconteHubLimits.defaultQueryLimit;
    if (input.limit !== undefined) {
      if (typeof input.limit !== 'number' || !Number.isFinite(input.limit) || input.limit <= 0) {
        throw new ArconteHubError('invalid-input', 'El parámetro limit debe ser un número entero positivo.');
      }
      limit = Math.min(Math.floor(input.limit), arconteHubLimits.maxQueryLimit);
    }

    const projectIdFilter =
      typeof input.projectId === 'string' && input.projectId.trim() ? input.projectId.trim() : null;
    const queryFilter = typeof input.query === 'string' && input.query.trim() ? foldSearch(input.query.trim()) : null;

    const allProjects = await this.resolveKnownProjects();
    const rawTasks = this.options.getTasks ? await Promise.resolve(this.options.getTasks()) : [];
    const rawWorkflows = this.options.getWorkflows ? await Promise.resolve(this.options.getWorkflows()) : [];

    const filteredProjects = allProjects
      .filter(project => !projectIdFilter || project.id === projectIdFilter)
      .filter(project => {
        if (!queryFilter) return true;
        return foldSearch(`${project.id} ${project.name} ${project.root ?? ''}`).includes(queryFilter);
      })
      .slice(0, limit);

    const filteredItems = state.items
      .map(item => ({ ...item, authority: arconteHubAuthority, agentTriggered: false as const }))
      .filter(item => !projectIdFilter || item.projectId === projectIdFilter)
      .filter(item => {
        if (!queryFilter) return true;
        const searchable =
          item.entryType === 'text-draft'
            ? `${item.requestId} ${item.projectName} ${item.title ?? ''} ${item.content}`
            : `${item.requestId} ${item.projectName} ${item.fileName} ${item.note ?? ''}`;
        return foldSearch(searchable).includes(queryFilter);
      })
      .slice(0, limit);

    const filteredTasks = rawTasks
      .map(normalizeTaskItem)
      .filter(task => !projectIdFilter || task.projectId === projectIdFilter)
      .filter(task => {
        if (!queryFilter) return true;
        return foldSearch(`${task.id} ${task.title} ${task.status} ${task.waitReason ?? ''}`).includes(queryFilter);
      })
      .slice(0, limit);

    const filteredWorkflows = rawWorkflows
      .map(normalizeWorkflowItem)
      .filter(wf => !projectIdFilter || wf.projectId === projectIdFilter)
      .filter(wf => {
        if (!queryFilter) return true;
        return foldSearch(`${wf.id} ${wf.title} ${wf.status} ${wf.stage ?? ''} ${wf.waitReason ?? ''}`).includes(
          queryFilter,
        );
      })
      .slice(0, limit);

    return {
      schemaVersion: arconteHubSchemaVersion,
      protocolVersion: arconteHubProtocolVersion,
      queriedAt: this.nowIso(),
      authority: arconteHubAuthority,
      agentTriggered: false,
      projects: filteredProjects,
      items: filteredItems,
      tasks: filteredTasks,
      workflows: filteredWorkflows,
      hasIncompleteWork:
        filteredTasks.some(task => task.incompleteWork) || filteredWorkflows.some(wf => wf.incompleteWork),
    };
  }
}
