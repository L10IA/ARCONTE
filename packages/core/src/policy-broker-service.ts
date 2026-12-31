import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type {
  CreateWorkflowInput,
  ChatTextGrant,
  DelegationDecision,
  GrantPermissionInput,
  PolicyAccessRequestRecord,
  PolicyAgentId,
  PolicyAuditEntry,
  PolicyBrokerApi,
  PolicyBrokerSnapshot,
  PolicyCapability,
  PolicyEvaluateInput,
  PolicyEvaluateResult,
  PolicyGrant,
  PolicySimulationDiff,
  PolicySimulationResult,
  ProjectDelegationScope,
  ProviderQuotaStatus,
  RecordImplementationInput,
  RecordQuotaInput,
  RevokePermissionInput,
  SetWorkflowWaitInput,
  SimulatePolicyChangeInput,
  VerifyReviewWorkflowInput,
  VerifyReviewWorkflowResult,
  WorkflowChain,
  WorkflowWaitReason,
} from '../../contracts/src/policy-broker.ts';
import { AGENT_IDS, POLICY_CAPABILITIES } from '../../contracts/src/agent.ts';
import { canReuseDelegation } from '../../contracts/src/delegation-view.ts';
import {
  assertCanonicalProjectPath,
  assertNoSymlinkSegments,
  hashBoundedFileByFd,
  isPathWithinRoot,
  isSensitiveProjectPath,
  isUncOrDevicePath,
} from './security-primitives.ts';
import { assertPlainDirectory, assertPlainFile, writeProjectState } from '../../storage/src/acp-workspace-store.ts';

const VALID_AGENTS = new Set<PolicyAgentId>(AGENT_IDS);

const VALID_CAPABILITIES = new Set<PolicyCapability>(POLICY_CAPABILITIES);

const VALID_WAIT_REASONS = new Set<WorkflowWaitReason>([
  'none',
  'permission',
  'user-input',
  'quota',
  'connection',
]);

const MAX_AUDIT_ENTRIES = 120;
const MAX_REQUEST_HISTORY = 500;
const MAX_TRACKED_FILE_BYTES = 16 * 1024 * 1024;
const MAX_TRACKED_FILE_COUNT = 256;
const PROTECTED_POLICY_SEGMENTS = [
  '\\.ssh\\',
  '\\.aws\\',
  '\\.gnupg\\',
  '\\.codex\\',
  '\\.claude\\',
  '\\.gemini\\',
  '\\appdata\\local\\arconte\\',
  '\\windows\\system32\\',
];

export interface PolicyBrokerServiceOptions {
  resolveProjectRoot?: (projectId: string) => string | null;
}

interface PersistedPolicyState {
  chatGrants?: (ChatTextGrant & { binding: string })[];
  version: 1;
  updatedAt: string;
  grants: PolicyGrant[];
  workflows: WorkflowChain[];
  quotas: ProviderQuotaStatus[];
  auditLog: PolicyAuditEntry[];
  requestHistory: PolicyAccessRequestRecord[];
}

