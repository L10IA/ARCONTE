import { createHash, createHmac, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import {
  API_CONNECTION_ID_PATTERN,
  API_CONNECTION_PRESETS,
  API_MODEL_ID_PATTERN,
  MAX_API_CONNECTIONS,
  MAX_ENABLED_MODELS,
  type ApiConnection,
  type ApiConnectionRef,
  type ApiConnectionsApi,
  type ApiConnectionsSnapshot,
  type ApiConnectionTestResult,
  type ApiModelsResult,
  type CreateApiConnectionInput,
  type SetApiConnectionKeyInput,
  type SetEnabledModelsInput,
  type UpdateApiConnectionInput,
} from '../../contracts/src/api-workers.ts';
import { assertPlainDirectory, assertPlainFile, maxProjectStateBytes, writeProjectState } from '../../storage/src/acp-workspace-store.ts';
import {
  type ApiImageAspectRatio,
  type ApiImageProtocol,
  type ApiImageSize,
} from '../../contracts/src/visual-studio.ts';
import {
  ApiWorkerError,
  normalizeWorkerBaseUrl,
  workerChatCompletion,
  workerGenerateImage,
  workerListModels,
  type WorkerChatMessage,
  type WorkerImageResult,
  type WorkerUsage,
} from './api-worker-client.ts';
import { readBoundedFileByFd, writeBytesAtomic } from './security-primitives.ts';

/** Cifrado del sistema (safeStorage de Electron / DPAPI). El núcleo no depende de Electron. */
export interface SecretCipher {
  isAvailable(): boolean;
  encrypt(plain: string): Buffer;
  decrypt(blob: Buffer): string;
}

export interface ApiConnectionServiceOptions {
  cipher: SecretCipher;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  retryBaseMs?: number;
}

interface StoredConnection {
  id: string;
  label: string;
  preset: ApiConnection['preset'];
  baseUrl: string;
  enabledModels: string[];
  createdAt: string;
  updatedAt: string;
}

interface PersistedConnections { version: 1; connections: StoredConnection[] }

/** Lo que necesita el equipo para sellar y comprobar una autorización. Sin llave. */
export interface ApiConnectionSeal { connectionId: string; host: string; accountKey: string; enabledModels: string[]; dataLeavesDevice: boolean }

export interface ApiWorkerCall {
  verifySource?: () => void;
  connectionId: string;
  /** Destino y huella autorizados; si no coinciden con la conexión vigente, no se envía nada. */
  expected?: { host: string; accountKey: string } | null;
  model: string;
  messages: WorkerChatMessage[];
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
}

export interface ApiWorkerCallResult {
  content: string;
  model: string | null;
  usage: WorkerUsage | null;
  finishReason?: string | null;
  truncated?: boolean;
}

export interface ApiImageCall {
  connectionId: string;
  expected?: { host: string; accountKey: string } | null;
  model: string;
  prompt: string;
  protocol?: ApiImageProtocol;
  size?: ApiImageSize;
  aspectRatio?: ApiImageAspectRatio;
  signal?: AbortSignal;
}

export interface ApiImageCallResult extends WorkerImageResult {
  connectionId: string;
  connectionLabel: string;
  host: string;
  dataLeavesDevice: boolean;
}

const KEY_MAX = 4096;
const LABEL_MAX = 60;
const keyFile = (id: string) => id + '.bin';

export class ApiConnectionService implements ApiConnectionsApi {
  readonly dir: string;
  private readonly statePath: string;
  private readonly keysDir: string;
  private readonly sessionKeys = new Map<string, string>();
  private sessionHmac: Buffer | null = null;

  readonly dataRoot: string;
  private readonly options: ApiConnectionServiceOptions;

  constructor(dataRoot: string, options: ApiConnectionServiceOptions) {
    this.dataRoot = dataRoot;
    this.options = options;
    this.dir = join(dataRoot, 'api-workers');
    this.statePath = join(this.dir, 'connections-v1.json');
    this.keysDir = join(this.dir, 'keys');
  }

  private now() { return (this.options.now ?? (() => new Date()))().toISOString(); }

  private ensureDirs() {
    assertPlainDirectory(this.dataRoot);
    for (const dir of [this.dir, this.keysDir]) {
      if (!existsSync(dir)) mkdirSync(dir, { mode: 0o700 });
      assertPlainDirectory(dir);
    }
  }

  private load(): PersistedConnections {
    this.ensureDirs();
    assertPlainFile(this.statePath);
    if (!existsSync(this.statePath)) return { version: 1, connections: [] };
    const parsed = JSON.parse(readBoundedFileByFd(this.statePath, maxProjectStateBytes, { projectRoot: this.dataRoot }).toString('utf8')) as Partial<PersistedConnections>;
    if (parsed?.version !== 1 || !Array.isArray(parsed.connections)) throw new Error('[api-workers:incompatible] El registro de conexiones guardado es incompatible.');
    return { version: 1, connections: parsed.connections.filter(c => typeof c?.id === 'string' && API_CONNECTION_ID_PATTERN.test(c.id)) };
  }

  private save(state: PersistedConnections) { writeProjectState(this.statePath, state); }

  private find(state: PersistedConnections, id: unknown): StoredConnection {
    const found = typeof id === 'string' ? state.connections.find(c => c.id === id) : undefined;
    if (!found) throw new Error('[api-workers:not-found] Conexión no encontrada.');
    return found;
  }

  private keyPath(id: string) { return join(this.keysDir, keyFile(id)); }

  private storedKey(id: string): { key: string; storage: 'encrypted' | 'session' } | null {
    const session = this.sessionKeys.get(id);
    if (session) return { key: session, storage: 'session' };
    const path = this.keyPath(id);
    assertPlainFile(path);
    if (!existsSync(path) || !this.options.cipher.isAvailable()) return null;
    try {
      const sealed = JSON.parse(this.options.cipher.decrypt(readBoundedFileByFd(path, 64 * 1024, { projectRoot: this.dataRoot }))) as { host?: unknown; key?: unknown };
      const current = this.load().connections.find(c => c.id === id);
      // Un respaldo restaurado puede devolver otro host a la conexión: la llave solo vale para el host con que se guardó.
      if (!current || typeof sealed.key !== 'string' || sealed.host !== normalizeWorkerBaseUrl(current.baseUrl).host) return null;
      return { key: sealed.key, storage: 'encrypted' };
    } catch {
      return null;
    }
  }

  private hasStoredKey(id: string): 'encrypted' | 'session' | null {
    if (this.sessionKeys.has(id)) return 'session';
    return this.storedKey(id) ? 'encrypted' : null;
  }

  private hmacSecret(): Buffer {
    const path = join(this.keysDir, '.huella.bin');
    if (this.options.cipher.isAvailable()) {
      assertPlainFile(path);
      if (existsSync(path)) {
        try { return Buffer.from(this.options.cipher.decrypt(readBoundedFileByFd(path, 4096, { projectRoot: this.dataRoot })), 'base64'); }
        catch { /* Se regenera: las autorizaciones previas dejan de valer. */ }
      }
      const secret = randomBytes(32);
      writeBytesAtomic(path, this.options.cipher.encrypt(secret.toString('base64')));
      return secret;
    }
    this.sessionHmac ??= randomBytes(32);
    return this.sessionHmac;
  }

  private view(c: StoredConnection): ApiConnection {
    const { host, loopback } = normalizeWorkerBaseUrl(c.baseUrl);
    const storage = this.hasStoredKey(c.id);
    return {
      id: c.id, label: c.label, preset: c.preset, baseUrl: c.baseUrl, host,
      dataLeavesDevice: !loopback, hasKey: storage !== null, keyStorage: storage,
      enabledModels: [...c.enabledModels], createdAt: c.createdAt, updatedAt: c.updatedAt,
    };
  }

  private snapshot(state: PersistedConnections): ApiConnectionsSnapshot {
    return { connections: state.connections.map(c => this.view(c)), encryptionAvailable: this.options.cipher.isAvailable() };
  }

  async getSnapshot() { return this.snapshot(this.load()); }

  async create(input: CreateApiConnectionInput) {
    const state = this.load();
    if (state.connections.length >= MAX_API_CONNECTIONS) throw new Error(`[api-workers:limit] Hasta ${MAX_API_CONNECTIONS} conexiones.`);
    if (!(API_CONNECTION_PRESETS as readonly unknown[]).includes(input?.preset)) throw new Error('[api-workers:invalid-input] Plantilla de conexión desconocida.');
    const label = typeof input.label === 'string' ? input.label.trim() : '';
    if (!label || label.length > LABEL_MAX) throw new Error(`[api-workers:invalid-input] Nombre de conexión inválido (1–${LABEL_MAX}).`);
    const { baseUrl } = this.url(input.baseUrl);
    const now = this.now();
    state.connections.push({ id: 'conn-' + randomBytes(6).toString('hex'), label, preset: input.preset, baseUrl, enabledModels: [], createdAt: now, updatedAt: now });
    this.save(state);
    return this.snapshot(state);
  }

  private url(raw: unknown) {
    try { return normalizeWorkerBaseUrl(raw); }
    catch (error) { throw new Error('[api-workers:invalid-url] ' + (error as Error).message); }
  }

  async update(input: UpdateApiConnectionInput) {
    const state = this.load();
    const c = this.find(state, input?.id);
    if (input.label !== undefined) {
      const label = typeof input.label === 'string' ? input.label.trim() : '';
      if (!label || label.length > LABEL_MAX) throw new Error(`[api-workers:invalid-input] Nombre de conexión inválido (1–${LABEL_MAX}).`);
      c.label = label;
    }
    if (input.baseUrl !== undefined) {
      const next = this.url(input.baseUrl).baseUrl;
      // Cambiar de host invalida la llave guardada: se pidió para otro destino.
      if (normalizeWorkerBaseUrl(next).host !== normalizeWorkerBaseUrl(c.baseUrl).host) this.dropKey(c.id);
      c.baseUrl = next;
    }
    c.updatedAt = this.now();
    this.save(state);
    return this.snapshot(state);
  }

  async setKey(input: SetApiConnectionKeyInput) {
    const state = this.load();
    const c = this.find(state, input?.id);
    const key = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
    if (key.length < 8 || key.length > KEY_MAX || /[\s\0]/.test(key)) throw new Error('[api-workers:invalid-key] La llave tiene un formato inválido.');
    // La llave anterior se retira solo cuando la nueva ya quedó guardada: si falta el cifrado
    // o falla la escritura, la conexión conserva la que tenía.
    if (!input.sessionOnly && !this.options.cipher.isAvailable()) {
      throw new Error('[api-workers:no-encryption] El sistema no ofrece cifrado; usa la llave solo durante esta sesión.');
    }
    if (input.sessionOnly) {
      this.dropKey(c.id);
      this.sessionKeys.set(c.id, key);
    } else {
      const host = normalizeWorkerBaseUrl(c.baseUrl).host;
      try {
        const path = this.keyPath(c.id);
        assertPlainFile(path);
        // La escritura atómica sustituye el archivo anterior en un solo paso.
        writeBytesAtomic(path, this.options.cipher.encrypt(JSON.stringify({ host, key })));
      } catch { throw new Error('[api-workers:storage] No se pudo guardar la llave cifrada. Comprueba el espacio y los permisos de la carpeta de datos.'); }
      this.sessionKeys.delete(c.id);
    }
    c.updatedAt = this.now();
    this.save(state);
    return this.snapshot(state);
  }

  private dropKey(id: string) {
    this.sessionKeys.delete(id);
    try {
      const path = this.keyPath(id);
      assertPlainFile(path);
      if (existsSync(path)) unlinkSync(path);
    } catch {
      throw new Error('[api-workers:storage] No se pudo retirar la llave guardada. Cierra otros programas que usen la carpeta de datos y vuelve a intentarlo.');
    }
  }

  async forgetKey(input: ApiConnectionRef) {
    const state = this.load();
    const c = this.find(state, input?.id);
    this.dropKey(c.id);
    c.updatedAt = this.now();
    this.save(state);
    return this.snapshot(state);
  }

  async remove(input: ApiConnectionRef) {
    const state = this.load();
    const c = this.find(state, input?.id);
    this.dropKey(c.id);
    state.connections = state.connections.filter(x => x.id !== c.id);
    this.save(state);
    return this.snapshot(state);
  }

  private requireKey(c: StoredConnection): string | null {
    const stored = this.storedKey(c.id);
    if (stored) return stored.key;
    if (normalizeWorkerBaseUrl(c.baseUrl).loopback) return null;
    throw new Error('[api-workers:no-key] La conexión no tiene llave. Añade la tuya en Configuración.');
  }

  async test(input: ApiConnectionRef): Promise<ApiConnectionTestResult> {
    const c = this.find(this.load(), input?.id);
    const started = Date.now();
    try {
      const apiKey = this.requireKey(c);
      await workerListModels({ baseUrl: c.baseUrl, apiKey, fetchImpl: this.options.fetchImpl, timeoutMs: 20_000, retryBaseMs: this.options.retryBaseMs });
      return { ok: true, latencyMs: Date.now() - started, detail: 'Conexión correcta.' };
    } catch (error) {
      return { ok: false, latencyMs: null, detail: publicMessage(error) };
    }
  }

  async discoverModels(input: ApiConnectionRef): Promise<ApiModelsResult> {
    const c = this.find(this.load(), input?.id);
    try {
      const models = await workerListModels({ baseUrl: c.baseUrl, apiKey: this.requireKey(c), fetchImpl: this.options.fetchImpl, timeoutMs: 20_000, retryBaseMs: this.options.retryBaseMs });
      return { ok: true, models: models.filter(m => API_MODEL_ID_PATTERN.test(m)), detail: models.length ? `${models.length} modelos.` : 'El proveedor no listó modelos; escribe el identificador a mano.' };
    } catch (error) {
      return { ok: false, models: [], detail: publicMessage(error) };
    }
  }

  async setEnabledModels(input: SetEnabledModelsInput) {
    const state = this.load();
    const c = this.find(state, input?.id);
    if (!Array.isArray(input.models) || input.models.length > MAX_ENABLED_MODELS ||
        input.models.some(m => typeof m !== 'string' || !API_MODEL_ID_PATTERN.test(m))) {
      throw new Error(`[api-workers:invalid-input] Hasta ${MAX_ENABLED_MODELS} modelos con identificadores válidos.`);
    }
    c.enabledModels = [...new Set(input.models)];
    c.updatedAt = this.now();
    this.save(state);
    return this.snapshot(state);
  }

  /** Huella para sellar autorizaciones: cambia si cambian la llave o el host. */
  seal(connectionId: string): ApiConnectionSeal | null {
    try { return this.computeSeal(connectionId); } catch { return null; }
  }

  private computeSeal(connectionId: string): ApiConnectionSeal | null {
    const state = this.load();
    const c = state.connections.find(x => x.id === connectionId);
    if (!c) return null;
    const { host, loopback } = normalizeWorkerBaseUrl(c.baseUrl);
    const stored = this.storedKey(c.id);
    if (!stored && !loopback) return null;
    const keyHash = createHash('sha256').update(stored?.key ?? '').digest('hex');
    const accountKey = createHmac('sha256', this.hmacSecret()).update([c.id, host, keyHash].join('|')).digest('hex');
    return { connectionId: c.id, host, accountKey, enabledModels: [...c.enabledModels], dataLeavesDevice: !loopback };
  }

  async call(input: ApiWorkerCall): Promise<ApiWorkerCallResult> {
    const { connection: c, apiKey } = this.prepareAuthorizedCall(input.connectionId, input.model, input.expected);
    try {
      return await workerChatCompletion(
        { model: input.model, messages: input.messages, maxTokens: input.maxTokens, temperature: input.temperature },
        { baseUrl: c.baseUrl, apiKey, signal: input.signal, fetchImpl: this.options.fetchImpl, retryBaseMs: this.options.retryBaseMs,
          verifySource: input.verifySource },
      );
    } catch (error) {
      throw new Error(publicMessage(error));
    }
  }

  async generateImage(input: ApiImageCall): Promise<ApiImageCallResult> {
    const { connection: c, apiKey } = this.prepareAuthorizedCall(input.connectionId, input.model, input.expected);
    const { host, loopback } = normalizeWorkerBaseUrl(c.baseUrl);
    const protocolUsed =
      input.protocol === 'openrouter-chat' || input.protocol === 'openai-images'
        ? input.protocol
        : c.preset === 'openrouter' || host === 'openrouter.ai' || host.endsWith('.openrouter.ai')
          ? 'openrouter-chat'
          : 'openai-images';
    try {
      const result = await workerGenerateImage(
        {
          model: input.model,
          prompt: input.prompt,
          protocol: protocolUsed,
          size: input.size,
          aspectRatio: input.aspectRatio,
        },
        {
          baseUrl: c.baseUrl,
          apiKey,
          signal: input.signal,
          fetchImpl: this.options.fetchImpl,
          retryBaseMs: this.options.retryBaseMs,
        },
      );
      return {
        ...result,
        connectionId: c.id,
        connectionLabel: c.label,
        host,
        dataLeavesDevice: !loopback,
      };
    } catch (error) {
      throw new Error(publicMessage(error));
    }
  }

  private prepareAuthorizedCall(
    connectionId: string,
    model: string,
    expected?: { host: string; accountKey: string } | null,
  ): { connection: StoredConnection; apiKey: string | null } {
    const c = this.find(this.load(), connectionId);
    if (!c.enabledModels.includes(model)) throw new Error('[api-workers:model-disabled] El modelo no está habilitado en esa conexión.');
    if (expected !== undefined) {
      const seal = this.seal(c.id);
      if (!expected || !seal || seal.host !== expected.host || seal.accountKey !== expected.accountKey) {
        throw new Error('[api-workers:destination-changed] La conexión cambió desde la autorización; no se envió nada.');
      }
    }
    return { connection: c, apiKey: this.requireKey(c) };
  }
}

/** Mensajes sin llave ni rutas. */
function publicMessage(error: unknown): string {
  if (error instanceof ApiWorkerError) return '[api-workers:provider] ' + error.message;
  const message = error instanceof Error ? error.message : String(error);
  return message.startsWith('[api-workers:') ? message : '[api-workers:provider] No se pudo completar la llamada al proveedor.';
}
