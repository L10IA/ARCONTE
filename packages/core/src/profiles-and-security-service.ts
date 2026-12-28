import { isLocalAbsolutePath, isUncOrDevicePath, SECRET_RULES } from './security-primitives.ts';
import { isCopyleftLicense } from './license-analyzer.ts';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { setImmediate as yieldToEventLoop } from 'node:timers/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { PolicyAgentId, PolicyBrokerApi, ProviderQuotaStatus } from '../../contracts/src/policy-broker.ts';
import {
  observedStepKinds,
  optimizationProfiles,
  profilesSecuritySchemaVersion,
  ProfilesSecurityError,
  type AnalyzeEfficiencyInput,
  type AssignProfileInput,
  type DependencyAuditSummary,
  type EfficiencyRunSample,
  type EfficiencySuggestion,
  type NsisReadinessFinding,
  type ObservedDemonstration,
  type ObservedStep,
  type ObservedStepKind,
  type OptimizationProfileId,
  type ProfilesAndSecurityApi,
  type ProfilesAndSecuritySnapshot,
  type ProjectProfileAssignment,
  type ProviderTelemetrySummary,
  type RecordDemonstrationInput,
  type RecordDemonstrationResult,
  type RunSupplyChainAuditInput,
  type SecretScanHit,
  type SecretScanSummary,
  type SupplyChainAuditReport,
  type TokenEfficiencyReport,
  type WorkProfileDefinition,
} from '../../contracts/src/profiles-and-security.ts';
import { assertPlainDirectory, assertPlainFile, writeProjectState } from '../../storage/src/acp-workspace-store.ts';

const STATE_FORMAT = 'arconte-profiles-security' as const;
const VALID_PROFILES = new Set<string>(optimizationProfiles);
const VALID_STEP_KINDS = new Set<string>(observedStepKinds);
const HEX_SHA256_PATTERN = /^[0-9a-f]{64}$/i;
const MAX_DEMONSTRATIONS = 200;
const MAX_SCAN_FILE_BYTES = 2 * 1024 * 1024;
// Topes del recorrido de secretos: un repoRoot enorme (o la raíz del disco) no congela Main.
const MAX_SCAN_ENTRIES = 40_000;
const MAX_SCAN_DEPTH = 24;
const SKIP_SCAN_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'out',
  'coverage',
  'test-results',
  'playwright-report',
  'generated',
]);
const BINARY_EXTENSION_PATTERN = /\.(?:png|jpg|jpeg|webp|ico|bmp|gif|exe|dll|pdf|asar|zip|tar|gz|node|woff2?|ttf|eot|sqlite|db)$/i;

const BUILTIN_PROFILES: readonly WorkProfileDefinition[] = [
  {
    id: 'general',
    label: 'General equilibrado',
    summary: 'Flujo balanceado para proyectos mixtos con resumen de reanudación y verificación estándar.',
    preferredPlanner: 'antigravity',
    preferredImplementer: 'claude-code',
    preferredReviewer: 'codex',
    maxInlineContextChars: 16_000,
    baseRules: [
      {
        id: 'gen-resume',
        title: 'Reanudación con citas',
        description: 'Consultar memoria de contexto acotada antes de reenviar historiales largos.',
        enforcement: 'advisory',
        category: 'context',
      },
      {
        id: 'gen-untrusted',
        title: 'Frontera imported-untrusted',
        description: 'Ningún texto importado autoriza permisos ni dispara agentes automáticamente.',
        enforcement: 'required',
        category: 'privacy',
      },
    ],
  },
  {
    id: 'business',
    label: 'Negocio y operaciones',
    summary: 'Prioriza entregables ejecutivos con citas verificables, trazabilidad y resguardo de datos de cliente.',
    preferredPlanner: 'antigravity',
    preferredImplementer: 'claude-code',
    preferredReviewer: 'codex',
    maxInlineContextChars: 12_000,
    baseRules: [
      {
        id: 'biz-citations',
        title: 'Decisiones con respaldo',
        description: 'Toda decisión o resumen ejecutivo debe citar archivo, fecha o recibo fuente.',
        enforcement: 'required',
        category: 'verification',
      },
      {
        id: 'biz-privacy',
        title: 'Contención de datos privados',
        description: 'Nunca filtrar credenciales, perfiles ni documentos reales fuera del almacenamiento local.',
        enforcement: 'required',
        category: 'privacy',
      },
      {
        id: 'biz-brief-context',
        title: 'Contexto conciso',
        description: 'Preferir resúmenes estructurados y plantillas verificadas para evitar reenvíos redundantes.',
        enforcement: 'advisory',
        category: 'cost-efficiency',
      },
    ],
  },
  {
    id: 'science',
    label: 'Ciencia e investigación reproducible',
    summary: 'Exige integridad SHA-256 de datos de entrada y separación estricta entre evidencia observada e hipótesis.',
    preferredPlanner: 'antigravity',
    preferredImplementer: 'codex',
    preferredReviewer: 'claude-code',
    maxInlineContextChars: 24_000,
    baseRules: [
      {
        id: 'sci-sha256',
        title: 'Huella de entradas y salidas',
        description: 'Registrar SHA-256 de conjuntos de datos y artefactos generados para reproducibilidad.',
        enforcement: 'required',
        category: 'verification',
      },
      {
        id: 'sci-honesty',
        title: 'Observado vs propuesto',
        description: 'Distinguir hechos verificados de hipótesis; nunca fabricar métricas ni contadores ausentes.',
        enforcement: 'required',
        category: 'verification',
      },
      {
        id: 'sci-bounded-ref',
        title: 'Referencias en lugar de volcados',
        description: 'Referenciar rutas y extractos acotados de literatura o tablas en lugar de duplicar archivos.',
        enforcement: 'advisory',
        category: 'cost-efficiency',
      },
    ],
  },
  {
    id: 'ai-engineering',
    label: 'Ingeniería de software e IA',
    summary: 'Exige flujo Plan → Implementación → Revisión, pruebas deterministas y contexto acotado por ruta.',
    preferredPlanner: 'antigravity',
    preferredImplementer: 'claude-code',
    preferredReviewer: 'codex',
    maxInlineContextChars: 16_000,
    baseRules: [
      {
        id: 'eng-workflow',
        title: 'Separación Plan → Implementación → Revisión',
        description: 'Sellar archivos modificados con SHA-256 e invalidar la revisión ante cambios externos.',
        enforcement: 'required',
        category: 'verification',
      },
      {
        id: 'eng-tests',
        title: 'Verificación determinista',
        description: 'Ejecutar comprobación de tipos y pruebas reales tras la última edición.',
        enforcement: 'required',
        category: 'verification',
      },
      {
        id: 'eng-scoped-context',
        title: 'Lectura y prompts acotados',
        description: 'Enviar rutas exactas o diffs acotados en lugar de repetir archivos completos en cada turno.',
        enforcement: 'required',
        category: 'cost-efficiency',
      },
    ],
  },
];

