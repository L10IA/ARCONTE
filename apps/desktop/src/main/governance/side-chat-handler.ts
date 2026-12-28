import { basename } from 'node:path';
import type {
  PromoteSideChatToTaskInput,
  SideChatInspectSelectionInput,
  SideChatQueryInput,
} from '../../../../../packages/contracts/src/side-chat.ts';
import type { SideChatService } from '../../../../../packages/core/src/side-chat-service.ts';
import { asRecord, rejectUnsafeIpcInput, sanitizeIpcError } from './ipc-input.ts';

const SIDE_CHAT_METHODS = new Set([
  'getSnapshot',
  'inspectSelection',
  'querySelection',
  'checkSelectionFreshness',
  'promoteToTask',
]);

/** Construye el despachador IPC del chat lateral de solo lectura ligado a selección (E4-1). */
export function createSideChatHandler(
  sideChat: SideChatService,
): (method: unknown, input: unknown) => Promise<unknown> {
  return async (method: unknown, input: unknown) => {
    try {
      if (typeof method !== 'string' || !SIDE_CHAT_METHODS.has(method)) {
        throw new Error(`Operación de chat lateral desconocida: ${String(method)}`);
      }
      if (method === 'getSnapshot' && input !== undefined) throw new Error('Parametros invalidos.');
      rejectUnsafeIpcInput(input, ['projectRoot', 'rootDir', 'workspaceDir']);
      switch (method) {
        case 'getSnapshot':
          {
            const snap = await sideChat.getSnapshot();
            return typeof snap === 'object' && snap !== null ? { ...snap, statePath: basename(snap.statePath) } : snap;
          }
        case 'inspectSelection': {
          const sanitized = asRecord(input);
          return await sideChat.inspectSelection(
            sanitized as unknown as SideChatInspectSelectionInput,
          );
        }
        case 'querySelection': {
          const sanitized = asRecord(input);
          return await sideChat.querySelection(
            sanitized as unknown as SideChatQueryInput,
          );
        }
        case 'checkSelectionFreshness': {
          const { threadId } = asRecord(input);
          if (typeof threadId !== 'string' || !threadId.trim()) {
            throw new Error('Se requiere threadId válido para comprobar frescura.');
          }
          return await sideChat.checkSelectionFreshness(threadId.trim());
        }
        case 'promoteToTask':
          return await sideChat.promoteToTask(
            asRecord(input) as unknown as PromoteSideChatToTaskInput,
          );
      }
    } catch (error) {
      throw sanitizeIpcError(error, 'No se pudo completar la operación de chat lateral.');
    }
  };
}
