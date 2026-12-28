import electron, { type IpcMainInvokeEvent } from 'electron';
import { existsSync, mkdirSync, mkdtempSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import type { AuthorizeProjectDispatch } from '../../../../../packages/core/src/project-dispatch-broker.ts';
import { assertPlainDirectory } from '../../../../../packages/storage/src/acp-workspace-store.ts';
import { governanceChannels } from '../../desktop-api/governance.ts';
import { providers11 } from '../lienzo-11/providers.ts';
import { createLiveDesign } from '../lienzo-11/live.ts';
import { resolveMcpRelay } from '../mcp-relay.ts';
import { createLienzo11 } from '../lienzo-11/service.ts';
import { studioSource } from '../lienzo-11/source.ts';
import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import { electronSecretCipher } from './api-workers.ts';
import { checkedIpcRecord, type AssertSender } from './ipc-input.ts';
import type { Lienzo11Ask } from '../../../../../packages/contracts/src/lienzo-11.ts';
import type { PairedCodex } from '../../../../../packages/core/src/codex-pairing.ts';
import type { Lienzo11Editor } from '../lienzo-11/code.ts';
import { capturePage11, closeRetiredStudioPreview, openMarkupPreview, openStudioPreview } from './lienzo-prototype-preview.ts';

const { app, ipcMain, nativeImage, powerMonitor } = electron;

/**
 * Los servicios de 1.1 lanzan `Error` con un texto escrito para la persona. Los fallos del sistema
 * llevan código, otra clase o una ruta, y se sustituyen por un aviso general.
 */
export function studioError(error: unknown): string {
  const own = error instanceof Error && error.constructor === Error && !('code' in error);
  return own && error.message && error.message.length < 250 && !/[\\/]|@|[\r\n]/.test(error.message)
    ? error.message
    : 'No se pudo completar la operación. Comprueba el destino y el estado del cliente.';
}

/** Windows puede cifrar en memoria antes de guardar el perfil. La copia no se confirma hasta entonces. */
async function protectedProfile(alive: () => boolean) {
  if (process.platform !== 'win32') return;
  const state = join(app.getPath('userData'), 'Local State');
  for (let i = 0; !existsSync(state); i++) {
    if (!alive() || i >= 150) throw new Error('No se pudo confirmar la protección del perfil.');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

/** Un agente lee la pantalla igual de bien a este tamaño y le cuesta menos. */
function shrink(png: string) {
  const image = nativeImage.createFromBuffer(Buffer.from(png, 'base64')), { width, height } = image.getSize();
  const k = 1200 / Math.max(width, height), small = k < 1 ? image.resize({ width: Math.round(width * k), height: Math.round(height * k), quality: 'good' }) : image;
  return { data: small.toJPEG(84).toString('base64'), mimeType: 'image/jpeg' };
}

export function registerLienzo11(assertSender: AssertSender, dataRoot: string,
  getProjects: () => readonly { id: string; name: string; root: string | null }[], authorize: AuthorizeProjectDispatch, editor: Lienzo11Editor,
  pairing: PairedCodex, send?: (channel: string, request: Lienzo11Ask) => boolean) {
  let isolated: string | undefined;
  const live = createLiveDesign({ ask: request => send?.(governanceChannels.lienzo11Ask, request) ?? false, capture: capturePage11, shrink, relay: resolveMcpRelay });
  const studio = createLienzo11({
    dataRoot, source: studioSource, cipher: electronSecretCipher, getProjects, authorize, protectedProfile, editor, capture: capturePage11,
    preview: openStudioPreview, previewMarkup: openMarkupPreview, live,
    openClients() {
      const parent = join(dataRoot, 'lienzo-11');
      mkdirSync(parent, { recursive: true, mode: 0o700 });
      assertPlainDirectory(parent);
      isolated = mkdtempSync(join(parent, 'turno-'));
      return providers11(isolated, pairing);
    },
  });

  const watched = new WeakSet<object>();
  function watch({ sender }: IpcMainInvokeEvent) {
    if (watched.has(sender)) return;
    watched.add(sender);
    const { id } = sender;
    const release = () => { studio.release(id); closeRetiredStudioPreview(); };
    sender.on('did-start-navigation', details => { if (details.isMainFrame && !details.isSameDocument) release(); });
    sender.on('render-process-gone', release);
    sender.once('destroyed', release);
  }
  const revoke = () => studio.revokeQR();
  powerMonitor.on('suspend', revoke);
  powerMonitor.on('lock-screen', revoke);

  handleDesktopIpc(ipcMain, governanceChannels.lienzo11, assertSender, async (event, action: unknown, input: unknown) => {
    try {
      const { projectId, session, method, args, reason } = checkedIpcRecord(input, ['projectId', 'session', 'method', 'args', 'reason']);
      const owner = event.sender.id;
      if (action === 'start') {
        watch(event);
        return { ok: true, value: studio.start(owner, projectId) };
      }
      if (action === 'stop') return { ok: true, value: studio.stop(owner, session) };
      if (action === 'refuse') return { ok: true, value: live.refuse(projectId, reason) };
      if (action !== 'call') throw new Error('Operación no admitida.');
      return { ok: true, value: await studio.call(owner, session, method, args) };
    } catch (error) {
      return { ok: false, error: studioError(error) };
    } finally {
      if (action === 'start' || action === 'stop') closeRetiredStudioPreview();
    }
  });

  return {
    live,
    quotaWork: studio.quotaWork,
    get isOpen() { return studio.isOpen; },
    prepareExit: studio.prepareExit, cancelExit: studio.cancelExit,
    get hasActiveWork() { return studio.hasActiveWork; },
    async close() {
      powerMonitor.off('suspend', revoke);
      powerMonitor.off('lock-screen', revoke);
      studio.close();
      closeRetiredStudioPreview();
      await studio.quotaWork.stopQuotaWork();
      if (isolated) try { rmdirSync(isolated); } catch { /* Se conserva cualquier archivo inesperado. */ }
    },
  };
}
