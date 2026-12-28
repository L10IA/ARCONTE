import { quotaCheckpointPause, quotaPauseReason, stopWorkItem, workItem, type QuotaWorkItem } from './quota-work.ts';
import { sanitizeQuotaWindow, sanitizeTokenUsage, summarizeProjectUsage, validQuotaWindow, validTokenUsage } from './agent-token-usage.ts';
import { reservedEntry, sameDispatchProfile, saveProviderOutcome, validProviderEntry, type PrepareProviderTurn, type ProjectProviderTurn } from './project-provider-turn.ts';
import { notifyProjectTurn, type ProjectTurnObserver } from './project-provider-turn.ts';
import { captureProjectReply, projectReplyTicket, type ReplyHost } from './project-text-reply.ts';
import { checkModelEffort, isModelEffort } from '../../contracts/src/model-effort.ts';
import type { AuthorizeProjectDispatch } from './project-dispatch-broker.ts';
import { captureProjectExtensions, type ProjectExtensionReader } from './project-extension-context.ts';
import { projectContextPolicy } from './context-efficiency.ts';
import { assertCanonicalProjectPath, assertNoSymlinkSegments, ensurePlainDirectory, isPathWithinRoot, writeBytesAtomic } from './security-primitives.ts';
import type { VisualStudioService } from './visual-studio-service.ts';
import { isProviderAccountKey } from '../../agents/src/provider-account.ts';
import { randomUUID, createHash } from 'node:crypto';
import { closeSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import {
  probeCodexModels,
  runCodexAppServer,
  type CodexApprovalRequest,
  type CodexAppServerOptions,
  type CodexAppServerResult,
  type CodexGeneratedImage,
  type CodexTurnEvent,
} from '../../agents/src/codex-app-server.ts';
import {
  codexHistoryPageSize,
  codexLimits,
  type CodexModelsCatalog,
  type CodexProjectRequest,
  type CodexProjectRun,
  type CodexProjectSnapshot,
  type CodexSandboxMode,
  type CodexSavedImage,
  type ProjectTokenTotals,
} from '../../contracts/src/codex-project.ts';
import { resolveTextOutput } from '../../storage/src/acp-outputs.ts';
import { assertLocalProjectPath, assertPlainDirectory, assertPlainFile, maxProjectStateBytes, readAcpWorkspaceSources, writeProjectState } from '../../storage/src/acp-workspace-store.ts';

const states = new Set(['running', 'cancelling', 'completed', 'cancelled', 'interrupted', 'failed']);
const sandboxModes = new Set<CodexSandboxMode>(['read-only', 'workspace-write']);
const savedMessage = 'ARCONTE se cerró antes de confirmar el resultado. Puedes crear una tarea nueva.';
const safeModelPattern = /^[a-zA-Z0-9._:/-]{1,128}$/;
const safeIdPattern = /^[a-zA-Z0-9._:-]{1,256}$/;
const modelsCacheTtlMs = 30_000;
// JSON can use six bytes per UTF-16 code unit in addition to the run metadata.
const maxNewRunBytes = 6 * (codexLimits.prompt + codexLimits.output + codexLimits.path + 8192);
const boundedText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max && value.isWellFormed();
const requiredText = (value: unknown, max: number): value is string => boundedText(value, max) && !!value.trim();
function validSavedImage(value: unknown): value is CodexSavedImage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const img = value as Partial<CodexSavedImage>;
  return requiredText(img.id, 128) &&
    requiredText(img.relativePath, codexLimits.path) &&
    typeof img.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(img.sha256) &&
    (img.format === 'png' || img.format === 'jpeg' || img.format === 'webp') &&
    typeof img.width === 'number' && Number.isInteger(img.width) && img.width >= 1 &&
    typeof img.height === 'number' && Number.isInteger(img.height) && img.height >= 1 &&
    typeof img.sizeBytes === 'number' && Number.isInteger(img.sizeBytes) && img.sizeBytes >= 1 &&
    (img.revisedPrompt === null || boundedText(img.revisedPrompt, 1000)) &&
    (img.generationId === null || boundedText(img.generationId, 160)) &&
    (img.visualAssetId === undefined || img.visualAssetId === null || requiredText(img.visualAssetId, 160));
}
function validRun(value: unknown): value is CodexProjectRun {
  if (!value || typeof value !== 'object') return false;
  const run = value as Partial<CodexProjectRun>;
  return validProviderEntry(run) && requiredText(run.id, 128) && requiredText(run.projectId, 1000) && boundedText(run.file, codexLimits.path) &&
    requiredText(run.prompt, codexLimits.prompt) && requiredText(run.startedAt, 32) && Number.isFinite(Date.parse(run.startedAt)) &&
    !!run.status && states.has(run.status) && boundedText(run.output, codexLimits.output) &&
    (run.message === null || boundedText(run.message, 1024)) &&
    (run.requestedModel === undefined || run.requestedModel === null || requiredText(run.requestedModel, 128)) &&
    (run.effort === undefined || isModelEffort(run.effort)) &&
    (run.model === null || requiredText(run.model, 128)) && (run.serverVersion === null || requiredText(run.serverVersion, 32)) &&
    (run.threadId === undefined || run.threadId === null || requiredText(run.threadId, 256)) &&
    (run.turnId === undefined || run.turnId === null || requiredText(run.turnId, 256)) &&
    (run.dispatchAccountKey == null || isProviderAccountKey(run.dispatchAccountKey)) &&
    (run.extensionSha256 === undefined || isProviderAccountKey(run.extensionSha256)) &&
    (run.tokenUsage === undefined || run.tokenUsage === null || validTokenUsage(run.tokenUsage)) &&
    (run.quotaWindow === undefined || run.quotaWindow === null || validQuotaWindow(run.quotaWindow)) &&
    (run.generatedImages === undefined || (Array.isArray(run.generatedImages) && run.generatedImages.length <= 8 && run.generatedImages.every(validSavedImage)));
}

