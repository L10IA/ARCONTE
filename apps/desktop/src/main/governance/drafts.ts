import { ipcMain } from 'electron';
import type { DraftChange } from '../../../../../packages/contracts/src/draft-vault.ts';
import { DraftVault, DraftVaultError } from '../../../../../packages/core/src/draft-vault.ts';
import { desktopChannels } from '../../desktop-api.ts';
import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import { electronSecretCipher } from './api-workers.ts';
import { type AssertSender, rejectUnsafeIpcInput, sanitizeIpcError } from './ipc-input.ts';

export function registerDrafts(dataRoot: string, assertSender: AssertSender): DraftVault {
  const vault = new DraftVault(dataRoot, electronSecretCipher);
  handleDesktopIpc(ipcMain, desktopChannels.drafts, assertSender, (_event, method, ...args: unknown[]) => {
    try {
      rejectUnsafeIpcInput(args);
      if (method === 'load' && !args.length) return vault.load();
      if (method === 'save' && args.length === 1) return vault.save(args[0] as DraftChange[]);
      throw new DraftVaultError('Operación no válida en Borradores.');
    } catch (error) {
      throw sanitizeIpcError(error, 'No se pudo guardar el borrador.', { preserveErrorClasses: [DraftVaultError] });
    }
  });
  return vault;
}
