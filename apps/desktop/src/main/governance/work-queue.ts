import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import { ipcMain } from 'electron';
import type {
  ClaimNextReadyInput,
  CreateTaskRestorePointInput,
  EnqueueWorkItemInput,
  RestoreTaskPointInput,
  UpdateWorkItemStatusInput,
} from '../../../../../packages/contracts/src/work-queue.ts';
import type { WorkQueueService } from '../../../../../packages/core/src/work-queue-service.ts';
import { desktopChannels } from '../../desktop-api.ts';
import {
  type AssertSender,
  asRecord,
  maskSnapshotStatePath,
  optionalProjectId,
  rejectIpcProjectRoot,
  rejectUnsafeIpcInput,
  sanitizeIpcError,
} from './ipc-input.ts';

const WORK_QUEUE_METHODS = new Set([
  'getSnapshot',
  'enqueueTask',
  'claimNextReady',
  'updateTaskStatus',
  'createTaskRestorePoint',
  'restoreTaskPoint',
]);

export function registerWorkQueue(assertSender: AssertSender, workQueue: WorkQueueService): void {
  handleDesktopIpc(ipcMain, desktopChannels.workQueue, assertSender, async (event, method: unknown, input: unknown) => {
    try {
      if (typeof method !== 'string' || !WORK_QUEUE_METHODS.has(method)) {
        throw new Error(`Operación de cola inteligente desconocida: ${String(method)}`);
      }
      rejectUnsafeIpcInput(input);
      switch (method) {
        case 'getSnapshot':
          return maskSnapshotStatePath(await workQueue.getSnapshot(optionalProjectId(input)));
        case 'enqueueTask':
          return maskSnapshotStatePath(
            await workQueue.enqueueTask(asRecord(input) as unknown as EnqueueWorkItemInput),
          );
        case 'claimNextReady':
          return maskSnapshotStatePath(
            await workQueue.claimNextReady(
              input && typeof input === 'object' && !Array.isArray(input)
                ? (input as ClaimNextReadyInput)
                : undefined,
            ),
          );
        case 'updateTaskStatus':
          return maskSnapshotStatePath(
            await workQueue.updateTaskStatus(asRecord(input) as unknown as UpdateWorkItemStatusInput),
          );
        case 'createTaskRestorePoint': {
          const payload = rejectIpcProjectRoot(asRecord(input), 'work-queue:unsafe-project-root');
          return maskSnapshotStatePath(
            await workQueue.createTaskRestorePoint(payload as unknown as CreateTaskRestorePointInput),
          );
        }
        case 'restoreTaskPoint': {
          const payload = rejectIpcProjectRoot(asRecord(input), 'work-queue:unsafe-project-root');
          return maskSnapshotStatePath(
            await workQueue.restoreTaskPoint(payload as unknown as RestoreTaskPointInput),
          );
        }
      }
    } catch (error) {
      throw sanitizeIpcError(error, 'No se pudo completar la operación de cola inteligente.');
    }
  });
}
