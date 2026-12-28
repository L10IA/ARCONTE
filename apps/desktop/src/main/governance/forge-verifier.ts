import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import electron, { type IpcMain } from 'electron';
import type { ForgeActivationGateService } from '../../../../../packages/core/src/forge-independent-verifier.ts';
import { desktopChannels } from '../../desktop-api.ts';
import { createForgeVerifierHandler, type ForgeVerifierDeps } from './forge-verifier-handler.ts';
import type { AssertSender } from './ipc-input.ts';

const { ipcMain } = electron;
export { createForgeVerifierHandler };
export function registerForgeVerifier(assertSender: AssertSender, verifier: Pick<ForgeActivationGateService, 'getSnapshot' | 'recordAttestation' | 'recordHumanApproval' | 'buildReviewPacket' | 'verifyAndActivate'>, deps: ForgeVerifierDeps, ipc: Pick<IpcMain, 'handle'> = ipcMain): void {
  const handle = createForgeVerifierHandler(verifier, deps);
  handleDesktopIpc(ipc, desktopChannels.forgeVerifier, assertSender, async (event, method: unknown, input: unknown) => {
    return handle(method, input, async signed => {
      const owner = electron.BrowserWindow.fromWebContents(event.sender);
      if (!owner || owner.isDestroyed()) return false;
      const { capabilityId, version, packageSha256, verifierId, expiresAt, effectivePermissions } = signed.payload;
      const detail = [
        `Versión ${JSON.stringify([capabilityId, version])}`,
        `SHA-256 del paquete ${packageSha256}`,
        `Verificador ${JSON.stringify(verifierId)} · válida hasta ${expiresAt}`,
        `Permisos ${JSON.stringify(effectivePermissions)}`,
        'La aprobación queda vinculada a esta versión y a estos permisos. Confirma que revisaste su plan de reversión.',
      ].join('\n');
      if (detail.length > 1800 || /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(detail)) return false;
      const decision = await electron.dialog.showMessageBox(owner, {
        type: 'warning', title: 'FORJA', message: '¿Aprobar la activación de esta versión verificada?',
        detail, buttons: ['Cancelar', 'Aprobar versión'], defaultId: 0, cancelId: 0,
      });
      if (owner.isDestroyed() || event.sender.isDestroyed()) return false;
      assertSender(event);
      return decision.response === 1;
    });
  });
}
