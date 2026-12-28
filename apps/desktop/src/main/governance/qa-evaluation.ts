import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import electron from 'electron';
const { ipcMain } = electron;
import type { QaEvaluationService } from '../../../../../packages/core/src/qa-evaluation-service.ts';
import { desktopChannels } from '../../desktop-api.ts';
import type { AssertSender } from './ipc-input.ts';
import { createQaEvaluationHandler } from './qa-evaluation-handler.ts';
export { createQaEvaluationHandler };
export function registerQaEvaluation(assertSender: AssertSender, service: QaEvaluationService, ipc: Pick<typeof ipcMain, 'handle'> = ipcMain): void {
  const handle = createQaEvaluationHandler(service);
  handleDesktopIpc(ipc, desktopChannels.qaEvaluation, assertSender, async (event, method: unknown, input: unknown) => { return handle(method, input); });
}
