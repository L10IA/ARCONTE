import type { DelegationDecision, DelegationOperation, ProjectDelegationScope } from './policy-broker.ts';
import { effortLabel } from './model-effort.ts';
import { canDelegate } from './agent-capabilities.ts';

const clients: Record<ProjectDelegationScope['agentId'], string> = {
  codex: 'Codex', 'claude-code': 'Claude Code', antigravity: 'Antigravity', opencode: 'OpenCode',
  kimi: 'Kimi mediante OpenCode', deepseek: 'DeepSeek mediante OpenCode',
};

const actions: Record<DelegationOperation, string> = {
  'project-prompt': 'Enviar la instrucción', 'cli-prompt': 'Enviar la instrucción',
  'project-image-prompt': 'Enviar la instrucción con la herramienta de imágenes disponible',
  'acp-session': 'Abrir una sesión de proyecto', 'acp-resume': 'Recuperar una sesión existente',
  'acp-prompt': 'Enviar el turno a la sesión', 'acp-read': 'Permitir la lectura solicitada por el agente',
  'egm-stage': 'Enviar el contexto de esta etapa de revisión', 'team-step': 'Enviar el contexto de este paso de equipo',
};

export const delegationDecisionLabels: Record<DelegationDecision, string> = {
  deny: 'Denegado', 'allow-once': 'Una vez', 'allow-session': 'Durante la sesión', 'allow-always': 'Siempre dentro del alcance',
};

export function hasUnconfirmedCodexModel(scope: ProjectDelegationScope): boolean {
  return scope.agentId === 'codex' && (scope.operation ?? 'project-prompt') === 'project-prompt' && !scope.model;
}

export function canReuseDelegation(scope: ProjectDelegationScope): boolean {
  return !!scope.accountKey && !hasUnconfirmedCodexModel(scope) && scope.operation !== 'project-image-prompt'
    && canDelegate(scope.agentId, scope.operation ?? 'project-prompt')
    && (scope.agentId === 'claude-code' || scope.agentId === 'codex');
}

export function describeDelegation(scope: ProjectDelegationScope, accountLabel: string | null) {
  const operation = scope.operation ?? 'project-prompt';
  const client = scope.agentId === 'antigravity'
    ? operation.startsWith('acp-') ? 'Antigravity ACP' : 'Gemini mediante Antigravity CLI'
    : clients[scope.agentId];
  const acp = operation.startsWith('acp-');
  const openCode = scope.agentId === 'opencode' || scope.agentId === 'kimi' || scope.agentId === 'deepseek';
  const access = acp
    ? 'La CLI usa la carpeta del proyecto. Sus herramientas nativas pueden leer archivos accesibles a su proceso sin solicitar permiso a ARCONTE. El aislamiento completo del equipo sigue sin verificar.'
    : operation === 'project-image-prompt'
      ? 'Claude Code puede solicitar imágenes que se guardarán en el proyecto y pueden consumir cuota de Codex. Cada solicitud sigue sujeta a los permisos de imágenes. Para enviar solo texto, usa Chat directo.'
    : openCode ? 'Autoriza iniciar el cliente local para una consulta. Al iniciarse, el cliente puede cargar extensiones de su perfil. ARCONTE bloquea el envío de la instrucción si detecta extensiones externas o no logra verificar el inventario.'
      : operation === 'cli-prompt' ? 'Consulta de texto nueva con el cliente configurado.'
      : 'Consulta de solo lectura.';
  const destination = scope.bundle ? `Archivo de contexto: ${scope.bundle.label} (${scope.bundle.bytes.toLocaleString('es-MX')} bytes) · SHA-256: ${scope.bundle.sha256}`
    : operation === 'acp-read' ? `Archivo solicitado: ${scope.targetPath}`
    : operation === 'acp-session' || operation === 'acp-resume' ? 'Datos: carpeta del proyecto y configuración de la sesión.'
      : scope.targetPath ? `Datos: instrucción y archivo ${scope.targetPath}` : 'Datos: instrucción sin adjunto.';
  const duration = hasUnconfirmedCodexModel(scope) ? 'Vigencia: solo esta operación. El modelo no está confirmado.'
    : operation === 'project-image-prompt' ? 'Este permiso solo cubre la instrucción actual.'
    : accountLabel && canReuseDelegation(scope) ? 'Vigencia: una vez, hasta cerrar ARCONTE o hasta revocar el permiso en Política.'
    : 'Vigencia: solo esta operación. El cliente no identifica la cuenta ante ARCONTE.';
  return {
    client, action: actions[operation],
    question: `¿Autorizar esta operación de ${client}?`,
    detail: [`Proyecto: ${scope.projectRoot}`, `Cuenta: ${accountLabel ?? 'sin verificar'}`, `Acción: ${actions[operation]}`,
      `Cliente de destino: ${client}${scope.model ? ' · ' + scope.model : ''}`,
      ...(scope.effort ? ['Esfuerzo solicitado: ' + effortLabel(scope.effort)] : []),
      ...(scope.destination ? [`Ruta configurada en el cliente: ${scope.destination}`,
        'El cliente resuelve la dirección de red de esta ruta. ARCONTE no verifica el servidor final.'] : []),
      ...(scope.sessionId ? [`Sesión de destino: ${scope.sessionId}`] : []), destination, access, duration].join('\n'),
  };
}
