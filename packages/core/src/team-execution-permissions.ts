import { randomUUID } from 'node:crypto';
import fsSync, { mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  READONLY_TEAM_AGENTS,
  connectionIdOf,
  isApiWorkerMemberId,
  type ApiWorkerMemberId,
  type TeamMemberId,
} from '../../contracts/src/api-workers.ts';
import type { PolicyAgentId } from '../../contracts/src/policy-broker.ts';
import {
  teamPermissionScopes,
  type ConfirmTeamRunInput,
  type TeamExecutionRun,
  type TeamRunSeat,
} from '../../contracts/src/team-execution.ts';
import { assertPlainDirectory } from '../../storage/src/acp-workspace-store.ts';
import type { ApiConnectionSeal, ApiWorkerCall, ApiWorkerCallResult } from './api-connection-service.ts';
import { PolicyBrokerService } from './policy-broker-service.ts';
import { cleanupOptions, normalizeRel } from './team-execution-git.ts';

/** Obreros por API para el equipo. Lo implementa ApiConnectionService; nunca expone la llave. */
export interface TeamApiWorkers {
  seal(connectionId: string): ApiConnectionSeal | null;
  call(input: ApiWorkerCall): Promise<ApiWorkerCallResult>;
}

// Compatibilidad de plantillas. La disponibilidad y las funciones se comprueban por separado.
export const TEAM_CANDIDATES: ReadonlySet<PolicyAgentId> = new Set(READONLY_TEAM_AGENTS);
export const bundleIdPattern = /^bundle-[0-9a-f-]{36}$/;
export const stagingBundleDirectories = new Set<string>();

export function bundleBroker(dataRoot: string, id: string): PolicyBrokerService {
  if (!bundleIdPattern.test(id)) throw new Error('[team:invalid-bundle] Autorización inválida.');
  const directory = join(dataRoot, 'team-execution', id);
  assertPlainDirectory(directory);
  return new PolicyBrokerService(directory);
}

export function removeBundle(dataRoot: string, id: string, pendingBundleRemovals: Set<string>) {
  try {
    const broker = bundleBroker(dataRoot, id);
    fsSync.rmSync(broker.dataRoot, cleanupOptions);
    pendingBundleRemovals.delete(id);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') pendingBundleRemovals.delete(id);
    else if (bundleIdPattern.test(id)) pendingBundleRemovals.add(id);
  }
}

export function sweepBundles(
  dataRoot: string,
  dir: string,
  runs: TeamExecutionRun[],
  recovered: boolean,
  pendingBundleRemovals: Set<string>,
) {
  if (!recovered) {
    const referenced = new Set(runs.map(run => run.permissionBundleId));
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && bundleIdPattern.test(entry.name) && !referenced.has(entry.name) &&
          !stagingBundleDirectories.has(join(dir, entry.name))) pendingBundleRemovals.add(entry.name);
    }
  }
  for (const id of pendingBundleRemovals) removeBundle(dataRoot, id, pendingBundleRemovals);
}

export function revokeBundle(dataRoot: string, run: TeamExecutionRun, pendingBundleRemovals: Set<string>) {
  if (run.permissionBundleId) {
    stagingBundleDirectories.delete(join(dataRoot, 'team-execution', run.permissionBundleId));
    removeBundle(dataRoot, run.permissionBundleId, pendingBundleRemovals);
  }
  run.permissionBundleId = null;
}

/** Valida un obrero por API y devuelve su sello vigente. */
export function sealWorker(apiWorkers: TeamApiWorkers | undefined, memberId: ApiWorkerMemberId, model: string) {
  const seal = apiWorkers?.seal(connectionIdOf(memberId));
  if (!seal) throw new Error('[team:worker-unavailable] La conexión del obrero no existe o no tiene llave.');
  if (!seal.enabledModels.includes(model)) throw new Error('[team:invalid-model] El modelo "' + model + '" no está habilitado en la conexión del obrero.');
  return { connectionId: seal.connectionId, host: seal.host, accountKey: seal.accountKey };
}

/** Puestos sellados fuera de los frentes: supervisores, segunda opinión y orquestador por API. */
export function extraSeats(run: TeamExecutionRun): TeamRunSeat[] {
  return [...(run.supervisors ?? []), ...(run.secondOpinion ? [run.secondOpinion] : []), ...(run.orchestratorSeat ? [run.orchestratorSeat] : [])];
}

/** Renueva el sello de los puestos por API. `strict` falla si alguno ya no está disponible. */
export function resealSeats(apiWorkers: TeamApiWorkers | undefined, run: TeamExecutionRun, mode: 'strict' | 'lenient') {
  for (const seat of extraSeats(run)) {
    // El orquestador se sella al planificar; no forma parte del reparto que se autoriza al lanzar.
    if (!isApiWorkerMemberId(seat.agentId) || seat.role === 'orchestrator') continue;
    try { seat.worker = sealWorker(apiWorkers, seat.agentId, seat.model); }
    catch (error) { if (mode === 'strict') throw error; }
  }
}

/** Sellos de supervisores y segunda opinión que ya no coinciden con lo autorizado. */
export function staleSeatScopes(run: TeamExecutionRun): boolean {
  const roles = [...(run.supervisors ?? []), ...(run.secondOpinion ? [run.secondOpinion] : [])].filter(s => s.worker).map(s => s.role);
  if (!roles.length) return false;
  const current = teamPermissionScopes(run);
  return roles.some(role => JSON.stringify(run.approvedPermissions.find(s => s.role === role)) !== JSON.stringify(current.find(s => s.role === role)));
}

