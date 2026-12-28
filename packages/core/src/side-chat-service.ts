import { QuotaOperationTracker, workItem } from './quota-work.ts';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import {
  sideChatSchemaVersion,
  SideChatError,
  type PromoteSideChatToTaskInput,
  type PromoteSideChatToTaskResult,
  type SideChatFreshnessResult,
  type SideChatInspectSelectionInput,
  type SideChatInspectSelectionResult,
  type SideChatMessage,
  type SideChatQueryInput,
  type SideChatSelection,
  type SideChatSnapshot,
  type SideChatThread,
} from '../../contracts/src/side-chat.ts';
import { assertPlainDirectory, assertPlainFile, maxProjectStateBytes } from '../../storage/src/acp-workspace-store.ts';
import {
  StoreCorruptQuarantinedError,
  StoreDecryptionError,
  quarantineCorruptJsonStore,
  readPossiblyEncryptedJsonFile,
  writePossiblyEncryptedJsonFile,
  type StoreSecretCipher,
} from '../../storage/src/store-security.ts';
import { redactSensitiveText } from './privacy-redaction.ts';
import {
  assertLocalPath,
  assertNoSymlinkSegments,
  ensurePlainDirectory,
  hashAndReadBoundedFileByFd,
  isPathWithinRoot,
  assertCanonicalProjectPath,
  isSensitiveProjectPath,
} from './security-primitives.ts';
import type { TaskService } from './task-service.ts';

const STATE_FORMAT = 'arconte-side-chat' as const;
const MAX_SELECTION_FILE_BYTES = 2 * 1024 * 1024;
const MAX_QUESTION_CHARS = 8000;
const MAX_TITLE_CHARS = 180;
const SHA256_RE = /^[a-f0-9]{64}$/;


export type SideChatExecutor = (request: {
  signal?: AbortSignal;
  projectId: string;
  threadId: string;
  question: string;
  selection: SideChatSelection;
  history: readonly SideChatMessage[];
}) => Promise<string> | string;

export interface SideChatServiceOptions {
  taskService?: Pick<TaskService, 'createTask'>;
  resolveProjectRoot: (projectId: string) => string | null | undefined | Promise<string | null | undefined>;
  executor?: SideChatExecutor;
  cipher?: StoreSecretCipher;
  now?: () => Date;
}