export function readCodexProjectHistory(path: string): CodexProjectRun[] {
  assertPlainFile(path);
  if (!existsSync(path)) return [];
  const object = JSON.parse(readFileSync(path, 'utf8'));
  if (object?.version !== 1 || !Array.isArray(object.runs) || !object.runs.every(validRun) ||
      new Set(object.runs.map((run: CodexProjectRun) => run.id)).size !== object.runs.length) {
    throw new Error('El historial de Codex tiene un formato incompatible. Se conservará para revisión.');
  }
  return object.runs;
}

export function readCodexDocument(root: string, requested: string): { file: string; content: string } {
  const invalid = () => new Error('Elige un archivo .txt, .md, .csv o .json que esté dentro del proyecto.');
  let path: string;
  let before;
  try { path = resolveTextOutput(root, requested); before = lstatSync(path, { bigint: true }); }
  catch { throw invalid(); }
  if (!before.isFile() || before.nlink !== 1n) throw invalid();
  if (before.size > codexLimits.fileBytes) throw new Error('El archivo supera los 64 KB. Elige un documento más pequeño.');
  const file = relative(root, path).split('\\').join('/');
  if (!requiredText(file, codexLimits.path)) throw invalid();
  let handle;
  try { handle = openSync(path, 'r'); } catch { throw new Error('No se pudo leer el archivo. Comprueba que siga disponible.'); }
  const sameFile = (current: typeof before) => current.isFile() && current.nlink === 1n &&
    current.dev === before.dev && current.ino === before.ino && current.mtimeNs === before.mtimeNs && current.size === before.size;
  try {
    if (!sameFile(fstatSync(handle, { bigint: true }))) throw invalid();
    const buffer = Buffer.alloc(codexLimits.fileBytes + 1);
    let size = 0;
    while (size < buffer.length) {
      const read = readSync(handle, buffer, size, buffer.length - size, size);
      if (!read) break;
      size += read;
    }
    if (BigInt(size) !== before.size || resolveTextOutput(root, requested) !== path || !sameFile(lstatSync(path, { bigint: true }))) {
      throw new Error('El archivo cambió mientras se leía. Selecciónalo de nuevo.');
    }
    let content: string;
    try { content = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size)); }
    catch { throw new Error('Guarda el archivo como texto UTF-8 para usarlo con Codex.'); }
    if (!content.trim() || content.includes('\0')) throw new Error('Elige un archivo con texto UTF-8 legible.');
    return { file, content };
  } finally { closeSync(handle); }
}

export type CodexExecuteFn = (
  options: CodexAppServerOptions,
) => Promise<Pick<CodexAppServerResult, 'status' | 'output' | 'message'> & Partial<CodexAppServerResult>>;

export interface CodexProjectOptions {
  observeTurn?: ProjectTurnObserver;
  replyHost?: ReplyHost;
  pairing?: Pick<import('./codex-pairing.ts').CodexPairing,'bind'>;
  confirmSelection?: (root:string, model:string, account:string, text:string, signal:AbortSignal)=>Promise<boolean>;
  dataRoot: string;
  readExtensionInstructions?: ProjectExtensionReader;
  executable: string;
  clientVersion: string;
  execute?: CodexExecuteFn;
  probeModels?: typeof probeCodexModels;
  authorizeDispatch?: AuthorizeProjectDispatch;
  visualStudio?: Pick<VisualStudioService, 'registerImageVersion'>;
  onApprovalRequest?: (req: CodexApprovalRequest) => Promise<'accept' | 'decline'> | 'accept' | 'decline';
  onTurnEvent?: (evt: CodexTurnEvent) => void;
}


