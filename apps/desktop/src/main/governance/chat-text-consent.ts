import { createHash } from 'node:crypto';
import type { ChatWorkTurn } from '../../../../../packages/core/src/chat-work-service.ts';
import type { PolicyBrokerService } from '../../../../../packages/core/src/policy-broker-service.ts';
import type { ProjectDelegationScope } from '../../../../../packages/contracts/src/policy-broker.ts';

const labels = { direct: 'Directo', individual: 'Tarea individual', mentions: '@Menciones', auto: 'encargos de Automático' };

/** The ordinary broker still validates every exact payload. These exceptions only
 * replace the dialog for a new text message to an already approved destination. */
export function textConsent(
  policy: PolicyBrokerService, scope: ProjectDelegationScope, turn: ChatWorkTurn,
  standalone: boolean, unextended: boolean, memories: number, content: string, effort?: string,
) {
  const text = turn.textConsent;
  const { item, project } = turn;
  if (!text || !unextended || memories !== 0 || !scope.accountKey || !scope.rootIdentity ||
      scope.sessionId || scope.operation !== 'team-step' || scope.agentId !== item.agent || scope.projectId !== project.id ||
      scope.model !== item.model || scope.targetPath !== null || !scope.bundle ||
      /[\p{Cf}\p{Zl}\p{Zp}\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u.test(content) ||
      (standalone && text.mode !== 'direct') || !policy.chatTextGrantId || !policy.rememberChatText) return;
  // Context originates in Main. Unknown shapes and every actual file require a review.
  const data: unknown = JSON.parse(turn.context);
  if (text.mode === 'direct') {
    if (!data || typeof data !== 'object' || Object.keys(data).length !== 1 ||
        !('conversation' in data) || !Array.isArray(data.conversation) || Boolean(data.conversation.length) !== !!text.history) return;
  } else if (!Array.isArray(data) || data.length) return;

  const projectId = standalone ? null : project.id;
  const detail = {
    agent: item.agent, model: item.model, projectId, mode: text.mode, accountHint: scope.accountKey.slice(0, 8),
    ...(effort && {effort}),
  };
  // Scratch IDs and directories for the no-project inbox change on every turn.
  const binding = createHash('sha256').update(JSON.stringify([
    'chat-text-v1', detail, scope.accountKey, scope.destination ?? null,
    standalone ? null : [scope.projectRoot, scope.rootIdentity],
  ])).digest('hex');
  const existing = policy.chatTextGrantId(binding);
  const reusable = existing && (!text.history || text.previousGrant === existing);
  let id = reusable ? existing : undefined;
  let persistent = false;
  const where = standalone ? 'los chats sin proyecto' : 'este proyecto';
  const history = text.mode === 'direct' ? ' y el contexto reciente de la conversación' : '';
  return {
    skipDialog: !!reusable,
    remember: {
      explanation: 'Permitir siempre autoriza futuros envíos de texto' + history + ' en ' + where +
        ' para ' + labels[text.mode] + ' con este agente, cuenta, modelo y esfuerzo. Puede consumirse cuota. ' +
        'Los archivos, las referencias de memoria y las acciones se revisan aparte. Retíralo en Chat → Memoria y ahorro.',
      chosen() { persistent = true; },
    },
    commit() {
      if (persistent) id = policy.rememberChatText(binding, detail);
    },
    verify() {
      if (!id) return;
      if (policy.chatTextGrantId(binding) !== id) throw new Error('Se retiró el permiso de envío de texto.');
      text.remember?.(id);
    },
  };
}
