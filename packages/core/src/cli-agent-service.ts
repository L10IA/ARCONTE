import { quotaCheckpointPause, quotaProvider, stopWorkItem, workItem, type QuotaWorkItem } from './quota-work.ts';
import { sanitizeQuotaWindow, sanitizeTokenUsage, summarizeProjectUsage, validQuotaWindow, validTokenUsage } from './agent-token-usage.ts';
import { reservedEntry, sameDispatchProfile, saveProviderOutcome, validProviderEntry, type PrepareProviderTurn, type ProjectProviderTurn } from './project-provider-turn.ts';
import { notifyProjectTurn, type ProjectTurnObserver } from './project-provider-turn.ts';
import { captureProjectReply, projectReplyTicket, type ReplyHost } from './project-text-reply.ts';
import { checkModelEffort, isModelEffort } from '../../contracts/src/model-effort.ts';
import type { AuthorizeProjectDispatch } from './project-dispatch-broker.ts';
import { isProviderAccountKey } from '../../agents/src/provider-account.ts';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCliAgent, type CliAgentExecutionOptions, type CliAgentExecutionResult, type CliAgentStreamEvent } from '../../agents/src/cli-agent-runner.ts';
import type { VisualImageMcpLaunch } from '../../agents/src/forge-agent-launch.ts';
import {
  cliAgentHistoryPageSize,
  cliAgentLimits,
  cliAgentModels,
  cliAgentProviders,
  type CliGeneratedImage,
  type CliAgentProvider,
  type CliAgentRequest,
  type CliAgentRun,
  type CliAgentSnapshot,
  type ProjectTokenTotals,
} from '../../contracts/src/cli-agent-project.ts';
import { resolveTextOutput } from '../../storage/src/acp-outputs.ts';
import { assertLocalProjectPath, assertPlainDirectory, assertPlainFile, maxProjectStateBytes, readAcpWorkspaceSources, writeProjectState } from '../../storage/src/acp-workspace-store.ts';
import { readCodexDocument } from './codex-project-service.ts';
import { captureProjectExtensions, type ProjectExtensionReader } from './project-extension-context.ts';
import { projectContextPolicy } from './context-efficiency.ts';

const states = new Set(['running', 'cancelling', 'completed', 'cancelled', 'interrupted', 'failed']);
const providersSet = new Set<string>(cliAgentProviders);
const savedMessage = 'ARCONTE se cerró antes de confirmar el resultado. Puedes enviar una nueva instrucción.';
const maxNewRunBytes = 6 * (cliAgentLimits.prompt + cliAgentLimits.output + cliAgentLimits.path + 8192);
const safeSessionPattern = /^[a-zA-Z0-9._:-]{1,128}$/;

const boundedText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max && value.isWellFormed();
const requiredText = (value: unknown, max: number): value is string => boundedText(value, max) && !!value.trim();

const maxGeneratedImagesPerRun = 8;
const sha256Pattern = /^[0-9a-f]{64}$/i;

function safeImagePath(value: unknown): boolean {
  if (!requiredText(value, 1000) || /[\0\r\n]/.test(value) || /^[a-z][a-z0-9+.-]*:/i.test(value)) return false;
  if (value.startsWith('/') || value.startsWith('\\')) return false;
  return !value.split(/[\\/]+/).some(segment => segment === '..');
}

function validGeneratedImage(value: unknown): value is CliGeneratedImage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const image = value as Partial<CliGeneratedImage>;
  const positive = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
  // Solo metadatos: cualquier campo extra (p. ej. base64 o data URLs) invalida el registro.
  const allowed = new Set(['assetId', 'relativePath', 'format', 'width', 'height', 'sizeBytes', 'sha256', 'model', 'routeUsed', 'usesBilledApi']);
  return Object.keys(image).every(key => allowed.has(key)) &&
    requiredText(image.assetId, 128) && safeImagePath(image.relativePath) &&
    (image.format === 'png' || image.format === 'jpeg' || image.format === 'webp') &&
    positive(image.width) && positive(image.height) && positive(image.sizeBytes) &&
    typeof image.sha256 === 'string' && sha256Pattern.test(image.sha256) && requiredText(image.model, 256) &&
    (image.routeUsed === 'codex-subscription' || image.routeUsed === 'user-api') && typeof image.usesBilledApi === 'boolean';
}

