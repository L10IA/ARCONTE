import { validateNativeExecutable } from '../../core/src/security-primitives.ts';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { buildAllowedCliEnv } from './cli-agent-runner.ts';
import { terminateCliProcessTree } from './process-tree.ts';
import { StringDecoder } from 'node:string_decoder';

// ACP v1: https://agentclientprotocol.com/protocol/v1/session-config-options
// The official CLI owns its tools and authentication. Disabling client fs/terminal
// capabilities does not sandbox the agent's own tools.
export interface AcpConfigValue {
  value: string;
  name: string;
  description?: string;
}

export interface AcpConfigGroup {
  group: string;
  name: string;
  options: AcpConfigValue[];
}

export interface AcpConfigOption {
  id: string;
  name: string;
  category?: string;
  description?: string;
  type: 'select';
  currentValue: string;
  options: (AcpConfigValue | AcpConfigGroup)[];
}

export interface AcpSession {
  sessionId: string;
  cwd: string;
  configOptions: AcpConfigOption[];
  requestedModel?: string;
  confirmedModel?: string;
  interrupted: boolean;
}

export interface AcpSessionUpdate {
  sessionUpdate: string;
  [key: string]: unknown;
}

export interface AcpUpdateEvent {
  sessionId: string;
  update: AcpSessionUpdate;
}

export interface AcpPermissionOption {
  optionId: string;
  name: string;
  kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always';
}

export interface AcpPermissionRequest {
  requestId: string | number;
  sessionId: string;
  toolCall: Record<string, unknown>;
  options: AcpPermissionOption[];
}

export type AcpPermissionDecision = string | { optionId: string; verify: () => void } | null;

export interface AcpInitializeResult {
  protocolVersion: 1;
  agentCapabilities: Record<string, unknown>;
  agentInfo?: { name: string; version?: string };
}

export interface AcpMcpServer { name: string; command: string; args: string[]; env: { name: string; value: string }[] }

export interface AcpPromptResult {
  stopReason: string;
  /** Tokens the agent reports for this turn. Not every agent sends it. */
  usage?: Record<string, unknown>;
}

export interface AcpClientOptions {
  executablePath: string;
  /** Otro cliente que habla ACP. Sin esto, Antigravity. */
  agent?: { name: string; executable: string; args: readonly string[]; env: NodeJS.ProcessEnv };
  cwd: string;
  clientVersion?: string;
  requestTimeoutMs?: number;
  promptTimeoutMs?: number;
  cancelTimeoutMs?: number;
  permissionTimeoutMs?: number;
  shutdownTimeoutMs?: number;
  maxMessageBytes?: number;
  onUpdate?: (event: AcpUpdateEvent) => void;
  /** Return one of the offered optionIds, or null to cancel. No handler means deny. */
  onPermission?: (request: AcpPermissionRequest, signal: AbortSignal) => Promise<AcpPermissionDecision> | AcpPermissionDecision;
  onStderr?: (text: string) => void;
  onError?: (error: Error) => void;
  /** Optional private evidence sink. Contains prompt/tool content; never publish by default. */
  onProtocol?: (direction: 'client' | 'server', message: Record<string, unknown>) => void;
  /** Transport injection for deterministic tests; production always uses spawn without a shell. */
  spawnProcess?: (executable: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv) => ChildProcessWithoutNullStreams;
}

export class AcpRpcError extends Error {
  readonly code: number;
  readonly data: unknown;
  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = 'AcpRpcError';
    this.code = code;
    this.data = data;
  }
}

export class AcpProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AcpProtocolError';
  }
}