export class CodexProjectService {
  private options: CodexProjectOptions;
  private directory: string;
  private historyPath: string;
  private runs: CodexProjectRun[];
  private pendingSave: CodexProjectRun | null = null;
  private starting = false;
  private quotaGeneration = 0;
  private quotaPreparation?: { item: QuotaWorkItem; draft: CodexProjectRun; done: Promise<void> };
  private closed = false;
  private active: { run: CodexProjectRun; abort: AbortController; done: Promise<void> } | null = null;
  private modelsCache: { expiresAt: number; value: CodexModelsCatalog } | null = null;
  private modelsProbe: Promise<CodexModelsCatalog> | null = null;

  collectQuotaWork(): QuotaWorkItem[] {
    const run = this.active?.run ?? this.pendingSave;
    const items = run ? [this.quotaRow(run)] : [];
    if (this.quotaPreparation) items.push(this.quotaPreparation.item);
    return items;
  }

  private quotaRow(run: CodexProjectRun): QuotaWorkItem {
    return workItem('codex', run.id, run.status, { projectId: run.projectId,
      taskId: run.harnessRunId, sessionId: run.threadId ?? undefined,
      model: run.model ?? run.requestedModel ?? undefined, cursor: run.turnId ?? undefined });
  }

  async stopQuotaWork(): Promise<QuotaWorkItem[]> {
    const items = this.collectQuotaWork();
    this.quotaGeneration++;
    const preparation = this.quotaPreparation;
    const active = this.active;
    active?.abort.abort(quotaCheckpointPause);
    return Promise.all(items.map(item => stopWorkItem(item, async () => {
      if (preparation && item === preparation.item) {
        try {
          ensurePlainDirectory(this.directory);
          this.put(preparation.draft);
        } catch {
          this.pendingSave = preparation.draft;
        }
        await preparation.done;
        this.retrySave();
        return { ...item, state: 'interrupted-before-dispatch', outcome: 'saved' };
      }
      await active?.done;
      this.retrySave();
      const persisted = this.runs.find(row => row.id === item.id);
      if (!persisted) throw new Error('La ejecución no está guardada.');
      return { ...this.quotaRow(persisted), outcome: ['running', 'cancelling', 'interrupted'].includes(persisted.status) ? 'unconfirmed' : 'saved' };
    })));
  }

  get hasActiveWork(): boolean {
    return this.starting || this.active !== null || this.pendingSave !== null;
  }

  constructor(options: CodexProjectOptions) {
    this.options = options;
    assertPlainDirectory(options.dataRoot);
    this.directory = join(options.dataRoot, 'codex');
    this.historyPath = join(this.directory, 'project-runs-v1.json');
    this.runs = [];
    if (!existsSync(this.directory)) return;
    assertPlainDirectory(this.directory);
    this.runs = readCodexProjectHistory(this.historyPath);
    if (this.runs.some(run => run.status === 'running' || run.status === 'cancelling')) {
      const recovered = this.runs.map(run => ['running', 'cancelling'].includes(run.status)
        ? { ...run, status: 'interrupted' as const, message: savedMessage } : run);
      this.save(recovered);
    }
  }

  projectRoot(projectId: unknown): string {
    if (!requiredText(projectId, 1000)) throw new Error('Selecciona un proyecto.');
    const project = readAcpWorkspaceSources(this.options.dataRoot).projects.find(item => item.id === projectId);
    if (!project) throw new Error('El proyecto ya no está disponible.');
    assertLocalProjectPath(project.root);
    return project.root;
  }

  snapshot(projectId: unknown, requestedLimit: unknown = codexHistoryPageSize): CodexProjectSnapshot {
    if (!requiredText(projectId, 1000)) throw new Error('Selecciona un proyecto.');
    const limit = typeof requestedLimit === 'number' && Number.isSafeInteger(requestedLimit) && requestedLimit > 0
      ? requestedLimit : codexHistoryPageSize;
    const live = this.active?.run ?? (this.pendingSave && { ...this.pendingSave,
      message: 'ARCONTE no pudo guardar este resultado. Sigue disponible mientras la aplicación permanezca abierta.' });
    const matching = this.runs.filter(run => run.projectId === projectId);
    const runs = matching.slice(0, limit).map(run => live?.id === run.id ? live : run);
    return { available: this.available(), busy: !!this.active || this.starting, hasMore: matching.length > runs.length, runs,
      tokenTotals: this.getProjectTokenTotals(projectId) };
  }

