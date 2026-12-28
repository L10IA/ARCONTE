import { closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import type { CapabilityRuntimeSpec } from '../../contracts/src/capability.ts';
import type { PolicyCapability } from '../../contracts/src/policy-broker.ts';
import type { ModuleHostOperationReply, ModuleHostStartMessage } from '../../contracts/src/module-host.ts';
import type { PolicyBrokerService } from './policy-broker-service.ts';
import { assertSafeForgePath, sha256Buffer } from './forge-paths.ts';
import { downloadApprovedForgeResource, forgeResourceUrl, type ForgeDownload } from './forge-network.ts';

export interface ForgeIsolatedRequest {
  projectId: string;
  projectRoot: string;
  packagePath: string;
  inputPath?: string;
  expectedPackageSha256?: string;
}

export interface ForgeRunApproval {
  projectId: string;
  packageId: string;
  version: string;
  packageSha256: string;
  inputSha256: string | null;
  sources: readonly { url: string; sha256: string }[];
}

export interface ForgeGuestWork {
  script: string;
  inputBase64: string | null;
  resources: Array<{ url: string; base64: string }>;
}

// Local adapters receive only the approved identity and input bytes, never the package script or a path.
export interface ForgeLocalExecution {
  validateLocal(approval: ForgeRunApproval, input: Buffer | null): void;
  executeLocal(approval: ForgeRunApproval, input: Buffer | null, signal: AbortSignal): Promise<string>;
}

export interface ForgeIsolatedBackend {
  execute(work: ForgeGuestWork, signal: AbortSignal): Promise<string>;
  /**
   * El backend mantiene el sistema de archivos, procesos, red y credenciales del
   * anfitrión fuera del invitado. Comprueba la compatibilidad del runtime, aplica
   * los límites en origen, entrega mensajes de operación en serie y termina el
   * invitado al abortar. Devuelve el JSON de un único mensaje result. El mediador
   * pertenece al backend de confianza.
   */
  executeModule?(
    work: ForgeIsolatedModuleWork,
    operation: (message: unknown) => Promise<ModuleHostOperationReply>,
    signal: AbortSignal,
  ): Promise<string>;
}

export interface ForgeIsolatedModuleWork {
  runtime: CapabilityRuntimeSpec;
  files: ReadonlyArray<{ path: string; base64: string }>;
  start: ModuleHostStartMessage;
  maxOutputBytes: number;
}

type ForgeSources = { packageBytes: Buffer; fileBytes: Buffer | null; checkSelection?: () => void };
type ForgeReadPermit = (capability: PolicyCapability, targetPath?: string) => Promise<void>;
type ForgePolicy = Pick<PolicyBrokerService, 'evaluateAccess' | 'getSnapshot'>;

export function readSelectedFile(path: string, projectRoot: string, allowedExtensions: string[], budget: number): Buffer {
  const checked = () => {
    const permitted = assertSafeForgePath(path, { mustExist: true, projectRoot, allowedExtensions });
    const actual = realpathSync.native(permitted);
    const suffix = relative(realpathSync.native(projectRoot), actual);
    if (!suffix || suffix === '..' || suffix.startsWith('..' + sep) || isAbsolute(suffix)) {
      throw new Error('[forge:file-scope] El destino real queda fuera del proyecto.');
    }
    return { actual, stat: lstatSync(actual, { bigint: true }) };
  };
  const before = checked();
  const descriptor = openSync(before.actual, 'r');
  try {
    const stat = fstatSync(descriptor, { bigint: true });
    const afterOpen = checked();
    if (before.actual !== afterOpen.actual || !stat.isFile() || stat.ino === 0n || stat.nlink !== 1n ||
        [before.stat, afterOpen.stat].some(file => !file.isFile() || file.nlink !== 1n || file.dev !== stat.dev || file.ino !== stat.ino)) {
      throw new Error('[forge:file-changed] La identidad del archivo cambió durante la apertura.');
    }
    if (stat.size > BigInt(budget)) throw new Error('[forge:file-size] Se excedió el tamaño permitido.');
    const size = Number(stat.size);
    const bytes = Buffer.alloc(size + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(descriptor, bytes, length, bytes.length - length, null);
      if (!count) break;
      length += count;
    }
    const end = fstatSync(descriptor, { bigint: true });
    if (length !== size || end.mtimeNs !== stat.mtimeNs || end.nlink !== 1n) {
      throw new Error('[forge:file-changed] El archivo cambió durante la lectura.');
    }
    return bytes.subarray(0, length);
  } finally {
    closeSync(descriptor);
  }
}

export function parseForgePackage(bytes: Buffer) {
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new Error('[forge:package] El archivo del paquete debe estar en UTF-8.'); }
  const definition: unknown = JSON.parse(text);
  if (!definition || typeof definition !== 'object' || Array.isArray(definition)) {
    throw new Error('[forge:package] Se esperaba un paquete FORJA en JSON.');
  }
  const { schemaVersion, id, version, script, sources = [] } = definition as Record<string, unknown>;
  if (schemaVersion !== 1 || typeof id !== 'string' || !/^[a-z0-9][a-z0-9.-]{0,63}$/.test(id) ||
      typeof version !== 'string' || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version) ||
      typeof script !== 'string' || !script.trim() || script.includes('\0') || !Array.isArray(sources) || sources.length > 3 ||
      Object.keys(definition).some(key => !['schemaVersion', 'id', 'version', 'script', 'sources'].includes(key))) {
    throw new Error('[forge:package] El manifiesto FORJA v1 no es válido.');
  }
  const resources = sources.map((source: unknown) => {
    if (!source || typeof source !== 'object' || Array.isArray(source) || !('sha256' in source) ||
        typeof source.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(source.sha256)) {
      throw new Error('[forge:source-sha256] Cada fuente requiere una huella SHA-256 de 64 dígitos hexadecimales.');
    }
    if (!('url' in source) || typeof source.url !== 'string' || source.url.length > 1024 || /[\u0000-\u0020\u007F]/.test(source.url) ||
        Object.keys(source).some(key => key !== 'url' && key !== 'sha256')) {
      throw new Error('[forge:network-url] La fuente declarada no es válida.');
    }
    return { url: forgeResourceUrl(source.url).href, sha256: source.sha256.toLowerCase() };
  });
  if (new Set(resources.map(source => source.url)).size !== resources.length) throw new Error('[forge:network-url] Hay fuentes duplicadas.');
  // El esquema ya acota la estructura a la raíz y pares url/sha256.
  // JSON.parse conserva solo la última aparición incluso en claves con escapes.
  const members = text.match(/"(?:[^"\\]|\\.)*"\s*:?/g)?.filter(token => token.endsWith(':')).length;
  if (members !== Object.keys(definition).length + resources.length * 2) {
    throw new Error('[forge:package] El paquete contiene campos repetidos.');
  }
  return { id, version, script, sources: resources };
}