/** El obrero no abre procesos: basta el alcance sellado y que destino y llave sigan siendo los autorizados. */
export function evaluateWorkerPolicy(
  apiWorkers: TeamApiWorkers | undefined,
  run: TeamExecutionRun,
  role: string,
  memberId: ApiWorkerMemberId,
  sourceFiles: string[],
  model?: string,
): string | null {
  if (!run.permissionBundleId) return '[team:permission-denied] Falta la autorización del reparto.';
  const scope = run.approvedPermissions.find(s => s.role === role);
  if (!scope || scope.agentId !== memberId || sourceFiles.some(f => !scope.sourceFiles.includes(f)) || !scope.destination || !scope.accountKey) {
    return '[team:permission-denied] El obrero o sus fuentes quedan fuera del reparto autorizado.';
  }
  const seal = apiWorkers?.seal(connectionIdOf(memberId));
  if (!seal || seal.host !== scope.destination || seal.accountKey !== scope.accountKey) {
    return '[team:worker-changed] Cambió el destino o la llave del obrero desde la autorización. Vuelve a autorizar el reparto.';
  }
  if (model && !seal.enabledModels.includes(model)) return '[team:invalid-model] El modelo del obrero ya no está habilitado en su conexión.';
  return null;
}

export async function evaluatePolicyForWorkstream(
  dataRoot: string,
  apiWorkers: TeamApiWorkers | undefined,
  run: TeamExecutionRun,
  role: string,
  memberId: TeamMemberId,
  sourceFiles: string[],
  authority?: string,
  model?: string,
): Promise<string | null> {
  if (isApiWorkerMemberId(memberId)) return evaluateWorkerPolicy(apiWorkers, run, role, memberId, sourceFiles, model);
  const agentId = memberId as PolicyAgentId;
  if (!TEAM_CANDIDATES.has(agentId)) {
    return `[team:readonly-unsupported] El proveedor "${agentId}" no garantiza el modo de solo lectura. Elige un agente disponible en Equipos.`;
  }
  const { projectId, baseline: { projectRoot } } = run;
  if (!run.permissionBundleId) return '[team:permission-denied] Falta la autorización del reparto.';
  const scope = run.approvedPermissions.find(s => s.role === role);
  if (!scope || scope.agentId !== agentId || sourceFiles.some(f => !scope.sourceFiles.includes(f))) {
    return '[team:permission-denied] El destinatario o las fuentes quedan fuera del reparto autorizado.';
  }
  const broker = bundleBroker(dataRoot, run.permissionBundleId);
  const readTargets = sourceFiles.map(rel => normalizeRel(projectRoot, rel).absPath);
  for (const targetPath of readTargets) {
    const readDec = await broker.evaluateAccess({
      projectId,
      agentId,
      capability: 'file-read',
      targetPath,
      authority,
    });
    if (!readDec.allowed) return `[team:permission-denied] ${readDec.reason}`;
  }
  const childDec = await broker.evaluateAccess({
    projectId,
    agentId,
    capability: 'child-process',
    targetPath: projectRoot,
    authority,
  });
  if (!childDec.allowed) return `[team:permission-denied] ${childDec.reason}`;

  const netDec = await broker.evaluateAccess({
    projectId,
    agentId,
    capability: 'network',
    authority,
  });
  if (!netDec.allowed) return `[team:permission-denied] ${netDec.reason}`;

  return null;
}

export async function stagePermissions(
  dataRoot: string,
  run: TeamExecutionRun,
  approved: ConfirmTeamRunInput['approvedPermissions'],
) {
  if (!Array.isArray(approved)) throw new Error('[team:permission-denied] Autoriza el reparto y sus destinatarios antes de lanzar.');
  const scopes = teamPermissionScopes(run);
  if (JSON.stringify(approved) !== JSON.stringify(scopes)) {
    throw new Error('[team:plan-changed] El reparto autorizado difiere del que se va a lanzar.');
  }
  const id = 'bundle-' + randomUUID();
  const directory = join(dataRoot, 'team-execution', id);
  mkdirSync(directory);
  stagingBundleDirectories.add(directory);
  run.permissionBundleId = id;
  const broker = bundleBroker(dataRoot, id);
  // Dos frentes del mismo cliente pueden compartir fuentes. Cada concesión
  // debe poder revocarse sin dejar una segunda copia activa en este lote.
  const granted = new Set<string>();
  async function grantOnce(agentId: PolicyAgentId, capability: 'file-read' | 'child-process' | 'network', pathScope?: string) {
    // La política compara rutas mediante path.relative, insensible a mayúsculas en Windows.
    const key = JSON.stringify([agentId, capability, process.platform === 'win32' ? pathScope?.toLowerCase() : pathScope]);
    if (granted.has(key)) return;
    await broker.grantPermission({ projectId: run.projectId, agentId, capability, ...(pathScope && { pathScope }) });
    granted.add(key);
  }
  for (const scope of scopes) {
    if (isApiWorkerMemberId(scope.agentId)) {
      if (!scope.destination || !scope.accountKey) throw new Error('[team:permission-denied] Falta el destino sellado del obrero.');
      continue;
    }
    const agentId = scope.agentId as PolicyAgentId;
    const { sourceFiles } = scope;
    if (!TEAM_CANDIDATES.has(agentId)) throw new Error('[team:readonly-unsupported] Proveedor no autorizado.');
    for (const file of sourceFiles) {
      const { absPath } = normalizeRel(run.baseline.projectRoot, file);
      await grantOnce(agentId, 'file-read', absPath);
    }
    await grantOnce(agentId, 'child-process', run.baseline.projectRoot);
    await grantOnce(agentId, 'network');
  }
  run.approvedPermissions = scopes;
  run.approvedVerifierModel = run.verifierModel;
}