  getProjectTokenTotals(projectId: unknown): ProjectTokenTotals {
    if (!requiredText(projectId, 1000)) throw new Error('Selecciona un proyecto.');
    const live = this.active?.run ?? this.pendingSave;
    const matching = this.runs
      .filter(run => run.projectId === projectId)
      .map(run => (live?.id === run.id ? live : run));

    return summarizeProjectUsage(projectId, matching);
  }

  async listModels(): Promise<CodexModelsCatalog> {
    if (!this.available()) {
      this.modelsCache = null;
      return { models: [], effectiveDefaultModel: null, cliVersion: null };
    }
    const pairing = this.options.pairing?.bind();
    if (!pairing && this.modelsCache && Date.now() < this.modelsCache.expiresAt) {
      return this.modelsCache.value;
    }
    if (!pairing && this.modelsProbe) {
      return await this.modelsProbe;
    }
    const sessionDir = join(this.directory, 'session');
    let probeCwd = this.options.dataRoot;
    if (existsSync(sessionDir)) {
      assertPlainDirectory(sessionDir);
      probeCwd = sessionDir;
    } else {
      assertPlainDirectory(this.options.dataRoot);
    }
    const probe = this.options.probeModels ?? probeCodexModels;
    if (pairing) {
      const result = await probe({executable:this.options.executable,cwd:probeCwd,clientVersion:this.options.clientVersion,
        pairedHome:pairing.home,pairedAccount:pairing.account});
      pairing.verify();
      return result;
    }
    this.modelsProbe = probe({
      executable: this.options.executable,
      cwd: probeCwd,
      clientVersion: this.options.clientVersion,
    })
      .then(catalog => {
        this.modelsCache = { expiresAt: Date.now() + modelsCacheTtlMs, value: catalog };
        return catalog;
      })
      .finally(() => {
        this.modelsProbe = null;
      });
    return await this.modelsProbe;
  }