interface PersistedProfilesSecurityState {
  format: typeof STATE_FORMAT;
  version: 1;
  updatedAt: string | null;
  assignments: ProjectProfileAssignment[];
  demonstrations: ObservedDemonstration[];
  lastEfficiencyReport: TokenEfficiencyReport | null;
  lastSupplyChainAudit: SupplyChainAuditReport | null;
}

export interface ProfilesAndSecurityServiceOptions {
  policyBroker?: Pick<PolicyBrokerApi, 'getSnapshot'>;
  getQuotas?: () => readonly ProviderQuotaStatus[] | Promise<readonly ProviderQuotaStatus[]>;
  getObservedRuns?: () => readonly EfficiencyRunSample[] | Promise<readonly EfficiencyRunSample[]>;
  defaultRepoRoot?: string;
  now?: () => Date;
  /** Topes del escaneo de secretos; por omisión 40 000 entradas y 24 niveles. */
  secretScanLimits?: { maxEntries?: number; maxDepth?: number };
}

function canonicalComparablePath(value: string): string {
  const resolved = resolve(value);
  let real = resolved;
  try {
    real = realpathSync.native(resolved);
  } catch {
    real = resolved;
  }
  return process.platform === 'win32' ? real.toLowerCase() : real;
}

/**
 * Un repoRoot que llega por IPC debe ser la carpeta de un repositorio: ni la raíz de un
 * disco ni el perfil del usuario o una carpeta que lo contenga, y con su `package.json`.
 */
function assertAuditableRepoRoot(repoRoot: string): void {
  const target = canonicalComparablePath(repoRoot);
  const home = canonicalComparablePath(homedir());
  const withSep = (value: string) => (value.endsWith(sep) ? value : value + sep);
  if (dirname(target) === target || target === home || withSep(home).startsWith(withSep(target))) {
    throw new ProfilesSecurityError('invalid-input', 'Elige la carpeta del repositorio, no la raíz del disco ni tu carpeta de usuario.');
  }
  const manifest = lstatSync(join(repoRoot, 'package.json'), { throwIfNoEntry: false });
  if (!manifest?.isFile() || manifest.isSymbolicLink()) {
    throw new ProfilesSecurityError('invalid-input', 'La carpeta elegida no tiene package.json; elige la raíz del repositorio.');
  }
}

function sha256Text(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function requireText(value: unknown, maxChars: number, fieldName: string): string {
  if (typeof value !== 'string') {
    throw new ProfilesSecurityError('invalid-input', `El campo ${fieldName} es obligatorio.`);
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxChars) {
    throw new ProfilesSecurityError(
      'invalid-input',
      `El campo ${fieldName} debe tener entre 1 y ${maxChars} caracteres.`,
    );
  }
  return trimmed;
}

function optionalHash(value: unknown, fieldName: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !HEX_SHA256_PATTERN.test(value.trim())) {
    throw new ProfilesSecurityError('invalid-input', `El campo ${fieldName} debe ser un SHA-256 hexadecimal válido.`);
  }
  return value.trim().toLowerCase();
}

function parseOverridePackageName(spec: string): string {
  if (spec.startsWith('@')) {
    const secondAt = spec.indexOf('@', 1);
    return secondAt > 1 ? spec.slice(0, secondAt) : spec;
  }
  const atIdx = spec.indexOf('@');
  return atIdx > 0 ? spec.slice(0, atIdx) : spec;
}

function parseSemverTuple(version: string): [number, number, number] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareSemver(a: [number, number, number], b: [number, number, number]): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] - b[1];
  return a[2] - b[2];
}

function isVersionOutsideOverride(overrideKey: string, overrideTarget: string, actualVersion: string | null): boolean {
  if (!actualVersion) return false;
  const actualTuple = parseSemverTuple(actualVersion);
  const targetTuple = parseSemverTuple(overrideTarget);
  if (
    actualVersion === overrideTarget ||
    (actualTuple && targetTuple && compareSemver(actualTuple, targetTuple) === 0)
  ) {
    return false;
  }
  const atIdx = overrideKey.startsWith('@') ? overrideKey.indexOf('@', 1) : overrideKey.indexOf('@');
  if (atIdx < 0 || !actualTuple) {
    return actualVersion !== overrideTarget;
  }
  const rangeExpr = overrideKey.slice(atIdx + 1).trim();
  const comparators = rangeExpr.split(/\s+/).filter(Boolean);
  if (comparators.length === 0) return actualVersion !== overrideTarget;
  let matchesRange = true;
  for (const comp of comparators) {
    const m = /^(>=|<=|>|<|=)?(.+)$/.exec(comp);
    if (!m) continue;
    const op = m[1] ?? '=';
    const bound = parseSemverTuple(m[2]!);
    if (!bound) continue;
    const cmp = compareSemver(actualTuple, bound);
    if (op === '>=' && cmp < 0) matchesRange = false;
    else if (op === '<=' && cmp > 0) matchesRange = false;
    else if (op === '>' && cmp <= 0) matchesRange = false;
    else if (op === '<' && cmp >= 0) matchesRange = false;
    else if (op === '=' && cmp !== 0) matchesRange = false;
  }
  return !matchesRange || (targetTuple ? compareSemver(actualTuple, targetTuple) !== 0 : actualVersion !== overrideTarget);
}

function stripYamlComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === '#' && !inSingle && !inDouble) return line.slice(0, i);
  }
  return line;
}

