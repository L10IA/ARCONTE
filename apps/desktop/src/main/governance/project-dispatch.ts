import { dialog, type BrowserWindow } from 'electron';
import { activeSurface } from '../bar-surface.ts';
import { reviewBarDelegation } from './chat-work-review.ts';
import type { DelegationDecision } from '../../../../../packages/contracts/src/policy-broker.ts';
import { canReuseDelegation, describeDelegation } from '../../../../../packages/contracts/src/delegation-view.ts';
import type { PolicyBrokerService } from '../../../../../packages/core/src/policy-broker-service.ts';
import { ProjectDispatchBroker, type AuthorizeProjectDispatch } from '../../../../../packages/core/src/project-dispatch-broker.ts';

export function createProjectDispatchApproval(policy: PolicyBrokerService, getWindow: () => BrowserWindow | null,
  reviewInBar?: (agent: string, signal: AbortSignal) => Promise<'review' | 'deny'> | undefined): AuthorizeProjectDispatch {
  const broker = new ProjectDispatchBroker(policy, async (scope, account, signal) => {
    const window = getWindow();
    if (!window || window.isDestroyed() || signal.aborted) return 'deny';
    if (activeSurface(window)) {
      return reviewBarDelegation(window, scope.agentId, describeDelegation(scope, account),
        !!account && canReuseDelegation(scope), signal);
    }
    if (reviewInBar && !window.isFocused()) {
      if (await reviewInBar(scope.agentId, signal) === 'deny' || window.isDestroyed() || signal.aborted) return 'deny';
    }
    const view = describeDelegation(scope, account);
    const buttons = ['Denegar', 'Permitir una vez'];
    const decisions: DelegationDecision[] = ['deny', 'allow-once'];
    if (account && canReuseDelegation(scope)) {
      buttons.push('Permitir durante esta sesión', 'Permitir siempre con este alcance');
      decisions.push('allow-session', 'allow-always');
    }
    const result = await dialog.showMessageBox(window, {
      title: 'Permisos de delegación',
      type: 'question',
      message: view.question,
      detail: view.detail,
      buttons,
      defaultId: 0,
      cancelId: 0,
      signal,
    });
    return decisions[result.response] ?? 'deny';
  });
  return request => broker.authorize(request);
}
