import type { PolicyAgentId, PolicyCapability } from './policy-broker.ts';

export interface ModuleHostActor {
  /** Identificador opaco asignado por el llamador autenticado. */
  id: string;
  agentId: PolicyAgentId;
  authority?: 'imported-untrusted';
}

/**
 * Versión que el llamador vio al listar. Si se indica y la versión activa ya es otra
 * (versión, paquete o sello de activación), el host responde `inactive-release` antes
 * de leer el paquete o arrancar nada.
 */
export interface ModuleHostExpectedRelease {
  version: string;
  packageSha256: string;
  activationSha256?: string;
}

export interface ModuleHostRequest {
  schemaVersion: 1;
  projectId: string;
  capabilityId: string;
  actionId: string;
  actor: ModuleHostActor;
  input: unknown;
  expectedRelease?: ModuleHostExpectedRelease;
}

export type ModuleHostErrorCode =
  | 'invalid-request'
  | 'inactive-release'
  | 'invalid-manifest'
  | 'integrity-failed'
  | 'unknown-action'
  | 'unsupported-engine'
  | 'incompatible-runtime'
  | 'unsupported-schema'
  | 'invalid-input'
  | 'invalid-output'
  | 'invalid-message'
  | 'operation-denied'
  | 'operation-failed'
  | 'power-denied'
  | 'isolation-unavailable'
  | 'isolation-failed'
  | 'runtime-unsupported'
  | 'process-failed'
  | 'timeout'
  | 'cancelled'
  | 'output-limit'
  | 'audit-failed';

/**
 * Protocolo JSON por líneas. El hijo recibe una invocación por stdin y emite
 * cero o más operaciones, una a la vez. Lee una respuesta por cada operación
 * antes de continuar. Termina con un resultado y sale con código cero.
 * Una operación denegada cancela la invocación. Las rutas de archivo son
 * relativas al proyecto, con barras /. file-write entrega un artefacto.
 */
export interface ModuleHostStartMessage {
  type: 'invoke';
  schemaVersion: 1;
  actionId: string;
  input: unknown;
}

export type ModuleHostOperationMessage =
  | { type: 'operation'; operation: 'file-read'; target: string }
  | { type: 'operation'; operation: 'file-write'; target: string; content: string }
  | { type: 'operation'; operation: 'network'; target: string };

export type ModuleHostOperationReply = {
  type: 'operation-result';
} & ({ contentBase64: string } | { artifactId: string });

export interface ModuleHostResultMessage {
  type: 'result';
  output: unknown;
}

export interface ModuleHostPolicyDecision {
  operation: 'invoke' | 'file-read' | 'file-write' | 'network' | 'unknown';
  capability: PolicyCapability | null;
  decision: 'allowed' | 'broker-denied' | 'broker-failed' | 'manifest-denied';
  grantId: string | null;
}

export interface ModuleInvocationRecord {
  schemaVersion: 1;
  id: string;
  startedAt: string;
  projectId: string | null;
  capabilityId: string | null;
  version: string | null;
  packageSha256: string | null;
  actionId: string | null;
  actor: ModuleHostActor | null;
  policyDecisions: ModuleHostPolicyDecision[];
  result: 'ok' | ModuleHostErrorCode;
  durationMs: number;
  artifactIds: string[];
}

export type ModuleHostResponse = { invocation: ModuleInvocationRecord } & (
  | { ok: true; output: unknown }
  | { ok: false; error: { code: ModuleHostErrorCode; message: string } }
);

/** Identificadores reservados para operaciones de energía del sistema. */
export function isModulePowerOperation(value: string): boolean {
  const words = value.replace(/([a-z])([A-Z])/g, '$1 $2').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  return /\b(?:power|poweroff|powerdown|shutdown|reboot|restart|suspend|hibernate|hibernation|sleep|apagado|apagar|reinicio|reiniciar|suspension|suspender|hibernacion|hibernar)\b/u
    .test(words.replaceAll('_', ' ')) || /\b(?:shut[ ._-]*down|stop[ ._-]+computer)\b/u.test(words);
}