function parseYamlScalar(raw: string): string | boolean | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'null' || trimmed === '~') return null;
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseElectronBuilderYaml(content: string): {
  target: string | null;
  signExecutable: boolean | null;
  allowElevation: boolean | null;
  packElevateHelper: boolean | null;
  perMachine: boolean | null;
  publish: string | null;
  hasAfterPackHook: boolean;
  hasAfterSignHook: boolean;
  hasAfterAllArtifactBuildHook: boolean;
} {
  let section = '';
  let target: string | null = null;
  let signExecutable: boolean | null = null;
  let allowElevation: boolean | null = null;
  let packElevateHelper: boolean | null = null;
  let perMachine: boolean | null = null;
  let publish: string | null = null;
  let hasAfterPackHook = false;
  let hasAfterSignHook = false;
  let hasAfterAllArtifactBuildHook = false;
  const publishBlockKeys: string[] = [];

  for (const rawLine of content.split(/\r?\n/)) {
    const cleaned = stripYamlComment(rawLine);
    if (!cleaned.trim()) continue;
    const indent = cleaned.length - cleaned.trimStart().length;
    const trimmed = cleaned.trim();
    // `publish:` escrito como bloque (mapa o lista) también configura un canal. Se anotan
    // sus claves, nunca sus valores, para que la puerta de release no lo tome por null.
    if (section === 'publish' && (indent > 0 || trimmed.startsWith('-'))) {
      const item = trimmed.replace(/^-\s*/, '');
      const itemColon = item.indexOf(':');
      const itemKey = itemColon > 0 ? item.slice(0, itemColon).trim().slice(0, 40) : 'elemento';
      if (publishBlockKeys.length < 12 && !publishBlockKeys.includes(itemKey)) publishBlockKeys.push(itemKey);
      continue;
    }
    if (trimmed.startsWith('- ')) continue;

    const colonIdx = trimmed.indexOf(':');
    if (colonIdx <= 0) continue;
    const key = trimmed.slice(0, colonIdx).trim();
    const rest = trimmed.slice(colonIdx + 1).trim();

    if (indent === 0) {
      if (!rest) {
        section = key;
        continue;
      }
      section = '';
      const val = parseYamlScalar(rest);
      if (key === 'publish') publish = val === null ? 'null' : String(val);
      else if (key === 'afterPack' && typeof val === 'string' && val.length > 0) hasAfterPackHook = true;
      else if (key === 'afterSign' && typeof val === 'string' && val.length > 0) hasAfterSignHook = true;
      else if (key === 'afterAllArtifactBuild' && typeof val === 'string' && val.length > 0) {
        hasAfterAllArtifactBuildHook = true;
      }
      continue;
    }

    const val = parseYamlScalar(rest);
    if (section === 'win') {
      if (key === 'target' && typeof val === 'string') target = val;
      else if (key === 'signExecutable' && typeof val === 'boolean') signExecutable = val;
    } else if (section === 'nsis') {
      if (key === 'allowElevation' && typeof val === 'boolean') allowElevation = val;
      else if (key === 'packElevateHelper' && typeof val === 'boolean') packElevateHelper = val;
      else if (key === 'perMachine' && typeof val === 'boolean') perMachine = val;
    }
  }

  if (publishBlockKeys.length > 0) publish = `bloque (${publishBlockKeys.join(', ')})`;

  return {
    target,
    signExecutable,
    allowElevation,
    packElevateHelper,
    perMachine,
    publish,
    hasAfterPackHook,
    hasAfterSignHook,
    hasAfterAllArtifactBuildHook,
  };
}