function validRun(value: unknown): value is CliAgentRun {
  if (!value || typeof value !== 'object') return false;
  const run = value as Partial<CliAgentRun>;
  return validProviderEntry(run) && requiredText(run.id, 128) && requiredText(run.projectId, 1000) && !!run.provider && providersSet.has(run.provider) &&
    (run.effort === undefined || isModelEffort(run.effort)) &&
    requiredText(run.model, 256) && boundedText(run.file, cliAgentLimits.path) &&
    requiredText(run.prompt, cliAgentLimits.prompt) && requiredText(run.startedAt, 32) && Number.isFinite(Date.parse(run.startedAt)) &&
    !!run.status && states.has(run.status) && boundedText(run.output, cliAgentLimits.output) &&
    (run.message === null || boundedText(run.message, 1024)) &&
    (run.sessionId === null || requiredText(run.sessionId, 256)) &&
    (run.dispatchAccountKey == null || isProviderAccountKey(run.dispatchAccountKey)) &&
    (run.extensionSha256 === undefined || isProviderAccountKey(run.extensionSha256)) &&
    (run.tokenUsage === undefined || run.tokenUsage === null || validTokenUsage(run.tokenUsage)) &&
    (run.quotaWindow === undefined || run.quotaWindow === null || validQuotaWindow(run.quotaWindow)) &&
    (run.generatedImages === undefined || (Array.isArray(run.generatedImages) &&
      run.generatedImages.length <= maxGeneratedImagesPerRun && run.generatedImages.every(validGeneratedImage)));
}

export interface VisualImageBridgeHandle {
  launch: VisualImageMcpLaunch;
  generatedImages(): CliGeneratedImage[];
  close(): Promise<void>;
}

export function readCliAgentProjectHistory(path: string): CliAgentRun[] {
  assertPlainFile(path);
  if (!existsSync(path)) return [];
  const object = JSON.parse(readFileSync(path, 'utf8'));
  if (object?.version !== 1 || !Array.isArray(object.runs) || !object.runs.every(validRun) ||
      new Set(object.runs.map((run: CliAgentRun) => run.id)).size !== object.runs.length) {
    throw new Error('El historial de agentes CLI tiene un formato incompatible. Se conservará para revisión.');
  }
  return object.runs;
}

export interface CliAgentServiceOptions {
  observeTurn?: ProjectTurnObserver;
  replyHost?: ReplyHost;
  dataRoot: string;
  readExtensionInstructions?: ProjectExtensionReader;
  executableFor: (provider: CliAgentProvider) => string | null;
  execute?: (options: CliAgentExecutionOptions) => Promise<CliAgentExecutionResult>;
  onStreamEvent?: (event: CliAgentStreamEvent) => void;
  authorizeDispatch?: AuthorizeProjectDispatch;
  /** Abre por turno el puente de imágenes de ARCONTE para Claude Code. Solo lo construye el host. */
  visualImageBridge?: (params: { projectId: string; signal: AbortSignal }) => Promise<VisualImageBridgeHandle>;
}


export class CliAgentService {
  private readonly options: CliAgentServiceOptions;
  private readonly directory: string;
  private readonly historyPath: string;
  private runs: CliAgentRun[];
  private pendingSave: CliAgentRun | null = null;
  private closed = false;
  private active: { run: CliAgentRun; abort: AbortController; done: Promise<void> } | null = null;

  activeQuotaProviders() { return this.active ? [quotaProvider(this.active.run.provider)] : []; }

  collectQuotaWork(): QuotaWorkItem[] {
    const run = this.active?.run ?? this.pendingSave;
    const items = run ? [this.quotaRow(run)] : [];
    return items;
  }

  private quotaRow(run: CliAgentRun): QuotaWorkItem {
    return workItem('cli-' + run.provider, run.id, run.status, { projectId: run.projectId,
      taskId: run.harnessRunId, sessionId: run.sessionId ?? undefined,
      model: run.model ?? undefined });
  }

