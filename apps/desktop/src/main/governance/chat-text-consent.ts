import { createHash } from 'node:crypto';
import type { ChatWorkTurn } from '../../../../../packages/core/src/chat-work-service.ts';
import type { PolicyBrokerService } from '../../../../../packages/core/src/policy-broker-service.ts';
import type { ProjectDelegationScope } from '../../../../../packages/contracts/src/policy-broker.ts';

/**
 * «Permitir siempre» vale para lo que la persona envíe desde el chat a un agente en un proyecto, o sin él: cualquier modelo,
 * esfuerzo o modo, con el historial del chat y los archivos y recuerdos que lo acompañen. Se vuelve a preguntar si cambia la cuenta, el destino o la
 * carpeta. No concede acciones: cambiar archivos o ejecutar se aprueba aparte.
 */
export function textConsent(
  policy: PolicyBrokerService, scope: ProjectDelegationScope, turn: ChatWorkTurn,
  standalone: boolean, unextended: boolean, content: string,
) {
  const { item, project } = turn;
  if (!turn.textConsent || !unextended || !scope.accountKey || !scope.rootIdentity ||
      scope.sessionId || scope.operation !== 'team-step' || scope.agentId !== item.agent || scope.projectId !== project.id ||
      scope.model !== item.model || scope.targetPath !== null || !scope.bundle ||
      // Un carácter invisible puede ocultar lo que se envía: ese mensaje se revisa siempre.
      /[\p{Cf}\p{Zl}\p{Zp}\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u.test(content) ||
      !policy.chatTextGrantId || !policy.rememberChatText) return;

  const projectId = standalone ? null : project.id;
  const detail = { agent: item.agent, projectId, accountHint: scope.accountKey.slice(0, 8) };
  // Scratch IDs and directories for the no-project inbox change on every turn.
  const binding = createHash('sha256').update(JSON.stringify([
    'chat-text-v2', detail, scope.accountKey, scope.destination ?? null,
    standalone ? null : [scope.projectRoot, scope.rootIdentity],
  ])).digest('hex');
  let id = policy.chatTextGrantId(binding), persistent = false;
  return {
    skipDialog: !!id,
    remember: {
      explanation: 'Permitir siempre: no se volverá a preguntar por lo que envíes a este agente ' + (standalone ? 'en los chats sin proyecto' : 'en este proyecto') +
        ' con esta cuenta, con cualquier modelo, el historial del chat y los archivos y recuerdos que lo acompañen. ' +
        'Consume tu cuota. Cambiar archivos se aprueba aparte. Retíralo en Chat → Memoria y ahorro.',
      chosen() { persistent = true; },
    },
    commit() {
      if (persistent) id = policy.rememberChatText(binding, detail);
    },
    verify() {
      if (id && policy.chatTextGrantId(binding) !== id) throw new Error('Se retiró el permiso de envío de texto.');
    },
  };
}
