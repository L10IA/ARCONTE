import { ipcMain } from 'electron';
import { barActivity } from './bar-activity.ts';
import type { InboxMessage, InboxRequest } from '../../../../../packages/contracts/src/chat-inbox.ts';
import { ChatInboxService } from '../../../../../packages/core/src/chat-inbox-service.ts';
import { InboxError } from '../../../../../packages/core/src/chat-inbox-store.ts';
import { ChatWorkError } from '../../../../../packages/core/src/chat-work-service.ts';
import { WorkEffectError } from '../../../../../packages/core/src/chat-work-effects.ts';
import { desktopChannels } from '../../desktop-api.ts';
import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import { electronSecretCipher } from './api-workers.ts';
import { chatAdmission, runChatTurn, type ChatHost } from './chat-work.ts';
import { checkedIpcRecord, rejectUnsafeIpcInput, sanitizeIpcError } from './ipc-input.ts';

export function registerChatInbox(host: ChatHost) {
  const service = new ChatInboxService({
    dataRoot: host.dataRoot, queue: host.queue, cipher: electronSecretCipher,
    project: host.project, admission: () => chatAdmission(host),
    execute: (turn, standalone) => runChatTurn(host, turn, standalone),
    observe(id, projectId, turn) {
      if (!barActivity.enabled) return;
      let label: string | undefined;
      if (projectId && turn) {
        try { label = host.project(projectId).name; }
        catch { barActivity.forgetProject(projectId); return; }
      }
      barActivity.inbox(service, id, projectId, turn, label);
    },
  });
  const { assertSender } = host;
  handleDesktopIpc(ipcMain, desktopChannels.chatInbox, assertSender, async (_event, method, ...args: unknown[]) => {
    try {
      rejectUnsafeIpcInput(args, ['root', 'projectRoot', 'account', 'sessionId', 'command', 'executable', 'permission']);
      const [id, projectId, turns] = args;
      if (method === 'list' && !args.length) return await service.list();
      if (method === 'favorite' && args.length === 2 && typeof id === 'string' && typeof projectId === 'boolean') {
        return await service.favorite(id, projectId);
      }
      if (method === 'send' && args.length === 1) {
        const request = checkedIpcRecord(id, ['id', 'dispatchId', 'projectId', 'client', 'model', 'effort', 'file', 'text','members']);
        return await service.send(request as unknown as InboxRequest);
      }
      if (typeof id === 'string') {
        if (method === 'cancel' && args.length === 1) return await service.cancel(id);
        if (projectId === null || typeof projectId === 'string') {
          if (method === 'move' && args.length === 2) return await service.move(id, projectId);
          if (method === 'importThread' && args.length === 3 && Array.isArray(turns)) {
            if (turns.length > 20) throw new InboxError('Copia hasta veinte intercambios por conversación.');
            for (const turn of turns) checkedIpcRecord(turn, ['client','text','output']);
            return await service.importThread(id, projectId, turns as InboxMessage[]);
          }
        }
      }
      throw new InboxError('Operación no válida en Historial.');
    } catch (error) {
      throw sanitizeIpcError(error, 'No se pudo completar la operación del chat.', {
        preserveErrorClasses: [InboxError, ChatWorkError, WorkEffectError],
      });
    }
  });
  return service;
}