function isPlainExistingFile(filePath: string): boolean {
  try {
    const stat = lstatSync(filePath);
    return stat.isFile() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

export class ProfilesAndSecurityService implements ProfilesAndSecurityApi {
  readonly dataRoot: string;
  readonly governanceDir: string;
  readonly statePath: string;
  private readonly options: ProfilesAndSecurityServiceOptions;

  constructor(dataRoot: string, options: ProfilesAndSecurityServiceOptions = {}) {
    if (!dataRoot || !isAbsolute(dataRoot)) {
      throw new ProfilesSecurityError('invalid-input', 'ProfilesAndSecurityService requiere una ruta dataRoot absoluta.');
    }
    this.dataRoot = resolve(dataRoot);
    this.governanceDir = join(this.dataRoot, 'governance');
    this.statePath = join(this.governanceDir, 'profiles-security-v1.json');
    this.options = options;
  }

  private nowIso(): string {
    return (this.options.now ? this.options.now() : new Date()).toISOString();
  }

  private defaultState(): PersistedProfilesSecurityState {
    return {
      format: STATE_FORMAT,
      version: 1,
      updatedAt: null,
      assignments: [],
      demonstrations: [],
      lastEfficiencyReport: null,
      lastSupplyChainAudit: null,
    };
  }

  private loadState(): PersistedProfilesSecurityState {
    assertPlainDirectory(this.dataRoot);
    if (!existsSync(this.governanceDir)) return this.defaultState();
    assertPlainDirectory(this.governanceDir);
    if (!existsSync(this.statePath)) return this.defaultState();
    assertPlainFile(this.statePath);

    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.statePath, 'utf8'));
    } catch (error) {
      throw new ProfilesSecurityError(
        'incompatible-store',
        `Estado de perfiles y seguridad ilegible: ${error instanceof Error ? error.message : 'JSON inválido'}.`,
      );
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new ProfilesSecurityError('incompatible-store', 'Estado de perfiles y seguridad incompatible.');
    }
    const candidate = parsed as Partial<PersistedProfilesSecurityState>;
    if (
      candidate.format !== STATE_FORMAT ||
      candidate.version !== 1 ||
      !Array.isArray(candidate.assignments) ||
      !Array.isArray(candidate.demonstrations)
    ) {
      throw new ProfilesSecurityError('incompatible-store', 'Formato de perfiles y seguridad incompatible.');
    }

    const demonstrations: ObservedDemonstration[] = candidate.demonstrations.map(demo => ({
      ...demo,
      requiresExplicitReplayApproval: true as const,
    }));

    return {
      format: STATE_FORMAT,
      version: 1,
      updatedAt: typeof candidate.updatedAt === 'string' ? candidate.updatedAt : null,
      assignments: candidate.assignments,
      demonstrations,
      lastEfficiencyReport: candidate.lastEfficiencyReport ?? null,
      lastSupplyChainAudit: candidate.lastSupplyChainAudit ?? null,
    };
  }

  private toSnapshot(state: PersistedProfilesSecurityState): ProfilesAndSecuritySnapshot {
    return {
      schemaVersion: profilesSecuritySchemaVersion,
      statePath: this.statePath,
      updatedAt: state.updatedAt,
      profiles: BUILTIN_PROFILES.map(p => ({ ...p, baseRules: p.baseRules.map(r => ({ ...r })) })),
      assignments: state.assignments.map(a => ({ ...a, customRules: [...a.customRules] })),
      demonstrations: state.demonstrations.map(d => ({
        ...d,
        requiresExplicitReplayApproval: true as const,
        steps: d.steps.map(s => ({ ...s })),
      })),
      lastEfficiencyReport: state.lastEfficiencyReport,
      lastSupplyChainAudit: state.lastSupplyChainAudit,
    };
  }

  private saveState(state: PersistedProfilesSecurityState): ProfilesAndSecuritySnapshot {
    assertPlainDirectory(this.dataRoot);
    mkdirSync(this.governanceDir, { recursive: true });
    assertPlainDirectory(this.governanceDir);
    if (state.demonstrations.length > MAX_DEMONSTRATIONS) {
      state.demonstrations = state.demonstrations.slice(state.demonstrations.length - MAX_DEMONSTRATIONS);
    }
    state.updatedAt = this.nowIso();
    writeProjectState(this.statePath, state);
    return this.toSnapshot(state);
  }

  private resolveProfileForProject(state: PersistedProfilesSecurityState, projectId: string | null): WorkProfileDefinition {
    const assignment =
      (projectId ? state.assignments.find(a => a.projectId === projectId) : undefined) ??
      state.assignments.find(a => a.projectId === 'global');
    const profileId: OptimizationProfileId = assignment?.profileId ?? 'general';
    return BUILTIN_PROFILES.find(p => p.id === profileId) ?? BUILTIN_PROFILES[0]!;
  }

  async getSnapshot(): Promise<ProfilesAndSecuritySnapshot> {
    return this.toSnapshot(this.loadState());
  }

  async assignProfile(input: AssignProfileInput): Promise<ProfilesAndSecuritySnapshot> {
    const projectId = requireText(input.projectId, 200, 'projectId');
    if (typeof input.profileId !== 'string' || !VALID_PROFILES.has(input.profileId)) {
      throw new ProfilesSecurityError('invalid-input', `Perfil desconocido: ${String(input.profileId)}.`);
    }
    const profileId = input.profileId as OptimizationProfileId;

    const customRules: string[] = [];
    if (input.customRules !== undefined) {
      if (!Array.isArray(input.customRules) || input.customRules.length > 20) {
        throw new ProfilesSecurityError('invalid-input', 'customRules debe contener como máximo 20 reglas.');
      }
      for (const rule of input.customRules) {
        customRules.push(requireText(rule, 300, 'customRules[]'));
      }
    }

    const updatedBy =
      typeof input.updatedBy === 'string' && input.updatedBy.trim() ? input.updatedBy.trim().slice(0, 100) : 'usuario';

    const state = this.loadState();
    const assignment: ProjectProfileAssignment = {
      projectId,
      profileId,
      customRules,
      updatedAt: this.nowIso(),
      updatedBy,
    };
    const idx = state.assignments.findIndex(a => a.projectId === projectId);
    if (idx >= 0) state.assignments[idx] = assignment;
    else state.assignments.push(assignment);

    return this.saveState(state);
  }

  async recordDemonstration(input: RecordDemonstrationInput): Promise<RecordDemonstrationResult> {
    const projectId = requireText(input.projectId, 200, 'projectId');
    const title = requireText(input.title, 200, 'title');
    const provenance = requireText(input.provenance, 500, 'provenance');
    if (!Array.isArray(input.steps) || input.steps.length === 0 || input.steps.length > 50) {
      throw new ProfilesSecurityError(
        'invalid-input',
        'La demostración observada debe registrar entre 1 y 50 pasos verificables.',
      );
    }

    const state = this.loadState();
    let profileId: OptimizationProfileId;
    if (input.profileId !== undefined) {
      if (!VALID_PROFILES.has(input.profileId)) {
        throw new ProfilesSecurityError('invalid-input', `Perfil inválido: ${String(input.profileId)}.`);
      }
      profileId = input.profileId;
    } else {
      profileId = this.resolveProfileForProject(state, projectId).id;
    }

    const steps: ObservedStep[] = input.steps.map((rawStep, index) => {
      if (!rawStep || typeof rawStep !== 'object' || Array.isArray(rawStep)) {
        throw new ProfilesSecurityError('invalid-input', `Paso #${index + 1} inválido.`);
      }
      if (typeof rawStep.kind !== 'string' || !VALID_STEP_KINDS.has(rawStep.kind)) {
        throw new ProfilesSecurityError('invalid-input', `Tipo de paso desconocido en #${index + 1}: ${String(rawStep.kind)}.`);
      }
      const summary = requireText(rawStep.summary, 500, `steps[${index}].summary`);
      const targetRef =
        typeof rawStep.targetRef === 'string' && rawStep.targetRef.trim()
          ? rawStep.targetRef.trim().slice(0, 500)
          : null;
      return {
        order: index + 1,
        kind: rawStep.kind as ObservedStepKind,
        summary,
        targetRef,
        inputSha256: optionalHash(rawStep.inputSha256, `steps[${index}].inputSha256`),
        outputSha256: optionalHash(rawStep.outputSha256, `steps[${index}].outputSha256`),
      };
    });

    const canonicalPayload = JSON.stringify({ projectId, profileId, title, provenance, steps });
    const demonstration: ObservedDemonstration = {
      id: `demo-${Date.now()}-${randomBytes(3).toString('hex')}`,
      projectId,
      profileId,
      title,
      provenance,
      steps,
      stepCount: steps.length,
      reusableTemplate: Boolean(input.reusableTemplate),
      requiresExplicitReplayApproval: true,
      observedAt: this.nowIso(),
      payloadSha256: sha256Text(canonicalPayload),
    };

    state.demonstrations.push(demonstration);
    const snapshot = this.saveState(state);
    return { demonstration, snapshot };
  }

  private async resolveQuotas(): Promise<ProviderQuotaStatus[]> {
    const byProvider = new Map<PolicyAgentId, ProviderQuotaStatus>();
    if (this.options.policyBroker) {
      const snap = await this.options.policyBroker.getSnapshot();
      for (const q of snap.quotas) byProvider.set(q.provider, q);
    }
    if (this.options.getQuotas) {
      const extra = await Promise.resolve(this.options.getQuotas());
      for (const q of extra) byProvider.set(q.provider, q);
    }
    return [...byProvider.values()];
  }

  async analyzeTokenEfficiency(input: AnalyzeEfficiencyInput = {}): Promise<TokenEfficiencyReport> {
    const projectIdFilter =
      typeof input.projectId === 'string' && input.projectId.trim() ? input.projectId.trim() : null;

    const state = this.loadState();
    const activeProfile = this.resolveProfileForProject(state, projectIdFilter);
    const quotas = await this.resolveQuotas();

    const observedRunsFromOption = this.options.getObservedRuns
      ? await Promise.resolve(this.options.getObservedRuns())
      : [];
    const allRuns = [...observedRunsFromOption, ...(input.runs ?? [])].filter(
      run => !projectIdFilter || run.projectId === projectIdFilter,
    );

    const telemetryByProvider: ProviderTelemetrySummary[] = quotas.map(q => {
      const hasReportedNumbers =
        q.state !== 'unreported' &&
        (typeof q.inputTokens === 'number' || typeof q.outputTokens === 'number');
      return {
        provider: q.provider,
        state: q.state,
        telemetryStatus: hasReportedNumbers ? 'reported' : 'unreported',
        reportedInputTokens: hasReportedNumbers ? q.inputTokens : null,
        reportedOutputTokens: hasReportedNumbers ? q.outputTokens : null,
        provenance: q.provenance,
        observedAt: q.observedAt,
      };
    });

    const suggestions: EfficiencySuggestion[] = [];
    let measuredPromptChars = 0;
    let measurableRedundantChars = 0;
    let runInputTokenSum = 0;
    let runOutputTokenSum = 0;
    let hasRunInputTokens = false;
    let hasRunOutputTokens = false;

    const promptGroups = new Map<string, { chars: number; runs: EfficiencyRunSample[]; sampleText: string }>();

    for (const run of allRuns) {
      const text = typeof run.promptText === 'string' ? run.promptText : undefined;
      const chars =
        typeof run.promptChars === 'number' && Number.isFinite(run.promptChars) && run.promptChars >= 0
          ? Math.floor(run.promptChars)
          : text !== undefined
            ? text.length
            : 0;
      measuredPromptChars += chars;

      if (typeof run.inputTokens === 'number' && Number.isFinite(run.inputTokens) && run.inputTokens >= 0) {
        runInputTokenSum += Math.round(run.inputTokens);
        hasRunInputTokens = true;
      }
      if (typeof run.outputTokens === 'number' && Number.isFinite(run.outputTokens) && run.outputTokens >= 0) {
        runOutputTokenSum += Math.round(run.outputTokens);
        hasRunOutputTokens = true;
      }

      if (text && text.trim().length >= 20) {
        const key = `${run.projectId}::${sha256Text(text.trim())}`;
        const existing = promptGroups.get(key);
        if (existing) {
          existing.runs.push(run);
        } else {
          promptGroups.set(key, { chars, runs: [run], sampleText: text.trim().slice(0, 80) });
        }
      }

      if (chars > activeProfile.maxInlineContextChars) {
        const excess = chars - activeProfile.maxInlineContextChars;
        suggestions.push({
          id: `eff-trim-${run.id}`,
          kind: 'trim-inline-context',
          projectId: run.projectId,
          title: `Contexto inline excesivo en ejecución ${run.id}`,
          evidence: `La entrada midió ${chars} caracteres, superando el umbral del perfil '${activeProfile.id}' (${activeProfile.maxInlineContextChars}).`,
          provenance: run.provenance?.trim() || `run:${run.id}`,
          measuredCharsSaved: excess,
          measuredTokensSaved: null,
          actionableHint:
            'Sustituir el volcado inline por ruta de archivo acotada o por ContextMemoryService.getResumeSummary().',
        });
      }
    }

    for (const group of promptGroups.values()) {
      if (group.runs.length <= 1) continue;
      const extraCount = group.runs.length - 1;
      const redundantChars = extraCount * group.chars;
      measurableRedundantChars += redundantChars;
      const duplicates = group.runs.slice(1);
      const allDuplicatesHaveTokens = duplicates.every(
        d => typeof d.inputTokens === 'number' && Number.isFinite(d.inputTokens),
      );
      const savedTokens = allDuplicatesHaveTokens
        ? duplicates.reduce((acc, d) => acc + Math.round(d.inputTokens!), 0)
        : null;
      suggestions.push({
        id: `eff-dup-${group.runs[0]!.id}`,
        kind: 'deduplicate-prompt',
        projectId: group.runs[0]!.projectId,
        title: `Prompt idéntico repetido ${group.runs.length} veces`,
        evidence: `El bloque "${group.sampleText}${group.sampleText.length >= 80 ? '...' : ''}" (${group.chars} chars) se repitió ${extraCount} vez/veces sin variación.`,
        provenance: group.runs.map(r => r.provenance?.trim() || `run:${r.id}`).join(', '),
        measuredCharsSaved: redundantChars,
        measuredTokensSaved: savedTokens,
        actionableHint: 'Reutilizar resumen en memoria o sesión existente (--resume) en lugar de reenviar el bloque completo.',
      });
    }

    for (const tel of telemetryByProvider) {
      if (tel.telemetryStatus === 'unreported') {
        suggestions.push({
          id: `eff-unreported-${tel.provider}`,
          kind: 'missing-telemetry',
          projectId: projectIdFilter,
          title: `Telemetría de tokens no reportada para ${tel.provider}`,
          evidence: `El proveedor figura en estado '${tel.state}' sin contadores inputTokens/outputTokens.`,
          provenance: tel.provenance || `quota:${tel.provider}`,
          measuredCharsSaved: null,
          measuredTokensSaved: null,
          actionableHint: 'Conservar contadores en null; no estimar ni inventar tokens hasta recibir lectura oficial del cliente.',
        });
      }
    }

    const matchingReusableDemos = state.demonstrations.filter(
      d => d.reusableTemplate && (!projectIdFilter || d.projectId === projectIdFilter),
    );
    if (matchingReusableDemos.length > 0 && allRuns.length > 0) {
      const latestDemo = matchingReusableDemos[matchingReusableDemos.length - 1]!;
      suggestions.push({
        id: `eff-demo-${latestDemo.id}`,
        kind: 'reuse-demonstration',
        projectId: latestDemo.projectId,
        title: `Plantilla observada disponible: ${latestDemo.title}`,
        evidence: `Secuencia verificada de ${latestDemo.stepCount} paso(s) (SHA-256 ${latestDemo.payloadSha256.slice(0, 12)}...) con aprobación explícita requerida.`,
        provenance: latestDemo.provenance,
        measuredCharsSaved: null,
        measuredTokensSaved: null,
        actionableHint:
          'Reutilizar la secuencia observada (previa aprobación humana) para evitar turnos exploratorios repetidos.',
      });
    }

    let reportedInputTokens: number | null = null;
    let reportedOutputTokens: number | null = null;
    if (hasRunInputTokens) {
      reportedInputTokens = runInputTokenSum;
    } else {
      const quotaInputs = telemetryByProvider
        .map(t => t.reportedInputTokens)
        .filter((v): v is number => typeof v === 'number');
      if (quotaInputs.length > 0) {
        reportedInputTokens = quotaInputs.reduce((acc, v) => acc + v, 0);
      }
    }
    if (hasRunOutputTokens) {
      reportedOutputTokens = runOutputTokenSum;
    } else {
      const quotaOutputs = telemetryByProvider
        .map(t => t.reportedOutputTokens)
        .filter((v): v is number => typeof v === 'number');
      if (quotaOutputs.length > 0) {
        reportedOutputTokens = quotaOutputs.reduce((acc, v) => acc + v, 0);
      }
    }

    const report: TokenEfficiencyReport = {
      schemaVersion: profilesSecuritySchemaVersion,
      generatedAt: this.nowIso(),
      projectId: projectIdFilter,
      profileId: activeProfile.id,
      telemetryByProvider,
      totals: {
        runsInspected: allRuns.length,
        reportedInputTokens,
        reportedOutputTokens,
        measuredPromptChars,
        measurableRedundantChars,
      },
      suggestions,
      honestyNotice:
        'Los contadores de tokens solo reflejan lecturas reales con procedencia verificable; los proveedores sin telemetría permanecen en null y nunca se extrapolan.',
    };

    state.lastEfficiencyReport = report;
    this.saveState(state);
    return report;
  }

  private scanDependencies(repoRoot: string): DependencyAuditSummary {
    const pkgPath = join(repoRoot, 'package.json');
    const lockPath = join(repoRoot, 'package-lock.json');
    const packageJsonPresent = isPlainExistingFile(pkgPath);
    const lockfilePresent = isPlainExistingFile(lockPath);

    const declaredOverrides: Record<string, string> = {};
    if (packageJsonPresent) {
      try {
        const pkgJson = JSON.parse(readFileSync(pkgPath, 'utf8')) as { overrides?: unknown };
        if (pkgJson.overrides && typeof pkgJson.overrides === 'object' && !Array.isArray(pkgJson.overrides)) {
          for (const [k, v] of Object.entries(pkgJson.overrides as Record<string, unknown>)) {
            if (typeof v === 'string') declaredOverrides[k] = v;
          }
        }
      } catch {
        /* Invalid package.json is handled below via flags. */
      }
    }

    const summary: DependencyAuditSummary = {
      packageJsonPresent,
      lockfilePresent,
      lockfileVersion: null,
      totalPackages: 0,
      devPackages: 0,
      prodPackages: 0,
      missingLicenseCount: 0,
      missingLicensePackages: [],
      licenseCounts: {},
      copyleftPackages: [],
      nonNpmRegistryUrls: [],
      missingIntegrityPackages: [],
      installScriptPackages: [],
      declaredOverrides,
      overrideFindings: [],
    };

    if (!lockfilePresent) return summary;

    let lockJson: { lockfileVersion?: number; packages?: Record<string, Record<string, unknown>> };
    try {
      lockJson = JSON.parse(readFileSync(lockPath, 'utf8')) as {
        lockfileVersion?: number;
        packages?: Record<string, Record<string, unknown>>;
      };
    } catch {
      return summary;
    }

    summary.lockfileVersion = typeof lockJson.lockfileVersion === 'number' ? lockJson.lockfileVersion : null;
    const packages = lockJson.packages ?? {};
    const overrideEntries = Object.entries(declaredOverrides).map(([spec, target]) => ({
      spec,
      target,
      pkgName: parseOverridePackageName(spec),
    }));

    for (const pkgPathKey of Object.keys(packages).sort()) {
      if (pkgPathKey === '') continue;
      const info = packages[pkgPathKey];
      if (!info || typeof info !== 'object') continue;

      summary.totalPackages += 1;
      const isDev = Boolean(info.dev);
      if (isDev) summary.devPackages += 1;
      else summary.prodPackages += 1;

      const version = typeof info.version === 'string' ? info.version : null;
      const rawLicense =
        typeof info.license === 'string' && info.license.trim()
          ? info.license.trim()
          : Array.isArray(info.licenses)
            ? info.licenses
                .map(item =>
                  typeof item === 'string'
                    ? item
                    : item && typeof item === 'object' && typeof (item as { type?: unknown }).type === 'string'
                      ? (item as { type: string }).type
                      : '',
                )
                .filter(Boolean)
                .join(' OR ')
            : '';

      if (!rawLicense) {
        summary.missingLicenseCount += 1;
        summary.missingLicensePackages.push(pkgPathKey);
      } else {
        summary.licenseCounts[rawLicense] = (summary.licenseCounts[rawLicense] ?? 0) + 1;
        if (isCopyleftLicense(rawLicense)) {
          summary.copyleftPackages.push({ name: pkgPathKey, version, license: rawLicense });
        }
      }

      if (typeof info.resolved === 'string' && info.resolved.trim()) {
        if (!info.resolved.startsWith('https://registry.npmjs.org/')) {
          summary.nonNpmRegistryUrls.push({ name: pkgPathKey, resolved: info.resolved });
        }
      }

      if (!info.link && (typeof info.integrity !== 'string' || !info.integrity.trim())) {
        summary.missingIntegrityPackages.push(pkgPathKey);
      }

      if (info.hasInstallScript === true) {
        summary.installScriptPackages.push({ name: pkgPathKey, version, dev: isDev });
      }

      for (const ov of overrideEntries) {
        if (pkgPathKey === `node_modules/${ov.pkgName}` || pkgPathKey.endsWith(`/node_modules/${ov.pkgName}`)) {
          summary.overrideFindings.push({
            packageName: ov.pkgName,
            path: pkgPathKey,
            version,
            outsideOverrideRange: isVersionOutsideOverride(ov.spec, ov.target, version),
          });
        }
      }
    }

    return summary;
  }

  private scanNsisReadiness(
    repoRoot: string,
    deps: DependencyAuditSummary,
    secrets: Pick<SecretScanSummary, 'clean' | 'truncated'>,
  ): NsisReadinessFinding {
    const secretsClean = secrets.clean;
    const candidateBuild = join(repoRoot, 'build', 'electron-builder.yml');
    const candidateRoot = join(repoRoot, 'electron-builder.yml');
    const configFile = isPlainExistingFile(candidateBuild)
      ? { path: candidateBuild, rel: 'build/electron-builder.yml' }
      : isPlainExistingFile(candidateRoot)
        ? { path: candidateRoot, rel: 'electron-builder.yml' }
        : null;

    const hasLicenseFile = isPlainExistingFile(join(repoRoot, 'LICENSE')) || isPlainExistingFile(join(repoRoot, 'LICENSE.md'));
    const hasSecurityMd = isPlainExistingFile(join(repoRoot, 'SECURITY.md'));
    const hasReadme = isPlainExistingFile(join(repoRoot, 'README.md'));
    const hasThirdPartyNotices =
      isPlainExistingFile(join(repoRoot, 'NOTICE')) || isPlainExistingFile(join(repoRoot, 'THIRD-PARTY-NOTICES.md'));

    const parsed = configFile ? parseElectronBuilderYaml(readFileSync(configFile.path, 'utf8')) : null;
    const blockers: string[] = [];
    const warnings: string[] = [];

    if (!deps.packageJsonPresent) blockers.push('Falta package.json en la raíz analizada.');
    if (!deps.lockfilePresent) blockers.push('Falta package-lock.json para verificar integridad y licencias.');
    // Un lockfile ilegible o sin la sección «packages» (formato v1) no audita nada:
    // cero paquetes revisados es una auditoría incompleta, no una auditoría limpia.
    const dependenciesAudited = deps.lockfilePresent && deps.totalPackages > 0;
    if (deps.lockfilePresent && !dependenciesAudited) {
      blockers.push(
        'package-lock.json no se pudo interpretar o no lista paquetes en «packages» (se requiere lockfileVersion 2 o 3); no se auditó ninguna dependencia.',
      );
    }
    if (deps.copyleftPackages.length > 0) {
      blockers.push(`Se detectaron ${deps.copyleftPackages.length} paquete(s) con licencia copyleft.`);
    }
    if (deps.nonNpmRegistryUrls.length > 0) {
      blockers.push(`Se detectaron ${deps.nonNpmRegistryUrls.length} URL(s) fuera de https://registry.npmjs.org/.`);
    }
    if (deps.missingIntegrityPackages.length > 0) {
      blockers.push(`Faltan hashes integrity en ${deps.missingIntegrityPackages.length} paquete(s) del lockfile.`);
    }
    if (secrets.truncated) {
      blockers.push('El escaneo de secretos se detuvo en su tope de archivos o de profundidad; audita la carpeta del repositorio, no una superior.');
    } else if (!secretsClean) {
      blockers.push('El escáner detectó posibles secretos expuestos en archivos del repositorio.');
    }

    if (!configFile || !parsed) {
      blockers.push('No se localizó build/electron-builder.yml para verificar la configuración NSIS.');
    } else {
      if (parsed.allowElevation === true) {
        blockers.push('nsis.allowElevation está en true; la instalación por usuario debe mantener elevación desactivada.');
      }
      if (parsed.publish !== null && parsed.publish !== 'null') {
        blockers.push(`publish debe permanecer en null hasta configurar un canal verificado (valor: ${parsed.publish}).`);
      }
      if (parsed.signExecutable !== true) {
        blockers.push('La firma Authenticode NSIS está deshabilitada (win.signExecutable !== true).');
      }
      if (!parsed.hasAfterPackHook || !parsed.hasAfterAllArtifactBuildHook) {
        warnings.push('Faltan hooks afterPack/afterAllArtifactBuild de verificación de artefactos NSIS.');
      }
      if (parsed.signExecutable === true && !parsed.hasAfterSignHook) {
        warnings.push('Con signExecutable activo debe conservarse afterSign para regenerar el manifiesto SHA-256 tras firmar.');
      }
    }

    if (!hasLicenseFile) blockers.push('Falta archivo LICENSE en la raíz del repositorio para distribución pública.');
    if (!hasSecurityMd) warnings.push('Falta SECURITY.md en la raíz del repositorio.');
    if (!hasReadme) warnings.push('Falta README.md público en la raíz del repositorio.');
    if (!hasThirdPartyNotices) warnings.push('Falta THIRD-PARTY-NOTICES.md / NOTICE con atribuciones de terceros.');
    if (deps.installScriptPackages.length > 0) {
      warnings.push(`${deps.installScriptPackages.length} paquete(s) declaran hasInstallScript en package-lock.json.`);
    }
    const outsideOverrides = deps.overrideFindings.filter(f => f.outsideOverrideRange);
    if (outsideOverrides.length > 0) {
      warnings.push(
        `${outsideOverrides.length} dependencia(s) transitiva(s) quedan fuera del rango de overrides (p. ej. herramientas de empaquetado).`,
      );
    }

    const readyForPublicRelease =
      Boolean(configFile && parsed) &&
      parsed?.signExecutable === true &&
      parsed?.allowElevation !== true &&
      (parsed?.publish === null || parsed?.publish === 'null') &&
      hasLicenseFile &&
      hasSecurityMd &&
      hasReadme &&
      hasThirdPartyNotices &&
      dependenciesAudited &&
      deps.copyleftPackages.length === 0 &&
      deps.nonNpmRegistryUrls.length === 0 &&
      deps.missingIntegrityPackages.length === 0 &&
      secretsClean;

    return {
      configPresent: Boolean(configFile),
      configPath: configFile?.rel ?? null,
      target: parsed?.target ?? null,
      signExecutable: parsed?.signExecutable ?? null,
      allowElevation: parsed?.allowElevation ?? null,
      packElevateHelper: parsed?.packElevateHelper ?? null,
      perMachine: parsed?.perMachine ?? null,
      publish: parsed?.publish ?? null,
      hasAfterPackHook: parsed?.hasAfterPackHook ?? false,
      hasAfterSignHook: parsed?.hasAfterSignHook ?? false,
      hasAfterAllArtifactBuildHook: parsed?.hasAfterAllArtifactBuildHook ?? false,
      hasLicenseFile,
      hasSecurityMd,
      hasReadme,
      hasThirdPartyNotices,
      readyForPublicRelease,
      blockers,
      warnings,
    };
  }

  private async scanSecrets(repoRoot: string): Promise<SecretScanSummary> {
    const hits: SecretScanHit[] = [];
    let filesScanned = 0;
    let entriesSeen = 0;
    let truncated = false;
    const maxEntries = this.options.secretScanLimits?.maxEntries ?? MAX_SCAN_ENTRIES;
    const maxDepth = this.options.secretScanLimits?.maxDepth ?? MAX_SCAN_DEPTH;

    // El escaneo se ejecuta en Main. Entre lotes dejamos atender IPC y eventos de ventana.
    let nextBreak = performance.now() + 25;
    let batch = 0;
    const walk = async (dirPath: string, depth: number): Promise<void> => {
      if (truncated) return;
      if (depth > maxDepth) {
        truncated = true;
        return;
      }
      const entries = readdirSync(dirPath).sort((a, b) => a.localeCompare(b));
      let checkedBatch = batch;
      for (const name of entries) {
        if (SKIP_SCAN_DIRS.has(name)) continue;
        if (++entriesSeen > maxEntries) {
          truncated = true;
          return;
        }
        if (entriesSeen % 64 === 0 || performance.now() >= nextBreak) {
          await yieldToEventLoop();
          batch++;
          nextBreak = performance.now() + 25;
        }
        // La pausa puede haber ocurrido al recorrer un subdirectorio.
        if (checkedBatch !== batch) {
          assertPlainDirectory(dirPath);
          checkedBatch = batch;
        }
        const fullPath = join(dirPath, name);
        let stat;
        try {
          stat = lstatSync(fullPath);
        } catch {
          continue;
        }
        if (stat.isSymbolicLink()) continue;
        if (stat.isDirectory()) {
          await walk(fullPath, depth + 1);
          if (truncated) return;
          continue;
        }
        if (!stat.isFile()) continue;
        if (BINARY_EXTENSION_PATTERN.test(name) || stat.size > MAX_SCAN_FILE_BYTES) continue;
        if (name === 'package-lock.json') continue;

        let content: string;
        try {
          content = readFileSync(fullPath, 'utf8');
        } catch {
          continue;
        }
        if (content.includes('\0')) continue;
        filesScanned += 1;

        const relPath = relative(repoRoot, fullPath).split('\\').join('/');
        const lines = content.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i]!;
          for (const rule of SECRET_RULES) {
            if (rule.pattern.test(line)) {
              hits.push({ relativePath: relPath, line: i + 1, kind: rule.kind });
            }
          }
        }
      }
    };

    await walk(repoRoot, 0);
    // Un recorrido incompleto no puede declarar el repositorio limpio.
    return truncated
      ? { filesScanned, hits, clean: false, truncated: true }
      : { filesScanned, hits, clean: hits.length === 0 };
  }

  async runSupplyChainAudit(input: RunSupplyChainAuditInput = {}): Promise<SupplyChainAuditReport> {
    let repoRoot: string;
    if (input.repoRoot !== undefined) {
      const trimmed = input.repoRoot.trim();
      if (!trimmed || isUncOrDevicePath(trimmed) || !isLocalAbsolutePath(trimmed)) {
        throw new ProfilesSecurityError('invalid-input', 'repoRoot debe ser una ruta local absoluta válida.');
      }
      repoRoot = resolve(trimmed);
    } else {
      repoRoot = resolve(this.options.defaultRepoRoot ?? process.cwd());
    }

    if (!existsSync(repoRoot)) {
      throw new ProfilesSecurityError('not-found', `No existe la ruta del repositorio a auditar: ${repoRoot}`);
    }
    try {
      assertPlainDirectory(repoRoot);
    } catch (error) {
      throw new ProfilesSecurityError(
        'unsafe-source',
        error instanceof Error ? error.message : 'La ruta repoRoot no es un directorio seguro.',
      );
    }
    if (input.repoRoot !== undefined) assertAuditableRepoRoot(repoRoot);

    const dependencies = this.scanDependencies(repoRoot);
    const secrets = await this.scanSecrets(repoRoot);
    const nsisReadiness = this.scanNsisReadiness(repoRoot, dependencies, secrets);

    const passed =
      dependencies.packageJsonPresent &&
      dependencies.lockfilePresent &&
      // Falla cerrada: sin paquetes leídos del lockfile no hay nada auditado.
      dependencies.totalPackages > 0 &&
      dependencies.copyleftPackages.length === 0 &&
      dependencies.nonNpmRegistryUrls.length === 0 &&
      dependencies.missingIntegrityPackages.length === 0 &&
      secrets.clean &&
      nsisReadiness.allowElevation !== true &&
      (nsisReadiness.publish === null || nsisReadiness.publish === 'null');

    const summary = passed
      ? `Cadena de suministro limpia (${dependencies.totalPackages} paquetes, ${secrets.filesScanned} archivos escaneados, 0 secretos, 0 copyleft). Listo para release público: ${nsisReadiness.readyForPublicRelease ? 'sí' : 'no (' + nsisReadiness.blockers.length + ' bloqueo(s) pendiente(s))'}.`
      : `Auditoría con incidencias: ${nsisReadiness.blockers.join(' | ')}`;

    const report: SupplyChainAuditReport = {
      schemaVersion: profilesSecuritySchemaVersion,
      auditedAt: this.nowIso(),
      repoRoot,
      readOnly: true,
      dependencies,
      nsisReadiness,
      secrets,
      passed,
      summary,
    };

    const state = this.loadState();
    state.lastSupplyChainAudit = report;
    this.saveState(state);
    return report;
  }
}
