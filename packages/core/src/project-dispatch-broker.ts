import { lstatSync, realpathSync } from 'node:fs';
import { isProviderAccountKey, type DispatchPermit, type ProviderAccount } from '../../agents/src/provider-account.ts';
import { claimAntigravityTextRequest } from '../../agents/src/antigravity-text-turn.ts';
import { checkModelEffort } from '../../contracts/src/model-effort.ts';
import { canDelegate } from '../../contracts/src/agent-capabilities.ts';
import { canReuseDelegation } from '../../contracts/src/delegation-view.ts';
import type { DelegationDecision, ProjectDelegationScope } from '../../contracts/src/policy-broker.ts';
import { resolveTextOutput } from '../../storage/src/acp-outputs.ts';
import { assertLocalProjectPath, assertPlainDirectory } from '../../storage/src/acp-workspace-store.ts';
import type { PolicyBrokerService } from './policy-broker-service.ts';
import { readCodexDocument } from './codex-project-service.ts';

export interface ProjectDispatchRequest {
  effort?: ProjectDelegationScope['effort'];
  agentId: ProjectDelegationScope['agentId'];
  operation?: ProjectDelegationScope['operation'];
  bundle?: ProjectDelegationScope['bundle'];
  model?: string;
  sessionId?: string;
  destination?: string;
  projectId: string;
  projectRoot: string;
  file: string;
  expectedContent?: string;
  account: ProviderAccount | null;
  signal: AbortSignal;
}

export type AuthorizeProjectDispatch = (request: ProjectDispatchRequest) => Promise<DispatchPermit | null>;

type AskUser = (scope: ProjectDelegationScope, accountLabel: string | null, signal: AbortSignal) => Promise<DelegationDecision>;
type DelegationPolicy = Pick<PolicyBrokerService, 'useDelegationGrant' | 'delegationGrantId' | 'recordDelegationDecision'>;

function fileIdentity(path: string): string {
  const entry = lstatSync(path, { bigint: true });
  if (entry.isDirectory()) return `${entry.dev}:${entry.ino}`;
  if (!entry.isFile() || entry.nlink !== 1n) throw new Error('El archivo de delegación debe ser regular y tener un solo enlace.');
  return `${entry.dev}:${entry.ino}:${entry.size}:${entry.mtimeNs}`;
}

export class ProjectDispatchBroker {
  private readonly sessionGrants = new Set<string>();
  private lastDialog: Promise<void> = Promise.resolve();
  private readonly policy: DelegationPolicy;
  private readonly askUser: AskUser;

  constructor(policy: DelegationPolicy, askUser: AskUser) {
    this.policy = policy;
    this.askUser = askUser;
  }