  async stopQuotaWork(): Promise<QuotaWorkItem[]> {
    const items = this.collectQuotaWork();
    const active = this.active;
    active?.abort.abort(quotaCheckpointPause);
    return Promise.all(items.map(item => stopWorkItem(item, async () => {
      await active?.done;
      this.retrySave();
      const persisted = this.runs.find(row => row.id === item.id);
      if (!persisted) throw new Error('La ejecución no está guardada.');
      return { ...this.quotaRow(persisted), outcome: ['running', 'cancelling', 'interrupted'].includes(persisted.status) ? 'unconfirmed' : 'saved' };
    })));
  }

  get hasActiveWork(): boolean {
    return this.active !== null || this.pendingSave !== null;
  }

  constructor(options: CliAgentServiceOptions) {
    this.options = options;
    assertPlainDirectory(options.dataRoot);
    this.directory = join(options.dataRoot, 'cli-agents');
    this.historyPath = join(this.directory, 'project-runs-v1.json');
    this.runs = [];
    if (!existsSync(this.directory)) return;
    assertPlainDirectory(this.directory);
    this.runs = readCliAgentProjectHistory(this.historyPath);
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

  snapshot(projectId: unknown, providerValue: unknown, requestedLimit: unknown = cliAgentHistoryPageSize): CliAgentSnapshot {
    if (!requiredText(projectId, 1000)) throw new Error('Selecciona un proyecto.');
    if (typeof providerValue !== 'string' || !providersSet.has(providerValue)) throw new Error('Proveedor no válido.');
    const provider = providerValue as CliAgentProvider;
    const limit = typeof requestedLimit === 'number' && Number.isSafeInteger(requestedLimit) && requestedLimit > 0
      ? requestedLimit : cliAgentHistoryPageSize;
    const live = this.active?.run ?? (this.pendingSave && { ...this.pendingSave,
      message: 'ARCONTE no pudo guardar este resultado. Sigue disponible mientras la aplicación permanezca abierta.' });
    const matching = this.runs.filter(run => run.projectId === projectId && run.provider === provider);
    const runs = matching.slice(0, limit).map(run => live?.id === run.id ? live : run);
    const governed = !!this.options.authorizeDispatch;
    const latestSession = runs.find(run => !!run.sessionId && (!governed || (provider === 'claude' && !!run.dispatchAccountKey)))?.sessionId ?? null;
    return {
      provider,
      available: this.available(provider),
      busy: !!this.active,
      activeSessionId: latestSession,
      hasMore: matching.length > runs.length,
      runs,
      tokenTotals: this.getProjectTokenTotals(projectId, provider),
    };
  }

  getProjectTokenTotals(projectId: unknown, provider?: CliAgentProvider): ProjectTokenTotals {
    if (!requiredText(projectId, 1000)) throw new Error('Selecciona un proyecto.');
    const live = this.active?.run ?? this.pendingSave;
    const matching = this.runs
      .filter(run => run.projectId === projectId && (!provider || run.provider === provider))
      .map(run => (live?.id === run.id ? live : run));

    return summarizeProjectUsage(projectId, matching);
  }

  run(input: unknown, turn?: ProjectProviderTurn | PrepareProviderTurn): void {
    const values = input as Partial<CliAgentRequest> | null;
    if (!values || !requiredText(values.projectId, 1000) ||
        typeof values.provider !== 'string' || !providersSet.has(values.provider) ||
        !requiredText(values.model, 256) || !requiredText(values.prompt, cliAgentLimits.prompt)) {
      throw new Error('Completa la instrucción y selecciona un modelo válido.');
    }
    const provider = values.provider as CliAgentProvider;
    const effort = checkModelEffort(provider, values.model, values.effort);
    const dispatch = this.options.authorizeDispatch;
    const freshOnly = !!dispatch && provider !== 'claude';
    const requestedFile = values.file ?? '';
    if (!boundedText(requestedFile, cliAgentLimits.path)) throw new Error('Ruta de archivo no válida.');
    const allowedModels = cliAgentModels[provider];
    if (!allowedModels.some(item => item.id === values.model)) {
      throw new Error('El modelo seleccionado no pertenece al catálogo autorizado de este agente.');
    }
    if (this.closed) throw new Error('El servicio de agentes CLI está cerrado.');
    if (values.readOnly !== undefined && typeof values.readOnly !== 'boolean') throw new Error('Modo de permisos CLI no válido.');
    if (values.textOnly !== undefined && values.textOnly !== true) throw new Error('Modo de texto no válido.');
    if (dispatch && values.readOnly === false) throw new Error('La escritura del agente requiere controles de alcance verificados.');
    if (values.continueSession !== undefined && typeof values.continueSession !== 'boolean') throw new Error('Modo de continuidad CLI no válido.');
    if (values.sessionId != null && typeof values.sessionId !== 'string') throw new Error('El identificador de sesión CLI no es válido.');
    const explicitSession = values.sessionId?.trim() || null;
    if (freshOnly && explicitSession) throw new Error('La cuenta de este cliente no está verificada. Inicia una consulta nueva.');
    const ownsSession = (sid: string) => {
      const history = this.runs.filter(row => row.provider === provider && row.sessionId === sid);
      return history.length > 0 && history.every(row => row.projectId === values.projectId && sameDispatchProfile(row, turn?.profileId, 'desktop:claude'));
    };
    if (explicitSession && (explicitSession.startsWith('-') || !safeSessionPattern.test(explicitSession))) {
      throw new Error('El identificador de sesión CLI no cumple el formato seguro permitido.');
    }
    if (explicitSession && (values.continueSession === false || !ownsSession(explicitSession))) {
      throw new Error('La sesión no pertenece a este proyecto y proveedor.');
    }
    if (this.active) throw new Error('Ya hay una ejecución en curso con un agente CLI.');
    const executable = this.options.executableFor(provider);
    if (!executable || !this.availablePath(executable)) {
      throw new Error(`No se encontró el ejecutable local para ${provider === 'claude' ? 'Claude Code' : provider === 'gemini' ? 'Antigravity' : 'OpenCode'}.`);
    }
    this.retrySave();
    assertPlainFile(this.historyPath);
    if (existsSync(this.historyPath) && lstatSync(this.historyPath).size + maxNewRunBytes > maxProjectStateBytes) {
      throw new Error('El historial de ejecuciones llegó al límite de almacenamiento de esta versión.');
    }
    const root = this.projectRoot(values.projectId);
    const ticket = projectReplyTicket(values);
    const offer = provider === 'claude' ? captureProjectReply(this.options.replyHost, root,
      () => this.projectRoot(values.projectId), () => this.runs) : undefined;
    assertPlainDirectory(root);
    const trimmedFile = requestedFile.trim();
    let file = '';
    let content = '';
    let fileAbsolutePath: string | undefined;
    if (trimmedFile) {
      ({ file, content } = readCodexDocument(root, trimmedFile));
      fileAbsolutePath = resolveTextOutput(root, file);
    }

    if (!existsSync(this.directory)) mkdirSync(this.directory);
    assertPlainDirectory(this.directory);

    let cwd = root;
    if (freshOnly) {
      cwd = join(this.directory, 'session');
      if (!existsSync(cwd)) mkdirSync(cwd);
      assertPlainDirectory(cwd);
    }
    const extensions = captureProjectExtensions(this.options.dataRoot, values.projectId, root, this.options.readExtensionInstructions);
    const policy = file ? projectContextPolicy(this.options.dataRoot, values.projectId) : null;
    let priorSession = explicitSession
      ?? (!freshOnly && values.continueSession !== false
        ? this.runs.find(
            item =>
              item.projectId === values.projectId &&
              item.provider === provider &&
              sameDispatchProfile(item, turn?.profileId, 'desktop:claude') &&
              (!dispatch || !!item.dispatchAccountKey) &&
              !!item.sessionId &&
              !item.sessionId.startsWith('-') &&
              safeSessionPattern.test(item.sessionId),
          )?.sessionId ?? null
        : null);
    if (priorSession && !ownsSession(priorSession)) throw new Error('La sesión guardada pertenece a más de un proyecto o perfil.');
    if (priorSession && this.runs.some(row => row.provider === provider && row.sessionId === priorSession && row.extensionSha256 !== extensions.sha256)) {
      if (explicitSession) throw new Error('Las skills o los plugins de este proyecto cambiaron. Inicia una sesión nueva.');
      priorSession = null;
    }
    const reserved = turn && 'prepare' in turn ? turn.prepare(root, file, content, priorSession) : turn;
    const entry = reservedEntry(reserved, this.runs);

    const run: CliAgentRun = {
      ...(entry ?? { id: randomUUID() }),
      projectId: values.projectId,
      provider,
      model: values.model,
      ...(effort && { effort }),
      file,
      prompt: values.prompt.trim(),
      ...(extensions.sha256 && { extensionSha256: extensions.sha256 }),
      continueSession: !freshOnly && values.continueSession !== false,
      ...(values.readOnly !== undefined ? { readOnly: values.readOnly } : {}),
      startedAt: new Date().toISOString(),
      status: 'running',
      sessionId: priorSession,
      output: '',
      message: null,
    };
    this.put(run);
    notifyProjectTurn(this.options.observeTurn, run);
    const abort = new AbortController();
    const execute = this.options.execute ?? runCliAgent;
    const done = Promise.resolve().then(async () => {
      let final: CliAgentRun;
      let confirmed = false;
      let invalidSession = false;
      let identityReported = false;
      const acceptsSession = (sid: string) => !sid.startsWith('-') && safeSessionPattern.test(sid) &&
        (!run.sessionId || run.sessionId === sid) &&
        !this.runs.some(previous => previous.provider === provider && previous.sessionId === sid &&
          (previous.projectId !== run.projectId || previous.extensionSha256 !== extensions.sha256 ||
            !sameDispatchProfile(previous, run.profileId, 'desktop:claude')));
      const executionSignal = reserved ? AbortSignal.any([abort.signal, reserved.signal]) : abort.signal;
      let bridge: VisualImageBridgeHandle | undefined;
      try {
        reserved?.assertCurrent();
        if (provider === 'claude' && !values.textOnly && this.options.visualImageBridge) {
          try {
            bridge = await this.options.visualImageBridge({ projectId: run.projectId, signal: executionSignal });
          } catch {
            // Sin puente (p. ej. falta el script empaquetado) el turno sigue sin la herramienta de imágenes.
            bridge = undefined;
          }
        }
        const result = await execute({
          ...(bridge ? { visualImageMcp: bridge.launch } : {}),
          provider,
          executable,
          cwd,
          model: run.model,
          ...(effort && { effort }),
          prompt: extensions.withPrompt(run.prompt),
          file,
          content: policy?.document(file, content) ?? content,
          fileAbsolutePath: freshOnly ? undefined : fileAbsolutePath,
          sessionId: priorSession,
          beforeSend: () => { reserved?.assertCurrent(); extensions.assertCurrent(); policy?.verify(); },
          ...(provider === 'claude' && (dispatch || reserved) ? { allowedTools: [] } : {}),
          ...(dispatch ? { authorizeDispatch: async (account, signal, destination) => {
            reserved?.assertCurrent();
            if (priorSession) {
              const bindings = this.runs.filter(row => row.id !== run.id && row.provider === 'claude' &&
                row.sessionId === priorSession && row.dispatchAccountKey);
              if (!account || !bindings.length || bindings.some(row => row.dispatchAccountKey !== account.key)) {
                throw new Error('La sesión de Claude Code pertenece a otra cuenta o carece de una cuenta verificada. Desactiva «Continuar sesión» para iniciar una nueva.');
              }
            }
            reserved?.onAuthorizing?.();
            const verifiedAccount = freshOnly ? null : account;
            const agentId = provider === 'claude' ? 'claude-code' : provider === 'gemini' ? 'antigravity' : provider;
            const permit = await dispatch({ agentId, ...(freshOnly ? { operation: 'cli-prompt' as const } : {}),
                ...(bridge ? { operation: 'project-image-prompt' as const } : {}),
                projectId: run.projectId, projectRoot: root, file, expectedContent: content, model: run.model,
                ...(effort && { effort }),
                sessionId: priorSession ?? undefined, destination, account: verifiedAccount, signal });
            if (!permit) return null;
            reserved?.onAuthorized?.();
            return () => {
              reserved?.assertCurrent();
              if (this.projectRoot(run.projectId) !== root) throw new Error('La carpeta del proyecto cambió durante la autorización.');
              policy?.verify();
              permit();
              ticket?.permit(verifiedAccount?.key, priorSession, run.model);
              run.dispatchAccountKey = verifiedAccount?.key ?? null;
            };
          } } : {}),
          ...(values.readOnly !== undefined ? { readOnly: values.readOnly } : {}),
          onStreamEvent: event => {
            const sid = event.sessionId;
            if (sid && !acceptsSession(sid)) {
              invalidSession = true;
              abort.abort();
              return;
            }
            if (invalidSession) return;
            if (sid && !identityReported) {
              try {
                reserved?.assertCurrent();
                run.sessionId = sid;
                this.put(run);
                reserved?.onIdentity(sid, null);
                identityReported = true;
              } catch {
                invalidSession = true;
                abort.abort();
                return;
              }
            }
            this.options.onStreamEvent?.(event);
          },
          captureQuotaOutput: true,
          signal: executionSignal,
        });
        const finalSessionId = result.sessionId ?? run.sessionId;
        confirmed = !!result.sessionId && result.sessionId === run.sessionId && result.effectiveModel === run.model;
        if (invalidSession || (finalSessionId && !acceptsSession(finalSessionId))) {
          throw new Error('El proveedor devolvió una sesión ajena a esta ejecución.');
        }
        const fallbackKey = `${finalSessionId ?? provider}:${run.id}`;
        const tokenUsage = sanitizeTokenUsage(result.tokenUsage, fallbackKey);
        const quotaWindow = sanitizeQuotaWindow(result.quotaWindow);
        const modelChanged = !!reserved && !!result.effectiveModel && result.effectiveModel !== run.model;
        final = {
          ...run,
          status: modelChanged ? 'interrupted' : result.status,
          output: modelChanged ? '' : result.output,
          message: modelChanged ? 'El proveedor informó de un modelo distinto del solicitado.' : result.message,
          sessionId: finalSessionId,
          ...(tokenUsage ? { tokenUsage } : {}),
          ...(quotaWindow ? { quotaWindow } : {}),
        };
      } catch {
        final = { ...run, status: 'interrupted', message: 'La ejecución terminó sin confirmar el resultado.' };
      } finally {
        if (bridge) {
          // Las imágenes ya guardadas en el proyecto se registran aunque el turno no haya concluido bien.
          // Primero se cierra (espera a las generaciones en curso) y después se recogen: así no se pierde
          // una imagen que termina de guardarse durante el cierre.
          await bridge.close().catch(() => undefined);
          let images: CliGeneratedImage[] = [];
          try { images = bridge.generatedImages().filter(validGeneratedImage).slice(0, maxGeneratedImagesPerRun); } catch { images = []; }
          if (images.length) final = { ...final!, generatedImages: images };
        }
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

  private available(provider: CliAgentProvider): boolean {
    const executable = this.options.executableFor(provider);
    return !!executable && this.availablePath(executable);
  }

  private availablePath(executable: string): boolean {
    try {
      const file = lstatSync(executable);
      return file.isFile() && !file.isSymbolicLink();
    } catch { return false; }
  }

  private retrySave(): void {
    if (!this.pendingSave) return;
    try { this.put(this.pendingSave); this.pendingSave = null; }
    catch { throw new Error('Sigue pendiente el guardado de la última ejecución. Comprueba el espacio y permisos.'); }
  }

  durableOutcome(runId: string, operationKey: string): CliAgentRun | undefined {
    this.retrySave();
    return this.runs.find(row => row.harnessRunId === runId && row.operationKey === operationKey && row.provider === 'claude');
  }

  acknowledgeOutcome(row: CliAgentRun): void {
    if (row.harnessCheckpointPending) this.put({ ...row, harnessCheckpointPending: undefined });
  }

  pendingDispatchOutcomes(projectId?: string): CliAgentRun[] {
    return this.runs.filter(row => row.harnessCheckpointPending && row.profileId === 'desktop:claude' && row.provider === 'claude' &&
      (projectId === undefined || row.projectId === projectId));
  }

  private put(run: CliAgentRun): void {
    if (!validRun(run)) throw new Error('Registro de ejecución inválido.');
    this.save([run, ...this.runs.filter(item => item.id !== run.id)]);
  }

  private save(runs: CliAgentRun[]): void {
    writeProjectState(this.historyPath, { version: 1, runs });
    this.runs = runs;
  }
}
