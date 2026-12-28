import { assertNoSymlinkSegments, executablePathDirectories, isLocalAbsolutePath, resolveAgyExecutable, resolveCodexExecutable } from './security-primitives.ts';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { accessSync, constants, closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { redactSensitiveValue, verifyNoKnownSensitivePatterns, assertOutputPathOutsideDataRoot, PRIVACY_PATTERNS_DISCLAIMER } from './privacy-redaction.ts';
import { selectPortableMemory } from './context-memory-service.ts';
import { importedMemoryAuthority } from '../../contracts/src/context-memory.ts';
import {
  authorizedRepairActionIds,
  diagnosticsPortableSchemaVersion,
  DiagnosticsPortableError,
  type DiagnosticRepairStep,
  type AuthorizedRepairReceipt,
  type DiagnosticsPortableLocalApi,
  type DiagnosticsPortableSnapshot,
  type DiagnosticToolId,
  type EncryptedPortableBundle,
  type ExecuteAuthorizedRepairActionInput,
  type ExportEncryptedPortableBundleInput,
  type ExportEncryptedPortableBundleResult,
  type ExportPortableBundleInput,
  type ExportPortableBundleResult,
  type GlobalShortcutStatus,
  type IntegrationDiagnosticReport,
  type IntegrationHealthStatus,
  type ImportPortableBundleInput,
  type ImportPortableBundleResult,
  type PortableBundle,
  type PortableBundleSecretHit,
  type PortableBundleSections,
  type PortableDataInventory,
  type PortableBundleVerificationResult,
  type PortableExportRecord,
  type PortableImportPreview,
  type PortableInspectionOptions,
  type PortableRevalidationItem,
  type RunIntegrationDiagnosticsInput,
  type StoreDiagnosticEntry,
  type ToolDiagnosticEntry,
} from '../../contracts/src/diagnostics-portable.ts';
import { assertPlainDirectory, assertPlainFile, writeProjectState } from '../../storage/src/acp-workspace-store.ts';
import { readPossiblyEncryptedJsonFile, type StoreSecretCipher } from '../../storage/src/store-security.ts';

const STATE_FORMAT = 'arconte-diagnostics-portable' as const;
const BUNDLE_FORMAT = 'arconte-portable-bundle' as const;
const ENCRYPTED_BUNDLE_FORMAT = 'arconte-encrypted-portable-bundle' as const;
const MAX_RECENT_EXPORTS = 30;
const SQLITE_MAGIC = 'SQLite format 3\0';

interface PersistedDiagnosticsState {
  format: typeof STATE_FORMAT;
  version: 1;
  updatedAt: string | null;
  lastDiagnostics: IntegrationDiagnosticReport | null;
  recentExports: PortableExportRecord[];
}

export interface ToolProbeOverride {
  status?: IntegrationHealthStatus;
  executablePath?: string | null;
  version?: string | null;
  detail?: string;
  repairSteps?: string[];
}

export interface DiagnosticsPortableServiceOptions {
  pathEnv?: string;
  homeDir?: string;
  localAppData?: string;
  appData?: string;
  defaultRepoRoot?: string;
  probeTool?: (
    toolId: DiagnosticToolId,
    detectedPath: string | null,
  ) => ToolProbeOverride | null | Promise<ToolProbeOverride | null>;
  getGlobalShortcutStatus?: () => GlobalShortcutStatus | Promise<GlobalShortcutStatus>;
  now?: () => Date;
  // El anfitrión debe comprobar la autorización interactiva para esta operación local.
  authorizeRepair?: (input: ExecuteAuthorizedRepairActionInput) => boolean | Promise<boolean>;
  /** Cifrador opcional para inspeccionar y exportar almacenes cifrados en reposo (enc:v1). */
  cipher?: StoreSecretCipher;
}

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function requirePassphrase(passphrase: unknown): string {
  if (typeof passphrase !== 'string') {
    throw new DiagnosticsPortableError('invalid-input', 'Se requiere una frase de paso.');
  }
  const normalized = passphrase.normalize('NFC');
  if ([...normalized].filter(c => !/[\s\p{C}]/u.test(c)).length < 12) {
    throw new DiagnosticsPortableError('invalid-input', 'La frase de paso requiere al menos 12 caracteres visibles.');
  }
  return normalized;
}

const KDF_PARAMS = { N: 32768, r: 8, p: 1 } as const;
const ENCRYPTED_BUNDLE_VERSION_LEGACY = 1 as const;
const ENCRYPTED_BUNDLE_VERSION_AAD = 2 as const;
type EncryptedEnvelopeRecord = Omit<EncryptedPortableBundle, 'schemaVersion'> & {
  schemaVersion: typeof ENCRYPTED_BUNDLE_VERSION_LEGACY | typeof ENCRYPTED_BUNDLE_VERSION_AAD;
};

function buildEncryptedEnvelopeAad(header: {
  format: typeof ENCRYPTED_BUNDLE_FORMAT;
  schemaVersion: typeof ENCRYPTED_BUNDLE_VERSION_AAD;
  kdf: 'scrypt';
  cipher: 'aes-256-gcm';
  kdfParams: { N: number; r: number; p: number };
  salt: string;
  iv: string;
  bundleSha256: string;
}): Buffer {
  return Buffer.from(
    JSON.stringify({
      format: header.format,
      schemaVersion: header.schemaVersion,
      kdf: header.kdf,
      cipher: header.cipher,
      kdfParams: {
        N: header.kdfParams.N,
        r: header.kdfParams.r,
        p: header.kdfParams.p,
      },
      salt: header.salt,
      iv: header.iv,
      bundleSha256: header.bundleSha256,
    }),
    'utf8',
  );
}

function validateKdfParams(params: EncryptedPortableBundle['kdfParams'] | undefined): EncryptedPortableBundle['kdfParams'] {
  if (!params || !Number.isInteger(params.N) || params.N < 16384 || params.N > 65536 ||
      (params.N & (params.N - 1)) !== 0 || !Number.isInteger(params.r) || params.r < 1 || params.r > 8 ||
      !Number.isInteger(params.p) || params.p < 1 || params.p > 2) {
    throw new DiagnosticsPortableError('invalid-input', 'Parámetros scrypt incompatibles o inseguros.');
  }
  return { N: params.N, r: params.r, p: params.p };
}

function decodeBase64(value: unknown, length?: number): Buffer {
  if (typeof value === 'string') {
    const bytes = Buffer.from(value, 'base64');
    if (bytes.length > 0 && (length === undefined || bytes.length === length) && bytes.toString('base64') === value) {
      return bytes;
    }
  }
  throw new DiagnosticsPortableError('invalid-input', 'Codificación del paquete cifrado incompatible.');
}

function decryptBundle(envelope: Partial<EncryptedEnvelopeRecord>, passphrase: unknown): unknown {
  const normalized = requirePassphrase(passphrase);
  const kdfParams = validateKdfParams(envelope.kdfParams);
  if ((envelope.schemaVersion !== ENCRYPTED_BUNDLE_VERSION_LEGACY && envelope.schemaVersion !== ENCRYPTED_BUNDLE_VERSION_AAD) ||
      envelope.kdf !== 'scrypt' || envelope.cipher !== 'aes-256-gcm') {
    throw new DiagnosticsPortableError('invalid-input', 'Formato de cifrado incompatible.');
  }
  const salt = decodeBase64(envelope.salt, 16);
  const iv = decodeBase64(envelope.iv, 12);
  const authTag = decodeBase64(envelope.authTag, 16);
  const ciphertext = decodeBase64(envelope.ciphertext);
  if (sha256(ciphertext) !== envelope.ciphertextSha256) {
    throw new DiagnosticsPortableError('security-violation', 'El hash ciphertextSha256 no coincide.');
  }
  if (envelope.schemaVersion === ENCRYPTED_BUNDLE_VERSION_AAD &&
      (typeof envelope.bundleSha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(envelope.bundleSha256))) {
    throw new DiagnosticsPortableError('invalid-input', 'Cabecera de paquete cifrado v2 inválida.');
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', scryptSync(normalized, salt, 32, { ...kdfParams, maxmem: 128 * 1024 * 1024 }), iv, { authTagLength: 16 });
    if (envelope.schemaVersion === ENCRYPTED_BUNDLE_VERSION_AAD) {
      decipher.setAAD(buildEncryptedEnvelopeAad({
        format: ENCRYPTED_BUNDLE_FORMAT,
        schemaVersion: ENCRYPTED_BUNDLE_VERSION_AAD,
        kdf: 'scrypt',
        cipher: 'aes-256-gcm',
        kdfParams,
        salt: envelope.salt!,
        iv: envelope.iv!,
        bundleSha256: envelope.bundleSha256!,
      }));
    }
    decipher.setAuthTag(authTag);
    return JSON.parse(Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8'));
  } catch {
    throw new DiagnosticsPortableError('security-violation', 'No se pudo autenticar o descifrar el paquete portable.');
  }
}

function assertSafeDiagnosticPath(path: string): void {
  try {
    assertNoSymlinkSegments(path, { allowMissingSuffix: true });
  } catch {
    throw new DiagnosticsPortableError('unsafe-source', 'No se permiten enlaces simbólicos o junctions en la ruta.');
  }
}

function readJsonStoreSafe(filePath: string, cipher?: StoreSecretCipher): Record<string, unknown> | null {
  assertSafeDiagnosticPath(filePath);
  if (!existsSync(filePath)) return null;
  const { raw } = readPossiblyEncryptedJsonFile(filePath, { cipher });
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  return parsed as Record<string, unknown>;
}

// Verifica tanto el sobre como el contenido descifrado antes de otros recorridos recursivos.
function assertPortableStructure(input: unknown): void {
  const pending: { value: unknown; depth: number }[] = [{ value: input, depth: 0 }];
  while (pending.length) {
    const { value, depth } = pending.pop()!;
    if (depth > 100) throw new DiagnosticsPortableError('invalid-input', 'Paquete con anidamiento excesivo.');
    if (value && typeof value === 'object') {
      for (const [key, entry] of Object.entries(value)) {
        if (key === 'policyGrants' || key === 'policyWorkflows') {
          throw new DiagnosticsPortableError('security-violation', 'El paquete contiene permisos de origen prohibidos.');
        }
        pending.push({ value: entry, depth: depth + 1 });
      }
    }
  }
}

function portableBundlePayload(bundle: Omit<PortableBundle, 'bundleSha256'>): Omit<PortableBundle, 'bundleSha256'> {
  return {
    format: bundle.format,
    schemaVersion: bundle.schemaVersion,
    exportedAt: bundle.exportedAt,
    projectId: bundle.projectId,
    projectName: bundle.projectName,
    authority: bundle.authority,
    redactionCount: bundle.redactionCount,
    redactionSummary: bundle.redactionSummary,
    sections: bundle.sections,
    inventory: bundle.inventory,
  };
}

function computeBundleSha256(bundle: Omit<PortableBundle, 'bundleSha256'>): string {
  return sha256(JSON.stringify(portableBundlePayload(bundle)));
}

const INVENTORY_STORES: Record<keyof PortableBundleSections, string> = {
  acpProjects: 'acp/workspace-v1.json', acpTasks: 'acp/workspace-v1.json',
  codexRuns: 'codex/project-runs-v1.json', cliAgentRuns: 'cli-agents/project-runs-v1.json',
  contextConversations: 'context-memory/context-memory-v1.json',
  workflowStudioRuns: 'workflows/workflow-studio-v1.json', deliverables: 'deliverables/deliverables-v1.json',
  profileAssignments: 'governance/profiles-security-v1.json', demonstrations: 'governance/profiles-security-v1.json',
  qaPlans: 'qa/qa-factory-v1.json', workQueueItems: 'work-queue/work-queue-v1.json',
};
const INVENTORY_EXCLUDED = [
  { category: 'policyGrants', reason: 'Los permisos requieren nueva autorización.' },
  { category: 'policyWorkflows', reason: 'Las políticas requieren nueva validación.' },
  { category: 'credentials/tokens', reason: 'Las credenciales no son portables.' },
  { category: 'SQLite', reason: 'Las bases SQLite no se incluyen.' },
  { category: 'externalSessions', reason: 'Las sesiones externas requieren nueva autenticación.' },
];

function createInventory(sections: PortableBundleSections): PortableDataInventory {
  return {
    included: (Object.keys(INVENTORY_STORES) as (keyof PortableBundleSections)[]).map(section => {
      const serialized = JSON.stringify(sections[section]);
      return { section, sourceStore: INVENTORY_STORES[section], itemCount: sections[section].length,
        byteSize: Buffer.byteLength(serialized, 'utf8'), sha256: sha256(serialized) };
    }),
    excluded: INVENTORY_EXCLUDED.map(entry => ({ ...entry })),
  };
}

function inventoryIsValid(inventory: unknown, sections: PortableBundleSections): boolean {
  if (!inventory || typeof inventory !== 'object' || Array.isArray(inventory)) return false;
  const value = inventory as Partial<PortableDataInventory>;
  if (!Array.isArray(value.included) || !Array.isArray(value.excluded)) return false;
  const expected = createInventory(sections);
  if (value.included.length !== expected.included.length || value.excluded.length !== expected.excluded.length) return false;
  return expected.included.every(entry => {
    const matches = value.included!.filter(item => item && typeof item === 'object' && item.section === entry.section);
    const item = matches[0];
    return matches.length === 1 && item!.sourceStore === entry.sourceStore && item!.itemCount === entry.itemCount &&
      item!.byteSize === entry.byteSize && item!.sha256 === entry.sha256;
  }) && expected.excluded.every(entry => {
    const matches = value.excluded!.filter(item => item && typeof item === 'object' && item.category === entry.category);
    return matches.length === 1 && typeof matches[0]!.reason === 'string' && matches[0]!.reason.trim().length > 0;
  });
}

function countSections(sections: PortableBundleSections): Record<string, number> {
  return Object.fromEntries(Object.entries(sections).map(([name, items]) => [name, Array.isArray(items) ? items.length : 0]));
}

function emptySections(): PortableBundleSections {
  return {
    acpProjects: [],
    acpTasks: [],
    codexRuns: [],
    cliAgentRuns: [],
    contextConversations: [],
    workflowStudioRuns: [],
    deliverables: [],
    profileAssignments: [],
    demonstrations: [],
    qaPlans: [],
    workQueueItems: [],
  };
}

function arrayOfProjectMatches(
  raw: unknown,
  predicate: (entry: Record<string, unknown>) => boolean,
): unknown[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(item => Boolean(item && typeof item === 'object' && !Array.isArray(item) && predicate(item as Record<string, unknown>)));
}

export class DiagnosticsPortableService implements DiagnosticsPortableLocalApi {
  readonly dataRoot: string;
  readonly governanceDir: string;
  readonly statePath: string;
  private readonly options: DiagnosticsPortableServiceOptions;

  constructor(dataRoot: string, options: DiagnosticsPortableServiceOptions = {}) {
    if (!isLocalAbsolutePath(dataRoot)) {
      throw new DiagnosticsPortableError(
        'invalid-input',
        'DiagnosticsPortableService requiere una ruta dataRoot absoluta.',
      );
    }
    this.dataRoot = resolve(dataRoot);
    this.governanceDir = join(this.dataRoot, 'governance');
    this.statePath = join(this.governanceDir, 'diagnostics-portable-v1.json');
    this.options = options;
  }

  private nowIso(): string {
    return (this.options.now ? this.options.now() : new Date()).toISOString();
  }

  private defaultState(): PersistedDiagnosticsState {
    return {
      format: STATE_FORMAT,
      version: 1,
      updatedAt: null,
      lastDiagnostics: null,
      recentExports: [],
    };
  }

  private loadState(): PersistedDiagnosticsState {
    assertPlainDirectory(this.dataRoot);
    if (!existsSync(this.governanceDir)) return this.defaultState();
    assertPlainDirectory(this.governanceDir);
    if (!existsSync(this.statePath)) return this.defaultState();
    assertPlainFile(this.statePath);

    const stateJson = readFileSync(this.statePath, 'utf8');
    let parsed: unknown;
    try {
      parsed = JSON.parse(stateJson);
    } catch (error) {
      throw new DiagnosticsPortableError(
        'incompatible-store',
        `Estado de diagnóstico portable ilegible: ${error instanceof Error ? error.message : 'JSON inválido'}.`,
      );
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new DiagnosticsPortableError('incompatible-store', 'Estado de diagnóstico portable incompatible.');
    }
    const candidate = parsed as Partial<PersistedDiagnosticsState>;
    if (candidate.format !== STATE_FORMAT || candidate.version !== 1 || !Array.isArray(candidate.recentExports)) {
      throw new DiagnosticsPortableError('incompatible-store', 'Formato de diagnóstico portable incompatible.');
    }
    return {
      format: STATE_FORMAT,
      version: 1,
      updatedAt: typeof candidate.updatedAt === 'string' ? candidate.updatedAt : null,
      lastDiagnostics: candidate.lastDiagnostics ?? null,
      recentExports: candidate.recentExports,
    };
  }

  private saveState(state: PersistedDiagnosticsState): void {
    assertPlainDirectory(this.dataRoot);
    mkdirSync(this.governanceDir, { recursive: true });
    assertPlainDirectory(this.governanceDir);
    if (state.recentExports.length > MAX_RECENT_EXPORTS) {
      state.recentExports = state.recentExports.slice(state.recentExports.length - MAX_RECENT_EXPORTS);
    }
    state.updatedAt = this.nowIso();
    writeProjectState(this.statePath, state);
  }

  async getSnapshot(): Promise<DiagnosticsPortableSnapshot> {
    const state = this.loadState();
    const globalShortcut = this.options.getGlobalShortcutStatus
      ? await Promise.resolve(this.options.getGlobalShortcutStatus())
      : null;
    return {
      schemaVersion: diagnosticsPortableSchemaVersion,
      statePath: this.statePath,
      updatedAt: state.updatedAt,
      lastDiagnostics: state.lastDiagnostics,
      recentExports: [...state.recentExports],
      globalShortcut,
    };
  }

  private async inspectTools(): Promise<ToolDiagnosticEntry[]> {
    const pathEnv = this.options.pathEnv ?? process.env.PATH ?? '';
    const home = this.options.homeDir ?? homedir();
    const localAppData = this.options.localAppData ?? process.env.LOCALAPPDATA ?? '';
    const appData = this.options.appData ?? process.env.APPDATA ?? '';

    const pathDirs = executablePathDirectories(pathEnv);
    const env = this.options.pathEnv === undefined
      ? { ...process.env, LOCALAPPDATA: localAppData, PATH: pathEnv }
      : { LOCALAPPDATA: localAppData, PATH: pathEnv };
    const resolvedTools: Partial<Record<DiagnosticToolId, string | null>> = {
      'codex.exe': resolveCodexExecutable({ homeDir: home, env, requireExisting: true }),
      'agy.exe': resolveAgyExecutable({ env }),
    };

    const specs: readonly {
      id: DiagnosticToolId;
      names: readonly string[];
      extraDirs: readonly string[];
      missingRepair: string;
      unverifiedDetail: string;
    }[] = [
      {
        id: 'codex.exe',
        names: ['codex.exe'],
        extraDirs: isLocalAbsolutePath(localAppData) ? [join(localAppData, 'Programs', 'OpenAI', 'Codex', 'bin')] : [],
        missingRepair: 'Instala Codex CLI oficial y asegúrate de tener codex.exe en PATH o en %LOCALAPPDATA%\\Programs\\OpenAI\\Codex\\bin.',
        unverifiedDetail: 'Ejecutable codex localizado en disco; falta verificar sesión o respuesta viva en el cliente oficial.',
      },
      {
        id: 'claude.exe',
        names: ['claude.exe', 'claude.cmd'],
        extraDirs: isLocalAbsolutePath(home) ? [join(home, '.local', 'bin')] : [],
        missingRepair: 'Instala Claude Code CLI oficial en ~/.local/bin o en PATH e inicia sesión desde su cliente.',
        unverifiedDetail: 'Ejecutable claude localizado; la sesión y cuota deben comprobarse desde el cliente oficial.',
      },
      {
        id: 'opencode.exe',
        names: ['opencode.exe', 'opencode.cmd'],
        extraDirs: isLocalAbsolutePath(appData) ? [join(appData, 'npm', 'node_modules', '@opencode', 'cli', 'bin'), join(appData, 'npm')] : [],
        missingRepair: 'Instala OpenCode CLI si deseas delegar modelos OpenCode/Kimi/DeepSeek.',
        unverifiedDetail: 'Ejecutable OpenCode localizado sin verificación de proveedores en vivo.',
      },
      {
        id: 'gemini',
        names: ['gemini.cmd', 'gemini.exe', 'gemini'],
        extraDirs: isLocalAbsolutePath(appData) ? [join(appData, 'npm')] : [],
        missingRepair: 'Instala Gemini CLI oficial en PATH o %APPDATA%\\npm si utilizas tareas con Gemini CLI.',
        unverifiedDetail: 'Ejecutable Gemini CLI localizado; requiere validación de sesión del usuario.',
      },
      {
        id: 'agy.exe',
        names: ['agy.exe'],
        extraDirs: isLocalAbsolutePath(localAppData)
          ? [join(localAppData, 'agy', 'bin'), join(localAppData, 'Programs', 'Antigravity', 'bin')]
          : [],
        missingRepair: 'Verifica la instalación local de Antigravity CLI (agy.exe) si vas a enlazar tareas ACP nativas.',
        unverifiedDetail: 'Ejecutable agy.exe localizado en disco sin prueba de arranque ACP activa.',
      },
      {
        id: 'node',
        names: ['node.exe', 'node'],
        extraDirs: this.options.pathEnv === undefined ? [dirname(process.execPath)] : [],
        missingRepair: 'Instala Node.js >= 24.14.0 LTS y agrega su carpeta al PATH del sistema.',
        unverifiedDetail: 'Node.js localizado.',
      },
      {
        id: 'git',
        names: ['git.exe', 'git'],
        extraDirs: [],
        missingRepair: 'Instala Git para Windows y agrega git.exe al PATH para inspección y worktrees.',
        unverifiedDetail: 'Git localizado en PATH; no se modifican repositorios durante el diagnóstico.',
      },
    ];

    const entries: ToolDiagnosticEntry[] = [];
    for (const spec of specs) {
      let detectedPath = resolvedTools[spec.id] || null;
      let symlinkRejectedPath: string | null = null;

      for (const dir of [...spec.extraDirs, ...pathDirs]) {
        if (detectedPath) break;
        for (const name of spec.names) {
          const candidate = join(dir, name);
          let candidateStat;
          try {
            candidateStat = lstatSync(candidate, { throwIfNoEntry: false });
          } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EACCES' || code === 'EPERM') continue;
            throw error;
          }
          if (!candidateStat) continue;
          try {
            assertNoSymlinkSegments(candidate);
            // Only the native resolver can accept a managed Codex or Antigravity executable.
            if (!(spec.id in resolvedTools) && candidateStat.isFile()) {
              detectedPath = resolve(candidate);
              break;
            }
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
          }
          symlinkRejectedPath ??= candidate;
        }
        if (detectedPath) break;
      }

      let status: IntegrationHealthStatus;
      let version: string | null = null;
      let detail: string;
      let repairSteps: string[] = [];

      if (detectedPath) {
        if (spec.id === 'node' && resolve(detectedPath) === resolve(process.execPath)) {
          status = 'verified';
          version = process.versions.node;
          detail = `Node.js v${version} verificado en ejecución (${detectedPath}).`;
        } else {
          status = 'available-unverified';
          detail = spec.unverifiedDetail;
          repairSteps = [
            `Comprueba la sesión y versión de ${spec.id} directamente desde su cliente oficial (sin modificar configuraciones externas).`,
          ];
        }
      } else if (symlinkRejectedPath) {
        status = 'degraded';
        detail = `Se encontró un enlace simbólico o entrada no verificable para ${spec.id} en ${symlinkRejectedPath}.`;
        repairSteps = [`Reemplaza el enlace en ${symlinkRejectedPath} por el binario oficial instalado.`];
      } else {
        status = 'unavailable';
        detail = `${spec.id} no se localizó en PATH ni en rutas estándar.`;
        repairSteps = [spec.missingRepair];
      }

      if (this.options.probeTool) {
        const override = await Promise.resolve(this.options.probeTool(spec.id, detectedPath));
        if (override) {
          if (override.status) status = override.status;
          if (override.executablePath !== undefined) detectedPath = override.executablePath;
          if (override.version !== undefined) version = override.version;
          if (override.detail !== undefined) detail = override.detail;
          if (override.repairSteps !== undefined) repairSteps = [...override.repairSteps];
        }
      }

      entries.push({
        id: spec.id,
        executableName: spec.id,
        status,
        executablePath: detectedPath,
        version,
        detail,
        repairSteps,
      });
    }
    return entries;
  }

  private inspectStores(targetStoreId?: string): StoreDiagnosticEntry[] {
    const storeSpecs: readonly {
      id: string;
      relativePath: string;
      aliases?: readonly string[];
      kind: 'sqlite' | 'json';
    }[] = [
      { id: 'tasks-db', relativePath: 'arconte.sqlite', kind: 'sqlite' },
      { id: 'organization-db', relativePath: 'organization.sqlite', kind: 'sqlite' },
      { id: 'context-memory', relativePath: 'context-memory/context-memory-v1.json', kind: 'json' },
      {
        id: 'policy-broker',
        relativePath: 'governance/policy-broker-v1.json',
        aliases: ['policy/policy-broker-v1.json'],
        kind: 'json',
      },
      {
        id: 'forge',
        relativePath: 'forge/forge-v1.json',
        aliases: ['forge/forge-state-v1.json'],
        kind: 'json',
      },
      { id: 'workflow-studio', relativePath: 'workflows/workflow-studio-v1.json', kind: 'json' },
      { id: 'deliverables', relativePath: 'deliverables/deliverables-v1.json', kind: 'json' },
      { id: 'profiles-security', relativePath: 'governance/profiles-security-v1.json', kind: 'json' },
    ];

    const results: StoreDiagnosticEntry[] = [];
    for (const spec of storeSpecs) {
      if (targetStoreId !== undefined && targetStoreId !== spec.id) continue;
      const candidates = [spec.relativePath, ...(spec.aliases ?? [])];
      let chosenRel = spec.relativePath;
      let chosenAbs = join(this.dataRoot, spec.relativePath);
      let hasEntry = false;
      for (const rel of candidates) {
        const abs = join(this.dataRoot, rel);
        try {
          assertNoSymlinkSegments(abs);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
          // Report unsafe or inaccessible entries as degraded in the check below.
        }
        chosenRel = rel;
        chosenAbs = abs;
        hasEntry = true;
        break;
      }

      if (!hasEntry) {
        results.push({
          id: spec.id,
          relativePath: spec.relativePath,
          resolvedPath: chosenAbs,
          present: false,
          sizeBytes: null,
          status: 'unavailable',
          detail: `Almacén aún no inicializado en ${spec.relativePath}.`,
          repairSteps: [`Abre o usa la función asociada (${spec.id}) para inicializar ${spec.relativePath} o restaura un respaldo.`],
        });
        continue;
      }

      try {
        assertNoSymlinkSegments(chosenAbs);
        const stat = lstatSync(chosenAbs);
        if (!stat.isFile() || stat.isSymbolicLink()) {
          throw new Error('Entrada no es un archivo regular.');
        }

        if (spec.kind === 'sqlite') {
          if (stat.size < 16) {
            throw new Error('Archivo SQLite truncado o vacío.');
          }
          const fd = openSync(chosenAbs, 'r');
          try {
            const header = Buffer.alloc(16);
            readSync(fd, header, 0, 16, 0);
            if (header.toString('utf8') !== SQLITE_MAGIC) {
              throw new Error('Cabecera SQLite inválida.');
            }
          } finally {
            closeSync(fd);
          }
        } else {
          const { raw } = readPossiblyEncryptedJsonFile(chosenAbs, { cipher: this.options.cipher });
          const parsed: unknown = JSON.parse(raw);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('Raíz JSON inválida.');
          }
        }

        results.push({
          id: spec.id,
          relativePath: chosenRel,
          resolvedPath: chosenAbs,
          present: true,
          sizeBytes: stat.size,
          status: 'verified',
          detail: `Almacén ${chosenRel} verificado en modo solo lectura (${stat.size} bytes).`,
          repairSteps: [],
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Error de integridad';
        results.push({
          id: spec.id,
          relativePath: chosenRel,
          resolvedPath: chosenAbs,
          present: true,
          sizeBytes: null,
          status: 'degraded',
          detail: `Almacén ${chosenRel} degradado o inseguro: ${message}`,
          repairSteps: [
            `No sobrescribas ${chosenRel}; inspecciona o restaura una copia verificada desde Continuidad (M6).`,
          ],
        });
      }
    }
    return results;
  }

  async runIntegrationDiagnostics(input: RunIntegrationDiagnosticsInput = {}): Promise<IntegrationDiagnosticReport> {
    let repoRoot: string | null = null;
    if (input.repoRoot !== undefined) {
      const trimmed = typeof input.repoRoot === 'string' ? input.repoRoot.trim() : '';
      if (typeof input.repoRoot !== 'string' || /[\0\r\n]/.test(input.repoRoot) || !isLocalAbsolutePath(trimmed)) {
        throw new DiagnosticsPortableError('invalid-input', 'repoRoot debe ser una ruta absoluta válida.');
      }
      repoRoot = resolve(trimmed);
      assertSafeDiagnosticPath(repoRoot);
      if (!existsSync(repoRoot)) {
        throw new DiagnosticsPortableError('not-found', `La ruta repoRoot no existe: ${repoRoot}`);
      }
      try {
        assertPlainDirectory(repoRoot);
      } catch (error) {
        throw new DiagnosticsPortableError(
          'unsafe-source',
          error instanceof Error ? error.message : 'repoRoot no es un directorio seguro.',
        );
      }
    } else if (this.options.defaultRepoRoot) {
      if (!isLocalAbsolutePath(this.options.defaultRepoRoot)) {
        throw new DiagnosticsPortableError('invalid-input', 'repoRoot debe ser una ruta absoluta válida.');
      }
      repoRoot = resolve(this.options.defaultRepoRoot);
    }

    assertPlainDirectory(this.dataRoot);
    const tools = await this.inspectTools();
    const stores = this.inspectStores();
    const globalShortcut = this.options.getGlobalShortcutStatus
      ? await Promise.resolve(this.options.getGlobalShortcutStatus())
      : null;

    const counts: Record<IntegrationHealthStatus, number> = {
      verified: 0,
      'available-unverified': 0,
      unavailable: 0,
      'needs-user-login': 0,
      degraded: 0,
    };
    const repairSteps: DiagnosticRepairStep[] = [];

    for (const item of [...tools, ...stores]) {
      counts[item.status] += 1;
      for (const instruction of item.repairSteps) {
        repairSteps.push({
          target: item.id,
          severity:
            item.status === 'degraded' || item.status === 'needs-user-login'
              ? 'action-required'
              : item.status === 'unavailable'
                ? 'warning'
                : 'info',
          instruction,
        });
      }
    }

    if (globalShortcut && !globalShortcut.registered) {
      repairSteps.push({
        target: `global-shortcut:${globalShortcut.accelerator}`,
        severity: 'warning',
        instruction: `El atajo global ${globalShortcut.accelerator} no pudo registrarse (${globalShortcut.detail}); verifica si otra aplicación lo ocupa.`,
      });
    }

    let overallStatus: IntegrationHealthStatus;
    if (counts.degraded > 0) overallStatus = 'degraded';
    else if (counts['needs-user-login'] > 0) overallStatus = 'needs-user-login';
    else if (counts.unavailable > 0 || counts['available-unverified'] > 0) overallStatus = 'available-unverified';
    else overallStatus = 'verified';

    const report: IntegrationDiagnosticReport = {
      schemaVersion: diagnosticsPortableSchemaVersion,
      checkedAt: this.nowIso(),
      readOnly: true,
      dataRoot: this.dataRoot,
      repoRoot,
      overallStatus,
      counts,
      tools,
      stores,
      globalShortcut,
      repairSteps,
      summary: `Alcance parcial: sesiones y permisos interactivos requieren validación externa. Diagnóstico de herramientas y almacenes (${overallStatus}): ${counts.verified} verificado(s), ${counts['available-unverified']} disponible(s) sin verificar, ${counts['needs-user-login']} requiere(n) login, ${counts.unavailable} ausente(s), ${counts.degraded} degradado(s).`,
    };

    const state = this.loadState();
    state.lastDiagnostics = report;
    this.saveState(state);
    return report;
  }

  private collectProjectSections(projectId: string): PortableBundleSections {
    const sections = emptySections();

    const acp = readJsonStoreSafe(join(this.dataRoot, 'acp', 'workspace-v1.json'), this.options.cipher);
    if (acp) {
      sections.acpProjects = arrayOfProjectMatches(acp.projects, e => e.id === projectId);
      sections.acpTasks = arrayOfProjectMatches(acp.tasks, e => e.projectId === projectId);
    }

    const codex = readJsonStoreSafe(join(this.dataRoot, 'codex', 'project-runs-v1.json'), this.options.cipher);
    if (codex) {
      sections.codexRuns = arrayOfProjectMatches(codex.runs, e => e.projectId === projectId);
    }

    const cliAgents = readJsonStoreSafe(join(this.dataRoot, 'cli-agents', 'project-runs-v1.json'), this.options.cipher);
    if (cliAgents) {
      sections.cliAgentRuns = arrayOfProjectMatches(cliAgents.runs, e => e.projectId === projectId);
    }

    const memory = readJsonStoreSafe(join(this.dataRoot, 'context-memory', 'context-memory-v1.json'), this.options.cipher);
    if (memory) sections.contextConversations = selectPortableMemory(memory, projectId);

    const wfStudio = readJsonStoreSafe(join(this.dataRoot, 'workflows', 'workflow-studio-v1.json'));
    if (wfStudio) {
      sections.workflowStudioRuns = arrayOfProjectMatches(wfStudio.runs, e => e.projectId === projectId);
    }

    const deliverables = readJsonStoreSafe(join(this.dataRoot, 'deliverables', 'deliverables-v1.json'));
    if (deliverables) {
      sections.deliverables = arrayOfProjectMatches(deliverables.deliverables, e => e.projectId === projectId);
    }

    const profiles = readJsonStoreSafe(join(this.dataRoot, 'governance', 'profiles-security-v1.json'));
    if (profiles) {
      sections.profileAssignments = arrayOfProjectMatches(profiles.assignments, e => e.projectId === projectId);
      sections.demonstrations = arrayOfProjectMatches(profiles.demonstrations, e => e.projectId === projectId);
    }

    const qa = readJsonStoreSafe(join(this.dataRoot, 'qa', 'qa-factory-v1.json'));
    if (qa) {
      sections.qaPlans = arrayOfProjectMatches(qa.plans, e => e.projectId === projectId);
    }

    const workQueue = readJsonStoreSafe(join(this.dataRoot, 'work-queue', 'work-queue-v1.json'));
    if (workQueue) {
      sections.workQueueItems = arrayOfProjectMatches(workQueue.items, e => e.projectId === projectId);
    }

    return sections;
  }

  async exportPortableBundle(input: ExportPortableBundleInput): Promise<ExportPortableBundleResult> {
    return this.writePortableBundle(input).result;
  }

  async exportEncryptedPortableBundle(input: ExportEncryptedPortableBundleInput): Promise<ExportEncryptedPortableBundleResult> {
    const normalized = requirePassphrase(input.passphrase);
    const { result: { bundle, ...result }, envelope } = this.writePortableBundle(input, normalized);
    return { ...result, ciphertextSha256: envelope!.ciphertextSha256 };
  }

  private writePortableBundle(input: ExportPortableBundleInput, passphrase?: string): {
    result: ExportPortableBundleResult;
    envelope: EncryptedEnvelopeRecord | null;
  } {
    const projectId = typeof input.projectId === 'string' ? input.projectId.trim() : '';
    const projectName = typeof input.projectName === 'string' ? input.projectName.trim() : '';
    const rawOutPath = typeof input.outputPath === 'string' ? input.outputPath.trim() : '';
    if (!projectId || projectId.length > 200) {
      throw new DiagnosticsPortableError('invalid-input', 'Indica un projectId válido (1-200 caracteres).');
    }
    if (!projectName || projectName.length > 200) {
      throw new DiagnosticsPortableError('invalid-input', 'Indica un projectName válido (1-200 caracteres).');
    }
    if (typeof input.outputPath !== 'string' || /[\0\r\n]/.test(input.outputPath) || !isLocalAbsolutePath(rawOutPath)) {
      throw new DiagnosticsPortableError('invalid-input', 'La ruta outputPath debe ser una ruta absoluta válida.');
    }

    const resolvedOut = resolve(rawOutPath);
    if (!['.json', '.arconte'].includes(extname(resolvedOut).toLowerCase())) {
      throw new DiagnosticsPortableError('invalid-input', 'La exportación portable requiere una extensión .json o .arconte.');
    }
    try { assertOutputPathOutsideDataRoot(resolvedOut, this.dataRoot); }
    catch { throw new DiagnosticsPortableError('unsafe-source', 'El destino debe estar fuera de dataRoot y de enlaces simbólicos.'); }
    assertSafeDiagnosticPath(rawOutPath);
    assertPlainDirectory(this.dataRoot);
    try {
      const existing = lstatSync(resolvedOut);
      if (existing.isSymbolicLink() || !existing.isFile()) {
        throw new DiagnosticsPortableError(
          'unsafe-source',
          `El destino outputPath no es un archivo regular seguro: ${resolvedOut}`,
        );
      }
      throw new DiagnosticsPortableError('invalid-input', 'El archivo destino ya existe; no se permite sobrescribirlo.');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        if (error instanceof DiagnosticsPortableError) throw error;
        throw error;
      }
    }

    const rawSections = this.collectProjectSections(projectId);
    const redacted = redactSensitiveValue({ projectName, sections: rawSections });
    assertPortableStructure(redacted.value);
    const safeProjectName = redacted.value.projectName;
    const redactedSections = redacted.value.sections;
    const stats = { redactionCount: redacted.redactionCount, summary: redacted.summary };
    const residual = verifyNoKnownSensitivePatterns({ projectId, projectName: safeProjectName, sections: redactedSections });
    if (!residual.clean) {
      throw new DiagnosticsPortableError('security-violation', `Se detectaron patrones sensibles residuales (${residual.hits.length}).`);
    }

    const payloadWithoutHash: Omit<PortableBundle, 'bundleSha256'> = {
      format: BUNDLE_FORMAT,
      schemaVersion: diagnosticsPortableSchemaVersion,
      exportedAt: this.nowIso(),
      projectId,
      projectName: safeProjectName,
      authority: importedMemoryAuthority,
      redactionCount: stats.redactionCount,
      redactionSummary: stats.summary,
      sections: redactedSections,
      inventory: createInventory(redactedSections),
    };
    const bundleSha256 = computeBundleSha256(payloadWithoutHash);
    const bundle: PortableBundle = {
      ...payloadWithoutHash,
      bundleSha256,
    };

    let envelope: EncryptedEnvelopeRecord | null = null;
    if (passphrase !== undefined) {
      const salt = randomBytes(16);
      const iv = randomBytes(12);
      const saltB64 = salt.toString('base64');
      const ivB64 = iv.toString('base64');
      const kdfParams = { ...KDF_PARAMS };
      const cipher = createCipheriv('aes-256-gcm', scryptSync(passphrase, salt, 32, { ...kdfParams, maxmem: 128 * 1024 * 1024 }), iv, { authTagLength: 16 });
      cipher.setAAD(buildEncryptedEnvelopeAad({
        format: ENCRYPTED_BUNDLE_FORMAT,
        schemaVersion: ENCRYPTED_BUNDLE_VERSION_AAD,
        kdf: 'scrypt',
        cipher: 'aes-256-gcm',
        kdfParams,
        salt: saltB64,
        iv: ivB64,
        bundleSha256,
      }));
      const ciphertext = Buffer.concat([cipher.update(JSON.stringify(bundle), 'utf8'), cipher.final()]);
      envelope = {
        format: ENCRYPTED_BUNDLE_FORMAT,
        schemaVersion: ENCRYPTED_BUNDLE_VERSION_AAD,
        kdf: 'scrypt',
        cipher: 'aes-256-gcm',
        kdfParams,
        salt: saltB64,
        iv: ivB64,
        authTag: cipher.getAuthTag().toString('base64'),
        bundleSha256,
        ciphertextSha256: sha256(ciphertext),
        ciphertext: ciphertext.toString('base64'),
      };
    }

    const state = this.loadState();
    const parentDir = dirname(resolvedOut);
    mkdirSync(parentDir, { recursive: true });
    assertPlainDirectory(parentDir);
    try {
      writeFileSync(resolvedOut, JSON.stringify(envelope ?? bundle, null, 2), { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new DiagnosticsPortableError('invalid-input', 'El archivo destino ya existe; no se permite sobrescribirlo.');
      throw error;
    }

    state.recentExports.push({
      exportedAt: bundle.exportedAt,
      projectId,
      projectName: safeProjectName,
      outputPath: resolvedOut,
      bundleSha256,
      redactionCount: stats.redactionCount,
    });
    this.saveState(state);

    return {
      result: {
        outputPath: resolvedOut,
        bundleSha256,
        redactionCount: stats.redactionCount,
        redactionSummary: stats.summary,
        authority: importedMemoryAuthority,
        itemCounts: countSections(redactedSections),
        inventory: bundle.inventory,
        bundle,
      },
      envelope,
    };
  }

  private inspectBundleFile(bundlePath: string, options: PortableInspectionOptions = {}): {
    verification: PortableBundleVerificationResult;
    bundle: PortableBundle | null;
  } {
    const trimmed = typeof bundlePath === 'string' ? bundlePath.trim() : '';
    if (typeof bundlePath !== 'string' || /[\0\r\n]/.test(bundlePath) || !isLocalAbsolutePath(trimmed)) {
      throw new DiagnosticsPortableError('invalid-input', 'Indica una ruta absoluta válida para bundlePath.');
    }
    const resolved = resolve(trimmed);
    assertSafeDiagnosticPath(trimmed);

    let stat;
    try {
      stat = lstatSync(resolved);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new DiagnosticsPortableError('not-found', `No existe el paquete portable: ${resolved}`);
      }
      throw error;
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new DiagnosticsPortableError('unsafe-source', `El paquete portable no es un archivo regular: ${resolved}`);
    }
    assertPlainFile(resolved);

    if (stat.size > 32 * 1024 * 1024) throw new DiagnosticsPortableError('invalid-input', 'Paquete demasiado grande.');
    const errors: string[] = [];
    let encrypted = false;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(resolved, 'utf8'));
    } catch {
      // Mensaje fijo: el de JSON.parse cita los primeros caracteres del archivo, y la ruta
      // llega del renderer, así que devolverlo convertiría esta función en un lector de archivos.
      errors.push('JSON ilegible: el archivo no es un paquete portable válido.');
      return {
        verification: {
          bundlePath: resolved,
          encrypted,
          valid: false,
          schemaValid: false,
          integrityValid: false,
          secretsClean: false,
          expectedSha256: null,
          actualSha256: null,
          authority: null,
          secretHits: [],
          errors,
          detail: errors[0]!,
        },
        bundle: null,
      };
    }

    assertPortableStructure(parsed);

    let envelope: Partial<EncryptedEnvelopeRecord> | undefined;
    if (parsed && typeof parsed === 'object' && (parsed as Partial<EncryptedEnvelopeRecord>).format === ENCRYPTED_BUNDLE_FORMAT) {
      encrypted = true;
      envelope = parsed as Partial<EncryptedEnvelopeRecord>;
      if (options.passphrase === undefined) {
        return { verification: { bundlePath: resolved, encrypted, valid: false, schemaValid: false, integrityValid: false,
          secretsClean: false, expectedSha256: null, actualSha256: null, authority: null, secretHits: [],
          errors: ['Se requiere frase de paso para inspeccionar el paquete cifrado.'], detail: 'Se requiere frase de paso.' }, bundle: null };
      }
      parsed = decryptBundle(envelope, options.passphrase);
      assertPortableStructure(parsed);
    } else if (options.passphrase !== undefined) {
      throw new DiagnosticsPortableError('security-violation', 'Se exigió cifrado pero el paquete está en claro.');
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      errors.push('Raíz JSON incompatible para paquete portable.');
      return {
        verification: {
          bundlePath: resolved,
          encrypted,
          valid: false,
          schemaValid: false,
          integrityValid: false,
          secretsClean: false,
          expectedSha256: null,
          actualSha256: null,
          authority: null,
          secretHits: [],
          errors,
          detail: errors[0]!,
        },
        bundle: null,
      };
    }

    const candidate = parsed as Partial<PortableBundle>;
    const requiredSectionKeys: (keyof PortableBundleSections)[] = [
      'acpProjects',
      'acpTasks',
      'codexRuns',
      'cliAgentRuns',
      'contextConversations',
      'workflowStudioRuns',
      'deliverables',
      'profileAssignments',
      'demonstrations',
      'qaPlans',
      'workQueueItems',
    ];
    const sectionsObj = candidate.sections as Partial<PortableBundleSections> | undefined;
    const sectionsValid = Boolean(
      sectionsObj &&
        typeof sectionsObj === 'object' &&
        !Array.isArray(sectionsObj) &&
        requiredSectionKeys.every(k => Array.isArray(sectionsObj[k])) &&
        Object.keys(sectionsObj).every(k => requiredSectionKeys.includes(k as keyof PortableBundleSections)),
    );

    const schemaValid =
      candidate.format === BUNDLE_FORMAT &&
      candidate.schemaVersion === diagnosticsPortableSchemaVersion &&
      candidate.authority === importedMemoryAuthority &&
      typeof candidate.projectId === 'string' &&
      candidate.projectId.length > 0 &&
      typeof candidate.projectName === 'string' &&
      candidate.projectName.length > 0 &&
      typeof candidate.exportedAt === 'string' &&
      typeof candidate.redactionCount === 'number' &&
      Boolean(candidate.redactionSummary && typeof candidate.redactionSummary === 'object') &&
      typeof candidate.bundleSha256 === 'string' &&
      sectionsValid && inventoryIsValid(candidate.inventory, candidate.sections!);

    if (!schemaValid) {
      errors.push('Esquema o autoridad del paquete portable incompatible.');
      return {
        verification: {
          bundlePath: resolved,
          encrypted,
          valid: false,
          schemaValid: false,
          integrityValid: false,
          secretsClean: false,
          expectedSha256: null,
          actualSha256: null,
          authority: null,
          secretHits: [],
          errors,
          detail: errors.join(' '),
        },
        bundle: null,
      };
    }

    let expectedSha256: string | null = typeof candidate.bundleSha256 === 'string' ? candidate.bundleSha256 : null;
    let actualSha256: string | null = null;
    let integrityValid = false;

    if (schemaValid) {
      actualSha256 = computeBundleSha256({
        format: candidate.format!,
        schemaVersion: candidate.schemaVersion!,
        exportedAt: candidate.exportedAt!,
        projectId: candidate.projectId!,
        projectName: candidate.projectName!,
        authority: candidate.authority!,
        redactionCount: candidate.redactionCount!,
        redactionSummary: candidate.redactionSummary!,
        sections: candidate.sections!,
        inventory: candidate.inventory!,
      });
      integrityValid = actualSha256 === expectedSha256 && (!envelope || actualSha256 === envelope.bundleSha256);
      if (!integrityValid) {
        errors.push('El hash bundleSha256 no coincide con el contenido del paquete portable.');
      }
    }

    const privacyCheck = verifyNoKnownSensitivePatterns(parsed);
    const secretHits: PortableBundleSecretHit[] = privacyCheck.hits;
    const secretsClean = privacyCheck.clean;
    if (!secretsClean) errors.push(`Se detectaron ${secretHits.length} patrones sensibles dentro del paquete portable.`);

    const valid = schemaValid && integrityValid && secretsClean;
    return {
      verification: {
        bundlePath: resolved,
        encrypted,
        valid,
        schemaValid,
        integrityValid,
        secretsClean,
        expectedSha256,
        actualSha256,
        authority: candidate.authority === importedMemoryAuthority ? importedMemoryAuthority : null,
        secretHits,
        errors,
        detail: valid
          ? `Paquete portable verificado (${actualSha256!.slice(0, 12)}..., autoridad imported-untrusted). ${PRIVACY_PATTERNS_DISCLAIMER}`
          : errors.join(' '),
      },
      bundle: schemaValid ? (candidate as PortableBundle) : null,
    };
  }

  async verifyPortableBundle(bundlePath: string, options: PortableInspectionOptions = {}): Promise<PortableBundleVerificationResult> {
    return this.inspectBundleFile(bundlePath, options).verification;
  }

  async importPortableBundle(input: ImportPortableBundleInput): Promise<ImportPortableBundleResult> {
    if (input.confirmImport !== true) {
      throw new DiagnosticsPortableError('security-violation', 'La importación requiere confirmación explícita.');
    }
    const { targetDataRoot } = input;
    if (!isLocalAbsolutePath(targetDataRoot) || /[\0\r\n]/.test(targetDataRoot) ||
        targetDataRoot.split(/[/\\]+/).includes('..')) {
      throw new DiagnosticsPortableError('invalid-input', 'targetDataRoot debe ser una ruta local absoluta sin traversal.');
    }
    assertSafeDiagnosticPath(targetDataRoot);
    const revalidationRequired = await this.revalidateDestination(targetDataRoot);
    const { verification, bundle } = this.inspectBundleFile(input.bundlePath, input);
    if (!verification.valid || !bundle) {
      throw new DiagnosticsPortableError(
        verification.schemaValid ? 'security-violation' : 'invalid-input',
        'El paquete portable no superó la validación de esquema, integridad y secretos.',
      );
    }

    const { projectId } = bundle;
    // El identificador se usa como un único componente de ruta en Windows y POSIX.
    if (projectId.length > 200 || projectId.trim() !== projectId || /[<>:"/\\|?*\x00-\x1f]|\.$/.test(projectId) ||
        /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])\s*(?:\.|$)/i.test(projectId)) {
      throw new DiagnosticsPortableError('invalid-input', 'projectId no es válido como directorio de importación.');
    }
    const importedPath = join(resolve(targetDataRoot), 'imported', projectId, randomUUID(), 'portable-continuity-v1.json');
    assertSafeDiagnosticPath(importedPath);
    assertPlainFile(importedPath);
    const result: ImportPortableBundleResult = {
      imported: true,
      encrypted: verification.encrypted,
      importedPath,
      authority: importedMemoryAuthority,
      canAuthorizeActions: false,
      agentTriggered: false,
      itemCounts: countSections(bundle.sections),
      inventory: bundle.inventory,
      revalidationRequired,
    };
    mkdirSync(dirname(importedPath), { recursive: true });
    const { importedPath: _localPath, ...persistedResult } = result;
    writeProjectState(importedPath, {
      ...portableBundlePayload(bundle),
      bundleSha256: bundle.bundleSha256,
      ...persistedResult,
      importedAt: this.nowIso(),
    });
    return result;
  }

  async executeAuthorizedRepairAction(input: ExecuteAuthorizedRepairActionInput): Promise<AuthorizedRepairReceipt> {
    if (input.authorized !== true || !this.options.authorizeRepair || !(await this.options.authorizeRepair(input))) {
      throw new DiagnosticsPortableError('security-violation', 'La reparación requiere autorización explícita.');
    }
    const { actionId } = input;
    if (input.targetStoreId !== undefined) throw new DiagnosticsPortableError('invalid-input', 'La reparación de caché no admite otro almacén.');
    if (!authorizedRepairActionIds.includes(actionId)) {
      throw new DiagnosticsPortableError('invalid-input', 'Acción de reparación desconocida.');
    }
    assertSafeDiagnosticPath(this.dataRoot);
    assertPlainDirectory(this.dataRoot);
    const receipt: AuthorizedRepairReceipt = {
      receiptId: randomUUID(),
      actionId,
      authorized: true,
      executedAt: this.nowIso(),
      dataRoot: this.dataRoot,
      outcome: 'unchanged',
      changedPaths: [],
      stores: [],
      backupPath: null,
      detail: 'No se requirieron cambios.',
    };

    const receiptDir = join(this.governanceDir, 'repair-receipts');
    switch (actionId) {
      case 'clear-corrupt-diagnostics-cache': {
        assertSafeDiagnosticPath(this.statePath);
        try {
          this.loadState();
        } catch (error) {
          if (!(error instanceof DiagnosticsPortableError) || error.code !== 'incompatible-store') throw error;
          try {
            const current = JSON.parse(readFileSync(this.statePath, 'utf8')) as { version?: unknown };
            if (typeof current?.version === 'number' && current.version > 1) throw new DiagnosticsPortableError('incompatible-store', 'Versión futura: no se considera corrupción.');
          } catch (parseError) { if (parseError instanceof DiagnosticsPortableError) throw parseError; }
          assertSafeDiagnosticPath(receiptDir);
          mkdirSync(receiptDir, { recursive: true });
          assertPlainDirectory(receiptDir);
          const backupPath = join(this.governanceDir, `diagnostics-portable-v1.${receipt.receiptId}.corrupt.json`);
          assertSafeDiagnosticPath(backupPath);
          assertPlainDirectory(this.governanceDir);
          assertPlainFile(this.statePath);
          renameSync(this.statePath, backupPath);
          receipt.outcome = 'backed-up';
          receipt.backupPath = backupPath;
          receipt.changedPaths.push(this.statePath, backupPath);
          receipt.detail = 'Se movió la caché de diagnóstico dañada a un respaldo.';
        }
        break;
      }
    }
    if (receipt.outcome === 'unchanged') {
      throw new DiagnosticsPortableError('invalid-input', 'La caché no necesita reparación.');
    }
    writeProjectState(join(receiptDir, `${receipt.receiptId}.json`), receipt);
    return receipt;
  }

  private async revalidateDestination(targetDataRoot: string): Promise<PortableRevalidationItem[]> {
    if (typeof targetDataRoot !== 'string' || !isLocalAbsolutePath(targetDataRoot) || /[\0\r\n]/.test(targetDataRoot) || targetDataRoot.split(/[/\\]+/).includes('..'))
      throw new DiagnosticsPortableError('invalid-input', 'La carpeta destino debe ser local y absoluta.');
    assertSafeDiagnosticPath(targetDataRoot);
    try { assertPlainDirectory(resolve(targetDataRoot)); accessSync(resolve(targetDataRoot), constants.W_OK); }
    catch { throw new DiagnosticsPortableError('unsafe-source', 'La carpeta destino debe existir, ser segura y permitir escritura.'); }
    const tools = await this.inspectTools();
    return [
      { item: 'accounts', reason: 'Sesiones y permisos no se verifican localmente: valídalos en los clientes oficiales.' },
      { item: 'local-paths', reason: 'Carpeta destino existente, sin enlaces y con acceso de escritura verificada; las rutas de origen requieren revisión manual.' },
      ...tools.filter(t => t.status !== 'verified').map(t => ({ item: `tool:${t.id}`, reason: `${t.status}: ${t.detail}` })),
    ];
  }

  async previewPortableImport(bundlePath: string, options: PortableInspectionOptions = {}): Promise<PortableImportPreview> {
    const { verification, bundle } = this.inspectBundleFile(bundlePath, options);
    if (options.targetDataRoot !== undefined) {
      if (
        typeof options.targetDataRoot !== 'string' ||
        !isLocalAbsolutePath(options.targetDataRoot) ||
        /[\0\r\n]/.test(options.targetDataRoot) ||
        options.targetDataRoot.split(/[/\\]+/).includes('..')
      ) {
        throw new DiagnosticsPortableError('invalid-input', 'targetDataRoot debe ser una ruta local absoluta sin traversal.');
      }
      assertSafeDiagnosticPath(options.targetDataRoot);
    }
    const revalidationRequired = await this.revalidateDestination(options.targetDataRoot ?? this.dataRoot);
    const counts: Record<string, number> = {};
    const warnings: string[] = [];

    if (bundle) {
      for (const [k, list] of Object.entries(bundle.sections)) {
        counts[k] = Array.isArray(list) ? list.length : 0;
      }
      if (bundle.redactionCount > 0) {
        warnings.push(
          `El paquete contiene ${bundle.redactionCount} redacción(es) de secretos o rutas privadas; se conservará como referencia de solo lectura.`,
        );
      }
    }

    return {
      bundlePath: verification.bundlePath,
      encrypted: verification.encrypted,
      revalidationRequired,
      valid: verification.valid,
      canImport: verification.valid,
      authority: importedMemoryAuthority,
      canAuthorizeActions: false,
      agentTriggered: false,
      projectId: bundle?.projectId ?? null,
      projectName: bundle?.projectName ?? null,
      exportedAt: bundle?.exportedAt ?? null,
      bundleSha256: bundle?.bundleSha256 ?? null,
      redactionCount: bundle?.redactionCount ?? 0,
      counts,
      inventory: verification.valid ? bundle!.inventory : null,
      errors: [...verification.errors],
      warnings,
    };
  }
}
