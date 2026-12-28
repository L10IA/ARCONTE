import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { AGENT_IDS } from '../../contracts/src/agent.ts';
import { CapabilityManifestError, type CapabilityActionSpec, type CapabilityReleaseRecord } from '../../contracts/src/capability.ts';
import { ForgeVerifierError } from '../../contracts/src/forge-verifier.ts';
import {
  isModulePowerOperation,
  type ModuleHostErrorCode,
  type ModuleHostOperationReply,
  type ModuleHostPolicyDecision,
  type ModuleHostRequest,
  type ModuleHostResponse,
  type ModuleHostStartMessage,
  type ModuleInvocationRecord,
} from '../../contracts/src/module-host.ts';
import type { PolicyCapability } from '../../contracts/src/policy-broker.ts';
import type { ForgeIsolatedBackend } from './forge-isolated-executor.ts';
import { computePackageFilesDigest, type ForgeManifestRegistry } from './forge-manifest-registry.ts';
import { ModuleHostFailure as Failure, nodeModuleTempBase, parseModuleJson, runNodeModule, verifyNodeModuleRuntime } from './forge-module-process.ts';
import { compileModuleSchema, object } from './forge-module-schema.ts';
import { downloadApprovedForgeResource, type ForgeDownload } from './forge-network.ts';
import type { PolicyBrokerService } from './policy-broker-service.ts';
import {
  assertNoSymlinkSegments,
  ensurePlainDirectory,
  hashAndReadBoundedFileByFd,
  isLocalAbsolutePath,
  isPathWithinRoot,
  readBoundedFileByFd,
  writeBytesAtomic,
} from './security-primitives.ts';

const maxPackageBytes = 16 * 1024 * 1024;
const maxDataBytes = 256 * 1024;
const operationLimit = 32;
const safeId = /^[a-z0-9][a-z0-9_.:-]{0,127}$/i;
const agentIds = new Set<string>(AGENT_IDS);

export interface ForgeModuleHostOptions {
  /** Huellas aprobadas por el catálogo del anfitrión para ejecutar en local. */
  builtInPackageSha256s?: readonly string[];
  isolatedBackend?: ForgeIsolatedBackend;
  /** La raíz se obtiene del registro de proyectos del llamador autenticado. */
  resolveProjectRoot?: (projectId: string) => string | undefined;
  nodeExecutable?: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  download?: ForgeDownload;
}

function id(value: unknown): value is string {
  return typeof value === 'string' && safeId.test(value);
}