export class ForgeIsolatedExecutor {
  private readonly policy: ForgePolicy;
  private readonly backend: ForgeIsolatedBackend | ForgeLocalExecution;
  private readonly download?: ForgeDownload;
  private readonly verifyExecution?: (summary: ForgeRunApproval) => string;

  constructor(policy: ForgePolicy, backend: ForgeIsolatedBackend | ForgeLocalExecution, download?: ForgeDownload,
    verifyExecution?: (summary: ForgeRunApproval) => string) {
    this.policy = policy;
    this.backend = backend;
    this.download = download;
    this.verifyExecution = verifyExecution;
  }

  async run(
    input: ForgeIsolatedRequest,
    approve: (summary: ForgeRunApproval) => Promise<boolean>,
    userSignal: AbortSignal,
    assertContext?: () => void,
  ): Promise<{ packageSha256: string; stdout: string }> {
    userSignal.throwIfAborted();
    if (!input.projectId.trim() || input.projectId === 'global' || !input.projectRoot) {
      throw new Error('[forge:project] La ejecución requiere un proyecto registrado.');
    }
    const { projectRoot } = input;
    return this.execute(input.projectId, approve, userSignal, async (requirePermission, recheck) => {
      assertContext?.();
      const pathFor = (path: string, allowedExtensions: string[]) => assertSafeForgePath(path, {
        mustExist: true, projectRoot, allowedExtensions,
      });
      const packagePath = pathFor(input.packagePath, ['.json']);
      const extensions = 'executeLocal' in this.backend ? ['.csv'] : ['.txt', '.json', '.csv', '.bin'];
      const inputPath = input.inputPath ? pathFor(input.inputPath, extensions) : null;
      await requirePermission('file-read', packagePath);
      if (inputPath) await requirePermission('file-read', inputPath);
      await recheck();
      userSignal.throwIfAborted();
      assertContext?.();
      const packageBytes = readSelectedFile(packagePath, projectRoot, ['.json'], 256 * 1024);
      if (input.expectedPackageSha256 !== undefined && sha256Buffer(packageBytes) !== input.expectedPackageSha256) {
        throw new Error('[forge:review] El paquete cambió desde la revisión. Revisa la nueva versión antes de probarla.');
      }
      const limit = 'executeLocal' in this.backend ? 65536 : 1024 * 1024;
      const readInput = () => inputPath ? readSelectedFile(inputPath, projectRoot, extensions, limit) : null;
      const fileBytes = readInput();
      const checkSelection = () => {
        assertContext?.();
        if (!packageBytes.equals(readSelectedFile(packagePath, projectRoot, ['.json'], 256 * 1024)) ||
            (fileBytes && !fileBytes.equals(readInput()!))) {
          throw new Error('[forge:review] Cambió el paquete o la entrada. Revisa los archivos y vuelve a intentarlo.');
        }
      };
      return { packageBytes, fileBytes, checkSelection };
    });
  }