export class AcpRequestTimeoutError extends Error {
  readonly method: string;
  constructor(method: string) {
    super(`ACP request timed out: ${method}`);
    this.name = 'AcpRequestTimeoutError';
    this.method = method;
  }
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface PendingPermission {
  sessionId: string;
  controller: AbortController;
  timer: ReturnType<typeof setTimeout>;
}

interface SessionState extends AcpSession {
  prompting: boolean;
  cancelling: boolean;
  configuring: boolean;
  cancelTimer?: ReturnType<typeof setTimeout>;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function string(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new AcpProtocolError(`ACP: invalid ${field}`);
  return value;
}

function rpcId(value: unknown): value is string | number {
  return typeof value === 'string' || (typeof value === 'number' && Number.isSafeInteger(value));
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

export function flattenConfigValues(option: AcpConfigOption): AcpConfigValue[] {
  return option.options.flatMap((value) => 'group' in value ? value.options : [value]);
}

function configValue(value: unknown): AcpConfigValue {
  if (!record(value)) throw new AcpProtocolError('ACP: invalid config value');
  return {
    value: string(value.value, 'config value'), name: string(value.name, 'config value name'),
    ...(typeof value.description === 'string' ? { description: value.description } : {}),
  };
}

function configOptions(value: unknown): AcpConfigOption[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new AcpProtocolError('ACP: invalid configOptions');
  const seen = new Set<string>();
  return value.map((item: unknown) => {
    if (!record(item) || item.type !== 'select' || !Array.isArray(item.options)) {
      throw new AcpProtocolError('ACP: unsupported config option; only select was negotiated');
    }
    const id = string(item.id, 'config id');
    if (seen.has(id)) throw new AcpProtocolError('ACP: duplicate config id');
    seen.add(id);
    const options: (AcpConfigValue | AcpConfigGroup)[] = item.options.map((entry: unknown) => {
      if (record(entry) && 'group' in entry) {
        if (!Array.isArray(entry.options)) throw new AcpProtocolError('ACP: invalid config group');
        return { group: string(entry.group, 'config group'), name: string(entry.name, 'group name'), options: entry.options.map(configValue) };
      }
      return configValue(entry);
    });
    return {
      id, name: string(item.name, 'config name'), type: 'select',
      currentValue: string(item.currentValue, 'config currentValue'), options,
      ...(typeof item.category === 'string' ? { category: item.category } : {}),
      ...(typeof item.description === 'string' ? { description: item.description } : {}),
    };
  });
}

export const antigravityAcpArgs: readonly string[] = ['acp', '--sandbox', '--disable-telemetry', '--include-default-customizations=false'];

/** One CLI connection; sessions are explicit and never silently recreated or retried. */
export class AcpClient {
  private readonly options: AcpClientOptions;
  private child?: ChildProcessWithoutNullStreams;
  private initialization?: AcpInitializeResult;
  private starting?: Promise<AcpInitializeResult>;
  private disposing?: Promise<void>;
  private failure?: Error;
  private disposed = false;
  private exited = false;
  private closed?: Promise<void>;
  private nextId = 0;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly permissions = new Map<string | number, PendingPermission>();
  private readonly sessions = new Map<string, SessionState>();
  private stdoutBuffer = '';
  private readonly stdoutDecoder = new StringDecoder('utf8');
  private readonly stderrDecoder = new StringDecoder('utf8');

  constructor(options: AcpClientOptions) {
    if (!isAbsolute(options.cwd) || !isAbsolute(options.executablePath)) throw new Error('ACP requires absolute executable and workspace paths');
    this.options = options;
  }

  start(): Promise<AcpInitializeResult> {
    if (this.disposed) return Promise.reject(new Error('ACP client is disposed'));
    if (this.starting) return this.starting;
    this.starting = this.initialize();
    return this.starting;
  }

  private async initialize(): Promise<AcpInitializeResult> {
    const agent = this.options.agent;
    const args = agent?.args ?? antigravityAcpArgs;
    const factory = this.options.spawnProcess ?? ((executable: string, argv: readonly string[], cwd: string, env: NodeJS.ProcessEnv) => {
      const safe = validateNativeExecutable(executable, agent?.executable ?? 'agy.exe');
      if (!safe) throw new Error(`No se encontró un ejecutable local seguro para ${agent?.name ?? 'Antigravity CLI'}.`);
      return spawn(safe, [...argv], { cwd, env, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'] });
    });
    try {
      this.child = factory(this.options.executablePath, args, this.options.cwd, agent?.env ?? buildAllowedCliEnv('gemini'));
      this.closed = new Promise<void>((resolve) => {
        this.child!.once('close', (code, signal) => {
          this.exited = true;
          this.fail(new Error(`ACP process exited (${code ?? signal ?? 'unknown'})`), false);
          resolve();
        });
      });
      this.child.on('error', (error) => this.fail(error));
      this.child.stdin.on('error', (error) => this.fail(error));
      this.child.stdout.on('error', (error) => this.fail(error));
      this.child.stderr.on('error', (error) => this.fail(error));
      this.child.stdout.on('data', (data: Buffer) => this.consume(this.stdoutDecoder.write(data)));
      this.child.stdout.on('end', () => {
        this.consume(this.stdoutDecoder.end());
        if (this.stdoutBuffer.trim()) this.fail(new AcpProtocolError('ACP: incomplete JSON-RPC message'));
      });
      this.child.stderr.on('data', (data: Buffer) => this.emitStderr(this.stderrDecoder.write(data)));
      const response = await this.request('initialize', {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: 'arconte', title: 'ARCONTE', version: this.options.clientVersion ?? '0.1.8' },
      });
      if (!record(response) || response.protocolVersion !== 1 || !record(response.agentCapabilities)) {
        throw new AcpProtocolError('ACP: incompatible initialization response');
      }
      this.initialization = {
        protocolVersion: 1, agentCapabilities: response.agentCapabilities,
        ...(record(response.agentInfo) && typeof response.agentInfo.name === 'string'
          ? { agentInfo: { name: response.agentInfo.name, ...(typeof response.agentInfo.version === 'string' ? { version: response.agentInfo.version } : {}) } } : {}),
      };
      return structuredClone(this.initialization);
    } catch (error) {
      this.fail(asError(error));
      throw error;
    }
  }

  async newSession(cwd = this.options.cwd, permit?: () => void, mcpServers: AcpMcpServer[] = []): Promise<AcpSession> {
    await this.start();
    this.validateWorkspace(cwd);
    permit?.();
    const response = await this.request('session/new', { cwd, mcpServers });
    if (!record(response)) throw new AcpProtocolError('ACP: invalid new session response');
    const sessionId = string(response.sessionId, 'sessionId');
    if (this.sessions.has(sessionId)) throw new AcpProtocolError('ACP: duplicate sessionId');
    const session = this.makeSession(sessionId, cwd, response.configOptions);
    this.sessions.set(sessionId, session);
    return this.getSession(sessionId);
  }

  async loadSession(sessionId: string, cwd = this.options.cwd): Promise<AcpSession> {
    await this.start();
    if (this.initialization?.agentCapabilities.loadSession !== true) throw new Error('ACP agent does not support session/load');
    return this.restore('session/load', sessionId, cwd);
  }

  async resumeSession(sessionId: string, cwd = this.options.cwd, permit?: () => void, mcpServers: AcpMcpServer[] = []): Promise<AcpSession> {
    await this.start();
    if (!this.hasSessionCapability('resume')) throw new Error('ACP agent does not support session/resume');
    permit?.();
    return this.restore('session/resume', sessionId, cwd, mcpServers);
  }

  private async restore(method: string, sessionId: string, cwd: string, mcpServers: AcpMcpServer[] = []): Promise<AcpSession> {
    this.validateWorkspace(cwd);
    string(sessionId, 'sessionId');
    if (this.sessions.has(sessionId)) throw new Error('ACP session already active');
    // Register before loading: the agent can replay history before its response.
    this.sessions.set(sessionId, this.makeSession(sessionId, cwd, []));
    try {
      const response = await this.request(method, { sessionId, cwd, mcpServers });
      if (!record(response)) throw new AcpProtocolError('ACP: invalid session recovery response');
      if (response.configOptions !== undefined) this.applyConfig(this.state(sessionId), response.configOptions);
      return this.getSession(sessionId);
    } catch (error) {
      this.cancelPermissions(sessionId);
      this.sessions.delete(sessionId);
      throw error;
    }
  }

  getSession(sessionId: string): AcpSession {
    const { prompting: _p, cancelling: _c, configuring: _f, cancelTimer: _t, ...session } = this.state(sessionId);
    return structuredClone(session);
  }

  async selectModel(sessionId: string, value: string): Promise<AcpSession> {
    const session = this.state(sessionId);
    const model = session.configOptions.find((option) => option.category === 'model' || option.id === 'model');
    if (!model) throw new Error('ACP agent did not advertise a model selector');
    return this.setConfigOption(sessionId, model.id, value);
  }

  async setConfigOption(sessionId: string, configId: string, value: string): Promise<AcpSession> {
    const session = this.state(sessionId);
    if (session.interrupted) throw new Error('ACP session requires explicit recovery after an interrupted request');
    if (session.prompting || session.configuring) throw new Error('ACP session is busy');
    const option = session.configOptions.find((candidate) => candidate.id === configId);
    if (!option) throw new Error('ACP configuration option is unavailable');
    const model = option.category === 'model' || option.id === 'model';
    if (model) session.requestedModel = value;
    if (!flattenConfigValues(option).some((candidate) => candidate.value === value)) {
      throw new Error('ACP requested configuration value is not in the current catalog');
    }
    session.configuring = true;
    try {
      const response = await this.request('session/set_config_option', { sessionId, configId, value });
      if (!record(response) || !Array.isArray(response.configOptions)) throw new AcpProtocolError('ACP: missing confirmed configOptions');
      this.applyConfig(session, response.configOptions);
      if (session.configOptions.find((candidate) => candidate.id === configId)?.currentValue !== value) {
        throw new AcpProtocolError('ACP agent did not confirm the requested configuration value');
      }
      return this.getSession(sessionId);
    } catch (error) {
      // The server may have applied a setting even if its reply was lost. Do not
      // issue another turn until explicit session recovery confirms the state.
      if (!(error instanceof AcpRpcError)) session.interrupted = true;
      throw error;
    } finally {
      session.configuring = false;
    }
  }

  async prompt(sessionId: string, text: string, presentation?: string): Promise<AcpPromptResult> {
    const session = this.state(sessionId);
    if (session.interrupted) throw new Error('ACP session requires explicit recovery after an interrupted request');
    if (session.prompting || session.configuring) throw new Error('ACP session is busy');
    if (!text.trim()) throw new Error('ACP prompt is empty');
    if (session.requestedModel !== undefined && session.requestedModel !== session.confirmedModel) {
      throw new Error('ACP requested model is not confirmed; choose an available model explicitly');
    }
    session.prompting = true;
    session.cancelling = false;
    try {
      const prompt = [{ type: 'text', text }, ...(presentation ? [{ type: 'text', text: presentation }] : [])];
      const response = await this.request('session/prompt', { sessionId, prompt }, this.options.promptTimeoutMs ?? 15 * 60_000);
      if (!record(response)) throw new AcpProtocolError('ACP: invalid prompt response');
      if (session.requestedModel !== undefined && session.confirmedModel !== session.requestedModel) {
        throw new AcpProtocolError('ACP model changed during the prompt; result is not accepted');
      }
      return { stopReason: string(response.stopReason, 'stopReason'), ...(record(response.usage) && { usage: response.usage }) };
    } catch (error) {
      // An uncertain turn is never retried. Cancel remote work before allowing a new turn.
      session.interrupted = true;
      if (!this.failure && !this.disposed) {
        try { this.cancel(sessionId); }
        catch { /* cancel has failed the transport; preserve the original turn error. */ }
      }
      if (error instanceof AcpRequestTimeoutError || error instanceof AcpProtocolError) this.fail(error);
      throw error;
    } finally {
      session.prompting = false;
      if (session.cancelTimer) clearTimeout(session.cancelTimer);
      session.cancelTimer = undefined;
      this.cancelPermissions(sessionId);
    }
  }

  cancel(sessionId: string): void {
    const session = this.state(sessionId);
    session.cancelling = true;
    this.cancelPermissions(sessionId);
    try { this.send({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } }); }
    catch (error) {
      session.interrupted = true;
      this.fail(asError(error));
      throw error;
    }
    if (session.prompting && !session.cancelTimer) {
      session.cancelTimer = setTimeout(() => {
        session.interrupted = true;
        this.fail(new Error('ACP cancellation was not confirmed before deadline; session interrupted'));
      }, this.options.cancelTimeoutMs ?? 30_000);
    }
  }

  async closeSession(sessionId: string): Promise<boolean> {
    const session = this.state(sessionId);
    if (session.prompting) this.cancel(sessionId);
    this.cancelPermissions(sessionId);
    if (!this.hasSessionCapability('close')) return false;
    try {
      await this.request('session/close', { sessionId });
    } catch (error) {
      if (!(error instanceof AcpRpcError && error.code === -32002)) throw error;
    }
    this.sessions.delete(sessionId);
    return true;
  }

  /** Borra del cliente una conversación que no se va a usar. */
  async deleteSession(sessionId: string): Promise<boolean> {
    this.state(sessionId);
    if (!this.hasSessionCapability('delete')) return false;
    await this.request('session/delete', { sessionId });
    this.sessions.delete(sessionId);
    return true;
  }

  dispose(): Promise<void> {
    if (this.disposing) return this.disposing;
    this.disposing = this.shutdown();
    return this.disposing;
  }

  private async shutdown(): Promise<void> {
    if (this.disposed) return;
    for (const session of this.sessions.values()) {
      if (session.prompting && !this.failure) {
        try { this.cancel(session.sessionId); }
        catch { /* Still finish disposal and require confirmed process termination. */ }
      }
      this.cancelPermissions(session.sessionId);
    }
    this.disposed = true;
    this.fail(new Error('ACP client disposed'), false);
    if (!this.child || this.exited) return;
    this.child.stdin.end();
    const delay = this.options.shutdownTimeoutMs ?? 4000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([this.closed, new Promise<void>((resolve) => { timer = setTimeout(resolve, delay); })]);
    if (timer) clearTimeout(timer);
    if (!this.exited) {
      // El agente puede tener descendientes: se termina el árbol completo, no solo el proceso principal.
      terminateCliProcessTree(this.child);
      await Promise.race([this.closed, new Promise<void>((resolve) => { timer = setTimeout(resolve, delay); })]);
      if (timer) clearTimeout(timer);
      if (!this.exited) throw new Error('ACP process did not confirm termination');
    }
  }

  private validateWorkspace(cwd: string): void {
    if (!isAbsolute(cwd)) throw new Error('ACP workspace must be absolute');
  }

  private state(sessionId: string): SessionState {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error('ACP session is not active');
    return session;
  }

  private makeSession(sessionId: string, cwd: string, options: unknown): SessionState {
    const session: SessionState = { sessionId, cwd, configOptions: [], interrupted: false, prompting: false, configuring: false, cancelling: false };
    this.applyConfig(session, options);
    return session;
  }

  private applyConfig(session: SessionState, value: unknown): void {
    session.configOptions = configOptions(value);
    session.confirmedModel = session.configOptions.find((option) => option.category === 'model' || option.id === 'model')?.currentValue;
  }

  private hasSessionCapability(name: string): boolean {
    const capabilities = this.initialization?.agentCapabilities.sessionCapabilities;
    return record(capabilities) && record(capabilities[name]);
  }

  private request(method: string, params: unknown, timeoutMs = this.options.requestTimeoutMs ?? 45_000): Promise<unknown> {
    if (this.failure) return Promise.reject(this.failure);
    if (this.disposed) return Promise.reject(new Error('ACP client is disposed'));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new AcpRequestTimeoutError(method));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try { this.send({ jsonrpc: '2.0', id, method, params }); }
      catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(asError(error));
      }
    });
  }

  private send(message: Record<string, unknown>): void {
    if (this.failure) throw this.failure;
    if (this.disposed || !this.child || this.exited || this.child.stdin.destroyed) throw new Error('ACP transport is closed');
    const encoded = JSON.stringify(message) + '\n';
    if (Buffer.byteLength(encoded) > (this.options.maxMessageBytes ?? 4 * 1024 * 1024)) throw new Error('ACP request exceeds message limit');
    this.protocol('client', message);
    if (this.failure) throw this.failure;
    this.child.stdin.write(encoded);
  }

  private consume(text: string): void {
    if (this.failure || this.disposed) return;
    this.stdoutBuffer += text;
    const limit = this.options.maxMessageBytes ?? 4 * 1024 * 1024;
    let newline: number;
    while ((newline = this.stdoutBuffer.indexOf('\n')) !== -1) {
      const line = this.stdoutBuffer.slice(0, newline);
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1);
      if (Buffer.byteLength(line) > limit) { this.fail(new AcpProtocolError('ACP response exceeds message limit')); return; }
      if (!line.trim()) continue;
      try { this.receive(JSON.parse(line)); }
      catch (error) { this.fail(asError(error)); return; }
      if (this.failure) return;
    }
    if (Buffer.byteLength(this.stdoutBuffer) > limit) this.fail(new AcpProtocolError('ACP response exceeds message limit'));
  }

  private receive(message: unknown): void {
    if (!record(message) || message.jsonrpc !== '2.0') throw new AcpProtocolError('ACP: invalid JSON-RPC envelope');
    this.protocol('server', message);
    if (this.failure) return;
    if (typeof message.method === 'string') {
      if ('id' in message) {
        if (!rpcId(message.id)) throw new AcpProtocolError('ACP: invalid request id');
        this.serverRequest(message.id, message.method, message.params);
      } else this.notification(message.method, message.params);
      return;
    }
    if (!rpcId(message.id)) throw new AcpProtocolError('ACP: missing response id');
    const pending = typeof message.id === 'number' ? this.pending.get(message.id) : undefined;
    if (!pending) return; // Late responses to timed-out requests are never retried.
    this.pending.delete(message.id as number);
    clearTimeout(pending.timer);
    if (record(message.error) && typeof message.error.code === 'number' && typeof message.error.message === 'string') {
      pending.reject(new AcpRpcError(message.error.code, message.error.message, message.error.data));
    } else if ('result' in message && !('error' in message)) pending.resolve(message.result);
    else pending.reject(new AcpProtocolError('ACP: invalid response result'));
  }

  private notification(method: string, params: unknown): void {
    if (method === '$/cancel_request' && record(params) && rpcId(params.requestId)) {
      this.finishPermission(params.requestId, null);
      return;
    }
    if (method !== 'session/update') return;
    if (!record(params) || typeof params.sessionId !== 'string' || !record(params.update) || typeof params.update.sessionUpdate !== 'string') {
      throw new AcpProtocolError('ACP: invalid session update');
    }
    const session = this.sessions.get(params.sessionId);
    if (!session) return;
    if (params.update.sessionUpdate === 'config_option_update') {
      this.applyConfig(session, params.update.configOptions);
      if (session.prompting && session.requestedModel !== undefined && session.confirmedModel !== session.requestedModel) {
        this.cancel(session.sessionId);
      }
    }
    try { this.options.onUpdate?.({ sessionId: params.sessionId, update: params.update as AcpSessionUpdate }); }
    catch (error) { this.fail(asError(error)); }
  }

  private serverRequest(id: string | number, method: string, params: unknown): void {
    if (method !== 'session/request_permission') {
      this.send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'ARCONTE does not provide this client method' } });
      return;
    }
    if (this.permissions.has(id)) throw new AcpProtocolError('ACP: duplicate permission request id');
    if (!record(params) || typeof params.sessionId !== 'string' || !record(params.toolCall) || !Array.isArray(params.options)) {
      this.send({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid permission request' } });
      return;
    }
    const options: AcpPermissionOption[] = [];
    const seen = new Set<string>();
    for (const option of params.options) {
      if (!record(option) || typeof option.optionId !== 'string' || typeof option.name !== 'string' ||
        !['allow_once', 'allow_always', 'reject_once', 'reject_always'].includes(String(option.kind)) || seen.has(option.optionId)) {
        this.send({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid permission options' } });
        return;
      }
      seen.add(option.optionId);
      options.push(option as unknown as AcpPermissionOption);
    }
    const session = this.sessions.get(params.sessionId);
    if (!session || !session.prompting || session.cancelling || !this.options.onPermission) {
      this.send({ jsonrpc: '2.0', id, result: { outcome: { outcome: 'cancelled' } } });
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => this.finishPermission(id, null), this.options.permissionTimeoutMs ?? 5 * 60_000);
    this.permissions.set(id, { sessionId: session.sessionId, controller, timer });
    const request: AcpPermissionRequest = { requestId: id, sessionId: session.sessionId, toolCall: params.toolCall, options };
    Promise.resolve().then(() => controller.signal.aborted ? null : this.options.onPermission!(structuredClone(request), controller.signal)).then(
      (selected) => {
        const optionId = typeof selected === 'string' ? selected : selected?.optionId;
        this.finishPermission(id, optionId && seen.has(optionId) ? selected : null);
      },
      (error: unknown) => { this.finishPermission(id, null); this.fail(asError(error)); },
    );
  }

  private finishPermission(id: string | number, selected: AcpPermissionDecision): void {
    const pending = this.permissions.get(id);
    if (!pending) return;
    this.permissions.delete(id);
    clearTimeout(pending.timer);
    try {
      if (this.failure || this.disposed || this.exited) return;
      let optionId = typeof selected === 'string' ? selected : selected?.optionId ?? null;
      if (selected && typeof selected === 'object') {
        try { selected.verify(); } catch { optionId = null; }
      }
      this.send({ jsonrpc: '2.0', id, result: { outcome: optionId === null ? { outcome: 'cancelled' } : { outcome: 'selected', optionId } } });
    } catch (error) { this.fail(asError(error)); }
    finally { pending.controller.abort(); }
  }

  private cancelPermissions(sessionId: string): void {
    for (const [id, pending] of this.permissions) if (pending.sessionId === sessionId) this.finishPermission(id, null);
  }

  private emitStderr(text: string): void {
    try { this.options.onStderr?.(text.slice(-8192)); }
    catch (error) { this.fail(asError(error)); }
  }

  private protocol(direction: 'client' | 'server', message: Record<string, unknown>): void {
    try { this.options.onProtocol?.(direction, structuredClone(message)); }
    catch (error) { this.fail(asError(error)); }
  }

  private report(error: Error): void {
    try { this.options.onError?.(error); } catch { /* The transport must not throw from an observer. */ }
  }

  private fail(error: Error, kill = true): void {
    if (this.failure) return;
    this.failure = error;
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
    this.pending.clear();
    for (const session of this.sessions.values()) {
      if (session.cancelTimer) clearTimeout(session.cancelTimer);
      session.cancelTimer = undefined;
    }
    for (const id of this.permissions.keys()) this.finishPermission(id, null);
    if (!this.disposed) this.report(error);
    if (kill && this.child && !this.exited) terminateCliProcessTree(this.child);
  }
}