  run(input: unknown, turn?: ProjectProviderTurn | PrepareProviderTurn): void | Promise<void> {
    if (this.closed) throw new Error('El servicio de Codex está cerrado.');
    const values = input as Partial<CodexProjectRequest> | null;
    const requestedFile = values?.file ?? '';
    if (!values || !requiredText(values.projectId, 1000) || !boundedText(requestedFile, codexLimits.path) ||
        !requiredText(values.prompt, codexLimits.prompt)) throw new Error('Escribe una instrucción para Codex.');
    if (values.model !== undefined) {
      if (typeof values.model !== 'string' || !values.model.trim()) {
        throw new Error('El identificador del modelo de Codex no puede estar vacío.');
      }
    }
    const effort = checkModelEffort('codex', values.model ?? '', values.effort);
    const sandboxMode: CodexSandboxMode = values.sandboxMode ?? 'read-only';
    if (!sandboxModes.has(sandboxMode)) {
      throw new Error('Modo de sandbox de Codex no válido.');
    }
    if (values.ephemeral !== undefined && typeof values.ephemeral !== 'boolean') throw new Error('Modo de persistencia no válido.');
    if (values.resumeThreadId != null && typeof values.resumeThreadId !== 'string') throw new Error('El identificador de hilo no es válido.');
    const resumeThreadId = values.resumeThreadId?.trim() || null;
    if (resumeThreadId && (resumeThreadId.startsWith('-') || !safeIdPattern.test(resumeThreadId))) {
      throw new Error('El identificador de hilo de Codex no es válido.');
    }
    const ephemeral = values.ephemeral ?? (resumeThreadId ? false : true);
    const dispatch = this.options.authorizeDispatch;
    if (dispatch && sandboxMode !== 'read-only') throw new Error('La escritura administrada de Codex requiere un control de alcance verificado.');
    if (resumeThreadId) {
      const owners = this.runs.filter(row => row.threadId === resumeThreadId);
      if (ephemeral || !owners.length || owners.some(row => row.projectId !== values.projectId ||
        !sameDispatchProfile(row, turn?.profileId, 'desktop:codex') || row.ephemeral !== false || (row.sandboxMode ?? 'read-only') !== sandboxMode)) {
        throw new Error('El hilo persistente no pertenece a este proyecto y perfil.');
      }
    }
    const approval = turn ? ('prepare' in turn ? undefined : turn.onApprovalRequest) : this.options.onApprovalRequest;
    if (sandboxMode === 'workspace-write' && !approval) {
      throw new Error('La escritura requiere un controlador de aprobaciones habilitado.');
    }

    if (this.active || this.starting) throw new Error('Ya hay una tarea de Codex en curso.');
    if (!this.available()) throw new Error('Abre Codex Desktop e instala su CLI para ejecutar esta tarea.');
    this.retrySave();
    assertPlainFile(this.historyPath);
    if (existsSync(this.historyPath) && lstatSync(this.historyPath).size + maxNewRunBytes > maxProjectStateBytes) {
      throw new Error('El historial de Codex llegó al límite de almacenamiento de esta versión.');
    }
    const { projectId, prompt } = values;
    const root = this.projectRoot(projectId);
    const ticket = projectReplyTicket(values);
    const offer = captureProjectReply(this.options.replyHost, root, () => this.projectRoot(projectId), () => this.runs);
    const trimmedFile = requestedFile.trim();
    let file = '';
    let content = '';
    if (trimmedFile) {
      ({ file, content } = readCodexDocument(root, trimmedFile));
    } else {
      assertPlainDirectory(root);
    }

    const launchRun = (requestedModel: string | null) => {
      if (this.active) throw new Error('Ya hay una tarea de Codex en curso.');
      this.retrySave();
      assertPlainFile(this.historyPath);
      if (existsSync(this.historyPath) && lstatSync(this.historyPath).size + maxNewRunBytes > maxProjectStateBytes) {
        throw new Error('El historial de Codex llegó al límite de almacenamiento de esta versión.');
      }
      if (!existsSync(this.directory)) mkdirSync(this.directory);
      assertPlainDirectory(this.directory);
      const sessionDir = join(this.directory, 'session');
      if (!existsSync(sessionDir)) mkdirSync(sessionDir);
      assertPlainDirectory(sessionDir);
      const cwd = sandboxMode === 'workspace-write' ? root : sessionDir;
      const extensions = captureProjectExtensions(this.options.dataRoot, projectId, root, this.options.readExtensionInstructions);
      const policy = file && sandboxMode === 'read-only' ? projectContextPolicy(this.options.dataRoot, projectId) : null;
      const pairing = dispatch && this.options.pairing?.bind();
      const extensionSha256 = pairing ? createHash('sha256').update(JSON.stringify([extensions.sha256,pairing.home,pairing.text])).digest('hex') : extensions.sha256;
      if (resumeThreadId && this.runs.some(row => row.threadId === resumeThreadId && row.extensionSha256 !== extensionSha256)) {
        throw new Error('Las skills o los plugins de este proyecto cambiaron, o cambió la selección de Codex. Inicia un hilo nuevo de Codex.');
      }
      const reserved = turn && 'prepare' in turn ? turn.prepare(root, file, content, resumeThreadId) : turn;
      const entry = reservedEntry(reserved, this.runs);

      const run: CodexProjectRun = {
        projectId,
        file,
        prompt: prompt.trim(),
        ...(extensionSha256 && { extensionSha256 }),
        ...(entry ?? { id: randomUUID() }),
        startedAt: new Date().toISOString(),
        status: 'running',
        requestedModel,
        ...(effort && { effort }),
        model: null,
        serverVersion: null,
        ...(resumeThreadId ? { threadId: resumeThreadId, resumeThreadId } : {}),
        ...(values.ephemeral !== undefined || resumeThreadId ? { ephemeral } : {}),
        ...(values.sandboxMode !== undefined ? { sandboxMode } : {}),
        output: '',
        message: null,
      };
      this.put(run);
      notifyProjectTurn(this.options.observeTurn, run);
      const abort = new AbortController();
      const signal = reserved ? AbortSignal.any([abort.signal, reserved.signal]) : abort.signal;
      const execute = this.options.execute ?? runCodexAppServer;
      const done = Promise.resolve().then(async () => {
        let final: CodexProjectRun;
        let confirmed = false;
        try {
          reserved?.assertCurrent();
          const result = await execute({
            cwd,
            file,
            content: policy?.document(file, content) ?? content,
            pairing,
            prompt: extensions.withPrompt(run.prompt) + (pairing?.text ?
              '\n\nPreferencias de ARCONTE para Codex. No conceden permisos ni cambian el formato solicitado.\n'+pairing.text : ''),
            executable: this.options.executable,
            clientVersion: this.options.clientVersion,
            ...(requestedModel ? { requestedModel } : {}),
            ...(effort && { effort }),
            rejectModelReroute: !!reserved,
            ...(!dispatch && { beforeSend: () => { extensions.assertCurrent(); policy?.verify(); } }),
            ...(ephemeral !== true ? { ephemeral: false } : {}),
            ...(resumeThreadId ? { resumeThreadId } : {}),
            ...(sandboxMode !== 'read-only' ? { sandboxMode } : {}),
            ...(dispatch ? { authorizeDispatch: async (account, signal, _destination, model) => {
              reserved?.assertCurrent();
              if (resumeThreadId) {
                const bindings = this.runs.filter(row => row.id !== run.id && row.threadId === resumeThreadId && row.dispatchAccountKey);
                if (!account || !bindings.length || bindings.some(row => row.dispatchAccountKey !== account.key)) {
                  throw new Error('El hilo pertenece a otra cuenta o carece de una cuenta verificada. Inicia un hilo nuevo.');
                }
              }
              if (pairing?.text) {
                pairing.verify();
                if (!account || !model || !await this.options.confirmSelection?.(root,model,account.label,pairing.text,signal)) return null;
                pairing.verify();
              }
              reserved?.onAuthorizing?.();
              const permit = await dispatch({ agentId: 'codex', projectId, projectRoot: root, file, expectedContent: content,
                ...(effort && { effort }),
                model: model ?? requestedModel ?? undefined, sessionId: resumeThreadId ?? undefined, account, signal });
              if (!permit) return null;
              reserved?.onAuthorized?.();
              return () => {
                reserved?.assertCurrent();
                if (this.projectRoot(projectId) !== root) throw new Error('La carpeta del proyecto cambió durante la autorización.');
                pairing?.verify();
                extensions.assertCurrent();
                policy?.verify();
                permit();
                ticket?.permit(account?.key, resumeThreadId, model ?? undefined);
                run.dispatchAccountKey = account?.key ?? null;
              };
            } } : {}),
            ...(approval ? { onApprovalRequest: async (req: CodexApprovalRequest) => {
              reserved?.assertCurrent();
              const decision = await approval(req);
              reserved?.assertCurrent();
              return decision;
            } } : {}),
            ...(this.options.onTurnEvent ? { onTurnEvent: this.options.onTurnEvent } : {}),
            captureQuotaOutput: true,
            signal,
            onModel: (model, serverVersion) => { run.model = model; run.serverVersion = serverVersion; },
            onIdentity: (threadId, turnId) => {
              reserved?.assertCurrent();
              if ((run.threadId && threadId !== run.threadId) || this.runs.some(other => other.threadId === threadId &&
                (other.projectId !== projectId || other.extensionSha256 !== extensions.sha256 || !sameDispatchProfile(other, run.profileId, 'desktop:codex')))) {
                throw new Error('El hilo de Codex pertenece a otra ejecución.');
              }
              run.threadId = threadId;
              run.turnId = turnId;
              this.put(run);
              reserved?.onIdentity(threadId, turnId);
            },
          });
          const effectiveThreadId = result.threadId ?? run.threadId ?? null;
          confirmed = !!result.threadId && result.threadId === run.threadId && !!run.model;
          const effectiveTurnId = result.turnId ?? run.turnId ?? null;
          if (effectiveThreadId && ((run.threadId && run.threadId !== effectiveThreadId) ||
            this.runs.some(other => other.threadId === effectiveThreadId && (other.projectId !== projectId ||
              other.extensionSha256 !== extensions.sha256 || !sameDispatchProfile(other, run.profileId, 'desktop:codex'))))) {
            throw new Error('Codex devolvió un hilo ajeno a la ejecución.');
          }
          const fallbackKey = effectiveThreadId && effectiveTurnId ? `${effectiveThreadId}:${effectiveTurnId}` : `codex-run:${run.id}`;
          const tokenUsage = sanitizeTokenUsage(result.tokenUsage, fallbackKey);
          const quotaWindow = sanitizeQuotaWindow(result.quotaWindow);
          const stoppedForQuota = signal.reason === quotaCheckpointPause &&
            (result.status === 'interrupted' || result.status === 'cancelled');
          const rawImages = result.status === 'completed' || stoppedForQuota
            ? (result.generatedImages?.length ? result.generatedImages : result.generatedImage ? [result.generatedImage] : [])
            : [];
          let savedImages: CodexSavedImage[] = [];
          let imageWarning: string | null = null;
          if (rawImages.length > 0) {
            if (sandboxMode === 'workspace-write') {
              const persisted = await this.persistTurnImages(
                projectId,
                root,
                run.id,
                run.model ?? requestedModel ?? 'codex',
                rawImages,
                sandboxMode,
              );
              savedImages = persisted.saved;
              imageWarning = persisted.warning;
            } else {
              imageWarning = 'Se descartaron imágenes porque el turno solo tenía permiso de lectura (read-only).';
            }
          }
          const failedOnlyInvalidImages = result.status === 'completed' && rawImages.length > 0 && savedImages.length === 0 && !result.output.trim();
          const finalStatus = failedOnlyInvalidImages ? 'failed' : result.status;
          const finalOutput = result.output || (savedImages.length > 0 ? `Se generaron ${savedImages.length} imagen(es) guardada(s) en el proyecto.` : '');
          const finalMessage = failedOnlyInvalidImages
            ? (imageWarning ?? 'No se pudieron validar las imágenes devueltas por Codex.')
            : (result.message ?? imageWarning);
          final = {
            ...run,
            status: finalStatus,
            output: finalOutput,
            message: finalMessage,
            ...(effectiveThreadId !== null ? { threadId: effectiveThreadId } : {}),
            ...(effectiveTurnId !== null ? { turnId: effectiveTurnId } : {}),
            ...(tokenUsage ? { tokenUsage } : {}),
            ...(quotaWindow ? { quotaWindow } : {}),
            ...(savedImages.length > 0 ? { generatedImages: savedImages } : {}),
          };
        } catch (error) {
          const rawDetail =
            error instanceof Error
              ? error.message
              : typeof error === 'string'
                ? error
                : '';
          const safeDetail = rawDetail
            ? rawDetail.replace(/[\r\n\t]+/g, ' ').trim().toWellFormed().slice(0, 1024)
            : '';
          final = {
            ...run,
            status: 'interrupted',
            message: safeDetail || 'La ejecución terminó sin confirmar el resultado.',
          };
        }
        saveProviderOutcome(final, reserved, row => {
          try { this.put(row); this.pendingSave = null; return true; }
          catch { this.pendingSave = row; return false; }
        });
        const saved = this.runs.includes(final) && !this.pendingSave;
        if (ticket) ticket.confirmed = confirmed && saved;
        notifyProjectTurn(this.options.observeTurn, final, saved, confirmed && saved ? offer?.(final) : undefined);
      }).finally(() => { this.active = null; });
      this.active = { run, abort, done };
      if (ticket) ticket.done = done;
    };

    const trimmedModel = typeof values.model === 'string' ? values.model.trim() : '';
    if (!trimmedModel) {
      launchRun(null);
      return;
    }

    const generation = this.quotaGeneration;
    const preparation = Promise.withResolvers<void>();
    const item = workItem('codex-preparation', randomUUID(), 'resolving-model', { projectId, model: trimmedModel });
    this.quotaPreparation = {
      item, done: preparation.promise,
      draft: {
        id: item.id, projectId, file, prompt: prompt.trim(), startedAt: new Date().toISOString(),
        status: 'interrupted', requestedModel: trimmedModel, model: null, serverVersion: null,
        ephemeral, sandboxMode, ...(resumeThreadId && { resumeThreadId }), output: '',
        message: 'Pausa de cuota antes del envío. Puedes retomar la tarea con esta instrucción.',
      },
    };
    this.starting = true;
    return (async () => {
      try {
        if (trimmedModel.startsWith('-') || !safeModelPattern.test(trimmedModel)) {
          throw new Error('El identificador del modelo de Codex no es válido.');
        }
        const catalog = await this.listModels();
        if (generation !== this.quotaGeneration) throw new Error(quotaPauseReason);
        if (this.closed) throw new Error('El servicio de Codex está cerrado.');
        if (catalog.models.length > 0 && !catalog.models.some(item => item.id === trimmedModel || item.model === trimmedModel)) {
          throw new Error(`El modelo "${trimmedModel}" no está disponible en tu sesión actual de Codex.`);
        }
        const supported = catalog.models.find(item => item.id === trimmedModel || item.model === trimmedModel)?.efforts;
        if (effort && supported && !supported.includes(effort)) {
          throw new Error('Ese nivel de esfuerzo no está disponible en tu sesión de Codex. Elige otro nivel.');
        }
        launchRun(trimmedModel);
      } finally {
        this.quotaPreparation = undefined;
        this.starting = false;
        preparation.resolve();
      }
    })();
  }