interface PersistedSideChatState {
  format: typeof STATE_FORMAT;
  version: typeof sideChatSchemaVersion;
  updatedAt: string | null;
  threads: SideChatThread[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isValidSelection(value: unknown): value is SideChatSelection {
  return (
    isRecord(value) &&
    typeof value.projectId === 'string' &&
    value.projectId.length > 0 &&
    typeof value.filePath === 'string' &&
    value.filePath.length > 0 &&
    Number.isInteger(value.startLine) &&
    (value.startLine as number) >= 1 &&
    Number.isInteger(value.endLine) &&
    (value.endLine as number) >= (value.startLine as number) &&
    typeof value.selectedText === 'string' &&
    typeof value.versionSha256 === 'string' &&
    SHA256_RE.test(value.versionSha256)
  );
}

function isValidMessage(value: unknown): value is SideChatMessage {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    (value.role === 'user' || value.role === 'assistant') &&
    typeof value.content === 'string' &&
    typeof value.createdAt === 'string' &&
    value.readOnly === true &&
    value.modifiesFiles === false &&
    value.modifiesPlan === false &&
    isValidSelection(value.selectionSnapshot) &&
    isRecord(value.provenance) &&
    typeof value.provenance.filePath === 'string' &&
    Number.isInteger(value.provenance.startLine) &&
    Number.isInteger(value.provenance.endLine) &&
    typeof value.provenance.versionSha256 === 'string'
  );
}

function requireNonEmptyText(value: unknown, maxChars: number, fieldName: string): string {
  if (typeof value !== 'string') {
    throw new SideChatError(`El campo ${fieldName} es obligatorio.`, 'invalid-input');
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxChars) {
    throw new SideChatError(`El campo ${fieldName} debe tener entre 1 y ${maxChars} caracteres.`, 'invalid-input');
  }
  return trimmed;
}

function validateRelativeFilePath(filePath: unknown): string {
  if (typeof filePath !== 'string') {
    throw new SideChatError('selection.filePath debe ser una cadena válida.', 'unsafe-path');
  }
  const trimmed = filePath.trim();
  try {
    assertLocalPath(trimmed);
  } catch {
    throw new SideChatError('selection.filePath es inválido o usa espacio no permitido.', 'unsafe-path');
  }
  if (isAbsolute(trimmed) || /^[a-z]:/i.test(trimmed) || /^[/\\]/.test(trimmed)) {
    throw new SideChatError('selection.filePath debe ser una ruta relativa al proyecto.', 'unsafe-path');
  }
  const segments = trimmed.split(/[/\\]+/).filter(Boolean);
  if (segments.length === 0 || segments.includes('..')) {
    throw new SideChatError('selection.filePath no puede contener traversal fuera del proyecto.', 'unsafe-path');
  }
  if (isSensitiveProjectPath(segments.join('/'))) {
    throw new SideChatError('selection.filePath apunta a una ruta reservada del proyecto.', 'unsafe-path');
  }
  return segments.join('/');
}

function mapReadError(error: unknown, filePath: string): SideChatError {
  if (error instanceof SideChatError) return error;
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === 'ENOENT') {
    return new SideChatError(`No existe el archivo seleccionado: ${filePath}`, 'not-found');
  }
  if (code === 'ERR_UNSAFE_FILE' || code === 'ERR_FILE_TOO_LARGE' || code === 'ERR_FILE_CHANGED') {
    return new SideChatError(
      error instanceof Error ? error.message : `Ruta o archivo no seguro: ${filePath}`,
      'unsafe-path',
    );
  }
  return new SideChatError(
    error instanceof Error ? error.message : `No se pudo leer el archivo ${filePath}.`,
    'unsafe-path',
  );
}

function defaultReadOnlyExecutor(request: Parameters<SideChatExecutor>[0]): string {
  const lineCount = request.selection.endLine - request.selection.startLine + 1;
  return (
    `Análisis de solo lectura sobre ${request.selection.filePath} ` +
    `(líneas ${request.selection.startLine}-${request.selection.endLine}, ${lineCount} línea(s), ` +
    `versión ${request.selection.versionSha256.slice(0, 12)}): ` +
    `consulta recibida "${request.question.slice(0, 160)}".`
  );
}

/**
 * E4-1 (§10.2): Servicio de chat lateral ligado a selección y versión SHA-256.
 * Garantiza modo estrictamente de solo lectura y promoción explícita a tarea.
 */
export class SideChatService {
  readonly quotaWork = new QuotaOperationTracker();
  private readonly governanceDir: string;
  private readonly statePath: string;
  private readonly options: SideChatServiceOptions;
  private readonly now: () => Date;