  // Only the host catalog supplies these bytes. The agent API accepts text and has no path or script parameter.
  async runBundled(
    projectId: string, packageBytes: Buffer, input: Buffer,
    approve: (summary: ForgeRunApproval) => Promise<boolean>, signal: AbortSignal,
  ): Promise<{ packageSha256: string; stdout: string }> {
    if (!projectId.trim() || projectId === 'global' || packageBytes.length > 256 * 1024 || input.length > 8192) {
      throw new Error('[forge:catalog-input] Proyecto o tamaño de entrada no válido.');
    }
    const snapshot = { packageBytes: Buffer.from(packageBytes), fileBytes: Buffer.from(input) };
    return this.execute(projectId, approve, signal, async () => snapshot);
  }

  private async execute(
    projectId: string, approve: (summary: ForgeRunApproval) => Promise<boolean>, userSignal: AbortSignal,
    load: (permit: ForgeReadPermit, recheck: () => Promise<void>) => Promise<ForgeSources>,
  ): Promise<{ packageSha256: string; stdout: string }> {
    const grantIds = new Set<string>();
    const requirePermission = async (capability: PolicyCapability, targetPath?: string) => {
      userSignal.throwIfAborted();
      const decision = await this.policy.evaluateAccess({ projectId, agentId: 'forja', capability, targetPath });
      if (!decision.allowed || !decision.grantId) throw new Error(`[forge:permission] FORJA carece de permiso ${capability} para este proyecto y alcance.`);
      grantIds.add(decision.grantId);
    };
    await requirePermission('child-process');

    let recheckSignature: (() => void) | undefined;
    const assertGrants = async () => {
      const snapshot = await this.policy.getSnapshot();
      if ([...grantIds].some(id => !snapshot.grants.some(grant => grant.id === id && grant.status === 'active' &&
          grant.agentId === 'forja' && (grant.projectId === projectId || grant.projectId === 'global')))) {
        throw new Error('[forge:revoked] Se revocó un permiso de la ejecución.');
      }
      recheckSignature?.();
    };
    await assertGrants();
    userSignal.throwIfAborted();
    const { packageBytes, fileBytes, checkSelection } = await load(requirePermission, assertGrants);
    userSignal.throwIfAborted();
    const definition = parseForgePackage(packageBytes);
    const urls = definition.sources.map(source => source.url);
    if ('executeLocal' in this.backend && urls.length) {
      throw new Error('[forge:local-unsupported] El adaptador local no admite descargas. No se consultó ninguna fuente.');
    }
    if (urls.length) await requirePermission('network');

    const revocation = new AbortController();
    const signal = AbortSignal.any([userSignal, revocation.signal]);
    const watcher = setInterval(() => {
      void assertGrants().catch(error => revocation.abort(error));
    }, 250);
    try {
      const packageSha256 = sha256Buffer(packageBytes);
      await assertGrants();
      const summary: ForgeRunApproval = {
        projectId, packageId: definition.id, version: definition.version, packageSha256,
        inputSha256: fileBytes ? sha256Buffer(fileBytes) : null, sources: structuredClone(definition.sources),
      };
      if ('executeLocal' in this.backend) this.backend.validateLocal(summary, fileBytes);
      const verifyExecution = this.verifyExecution;
      if (!verifyExecution) throw new Error('[forge:verification] No hay un verificador de confianza para ejecutar este paquete.');
      const signature = verifyExecution(summary);
      if (!signature) throw new Error('[forge:verification] No se pudo confirmar la firma de este paquete.');
      recheckSignature = () => {
        if (signature !== verifyExecution(summary)) throw new Error('[forge:revoked] Cambió la firma de esta ejecución.');
      };
      if (!await approve(structuredClone(summary))) throw new Error('[forge:approval] El usuario no aprobó la ejecución exacta.');
      signal.throwIfAborted();
      await assertGrants();

      if ('executeLocal' in this.backend) {
        signal.throwIfAborted();
        checkSelection?.();
        const stdout = await this.backend.executeLocal(summary, fileBytes, signal);
        signal.throwIfAborted();
        await assertGrants();
        checkSelection?.();
        signal.throwIfAborted();
        return { packageSha256, stdout };
      }

      const resources: ForgeGuestWork['resources'] = [];
      for (const { url, sha256 } of definition.sources) {
        await assertGrants();
        const bytes = await downloadApprovedForgeResource(url, urls, signal, this.download);
        if (sha256Buffer(bytes) !== sha256) {
          throw new Error('[forge:source-integrity] El contenido descargado difiere de la huella SHA-256 aprobada.');
        }
        resources.push({ url, base64: bytes.toString('base64') });
      }
      await assertGrants();
      signal.throwIfAborted();
      const stdout = await this.backend.execute({ script: definition.script, inputBase64: fileBytes?.toString('base64') ?? null, resources }, signal);
      signal.throwIfAborted();
      await assertGrants();
      signal.throwIfAborted();
      return { packageSha256, stdout };
    } finally {
      clearInterval(watcher);
    }
  }
}