  cancel(projectId: unknown, runId: unknown): void {
    const current = this.active;
    if (!current || current.run.id !== runId || current.run.projectId !== projectId) return;
    current.run.status = 'cancelling';
    current.abort.abort();
  }

  async close(): Promise<void> {
    this.closed = true;
    const current = this.active;
    current?.abort.abort();
    await current?.done;
    this.retrySave();
  }

  private available(): boolean {
    try {
      const file = lstatSync(this.options.executable);
      return file.isFile() && !file.isSymbolicLink();
    } catch { return false; }
  }

  private retrySave(): void {
    if (!this.pendingSave) return;
    try { this.put(this.pendingSave); this.pendingSave = null; }
    catch { throw new Error('Sigue pendiente el guardado de la última tarea. Comprueba el espacio y los permisos de la carpeta de datos.'); }
  }

  durableOutcome(runId: string, operationKey: string): CodexProjectRun | undefined {
    this.retrySave();
    return this.runs.find(row => row.harnessRunId === runId && row.operationKey === operationKey);
  }

  acknowledgeOutcome(row: CodexProjectRun): void {
    if (row.harnessCheckpointPending) this.put({ ...row, harnessCheckpointPending: undefined });
  }

  pendingDispatchOutcomes(projectId?: string): CodexProjectRun[] {
    return this.runs.filter(row => row.harnessCheckpointPending && row.profileId === 'desktop:codex' &&
      (projectId === undefined || row.projectId === projectId));
  }