function safeRelativePath(value: string): boolean {
  return value.length <= 512 && value.split('/').every(segment => segment.length > 0 &&
    !/[<>:"|?*\\\x00-\x1f\x7f]|[. ]$/.test(segment) &&
    !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(segment));
}

function activeRelease(registry: ForgeManifestRegistry, capabilityId: string): CapabilityReleaseRecord {
  try {
    return registry.getActiveReleaseForInvocation(capabilityId);
  } catch (error) {
    if (error instanceof ForgeVerifierError) {
      throw new Failure('inactive-release', 'La firma o la aprobación de esta versión ya no es válida.');
    }
    if (error instanceof CapabilityManifestError) {
      if (error.code === 'not-found' || error.code === 'invalid-transition') {
        throw new Failure('inactive-release', 'La capacidad no tiene una versión activa y aprobada.');
      }
      if (error.code === 'hash-mismatch') {
        throw new Failure('integrity-failed', 'El manifiesto activo no coincide con su aprobación.');
      }
    }
    throw new Failure('invalid-manifest', 'El registro de capacidades o el manifiesto persistido no es válido.');
  }
}

function readPackage(release: CapabilityReleaseRecord): Array<{ path: string; bytes: Buffer }> {
  const { distribution } = release.manifest;
  const root = release.registeredPackageDir;
  try {
    if (distribution.packageFiles.length > 512 || !distribution.packageFiles.every(safeRelativePath)) throw new Error();
    const digest = computePackageFilesDigest(root, distribution.packageFiles, maxPackageBytes);
    if (digest.packageSha256 !== distribution.packageSha256) throw new Error();
    let remaining = maxPackageBytes;
    return distribution.packageFiles.map(path => {
      const { content, sha256 } = hashAndReadBoundedFileByFd(join(root, path), remaining, { projectRoot: root });
      if (sha256 !== distribution.fileSha256s[path] || sha256 !== digest.fileSha256s[path]) throw new Error();
      remaining -= content.length;
      return { path, bytes: content };
    });
  } catch {
    throw new Failure('integrity-failed', 'No se pudo obtener una copia íntegra del paquete activo dentro del límite.');
  }
}

function awaitWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener('abort', abort);
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    void promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

function positiveLimit(value: number, maximum: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new RangeError('Límite del host no válido.');
  return value;
}

export class ForgeModuleHost {
  private readonly registry: ForgeManifestRegistry;
  private readonly broker: Pick<PolicyBrokerService, 'dataRoot' | 'evaluateAccess'>;
  private readonly options: ForgeModuleHostOptions;
  private readonly builtIn: ReadonlySet<string>;
  private readonly nodeExecutable: string | undefined;
  private readonly timeoutMs: number;
  private readonly maxOutputBytes: number;

  constructor(
    registry: ForgeManifestRegistry,
    broker: Pick<PolicyBrokerService, 'dataRoot' | 'evaluateAccess'>,
    options: ForgeModuleHostOptions = {},
  ) {
    this.registry = registry;
    this.broker = broker;
    this.options = { ...options };
    this.builtIn = new Set(options.builtInPackageSha256s ?? []);
    this.nodeExecutable = options.nodeExecutable ?? (process.versions.electron === undefined ? process.execPath : undefined);
    if (this.nodeExecutable !== undefined && !isLocalAbsolutePath(this.nodeExecutable)) {
      throw new Error('El ejecutable Node requiere una ruta local absoluta.');
    }
    this.timeoutMs = positiveLimit(options.timeoutMs ?? 15_000, 120_000);
    this.maxOutputBytes = positiveLimit(options.maxOutputBytes ?? maxDataBytes, 1024 * 1024);
  }

  async invoke(request: ModuleHostRequest, userSignal?: AbortSignal): Promise<ModuleHostResponse> {
    const started = performance.now();
    const actor = request?.actor;
    const record: ModuleInvocationRecord = {
      schemaVersion: 1,
      id: randomUUID(),
      startedAt: new Date().toISOString(),
      projectId: id(request?.projectId) ? request.projectId : null,
      capabilityId: id(request?.capabilityId) ? request.capabilityId : null,
      version: null,
      packageSha256: null,
      actionId: id(request?.actionId) ? request.actionId : null,
      actor: id(actor?.id) && agentIds.has(actor.agentId)
        ? { id: actor.id, agentId: actor.agentId, ...(actor.authority === 'imported-untrusted' && { authority: actor.authority }) }
        : null,
      policyDecisions: [],
      result: 'invalid-request',
      durationMs: 0,
      artifactIds: [],
    };
    const cancellation = new AbortController();
    const timeout = new Failure('timeout', 'La invocación excedió el tiempo permitido.');
    const cancel = () => cancellation.abort(new Failure('cancelled', 'La invocación fue cancelada.'));
    userSignal?.addEventListener('abort', cancel, { once: true });
    if (userSignal?.aborted) cancel();
    const timer = setTimeout(() => cancellation.abort(timeout), this.timeoutMs);
    const { signal } = cancellation;
    const checkTime = () => {
      if (performance.now() - started >= this.timeoutMs) cancellation.abort(timeout);
      signal.throwIfAborted();
    };
    const stagedArtifacts = new Map<string, Buffer>();
    let output: unknown;
    let failure: Failure | undefined;
    try {
      if (request?.schemaVersion !== 1 || !record.projectId || record.projectId === 'global' ||
          !record.capabilityId || !record.actionId || !record.actor ||
          (actor.authority !== undefined && actor.authority !== 'imported-untrusted')) {
        throw new Failure('invalid-request', 'La invocación requiere proyecto, capacidad, acción y actor identificados.');
      }
      const projectId = record.projectId;
      const invocationActor = record.actor;
      const capabilityId = record.capabilityId;
      const actionId = record.actionId;
      checkTime();
      const release = activeRelease(this.registry, capabilityId);
      const { manifest } = release;
      record.version = manifest.identity.version;
      record.packageSha256 = manifest.distribution.packageSha256;
      // La versión que se ejecuta es la que el llamador vio: esta lectura es la que cuenta.
      const expected: unknown = request.expectedRelease;
      if (expected !== undefined) {
        const want = expected !== null && typeof expected === 'object' ? expected as Record<string, unknown> : {};
        if (
          want.version !== manifest.identity.version ||
          want.packageSha256 !== manifest.distribution.packageSha256 ||
          (want.activationSha256 !== undefined && want.activationSha256 !== (release.activationSha256 ?? ''))
        ) {
          throw new Failure('inactive-release', 'La versión activa cambió desde que se listó; vuelve a listar las herramientas.');
        }
      }
      const action = manifest.actions.find(item => item.id === actionId);
      if (!action) throw new Failure('unknown-action', 'La versión activa no declara la acción solicitada.');
      if (manifest.runtime.engine !== 'node') throw new Failure('unsupported-engine', 'El motor de la capacidad no está soportado todavía.');

      let checkInput: ReturnType<typeof compileModuleSchema>;
      let checkOutput: ReturnType<typeof compileModuleSchema>;
      try {
        checkInput = compileModuleSchema(action.inputSchema);
        checkOutput = compileModuleSchema(action.outputSchema);
      } catch {
        throw new Failure('unsupported-schema', 'La acción declara un esquema inválido o aún no soportado.');
      }
      let input: unknown;
      try {
        const json = JSON.stringify(request.input);
        if (json === undefined || Buffer.byteLength(json) > maxDataBytes) throw new Error();
        input = parseModuleJson(json);
        if (!checkInput(input)) throw new Error();
      } catch {
        throw new Failure('invalid-input', 'La entrada JSON no cumple el esquema o excede el límite.');
      }

      const assertActive = () => {
        checkTime();
        const current = activeRelease(this.registry, capabilityId);
        // Versión y paquete también: un registro sin sello con `updatedAt` constante no basta para distinguirlas.
        if (current.activationSha256 !== release.activationSha256 || current.updatedAt !== release.updatedAt ||
            current.manifest.identity.version !== release.manifest.identity.version ||
            current.manifest.distribution.packageSha256 !== release.manifest.distribution.packageSha256) {
          throw new Failure('inactive-release', 'La versión activa cambió durante la invocación.');
        }
      };
      const authorize = async (operation: ModuleHostPolicyDecision['operation'], capability: PolicyCapability, targetPath?: string) => {
        assertActive();
        let policyDecision: Awaited<ReturnType<PolicyBrokerService['evaluateAccess']>>;
        try {
          policyDecision = await awaitWithSignal(this.broker.evaluateAccess({
            projectId, agentId: invocationActor.agentId, authority: invocationActor.authority, capability, targetPath,
          }), signal);
        } catch {
          record.policyDecisions.push({ operation, capability, decision: 'broker-failed', grantId: null });
          checkTime();
          throw new Failure('operation-denied', 'El broker no pudo autorizar la operación.');
        }
        const allowed = invocationActor.authority !== 'imported-untrusted' && policyDecision.allowed === true && id(policyDecision.grantId);
        record.policyDecisions.push({
          operation, capability, decision: allowed ? 'allowed' : 'broker-denied',
          grantId: allowed ? policyDecision.grantId : null,
        });
        if (!allowed) throw new Failure('operation-denied', 'El broker denegó la operación.');
        assertActive();
      };

      const local = manifest.provenance.sourceKind === 'built-in-forge' && this.builtIn.has(record.packageSha256);
      const backend = this.options.isolatedBackend;
      if (local && !manifest.runtime.platforms.some(platform =>
        platform === process.platform || platform === `${process.platform}-${process.arch}`)) {
        throw new Failure('incompatible-runtime', 'El módulo no declara compatibilidad con la plataforma local.');
      }
      if (!local && !backend?.executeModule) {
        throw new Failure('isolation-unavailable', 'La capacidad requiere un backend aislado compatible con módulos Node.');
      }
      if (!local && !release.verification) {
        throw new Failure('inactive-release', 'La ejecución externa requiere una versión firmada y aprobada.');
      }
      const files = readPackage(release);
      await authorize('invoke', 'child-process');
      const start: ModuleHostStartMessage = { type: 'invoke', schemaVersion: 1, actionId, input };
      let operationError: Failure | undefined;
      let pendingOperation: Promise<ModuleHostOperationReply> | undefined;
      let accepting = true;
      const operation = async (message: unknown): Promise<ModuleHostOperationReply> => {
        if (operationError) throw operationError;
        if (!accepting || pendingOperation || record.policyDecisions.length > operationLimit) {
          operationError = new Failure('invalid-message', 'El módulo excedió los límites del protocolo de operaciones.');
          cancellation.abort(operationError);
          throw operationError;
        }
        pendingOperation = this.operate(message, projectId, release, action, record, stagedArtifacts, authorize, signal);
        try {
          return await pendingOperation;
        } catch (error) {
          operationError = error instanceof Failure ? error : new Failure('operation-failed', 'Falló la operación autorizada.');
          cancellation.abort(operationError);
          throw operationError;
        } finally {
          pendingOperation = undefined;
        }
      };

      let raw: string;
      try {
        raw = local
          ? await this.runLocal(release, files, start, operation, signal)
          : await awaitWithSignal(backend!.executeModule!({
            runtime: structuredClone(manifest.runtime),
            files: files.map(file => ({ path: file.path, base64: file.bytes.toString('base64') })),
            start, maxOutputBytes: this.maxOutputBytes,
          }, operation, signal), signal);
      } catch (error) {
        checkTime();
        if (local && error instanceof Failure) throw error;
        throw new Failure(local ? 'process-failed' : 'isolation-failed', 'El ejecutor del módulo falló.');
      } finally {
        accepting = false;
        if (pendingOperation) {
          cancellation.abort(new Failure('invalid-message', 'El backend dejó una operación pendiente.'));
          await pendingOperation.catch(() => {});
        }
      }
      assertActive();
      if (typeof raw !== 'string') throw new Failure('invalid-output', 'El ejecutor no devolvió un mensaje de resultado.');
      if (Buffer.byteLength(raw) > this.maxOutputBytes) throw new Failure('output-limit', 'El módulo excedió el límite de salida.');
      try {
        const result = object(parseModuleJson(raw));
        if (result?.type !== 'result' || !Object.hasOwn(result, 'output') ||
            Object.keys(result).length !== 2 || !checkOutput(result.output)) throw new Error();
        output = result.output;
      } catch {
        throw new Failure('invalid-output', 'El módulo devolvió un resultado que no cumple el contrato de salida.');
      }
      checkTime();
    } catch (error) {
      failure = error instanceof Failure ? error : new Failure('process-failed', 'El host no pudo completar la invocación.');
    } finally {
      clearTimeout(timer);
      userSignal?.removeEventListener('abort', cancel);
    }

    record.durationMs = Math.round(performance.now() - started);
    record.result = failure?.code ?? 'ok';
    const published: string[] = [];
    try {
      if (!failure && stagedArtifacts.size) {
        const artifactDir = join(this.registry.forgeDir, 'module-artifacts', record.id);
        ensurePlainDirectory(artifactDir);
        for (const [artifactId, bytes] of stagedArtifacts) {
          const path = join(artifactDir, artifactId);
          writeBytesAtomic(path, bytes);
          published.push(path);
          record.artifactIds.push(artifactId);
        }
      }
      const logDir = join(this.registry.forgeDir, 'module-invocations');
      ensurePlainDirectory(logDir);
      writeBytesAtomic(join(logDir, record.id + '.json'), JSON.stringify(record) + '\n');
    } catch {
      for (const path of published) {
        try { assertNoSymlinkSegments(path); rmSync(path, { force: true }); } catch { /* Conservar el error del registro. */ }
      }
      record.artifactIds = [];
      record.result = 'audit-failed';
      failure = new Failure('audit-failed', 'No se pudo guardar el registro de la invocación.');
    }
    return failure
      ? { ok: false, error: { code: failure.code, message: failure.message }, invocation: record }
      : { ok: true, output, invocation: record };
  }

  private async runLocal(
    release: CapabilityReleaseRecord, files: ReadonlyArray<{ path: string; bytes: Buffer }>,
    start: ModuleHostStartMessage, operation: (message: unknown) => Promise<ModuleHostOperationReply>, signal: AbortSignal,
  ): Promise<string> {
    const executable = this.nodeExecutable;
    if (!executable) {
      throw new Failure('runtime-unsupported', 'La ejecución local bajo Electron requiere un ejecutable Node explícito.');
    }
    await awaitWithSignal(verifyNodeModuleRuntime(executable), signal);
    signal.throwIfAborted();
    const cwd = mkdtempSync(join(nodeModuleTempBase(), 'arconte-forja-module-'));
    try {
      for (const file of files) {
        const destination = join(cwd, file.path);
        mkdirSync(dirname(destination), { recursive: true });
        writeFileSync(destination, file.bytes, { flag: 'wx', mode: 0o600 });
      }
      return await runNodeModule(executable, cwd, release.manifest.runtime.entrypoint, start,
        this.maxOutputBytes, operation, signal);
    } finally {
      rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
    }
  }

  private async operate(
    raw: unknown, projectId: string, release: CapabilityReleaseRecord, action: CapabilityActionSpec,
    record: ModuleInvocationRecord, artifacts: Map<string, Buffer>,
    authorize: (operation: ModuleHostPolicyDecision['operation'], capability: PolicyCapability, targetPath?: string) => Promise<void>,
    signal: AbortSignal,
  ): Promise<ModuleHostOperationReply> {
    signal.throwIfAborted();
    const message = object(raw);
    const kind = message?.operation;
    const target = message?.target;
    const operation = kind === 'file-read' || kind === 'file-write' || kind === 'network' ? kind : 'unknown';
    const deny = (code: ModuleHostErrorCode, reason: string): never => {
      record.policyDecisions.push({ operation, capability: operation === 'unknown' ? null : operation, decision: 'manifest-denied', grantId: null });
      throw new Failure(code, reason);
    };
    const denied = () => deny('operation-denied', 'La operación o el recurso quedan fuera del manifiesto de la acción.');
    if (message && [message.type, kind, message.capability, ...Object.keys(message)].some(
      value => typeof value === 'string' && isModulePowerOperation(value),
    )) {
      deny('power-denied', 'El host de módulos prohíbe las operaciones de energía.');
    }
    if (!message || message.type !== 'operation' || operation === 'unknown' || typeof target !== 'string' || target.length > 1024 ||
        Object.keys(message).some(key => !['type', 'operation', 'target'].includes(key) && !(key === 'content' && operation === 'file-write'))) {
      return denied();
    }
    const { permissions } = release.manifest;
    if (operation === 'network') {
      if (!action.effects.includes('network-allowlisted') || !permissions.network.includes(target)) return denied();
      await authorize(operation, operation);
      const bytes = await awaitWithSignal(downloadApprovedForgeResource(target, permissions.network, signal, this.options.download), signal);
      return { type: 'operation-result', contentBase64: bytes.toString('base64') };
    }
    const effect = operation === 'file-read' ? 'read-project-files' : 'write-declared-output';
    if (!action.effects.includes(effect) || !safeRelativePath(target) ||
        !permissions.files.some(pattern => posix.matchesGlob(target, pattern.replaceAll('\\', '/')))) return denied();
    const root = this.options.resolveProjectRoot?.(projectId);
    if (!isLocalAbsolutePath(root)) return denied();
    const path = resolve(root, target);
    try {
      assertNoSymlinkSegments(root);
      assertNoSymlinkSegments(path, { allowMissingSuffix: operation === 'file-write' });
      if (!isPathWithinRoot(root, path) || [this.registry.dataRoot, this.broker.dataRoot].some(privateRoot =>
        isPathWithinRoot(privateRoot, path, { allowRoot: true }))) return denied();
    } catch (error) {
      if (error instanceof Failure) throw error;
      return denied();
    }
    await authorize(operation, operation, path);
    if (operation === 'file-read') {
      const bytes = readBoundedFileByFd(path, maxDataBytes, { projectRoot: root });
      return { type: 'operation-result', contentBase64: bytes.toString('base64') };
    }
    if (typeof message.content !== 'string' || Buffer.byteLength(message.content) > maxDataBytes) {
      throw new Failure('invalid-message', 'El contenido del artefacto no es texto dentro del límite.');
    }
    const artifactId = randomUUID();
    artifacts.set(artifactId, Buffer.from(message.content));
    return { type: 'operation-result', artifactId };
  }
}