  constructor(dataRoot: string, options: SideChatServiceOptions) {
    if (!options || typeof options.resolveProjectRoot !== 'function') {
      throw new SideChatError('resolveProjectRoot es obligatorio.', 'invalid-input');
    }
    try {
      assertLocalPath(dataRoot);
      ensurePlainDirectory(dataRoot);
      this.governanceDir = join(resolve(dataRoot), 'governance');
      ensurePlainDirectory(this.governanceDir);
    } catch (error) {
      throw new SideChatError(
        error instanceof Error ? error.message : 'dataRoot inválido para chat lateral.',
        'unsafe-path',
      );
    }
    this.statePath = join(this.governanceDir, 'side-chat-v1.json');
    this.options = options;
    this.now = options.now ?? (() => new Date());
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private loadState(): PersistedSideChatState {
    try {
      assertPlainDirectory(this.governanceDir);
      assertPlainFile(this.statePath);
    } catch (error) {
      throw new SideChatError(
        error instanceof Error ? error.message : 'El almacén de chat lateral no es seguro.',
        'unsafe-path',
      );
    }

    if (!existsSync(this.statePath)) {
      return {
        format: STATE_FORMAT,
        version: sideChatSchemaVersion,
        updatedAt: null,
        threads: [],
      };
    }

    let raw: string;
    try {
      raw = readPossiblyEncryptedJsonFile(this.statePath, {
        cipher: this.options.cipher,
        maxBytes: maxProjectStateBytes,
      }).raw;
    } catch (error) {
      if (error instanceof StoreDecryptionError) {
        throw new SideChatError(error.message, 'incompatible-store');
      }
      throw new SideChatError(
        error instanceof Error ? error.message : 'El almacén de chat lateral no es seguro.',
        'unsafe-path',
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      try {
        quarantineCorruptJsonStore(this.statePath, { criticality: 'critical' });
      } catch (quarantineError) {
        if (quarantineError instanceof StoreCorruptQuarantinedError) {
          throw new SideChatError(quarantineError.message, 'incompatible-store');
        }
        throw new SideChatError(
          quarantineError instanceof Error
            ? quarantineError.message
            : 'El archivo de estado de chat lateral está corrupto.',
          'incompatible-store',
        );
      }
      throw new SideChatError('El archivo de estado de chat lateral está corrupto.', 'incompatible-store');
    }

    if (
      !isRecord(parsed) ||
      parsed.format !== STATE_FORMAT ||
      parsed.version !== sideChatSchemaVersion ||
      !Array.isArray(parsed.threads)
    ) {
      throw new SideChatError('Versión o estructura de almacén de chat lateral incompatible.', 'incompatible-store');
    }

    const seenThreadIds = new Set<string>();
    for (const thread of parsed.threads) {
      if (
        !isRecord(thread) ||
        thread.schemaVersion !== sideChatSchemaVersion ||
        typeof thread.id !== 'string' ||
        !thread.id ||
        seenThreadIds.has(thread.id) ||
        typeof thread.projectId !== 'string' ||
        !thread.projectId ||
        typeof thread.createdAt !== 'string' ||
        typeof thread.updatedAt !== 'string' ||
        typeof thread.stale !== 'boolean' ||
        !(thread.staleReason === null || typeof thread.staleReason === 'string') ||
        !isValidSelection(thread.latestSelection) ||
        !Array.isArray(thread.messages) ||
        !thread.messages.every(isValidMessage) ||
        !Array.isArray(thread.promotedTaskIds) ||
        !thread.promotedTaskIds.every(id => typeof id === 'string' && id.length > 0)
      ) {
        throw new SideChatError('Registro de hilo de chat lateral inválido.', 'incompatible-store');
      }
      seenThreadIds.add(thread.id);
    }

    return parsed as unknown as PersistedSideChatState;
  }

  private saveState(state: PersistedSideChatState): void {
    state.updatedAt = this.nowIso();
    try {
      writePossiblyEncryptedJsonFile(this.statePath, state, {
        cipher: this.options.cipher,
        maxBytes: maxProjectStateBytes,
      });
    } catch (error) {
      throw new SideChatError(
        error instanceof Error ? error.message : 'No se pudo persistir el estado de chat lateral.',
        'unsafe-path',
      );
    }
  }

  private async resolveSafeProjectRoot(projectId: string): Promise<string> {
    const resolved = await this.options.resolveProjectRoot(projectId);
    if (!resolved || typeof resolved !== 'string' || !resolved.trim()) {
      throw new SideChatError(`Proyecto no encontrado: ${projectId}`, 'not-found');
    }
    try {
      assertLocalPath(resolved);
      const absRoot = resolve(resolved);
      assertNoSymlinkSegments(absRoot);
      const stat = lstatSync(absRoot);
      if (!stat.isDirectory() || stat.isSymbolicLink()) {
        throw new Error('La raíz del proyecto debe ser un directorio real sin enlaces simbólicos.');
      }
      return absRoot;
    } catch (error) {
      if (error instanceof SideChatError) throw error;
      throw new SideChatError(
        error instanceof Error ? error.message : 'Raíz de proyecto no segura.',
        'unsafe-path',
      );
    }
  }

  private resolveTargetInProject(projectRoot: string, relFilePath: string): string {
    const absTarget = resolve(projectRoot, relFilePath);
    if (!isPathWithinRoot(projectRoot, absTarget)) {
      throw new SideChatError(`La ruta ${relFilePath} escapa de la raíz del proyecto.`, 'unsafe-path');
    }
    try {
      assertNoSymlinkSegments(absTarget);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT') {
        throw new SideChatError(`No existe el archivo seleccionado: ${relFilePath}`, 'not-found');
      }
      throw mapReadError(error, relFilePath);
    }
    try {
      // Un nombre corto 8.3 (`ENV~1`) no puede eludir la lista de rutas reservadas.
      assertCanonicalProjectPath(projectRoot, absTarget);
    } catch {
      throw new SideChatError(`La ruta ${relFilePath} usa un alias del sistema de archivos.`, 'unsafe-path');
    }
    return absTarget;
  }

  async getSnapshot(): Promise<SideChatSnapshot> {
    const state = this.loadState();
    const threads = [...state.threads].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return structuredClone({
      schemaVersion: sideChatSchemaVersion,
      statePath: this.statePath,
      updatedAt: state.updatedAt ?? this.nowIso(),
      threads,
    });
  }

  async inspectSelection(input: SideChatInspectSelectionInput): Promise<SideChatInspectSelectionResult> {
    if (!isRecord(input)) {
      throw new SideChatError('Entrada de inspección de selección inválida.', 'invalid-input');
    }
    const projectId = requireNonEmptyText(input.projectId, 180, 'projectId');
    const relFilePath = validateRelativeFilePath(input.filePath);

    const projectRoot = await this.resolveSafeProjectRoot(projectId);
    const targetPath = this.resolveTargetInProject(projectRoot, relFilePath);

    let readResult: { content: Buffer; sha256: string };
    try {
      readResult = hashAndReadBoundedFileByFd(targetPath, MAX_SELECTION_FILE_BYTES, { projectRoot });
    } catch (error) {
      throw mapReadError(error, relFilePath);
    }

    const lines = readResult.content.toString('utf8').split(/\r?\n/);
    const lineCount = lines.length;
    const startLine = input.startLine ?? 1;
    const endLine = input.endLine ?? Math.min(lineCount, Math.max(startLine, 20));
    if (
      !Number.isInteger(startLine) ||
      !Number.isInteger(endLine) ||
      startLine < 1 ||
      endLine < startLine ||
      endLine > lineCount
    ) {
      throw new SideChatError(
        `Rango de líneas inválido (${startLine}-${endLine}) para ${relFilePath} (${lineCount} líneas).`,
        'invalid-input',
      );
    }

    const canonicalExcerpt = lines.slice(startLine - 1, endLine).join('\n');
    return {
      projectId,
      filePath: relFilePath,
      lineCount,
      startLine,
      endLine,
      selectedText: redactSensitiveText(canonicalExcerpt),
      versionSha256: readResult.sha256.toLowerCase(),
    };
  }

  async querySelection(input: SideChatQueryInput): Promise<{
    thread: SideChatThread;
    userMessage: SideChatMessage;
    assistantMessage: SideChatMessage;
  }> {
    const item = workItem('side-chat', randomUUID(), 'querying', { projectId: input?.selection?.projectId, sessionId: input?.threadId, provider: this.options.executor ? 'other' : undefined });
    return this.quotaWork.run(item, signal => this.executeQuery(input, signal));
  }

  private async executeQuery(input: SideChatQueryInput, signal: AbortSignal): Promise<{ thread: SideChatThread; userMessage: SideChatMessage; assistantMessage: SideChatMessage }> {
    if (!isRecord(input) || !isRecord(input.selection)) {
      throw new SideChatError('Entrada de consulta lateral inválida.', 'invalid-input');
    }

    const projectId = requireNonEmptyText(input.selection.projectId, 180, 'selection.projectId');
    const questionRaw = requireNonEmptyText(input.question, MAX_QUESTION_CHARS, 'question');
    const relFilePath = validateRelativeFilePath(input.selection.filePath);

    const { startLine, endLine } = input.selection;
    if (
      !Number.isInteger(startLine) ||
      !Number.isInteger(endLine) ||
      startLine < 1 ||
      endLine < startLine
    ) {
      throw new SideChatError('Rango de líneas inválido (se requiere 1 <= startLine <= endLine).', 'invalid-input');
    }

    const expectedShaRaw = requireNonEmptyText(input.selection.versionSha256, 64, 'selection.versionSha256').toLowerCase();
    if (!SHA256_RE.test(expectedShaRaw)) {
      throw new SideChatError('selection.versionSha256 debe ser un hash SHA-256 hexadecimal de 64 caracteres.', 'invalid-input');
    }

    const state = this.loadState();
    let existingThread: SideChatThread | undefined;
    if (input.threadId !== undefined) {
      const tid = requireNonEmptyText(input.threadId, 180, 'threadId');
      existingThread = state.threads.find(t => t.id === tid);
      if (!existingThread) {
        throw new SideChatError(`Hilo de chat lateral no encontrado: ${tid}`, 'not-found');
      }
      if (existingThread.projectId !== projectId) {
        throw new SideChatError('El hilo pertenece a un proyecto distinto al de la selección.', 'invalid-input');
      }
    }

    const projectRoot = await this.resolveSafeProjectRoot(projectId);
    const targetPath = this.resolveTargetInProject(projectRoot, relFilePath);

    let readBefore: { content: Buffer; sha256: string };
    try {
      readBefore = hashAndReadBoundedFileByFd(targetPath, MAX_SELECTION_FILE_BYTES, { projectRoot });
    } catch (error) {
      throw mapReadError(error, relFilePath);
    }

    const currentSha256 = readBefore.sha256.toLowerCase();
    if (expectedShaRaw !== currentSha256) {
      throw new SideChatError(
        `La selección está desactualizada: esperado ${expectedShaRaw.slice(0, 12)}, actual ${currentSha256.slice(0, 12)}.`,
        'stale-selection',
      );
    }

    const textContent = readBefore.content.toString('utf8');
    const lines = textContent.split(/\r?\n/);
    if (endLine > lines.length) {
      throw new SideChatError(
        `El rango de líneas ${startLine}-${endLine} excede el total de líneas (${lines.length}) de ${relFilePath}.`,
        'invalid-input',
      );
    }

    const canonicalExcerpt = lines.slice(startLine - 1, endLine).join('\n');
    const redactedSelectedText = redactSensitiveText(canonicalExcerpt);
    const redactedQuestion = redactSensitiveText(questionRaw);

    const selectionSnapshot: SideChatSelection = {
      projectId,
      filePath: relFilePath,
      startLine,
      endLine,
      selectedText: redactedSelectedText,
      versionSha256: currentSha256,
    };

    const threadId = existingThread ? existingThread.id : randomUUID();
    const priorHistory = existingThread ? structuredClone(existingThread.messages) : [];
    const executor = this.options.executor ?? defaultReadOnlyExecutor;
    signal.throwIfAborted();
    const rawReply = await executor({
      signal,
      projectId,
      threadId,
      question: redactedQuestion,
      selection: structuredClone(selectionSnapshot),
      history: priorHistory,
    });
    const redactedReply = redactSensitiveText(
      typeof rawReply === 'string' && rawReply.trim() ? rawReply : defaultReadOnlyExecutor({
        projectId,
        threadId,
        question: redactedQuestion,
        selection: selectionSnapshot,
        history: priorHistory,
      }),
    );

    // Garantía física de solo lectura: verificar que el archivo origen no fue modificado ni eliminado.
    let readAfter: { content: Buffer; sha256: string };
    try {
      readAfter = hashAndReadBoundedFileByFd(targetPath, MAX_SELECTION_FILE_BYTES, { projectRoot });
    } catch {
      throw new SideChatError(
        `Violación de solo lectura: el archivo ${relFilePath} fue eliminado o alterado durante la consulta.`,
        'security-violation',
      );
    }
    if (readAfter.sha256.toLowerCase() !== currentSha256) {
      throw new SideChatError(
        `Violación de solo lectura: el archivo ${relFilePath} fue modificado durante la consulta lateral.`,
        'security-violation',
      );
    }

    const timestamp = this.nowIso();
    const provenance = {
      filePath: relFilePath,
      startLine,
      endLine,
      versionSha256: currentSha256,
    };

    const userMessage: SideChatMessage = {
      id: randomUUID(),
      role: 'user',
      content: redactedQuestion,
      createdAt: timestamp,
      readOnly: true,
      modifiesFiles: false,
      modifiesPlan: false,
      selectionSnapshot: structuredClone(selectionSnapshot),
      provenance: { ...provenance },
    };

    const assistantMessage: SideChatMessage = {
      id: randomUUID(),
      role: 'assistant',
      content: redactedReply,
      createdAt: timestamp,
      readOnly: true,
      modifiesFiles: false,
      modifiesPlan: false,
      selectionSnapshot: structuredClone(selectionSnapshot),
      provenance: { ...provenance },
    };

    let savedThread: SideChatThread;
    if (existingThread) {
      existingThread.updatedAt = timestamp;
      existingThread.latestSelection = structuredClone(selectionSnapshot);
      existingThread.stale = false;
      existingThread.staleReason = null;
      existingThread.messages.push(userMessage, assistantMessage);
      savedThread = existingThread;
    } else {
      savedThread = {
        schemaVersion: sideChatSchemaVersion,
        id: threadId,
        projectId,
        createdAt: timestamp,
        updatedAt: timestamp,
        latestSelection: structuredClone(selectionSnapshot),
        stale: false,
        staleReason: null,
        messages: [userMessage, assistantMessage],
        promotedTaskIds: [],
      };
      state.threads.push(savedThread);
    }

    this.saveState(state);
    return {
      thread: structuredClone(savedThread),
      userMessage: structuredClone(userMessage),
      assistantMessage: structuredClone(assistantMessage),
    };
  }

  async checkSelectionFreshness(threadId: string): Promise<SideChatFreshnessResult> {
    const tid = requireNonEmptyText(threadId, 180, 'threadId');
    const state = this.loadState();
    const thread = state.threads.find(t => t.id === tid);
    if (!thread) {
      throw new SideChatError(`Hilo de chat lateral no encontrado: ${tid}`, 'not-found');
    }

    const previousSha256 = thread.latestSelection.versionSha256;
    const relFilePath = validateRelativeFilePath(thread.latestSelection.filePath);
    const projectRoot = await this.resolveSafeProjectRoot(thread.projectId);
    const absTarget = resolve(projectRoot, relFilePath);
    if (!isPathWithinRoot(projectRoot, absTarget)) {
      throw new SideChatError(`La ruta ${relFilePath} escapa de la raíz del proyecto.`, 'unsafe-path');
    }

    let currentSha256: string | null = null;
    let stale = false;
    let reason: string | null = null;

    try {
      assertNoSymlinkSegments(absTarget, { allowMissingSuffix: true });
      const stat = lstatSync(absTarget, { throwIfNoEntry: false });
      if (!stat) {
        stale = true;
        reason = `El archivo ${relFilePath} ya no existe en el proyecto.`;
      } else if (!stat.isFile() || stat.isSymbolicLink()) {
        throw new SideChatError(`El destino ${relFilePath} no es un archivo regular seguro.`, 'unsafe-path');
      } else {
        // El estado persistido podría traer un nombre corto 8.3 (`ENV~1`): no lo leemos.
        try {
          assertCanonicalProjectPath(projectRoot, absTarget);
        } catch {
          throw new SideChatError(`La ruta ${relFilePath} usa un alias del sistema de archivos.`, 'unsafe-path');
        }
        const readCurrent = hashAndReadBoundedFileByFd(absTarget, MAX_SELECTION_FILE_BYTES, { projectRoot });
        currentSha256 = readCurrent.sha256.toLowerCase();
        if (currentSha256 !== previousSha256) {
          stale = true;
          reason = `El contenido de ${relFilePath} cambió respecto a la versión ${previousSha256.slice(0, 12)}.`;
        }
      }
    } catch (error) {
      const mapped = mapReadError(error, relFilePath);
      if (mapped.code === 'not-found') {
        stale = true;
        reason = `El archivo ${relFilePath} ya no existe en el proyecto.`;
      } else {
        throw mapped;
      }
    }

    thread.stale = stale;
    thread.staleReason = reason;
    thread.updatedAt = this.nowIso();
    this.saveState(state);

    return {
      threadId: thread.id,
      currentSha256,
      previousSha256,
      stale,
      reason,
    };
  }

  async promoteToTask(input: PromoteSideChatToTaskInput): Promise<PromoteSideChatToTaskResult> {
    if (!isRecord(input) || input.confirmPromote !== true) {
      throw new SideChatError(
        'Se requiere confirmación explícita del usuario (confirmPromote: true) para promover a tarea.',
        'security-violation',
      );
    }

    const threadId = requireNonEmptyText(input.threadId, 180, 'threadId');
    const title = requireNonEmptyText(input.title, MAX_TITLE_CHARS, 'title');
    if (!this.options.taskService) {
      throw new SideChatError('TaskService no está configurado para promover hilos a tareas.', 'invalid-input');
    }

    const state = this.loadState();
    const thread = state.threads.find(t => t.id === threadId);
    if (!thread) {
      throw new SideChatError(`Hilo de chat lateral no encontrado: ${threadId}`, 'not-found');
    }

    let anchorMessage: SideChatMessage | undefined;
    if (input.messageId !== undefined) {
      const msgId = requireNonEmptyText(input.messageId, 180, 'messageId');
      anchorMessage = thread.messages.find(m => m.id === msgId);
      if (!anchorMessage) {
        throw new SideChatError(`Mensaje no encontrado en el hilo: ${msgId}`, 'not-found');
      }
    } else {
      anchorMessage = thread.messages[thread.messages.length - 1];
    }

    const sel = anchorMessage?.selectionSnapshot ?? thread.latestSelection;
    const snippet = redactSensitiveText(anchorMessage?.content ?? sel.selectedText).slice(0, 600);
    const objective = redactSensitiveText(
      [
        `Promovido desde chat lateral (${thread.id}).`,
        `Origen: ${sel.filePath}:${sel.startLine}-${sel.endLine} (sha256:${sel.versionSha256}).`,
        anchorMessage ? `Mensaje ancla: ${anchorMessage.id}.` : '',
        snippet ? `Contexto: ${snippet}` : '',
      ]
        .filter(Boolean)
        .join(' '),
    ).slice(0, 1900);

    const task = this.options.taskService.createTask({
      title: redactSensitiveText(title).slice(0, MAX_TITLE_CHARS),
      workspaceId: thread.projectId,
      objective,
    });

    const promotedAt = this.nowIso();
    thread.promotedTaskIds.push(task.id);
    thread.updatedAt = promotedAt;
    this.saveState(state);

    return {
      threadId: thread.id,
      taskId: task.id,
      selection: structuredClone(sel),
      promotedAt,
    };
  }
}