  private put(run: CodexProjectRun): void {
    if (!validRun(run)) throw new Error('Resultado de Codex inválido.');
    this.save([run, ...this.runs.filter(item => item.id !== run.id)]);
  }

  private save(runs: CodexProjectRun[]): void {
    writeProjectState(this.historyPath, { version: 1, runs });
    this.runs = runs;
  }

  private async persistTurnImages(
    projectId: string,
    root: string,
    runId: string,
    modelLabel: string,
    rawImages: readonly CodexGeneratedImage[],
    sandboxMode: CodexSandboxMode,
  ): Promise<{ saved: CodexSavedImage[]; warning: string | null }> {
    if (sandboxMode !== 'workspace-write') {
      return { saved: [], warning: 'Se omitió el guardado de imágenes fuera de workspace-write.' };
    }
    if (rawImages.length === 0) return { saved: [], warning: null };
    const [{ decodeBase64Image }, { inspectImageBuffer }] = await Promise.all([
      import('./api-worker-client.ts'),
      import('./image-capability.ts'),
    ]);

    const saved: CodexSavedImage[] = [];
    let warning: string | null = null;
    const prefix = runId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 8) || 'turn';

    for (let index = 0; index < Math.min(rawImages.length, 8); index++) {
      const item = rawImages[index]!;
      if (this.projectRoot(projectId) !== root) {
        throw new Error('La carpeta del proyecto cambió durante la ejecución.');
      }
      try {
        const buffer = decodeBase64Image(item.resultBase64);
        const inspected = inspectImageBuffer(buffer, '<codex-chat-image>');
        const ext = inspected.format === 'jpeg' ? 'jpg' : inspected.format;
        const relPath = `assets/generated/codex-${prefix}-${index + 1}-${inspected.sha256.slice(0, 8)}.${ext}`;
        const absPath = resolve(root, relPath);
        if (!isPathWithinRoot(root, absPath)) {
          throw new Error('Ruta de imagen fuera del proyecto.');
        }
        assertNoSymlinkSegments(absPath, { allowMissingSuffix: true });
        ensurePlainDirectory(dirname(absPath));
        assertCanonicalProjectPath(root, absPath);
        if (this.projectRoot(projectId) !== root) {
          throw new Error('La carpeta del proyecto cambió durante la ejecución.');
        }
        writeBytesAtomic(absPath, buffer);

        let visualAssetId: string | null = null;
        if (this.options.visualStudio) {
          try {
            const registered = await this.options.visualStudio.registerImageVersion({
              projectId,
              relativePath: relPath,
              provenance: `Codex conversación (${modelLabel} · sin API facturada)`,
              ...(item.revisedPrompt ? { notes: `Prompt revisado: ${item.revisedPrompt.slice(0, 420)}` } : {}),
            });
            visualAssetId = registered.asset.id;
          } catch {
            /* Conservar el archivo guardado aunque falle el registro secundario en Estudio Visual. */
          }
        }

        saved.push({
          id: item.id,
          relativePath: relPath,
          sha256: inspected.sha256,
          format: inspected.format,
          width: inspected.width,
          height: inspected.height,
          sizeBytes: inspected.sizeBytes,
          revisedPrompt: item.revisedPrompt,
          generationId: item.generationId,
          ...(visualAssetId ? { visualAssetId } : {}),
        });
      } catch (error) {
        if (this.projectRoot(projectId) !== root) {
          throw new Error('La carpeta del proyecto cambió durante la ejecución.');
        }
        warning =
          error instanceof Error && error.message.trim()
            ? error.message.trim().slice(0, 300)
            : 'Se descartó una imagen inválida devuelta por Codex.';
      }
    }

    return { saved, warning };
  }
}