function matchesProtectedHostSegment(candidatePath: string): boolean {
  const normalized = (process.platform === 'win32' ? candidatePath.toLowerCase() : candidatePath).replace(/\//g, '\\') + '\\';
  return PROTECTED_POLICY_SEGMENTS.some(segment => normalized.includes(segment));
}

export class PolicyBrokerService implements PolicyBrokerApi {
  readonly dataRoot: string;
  readonly statePath: string;
  private readonly options: PolicyBrokerServiceOptions;
  private mutationQueue: Promise<void> = Promise.resolve();

  constructor(dataRoot: string, options: PolicyBrokerServiceOptions = {}) {
    if (!dataRoot || !isAbsolute(dataRoot)) {
      throw new Error('PolicyBrokerService requiere una ruta dataRoot absoluta.');
    }
    this.dataRoot = dataRoot;
    this.statePath = join(dataRoot, 'policy', 'policy-broker-v1.json');
    this.options = options;
  }

  private async withLock<T>(work: () => Promise<T> | T): Promise<T> {
    const waitForTurn = this.mutationQueue;
    let release!: () => void;
    this.mutationQueue = new Promise<void>(resolveTurn => {
      release = resolveTurn;
    });
    await waitForTurn;
    try {
      return await work();
    } finally {
      release();
    }
  }

  private resolveConfiguredProjectRoot(projectId: string): string | null {
    if (!this.options.resolveProjectRoot) return null;
    const rawRoot = this.options.resolveProjectRoot(projectId);
    if (!rawRoot || typeof rawRoot !== 'string' || !isAbsolute(rawRoot.trim()) || isUncOrDevicePath(rawRoot)) {
      throw new Error(`El proyecto ${projectId} no tiene una raíz local válida para sellar archivos.`);
    }
    const root = resolve(rawRoot.trim());
    assertNoSymlinkSegments(root);
    return root;
  }

  private hashTrackedFile(rawPath: string, projectRoot: string | null): { path: string; sha256: string } {
    const cleaned = rawPath.trim();
    if (!cleaned || !isAbsolute(cleaned) || cleaned.includes('\0') || /[\r\n]/.test(cleaned) || isUncOrDevicePath(cleaned)) {
      throw new Error(`Ruta de archivo rastreado inválida: ${rawPath}`);
    }
    assertNoSymlinkSegments(cleaned);
    if (!existsSync(cleaned)) {
      throw new Error(`El archivo rastreado no existe en disco: ${cleaned}`);
    }
    const resolved = resolve(cleaned);
    const stat = lstatSync(resolved, { bigint: true });
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n) {
      throw new Error(`El archivo rastreado debe ser regular único (sin symlinks ni hardlinks): ${cleaned}`);
    }
    const real = realpathSync.native(resolved);
    if (matchesProtectedHostSegment(resolved) || matchesProtectedHostSegment(real)) {
      throw new Error(`Acceso bloqueado a directorio protegido en ${cleaned}`);
    }
    if (projectRoot !== null) {
      const rel = relative(projectRoot, resolved);
      if (!isPathWithinRoot(projectRoot, resolved) || isSensitiveProjectPath(rel)) {
        throw new Error(`El archivo rastreado queda fuera del proyecto o en ruta sensible: ${cleaned}`);
      }
      assertCanonicalProjectPath(projectRoot, resolved);
    } else if (isSensitiveProjectPath(resolved) || isSensitiveProjectPath(real)) {
      throw new Error(`Acceso bloqueado a archivo o carpeta sensible: ${cleaned}`);
    }
    const { sha256 } = hashBoundedFileByFd(
      resolved,
      MAX_TRACKED_FILE_BYTES,
      projectRoot !== null ? { projectRoot } : {},
    );
    return { path: resolved, sha256 };
  }

  private ensurePlainPolicyDir(): string {
    assertPlainDirectory(this.dataRoot);
    const policyDir = join(this.dataRoot, 'policy');
    try {
      lstatSync(policyDir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        mkdirSync(policyDir, { recursive: true });
      } else {
        throw error;
      }
    }
    assertPlainDirectory(policyDir);
    return policyDir;
  }

  private loadState(): PersistedPolicyState {
    this.ensurePlainPolicyDir();
    let hasStateFile = false;
    try {
      lstatSync(this.statePath);
      hasStateFile = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }

    if (!hasStateFile) {
      const now = new Date().toISOString();
      const empty: PersistedPolicyState = {
        version: 1,
        updatedAt: now,
        grants: [],
        workflows: [],
        quotas: [],
        auditLog: [],
        requestHistory: [],
      };
      writeProjectState(this.statePath, empty);
      return empty;
    }

    assertPlainFile(this.statePath);
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.statePath, 'utf8'));
    } catch {
      throw new Error('[policy:corrupt-state] El archivo de política de permisos no es JSON válido.');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || (parsed as Record<string, unknown>).version !== 1) {
      throw new Error('[policy:corrupt-state] El estado de política de permisos tiene versión o estructura inválida.');
    }
    const record = parsed as Partial<PersistedPolicyState>;
    if (
      !Array.isArray(record.grants) ||
      (record.chatGrants !== undefined && (!Array.isArray(record.chatGrants) ||
        record.chatGrants.some(item => !item || typeof item.id !== 'string' || !/^chat-[a-f0-9-]{36}$/.test(item.id) ||
          typeof item.binding !== 'string' || !/^[a-f0-9]{64}$/.test(item.binding)))) ||
      record.grants.some(item => !item || typeof item !== 'object' || Array.isArray(item)) ||
      (record.workflows !== undefined && !Array.isArray(record.workflows)) ||
      (record.quotas !== undefined && !Array.isArray(record.quotas)) ||
      (record.auditLog !== undefined && !Array.isArray(record.auditLog)) ||
      (record.requestHistory !== undefined && !Array.isArray(record.requestHistory))
    ) {
      throw new Error('[policy:corrupt-state] El estado de política de permisos tiene colecciones dañadas.');
    }
    return {
      version: 1,
      updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : new Date().toISOString(),
      grants: record.grants,
      ...(record.chatGrants && { chatGrants: record.chatGrants }),
      workflows: record.workflows ?? [],
      quotas: record.quotas ?? [],
      auditLog: record.auditLog ?? [],
      requestHistory: record.requestHistory ?? [],
    };
  }

  private saveState(state: PersistedPolicyState): PolicyBrokerSnapshot {
    state.updatedAt = new Date().toISOString();
    if (state.auditLog.length > MAX_AUDIT_ENTRIES) {
      state.auditLog = state.auditLog.slice(state.auditLog.length - MAX_AUDIT_ENTRIES);
    }
    if (state.requestHistory.length > MAX_REQUEST_HISTORY) {
      state.requestHistory = state.requestHistory.slice(state.requestHistory.length - MAX_REQUEST_HISTORY);
    }
    this.ensurePlainPolicyDir();
    assertPlainFile(this.statePath);
    writeProjectState(this.statePath, state);
    return this.snapshotOf(state);
  }

  private snapshotOf(state: PersistedPolicyState): PolicyBrokerSnapshot {
    return {
      statePath: this.statePath,
      updatedAt: state.updatedAt,
      grants: state.grants,
      ...(state.chatGrants && { chatGrants: state.chatGrants.map(({binding: _, ...visible}) => visible) }),
      workflows: state.workflows,
      quotas: state.quotas,
      auditLog: state.auditLog,
      requestHistory: state.requestHistory,
    };
  }

  private appendAudit(state: PersistedPolicyState, action: string, detail: string, delegation?: PolicyAuditEntry['delegation']): void {
    state.auditLog.push({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      at: new Date().toISOString(),
      action,
      detail,
      ...(delegation && { delegation }),
    });
  }

  async getSnapshot(): Promise<PolicyBrokerSnapshot> {
    return this.withLock(() => this.snapshotOf(this.loadState()));
  }

  async grantPermission(input: GrantPermissionInput): Promise<PolicyBrokerSnapshot> {
    return this.withLock(() => {
      const projectId = input.projectId?.trim();
      if (!projectId || projectId.length > 200) {
        throw new Error('Indica un proyecto válido (o "global") para conceder el permiso.');
      }
      if (!VALID_AGENTS.has(input.agentId)) {
        throw new Error(`Agente desconocido para política de permisos: ${String(input.agentId)}`);
      }
      if (!VALID_CAPABILITIES.has(input.capability)) {
        throw new Error(`Capacidad de permiso desconocida: ${String(input.capability)}`);
      }

      let resolvedScope: string | null = null;
      if (input.pathScope && input.pathScope.trim()) {
        const trimmed = input.pathScope.trim();
        if (trimmed.includes('\0') || !isAbsolute(trimmed)) {
          throw new Error('El alcance de ruta del permiso debe ser una ruta absoluta sin caracteres de control.');
        }
        assertNoSymlinkSegments(trimmed, { allowMissingSuffix: true });
        resolvedScope = resolve(trimmed);
      }

      const state = this.loadState();
      const grant: PolicyGrant = {
        id: `grant-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        projectId,
        agentId: input.agentId,
        capability: input.capability,
        pathScope: resolvedScope,
        status: 'active',
        grantedAt: new Date().toISOString(),
        grantedBy: input.grantedBy?.trim() || 'usuario',
        reason: input.reason?.trim() || 'Permiso explícito concedido por el usuario.',
        revokedAt: null,
        revokedReason: null,
      };
      state.grants.push(grant);
      this.appendAudit(
        state,
        'grant',
        `${grant.agentId} obtuvo '${grant.capability}' en ${grant.projectId}${grant.pathScope ? ` (${grant.pathScope})` : ''}.`,
      );
      return this.saveState(state);
    });
  }

  // Deliberately not a network/delegation capability. Only Main can remember the
  // result of its trusted dialog. Policy IPC exposes only the list and revocation.
  chatTextGrantId(binding: string): string | undefined {
    return this.loadState().chatGrants?.find(g => g.binding === binding)?.id;
  }

  rememberChatText(binding: string, scope: Omit<ChatTextGrant, 'id' | 'grantedAt'>): string {
    if (!/^[a-f0-9]{64}$/.test(binding)) throw new Error('El alcance del envío no es válido.');
    const state = this.loadState();
    const existing = state.chatGrants?.find(g => g.binding === binding);
    if (existing) return existing.id;
    const id = 'chat-' + randomUUID();
    // Los de un solo modelo o modo ya no se consultan: este los incluye.
    state.chatGrants = state.chatGrants?.filter(g => !g.mode || g.agent !== scope.agent || g.projectId !== scope.projectId || g.accountHint !== scope.accountHint);
    (state.chatGrants ??= []).push({ ...scope, id, binding, grantedAt: new Date().toISOString() });
    this.appendAudit(state, 'chat:permiso', `Envíos de texto autorizados · ${scope.agent} · ${id}`);
    this.saveState(state);
    return id;
  }

  async revokePermission(input: RevokePermissionInput): Promise<PolicyBrokerSnapshot> {
    return this.withLock(() => {
      const state = this.loadState();
      const chat = state.chatGrants?.find(g => g.id === input.grantId);
      if (chat) {
        state.chatGrants = state.chatGrants!.filter(g => g.binding !== chat.binding);
        this.appendAudit(state, 'chat:revocar', `Envíos de texto revocados · ${chat.agent} · ${chat.id}`);
        return this.saveState(state);
      }
      const grant = state.grants.find(g => g.id === input.grantId);
      if (!grant) {
        throw new Error(`Permiso no encontrado: ${input.grantId}`);
      }
      grant.status = 'revoked';
      grant.revokedAt = new Date().toISOString();
      grant.revokedReason = input.reason?.trim() || 'Revocado explícitamente por el usuario.';
      this.appendAudit(state, 'revoke', `Permiso ${grant.id} (${grant.agentId}/${grant.capability}) revocado.`);
      return this.saveState(state);
    });
  }

  private delegationGrant(grants: PolicyGrant[], scope: ProjectDelegationScope): PolicyGrant | undefined {
    if (!canReuseDelegation(scope)) return undefined;
    return grants.find(grant => grant.status === 'active' && grant.capability === 'network' &&
      grant.projectId === scope.projectId && grant.agentId === scope.agentId &&
      grant.delegation?.accountKey === scope.accountKey && grant.delegation.projectRoot === scope.projectRoot &&
      grant.delegation.rootIdentity === scope.rootIdentity &&
      (grant.delegation.operation ?? 'project-prompt') === (scope.operation ?? 'project-prompt') &&
      grant.delegation.destination === scope.destination &&
      grant.delegation.bundle?.sha256 === scope.bundle?.sha256 &&
      grant.delegation.bundle?.bytes === scope.bundle?.bytes &&
      grant.delegation.bundle?.label === scope.bundle?.label &&
      grant.delegation.effort === scope.effort &&
      grant.delegation.model === scope.model && grant.delegation.sessionId === scope.sessionId &&
      grant.pathScope === scope.targetPath);
  }

  useDelegationGrant(scope: ProjectDelegationScope): boolean {
    const state = this.loadState();
    const grant = this.delegationGrant(state.grants, scope);
    if (!grant) return false;
    this.appendAudit(state, 'delegación', `Aplicado ${grant.id} · ${scope.agentId} · ${scope.projectId}`, { scope, decision: 'allow-always' });
    this.saveState(state);
    return true;
  }

  delegationGrantId(scope: ProjectDelegationScope): string | null {
    return this.delegationGrant(this.loadState().grants, scope)?.id ?? null;
  }

  hasDelegationGrant(scope: ProjectDelegationScope): boolean {
    return this.delegationGrantId(scope) !== null;
  }

  recordDelegationDecision(scope: ProjectDelegationScope, decision: DelegationDecision): void {
    const state = this.loadState();
    if ((decision === 'allow-always' || decision === 'allow-session') && !scope.accountKey) {
      throw new Error('El permiso reutilizable requiere una cuenta verificada.');
    }
    if ((decision === 'allow-always' || decision === 'allow-session') && !canReuseDelegation(scope)) {
      throw new Error('Esta operación solo admite una autorización de un uso.');
    }
    if (decision === 'allow-always' && !this.delegationGrant(state.grants, scope)) {
      state.grants.push({
        id: 'grant-' + randomUUID(),
        projectId: scope.projectId,
        agentId: scope.agentId,
        capability: 'network',
        pathScope: scope.targetPath,
        status: 'active',
        grantedAt: new Date().toISOString(),
        grantedBy: 'usuario',
        reason: scope.bundle ? 'Enviar el contexto autorizado para esta etapa y modelo.' : 'Enviar la instrucción y el adjunto indicado con la cuenta verificada.',
        revokedAt: null,
        revokedReason: null,
        delegation: { accountKey: scope.accountKey!, projectRoot: scope.projectRoot, rootIdentity: scope.rootIdentity, operation: scope.operation ?? 'project-prompt',
          ...(scope.bundle && { bundle: scope.bundle }), ...(scope.model && { model: scope.model }),
          ...(scope.effort && { effort: scope.effort }),
          ...(scope.sessionId && { sessionId: scope.sessionId }), ...(scope.destination && { destination: scope.destination }) },
      });
    }
    this.appendAudit(state, 'delegación',
      `${scope.agentId} · ${scope.projectId} · ${scope.operation ?? 'project-prompt'} · ${decision} · ${scope.targetPath ?? scope.projectRoot}`,
      { scope, decision });
    this.saveState(state);
  }

  /** A decision receipt is not a reusable permission. Do not retain paths, code or prompts. */
  recordChatAction(agent: string, kind: string, digest: string, allowed: boolean): void {
    const state = this.loadState();
    this.appendAudit(state, 'chat:decisión',
      `${agent} · ${kind} · ${allowed ? 'autorizada una vez' : 'denegada'} · SHA-256 ${digest}`);
    this.saveState(state);
  }

  private evaluateGrantsInMemory(grants: readonly PolicyGrant[], input: PolicyEvaluateInput): PolicyEvaluateResult {
    if (input.authority === 'imported-untrusted') {
      return {
        allowed: false,
        grantId: null,
        reason: 'El historial importado no confiable (imported-untrusted) nunca otorga permisos operativos.',
      };
    }

    const candidates = grants.filter(
      g =>
        g.status === 'active' &&
        !g.delegation &&
        (g.projectId === input.projectId || g.projectId === 'global') &&
        g.agentId === input.agentId &&
        g.capability === input.capability,
    );

    if (candidates.length === 0) {
      return {
        allowed: false,
        grantId: null,
        reason: `Sin permiso activo '${input.capability}' para ${input.agentId} en el proyecto ${input.projectId}.`,
      };
    }

    // El alcance de ruta de un permiso vale para cualquier capacidad: un permiso
    // 'child-process' o 'network' acotado a una carpeta no autoriza un destino fuera de ella.
    // Con ruta objetivo, esas capacidades pasan por la misma comprobación que los archivos.
    const needsTargetForScopedGrant = input.capability === 'file-read' || input.capability === 'file-write' ||
      input.capability === 'child-process';
    if (needsTargetForScopedGrant || input.targetPath?.trim()) {
      const target = input.targetPath?.trim();
      if (target) {
        if (target.includes('\0') || !isAbsolute(target)) {
          return { allowed: false, grantId: null, reason: 'Ruta objetivo inválida.' };
        }
        try {
          assertNoSymlinkSegments(target, { allowMissingSuffix: true });
        } catch (error) {
          return {
            allowed: false,
            grantId: null,
            reason: error instanceof Error ? error.message : 'Enlace simbólico rechazado.',
          };
        }
        const scopedMatch = candidates.find(grant => {
          if (!grant.pathScope) return true;
          const scope = grant.pathScope;
          const rel = relative(resolve(scope), resolve(target));
          if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) return false;
          try {
            assertNoSymlinkSegments(scope, { allowMissingSuffix: true });
            return isPathWithinRoot(scope, target, { allowRoot: true });
          } catch {
            return false;
          }
        });
        if (!scopedMatch) {
          return {
            allowed: false,
            grantId: null,
            reason: `La ruta ${target} queda fuera del alcance autorizado por los permisos activos.`,
          };
        }
        return {
          allowed: true,
          grantId: scopedMatch.id,
          reason: `Autorizado por ${scopedMatch.id}.`,
        };
      }

      const unscoped = candidates.find(g => !g.pathScope);
      if (unscoped) {
        return { allowed: true, grantId: unscoped.id, reason: `Autorizado por ${unscoped.id}.` };
      }
      return {
        allowed: false,
        grantId: null,
        reason: 'Los permisos activos requieren especificar targetPath dentro del alcance permitido.',
      };
    }

    // La autorización de red se consulta por proyecto cuando no hay una ruta asociada.
    const match = candidates[0]!;
    return { allowed: true, grantId: match.id, reason: `Autorizado por ${match.id}.` };
  }

  /** Inspect the grant backing a listing without recording a dispatch. */
  inspectAccess(input: PolicyEvaluateInput): PolicyEvaluateResult {
    return this.evaluateGrantsInMemory(this.loadState().grants, input);
  }

  /** Recheck previously audited requests at dispatch against one current snapshot. */
  assertAccessStillAllowed(inputs: readonly PolicyEvaluateInput[]): void {
    this.requireGrantIds(inputs);
  }

  /** Identify the exact grants behind a pending decision without recording a second request. */
  requireGrantIds(inputs: readonly PolicyEvaluateInput[]): string[] {
    const { grants } = this.loadState();
    return inputs.map(input => {
      const decision = this.evaluateGrantsInMemory(grants, input);
      if (!decision.allowed || !decision.grantId) throw new Error(decision.reason);
      return decision.grantId;
    });
  }

  async evaluateAccess(input: PolicyEvaluateInput): Promise<PolicyEvaluateResult> {
    if (input.authority === 'imported-untrusted') {
      return {
        allowed: false,
        grantId: null,
        reason: 'El historial importado no confiable (imported-untrusted) nunca otorga permisos operativos.',
      };
    }

    return this.withLock(() => {
      const state = this.loadState();
      const result = this.evaluateGrantsInMemory(state.grants, input);
      const trimmedTarget = input.targetPath?.trim() || null;
      state.requestHistory.push({
        id: `req-${Date.now()}-${randomUUID().slice(0, 6)}`,
        at: new Date().toISOString(),
        projectId: input.projectId,
        agentId: input.agentId,
        capability: input.capability,
        targetPath: trimmedTarget,
        allowed: result.allowed,
        grantId: result.grantId,
        reason: result.reason,
      });
      this.saveState(state);
      return result;
    });
  }

  async simulatePolicyChange(input: SimulatePolicyChangeInput): Promise<PolicySimulationResult> {
    return this.withLock(() => {
      const projectId = input.projectId?.trim();
      if (!projectId || projectId.length > 200) {
        throw new Error('[policy:invalid-input] Indica el proyecto para simular el cambio de permisos.');
      }
      if (input.operation !== 'grant' && input.operation !== 'revoke') {
        throw new Error('[policy:invalid-input] La simulación requiere operación "grant" o "revoke".');
      }

      const state = this.loadState();
      const simulatedGrants = state.grants.map(g => ({ ...g }));

    if (input.operation === 'revoke') {
      const targetId = input.grantId?.trim();
      const target = simulatedGrants.find(g => g.id === targetId && (g.projectId === projectId || g.projectId === 'global'));
      if (!target) {
        throw new Error(`[policy:grant-not-found] Permiso no encontrado para simular revocación: ${String(input.grantId)}`);
      }
      target.status = 'revoked';
    } else {
      if (!input.agentId || !VALID_AGENTS.has(input.agentId)) {
        throw new Error(`[policy:invalid-agent] Agente desconocido para simulación: ${String(input.agentId)}`);
      }
      if (!input.capability || !VALID_CAPABILITIES.has(input.capability)) {
        throw new Error(`[policy:invalid-capability] Capacidad desconocida para simulación: ${String(input.capability)}`);
      }
      let resolvedScope: string | null = null;
      if (input.pathScope && input.pathScope.trim()) {
        const trimmed = input.pathScope.trim();
        if (trimmed.includes('\0') || !isAbsolute(trimmed)) {
          throw new Error('El alcance de ruta simulado debe ser una ruta absoluta sin caracteres de control.');
        }
        assertNoSymlinkSegments(trimmed, { allowMissingSuffix: true });
        resolvedScope = resolve(trimmed);
      }
      simulatedGrants.push({
        id: 'sim-candidate',
        projectId,
        agentId: input.agentId,
        capability: input.capability,
        pathScope: resolvedScope,
        status: 'active',
        grantedAt: new Date().toISOString(),
        grantedBy: 'simulador',
        reason: 'Regla candidata en simulación (no aplicada).',
        revokedAt: null,
        revokedReason: null,
      });
    }

    const history = state.requestHistory.filter(r => r.projectId === projectId);
    const newlyAllowed: PolicySimulationDiff[] = [];
    const newlyDenied: PolicySimulationDiff[] = [];

    for (const req of history) {
      const evalInput: PolicyEvaluateInput = {
        projectId,
        agentId: req.agentId,
        capability: req.capability,
        ...(req.targetPath ? { targetPath: req.targetPath } : {}),
      };
      const before = this.evaluateGrantsInMemory(state.grants, evalInput);
      const after = this.evaluateGrantsInMemory(simulatedGrants, evalInput);
      if (before.allowed === after.allowed) continue;
      const changes = after.allowed ? newlyAllowed : newlyDenied;
      changes.push({
        requestId: req.id,
        at: req.at,
        agentId: req.agentId,
        capability: req.capability,
        targetPath: req.targetPath,
        previousAllowed: before.allowed,
        simulatedAllowed: after.allowed,
        previousReason: before.reason,
        simulatedReason: after.reason,
        change: after.allowed ? 'newly-allowed' : 'newly-denied',
      });
    }

    const changedCount = newlyAllowed.length + newlyDenied.length;
    const unchangedCount = history.length - changedCount;
    return {
      projectId,
      operation: input.operation,
      dryRun: true,
      ruleApplied: false,
      evaluatedCount: history.length,
      changedCount,
      unchangedCount,
      newlyAllowed,
      newlyDenied,
      summary: `Simulación sin efecto: evaluadas ${history.length} solicitudes (${newlyAllowed.length} pasarían a permitidas, ${newlyDenied.length} quedarían bloqueadas).`,
    };
    });
  }

  async createWorkflow(input: CreateWorkflowInput): Promise<PolicyBrokerSnapshot> {
    return this.withLock(() => {
      const projectId = input.projectId?.trim();
      const title = input.title?.trim();
      if (!projectId || !title || title.length > 200) {
        throw new Error('Indica un proyecto y un título válido (1–200 caracteres) para el flujo.');
      }
      if (
        !VALID_AGENTS.has(input.plannerAgent) ||
        !VALID_AGENTS.has(input.implementerAgent) ||
        !VALID_AGENTS.has(input.reviewerAgent)
      ) {
        throw new Error('Selecciona agentes válidos para Plan, Implementación y Revisión.');
      }
      if (input.implementerAgent === input.reviewerAgent) {
        throw new Error('El agente revisor debe ser distinto del implementador para evitar la autoaprobación.');
      }

      const state = this.loadState();
      const now = new Date().toISOString();
      const wf: WorkflowChain = {
        id: `wf-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        projectId,
        title,
        plannerAgent: input.plannerAgent,
        implementerAgent: input.implementerAgent,
        reviewerAgent: input.reviewerAgent,
        stage: 'plan',
        waitReason: 'none',
        trackedFiles: [],
        reviewVerdict: 'pending',
        notes: [`Flujo creado: ${input.plannerAgent} → ${input.implementerAgent} → ${input.reviewerAgent}.`],
        createdAt: now,
        updatedAt: now,
      };
      state.workflows.push(wf);
      this.appendAudit(state, 'workflow:create', `${wf.title} (${wf.id}) en proyecto ${projectId}.`);
      return this.saveState(state);
    });
  }

  async recordImplementation(input: RecordImplementationInput): Promise<PolicyBrokerSnapshot> {
    return this.withLock(() => {
      const state = this.loadState();
      const wf = state.workflows.find(w => w.id === input.workflowId);
      if (!wf) throw new Error(`Flujo no encontrado: ${input.workflowId}`);
      if (!Array.isArray(input.trackedFilePaths) || input.trackedFilePaths.length === 0) {
        throw new Error('Indica al menos un archivo implementado para sellar su SHA-256 antes de revisión.');
      }
      if (input.trackedFilePaths.length > MAX_TRACKED_FILE_COUNT) {
        throw new Error(`No se pueden sellar más de ${MAX_TRACKED_FILE_COUNT} archivos por implementación.`);
      }

      const projectRoot = this.resolveConfiguredProjectRoot(wf.projectId);
      const trackedFiles = input.trackedFilePaths.map(rawPath => {
        if (typeof rawPath !== 'string') {
          throw new Error('Cada ruta de archivo rastreado debe ser texto.');
        }
        const hashed = this.hashTrackedFile(rawPath, projectRoot);
        return { path: hashed.path, sha256AtImplementation: hashed.sha256 };
      });

      wf.trackedFiles = trackedFiles;
      wf.stage = 'review';
      wf.waitReason = 'none';
      wf.reviewVerdict = 'pending';
      wf.updatedAt = new Date().toISOString();
      wf.notes.push(
        input.note?.trim() ||
          `Implementación registrada por ${wf.implementerAgent} (${trackedFiles.length} archivo(s) sellados). Listo para revisión de ${wf.reviewerAgent}.`,
      );
      this.appendAudit(state, 'workflow:implement', `${wf.id} pasó a revisión (${trackedFiles.length} SHA-256).`);
      return this.saveState(state);
    });
  }

  async verifyAndReviewWorkflow(input: VerifyReviewWorkflowInput): Promise<VerifyReviewWorkflowResult> {
    return this.withLock(() => {
      if (input.verdict !== 'approved' && input.verdict !== 'changes-requested') throw new Error('Veredicto de revisión inválido.');
      const state = this.loadState();
      const wf = state.workflows.find(w => w.id === input.workflowId);
      if (!wf) throw new Error(`Flujo no encontrado: ${input.workflowId}`);
      if (wf.implementerAgent === wf.reviewerAgent) throw new Error('El agente revisor debe ser distinto del implementador para evitar la autoaprobación.');
      if (wf.trackedFiles.length === 0) {
        throw new Error('Registra primero los archivos implementados antes de cerrar la revisión.');
      }

      const projectRoot = this.resolveConfiguredProjectRoot(wf.projectId);
      const changedFiles: string[] = [];
      for (const file of wf.trackedFiles) {
        try {
          const hashed = this.hashTrackedFile(file.path, projectRoot);
          if (hashed.sha256 !== file.sha256AtImplementation) {
            changedFiles.push(file.path);
          }
        } catch {
          changedFiles.push(file.path);
        }
      }

      wf.updatedAt = new Date().toISOString();
      if (changedFiles.length > 0) {
        wf.stage = 'invalidated';
        wf.reviewVerdict = 'invalidated-by-external-change';
        wf.notes.push(
          `Revisión invalidada por cambios externos detectados tras la implementación en: ${changedFiles.join(', ')}.`,
        );
        this.appendAudit(state, 'workflow:invalidated', `${wf.id} invalidado por cambio externo (${changedFiles.length} archivo(s)).`);
        const snapshot = this.saveState(state);
        return { snapshot, invalidatedByExternalChange: true, changedFiles };
      }

      wf.reviewVerdict = input.verdict;
      wf.stage = input.verdict === 'approved' ? 'approved' : 'implementation';
      wf.waitReason = 'none';
      wf.notes.push(
        input.note?.trim() ||
          `Revisión (${input.verdict}) emitida por ${wf.reviewerAgent} sin alteraciones externas.`,
      );
      this.appendAudit(state, 'workflow:review', `${wf.id} revisado por ${wf.reviewerAgent}: ${input.verdict}.`);
      const snapshot = this.saveState(state);
      return { snapshot, invalidatedByExternalChange: false, changedFiles: [] };
    });
  }

  async setWorkflowWaitState(input: SetWorkflowWaitInput): Promise<PolicyBrokerSnapshot> {
    return this.withLock(() => {
      if (!VALID_WAIT_REASONS.has(input.waitReason)) {
        throw new Error(`Motivo de espera inválido: ${String(input.waitReason)}`);
      }
      const state = this.loadState();
      const wf = state.workflows.find(w => w.id === input.workflowId);
      if (!wf) throw new Error(`Flujo no encontrado: ${input.workflowId}`);
      wf.waitReason = input.waitReason;
      wf.updatedAt = new Date().toISOString();
      if (input.note?.trim()) wf.notes.push(input.note.trim());
      this.appendAudit(state, 'workflow:wait', `${wf.id} espera=${input.waitReason}.`);
      return this.saveState(state);
    });
  }

  async recordQuotaObservation(input: RecordQuotaInput): Promise<PolicyBrokerSnapshot> {
    return this.withLock(() => {
      if (!VALID_AGENTS.has(input.provider)) {
        throw new Error(`Proveedor desconocido: ${String(input.provider)}`);
      }
      const provenance = input.provenance?.trim();
      if (!provenance) {
        throw new Error('Toda lectura de cuota requiere indicar su procedencia verificable.');
      }

      const state = this.loadState();
      const entry: ProviderQuotaStatus = {
        provider: input.provider,
        state: input.state,
        provenance,
        observedAt: new Date().toISOString(),
        sessionId: input.sessionId?.trim() || null,
        inputTokens:
          typeof input.inputTokens === 'number' && Number.isFinite(input.inputTokens)
            ? Math.max(0, Math.round(input.inputTokens))
            : null,
        outputTokens:
          typeof input.outputTokens === 'number' && Number.isFinite(input.outputTokens)
            ? Math.max(0, Math.round(input.outputTokens))
            : null,
        resetNote: input.resetNote?.trim() || null,
      };

      const existingIdx = state.quotas.findIndex(q => q.provider === input.provider);
      if (existingIdx >= 0) state.quotas[existingIdx] = entry;
      else state.quotas.push(entry);

      this.appendAudit(state, 'quota', `${entry.provider}: ${entry.state} (procedencia: ${entry.provenance}).`);
      return this.saveState(state);
    });
  }
}
