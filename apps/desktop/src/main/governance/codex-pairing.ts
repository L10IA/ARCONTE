import { app, dialog, ipcMain } from 'electron';
import type { CodexPairing } from '../../../../../packages/core/src/codex-pairing.ts';
import { resolveCodexExecutable, connectCodex } from '../../../../../packages/agents/src/codex-app-server.ts';
import { clientProblem } from '../../../../../packages/contracts/src/client-problem.ts';
import { desktopChannels } from '../../desktop-api.ts';
import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import { chatAdmission, type ChatHost } from './chat-work.ts';

export function registerCodexPairing(host: ChatHost, pairing: CodexPairing) {
  let pending: AbortController | undefined;
  const stop = () => pending?.abort();
  app.on('before-quit', stop);
  const {assertSender}=host;
  handleDesktopIpc(ipcMain, desktopChannels.codexPairing,assertSender,async (_event,method,...args: unknown[])=>{
    if (method==='cancelLogin' && !args.length) return stop();
    try {
      const admission = chatAdmission(host);
      admission();
      if (method==='inspect' && !args.length) return pairing.inspect();
      if (pending) throw new Error();
      if (method==='save' && args.length===2 && typeof args[0]==='string' && Array.isArray(args[1])) {
        return pairing.save(args[0], args[1]);
      }
      if (method!=='login' || args.length) throw new Error();
      const win = host.parent();
      const exe = resolveCodexExecutable({ appDataFallback: app.getPath('appData') });
      if (!win) throw new Error();
      if (!exe) throw new Error('ENOENT');
      const binding = pairing.prepareLogin();
      const operation = new AbortController();
      pending = operation;
      const owner = win.webContents;
      owner.once('did-start-navigation',stop);
      owner.once('destroyed',stop);
      owner.once('render-process-gone',stop);
      try {
        const decision = await dialog.showMessageBox(win,{type:'question',title:'Emparejar Codex',
          message:'¿Abrir el inicio de sesión de Codex?',
          detail:'El cliente oficial conectará tu cuenta con ARCONTE. La selección de instrucciones se mantiene en este equipo. No se enviará ningún mensaje.',
          buttons:['Cancelar','Conectar en el navegador'],cancelId:0,defaultId:0,noLink:true});
        admission();
        operation.signal.throwIfAborted();
        if (decision.response!==1) return pairing.inspect();
        const account = await connectCodex(exe,binding.home,app.getVersion(),operation.signal,binding.verify);
        operation.signal.throwIfAborted();
        admission();
        return binding.complete(account);
      } finally {
        pending = undefined;
        owner.removeListener('did-start-navigation',stop);
        owner.removeListener('destroyed',stop);
        owner.removeListener('render-process-gone',stop);
      }
    } catch (error) {
      throw new Error(clientProblem('codex', error instanceof Error ? error.message : '', false)?.replace(' Tu mensaje no se envió.', '')
        ?? 'No se confirmó el emparejamiento. Revisa la selección y la sesión de Codex.');
    }
  });
}