  async authorize(request: ProjectDispatchRequest, options?: { onceOnly: true }): Promise<DispatchPermit | null> {
    const { agentId, projectId, projectRoot, file, expectedContent, account, signal } = request;
    if (signal.aborted) return null;
    const operation = request.operation === undefined ? 'project-prompt' : request.operation;
    const bundle = request.bundle;
    const needsBundle = operation === 'egm-stage' || operation === 'team-step';
    const accountLabel = account?.label ?? null;
    const allowed = agentId === 'antigravity' && (operation === 'team-step' || operation === 'egm-stage')
      ? claimAntigravityTextRequest(request)
      : canDelegate(agentId, operation);
    const checkCapability = () => {
      if (!allowed ||
          (operation.startsWith('acp-') && (operation === 'acp-read') !== !!file)) {
        throw new Error('Acción fuera del alcance del adaptador.');
      }
    };
    checkCapability();
    if (needsBundle !== !!bundle || (bundle && (file || !/^[a-f0-9]{64}$/.test(bundle.sha256) ||
        !Number.isSafeInteger(bundle.bytes) || bundle.bytes < 1 || typeof bundle.label !== 'string' || !bundle.label.trim() || bundle.label.length > 256 ||
        /[\x00-\x1f]/.test(bundle.label) || !request.model))) throw new Error('Falta el contexto exacto de la delegación.');
    const effort = checkModelEffort(agentId, request.model ?? '', request.effort);
    for (const id of [request.model, request.sessionId, request.destination]) {
      if (id !== undefined && (typeof id !== 'string' || id.length > 1024 || /[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(id))) {
        throw new Error('El destino de la delegación no tiene un identificador válido.');
      }
    }
    if (account && !isProviderAccountKey(account.key)) throw new Error('La identidad de la cuenta es inválida.');
    assertLocalProjectPath(projectRoot);
    assertPlainDirectory(projectRoot);
    const root = realpathSync.native(projectRoot);
    const targetPath = file ? resolveTextOutput(root, file) : null;
    const rootId = fileIdentity(root);
    const targetId = targetPath ? fileIdentity(targetPath) : null;
    const checkContent = () => {
      if (targetPath && expectedContent !== undefined && readCodexDocument(root, file).content !== expectedContent) {
        throw new Error('El contenido del archivo cambió después de preparar la instrucción. Selecciónalo de nuevo.');
      }
    };
    checkContent();
    const scope: ProjectDelegationScope = { agentId, operation, projectId, projectRoot: root, rootIdentity: rootId, targetPath, accountKey: account?.key ?? null,
      ...(effort && { effort }),
      ...(bundle && { bundle: { sha256: bundle.sha256, bytes: bundle.bytes, label: bundle.label } }), ...(request.model && { model: request.model }),
      ...(request.sessionId && { sessionId: request.sessionId }), ...(request.destination && { destination: request.destination }) };
    if (scope.bundle) Object.freeze(scope.bundle);
    Object.freeze(scope);
    const key = JSON.stringify([agentId, operation, projectId, root, rootId, targetPath, scope.accountKey,
      bundle?.sha256, bundle?.bytes, bundle?.label, scope.model, scope.effort, scope.sessionId, scope.destination]);
    const reusable = !options?.onceOnly && canReuseDelegation(scope);
    const permit = (grantId?: string) => () => {
      signal.throwIfAborted();
      checkCapability();
      if (request.agentId !== agentId || (request.operation === undefined ? 'project-prompt' : request.operation) !== operation ||
          request.projectId !== projectId || request.projectRoot !== projectRoot || request.file !== file || request.expectedContent !== expectedContent ||
          (request.account?.key ?? null) !== scope.accountKey || request.signal !== signal ||
          request.model !== scope.model || request.effort !== scope.effort ||
          request.sessionId !== scope.sessionId || request.destination !== scope.destination ||
          request.bundle?.sha256 !== scope.bundle?.sha256 || request.bundle?.bytes !== scope.bundle?.bytes ||
          request.bundle?.label !== scope.bundle?.label) throw new Error('Cambió el alcance de la delegación. Vuelve a revisarlo.');
      assertPlainDirectory(projectRoot);
      if (realpathSync.native(projectRoot) !== root || fileIdentity(root) !== rootId) throw new Error('La carpeta del proyecto cambió durante la autorización.');
      if (targetPath && (resolveTextOutput(root, file) !== targetPath || fileIdentity(targetPath) !== targetId)) {
        throw new Error('El archivo cambió durante la autorización.');
      }
      checkContent();
      if (grantId !== undefined && this.policy.delegationGrantId(scope) !== grantId) {
        throw new Error('El permiso de delegación se revocó antes del envío.');
      }
    };
    const persistentPermit = () => {
      const id = this.policy.delegationGrantId(scope);
      return id ? permit(id) : null;
    };
    const reuse = () => {
      if (!reusable) return null;
      if (this.sessionGrants.has(key)) {
        this.policy.recordDelegationDecision(scope, 'allow-session');
        return permit();
      }
      return this.policy.useDelegationGrant(scope) ? persistentPermit() : null;
    };
    const existing = reuse();
    if (existing) return existing;
    const result = this.lastDialog.then(async () => {
      if (signal.aborted) return null;
      permit()();
      // A previous dialog may have just authorized this same scope for both callers.
      const granted = reuse();
      if (granted) return granted;
      const requested = await this.askUser(scope, accountLabel, signal);
      if (signal.aborted) return null;
      const decision = requested === 'allow-once' || (reusable && (requested === 'allow-session' || requested === 'allow-always'))
        ? requested : 'deny';
      if (decision !== 'deny') permit()();
      this.policy.recordDelegationDecision(scope, decision);
      if (decision === 'allow-session') this.sessionGrants.add(key);
      if (decision === 'deny') return null;
      return decision === 'allow-always' ? persistentPermit() : permit();
    });
    this.lastDialog = result.then(() => {}, () => {});
    const cancelled = Promise.withResolvers<null>();
    const onAbort = () => cancelled.resolve(null);
    signal.addEventListener('abort', onAbort, { once: true });
    try { return await Promise.race([result, cancelled.promise]); }
    finally { signal.removeEventListener('abort', onAbort); }
  }
}
