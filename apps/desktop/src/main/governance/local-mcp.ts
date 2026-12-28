import { dialog, ipcMain } from 'electron';
import { basename } from 'node:path';
import type { LocalMcpInput } from '../../../../../packages/contracts/src/local-mcp.ts';
import { ExtensionError, type ExtensionGuard } from '../../../../../packages/core/src/extension-review.ts';
import { LocalMcpError, LocalMcpService } from '../../../../../packages/core/src/local-mcp.ts';
import { desktopChannels } from '../../desktop-api.ts';
import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import { electronSecretCipher } from './api-workers.ts';
import { chatAdmission, type ChatHost } from './chat-work.ts';
import { assertSafeIpcLocalPath, checkedIpcRecord, sanitizeIpcError } from './ipc-input.ts';

export function registerLocalMcp(host: ChatHost, guard: ExtensionGuard) {
  const service = new LocalMcpService(host.dataRoot, electronSecretCipher);
  let choosing = false;
  const {assertSender}=host;
  handleDesktopIpc(ipcMain, desktopChannels.localMcp, assertSender, async (event, method, ...args: unknown[]) => {
    try {
      const admission = chatAdmission(host);
      admission();
      if (method === 'list' && args.length === 0) return service.list();
      if (method === 'install' && args.length === 1) {
        const input = checkedIpcRecord(args[0], ['id', 'revision', 'name', 'description', 'template']);
        return await guard.run(()=>service.install(input as unknown as LocalMcpInput),()=>{admission();assertSender(event);});
      }
      const [id, revision, value] = args;
      if (typeof id !== 'string' || typeof revision !== 'string' || id.length !== 36 || revision.length !== 64) throw new Error();
      if (method === 'remove' && args.length === 2) return service.remove(id, revision);
      if (method === 'enable' && args.length === 3 && typeof value === 'boolean') return await guard.run(()=>service.enable(id,revision,value),()=>{admission();assertSender(event);});
      if (method === 'call' && args.length === 3 && typeof value === 'string') return service.call(id, revision, value);
      if (method !== 'exportServer' || args.length !== 2 || choosing) throw new Error();
      const win = host.parent();
      if (!win || win.webContents !== event.sender) throw new Error();
      const current = () => {
        admission();
        host.assertSender(event);
        return service.active(id, revision);
      };
      const server = current();
      choosing = true;
      try {
        const chosen = await dialog.showSaveDialog(win, {
          title: 'Guardar una copia del servidor MCP',
          defaultPath: server.name + '.mjs',
          filters: [{ name: 'Servidor MCP para Node.js', extensions: ['mjs'] }],
          properties: ['dontAddToRecent'],
        });
        if (chosen.canceled || !chosen.filePath) return false;
        current();
        const path = assertSafeIpcLocalPath(chosen.filePath, 'Archivo MCP');
        if (path !== chosen.filePath) throw new Error();
        const write = service.prepareExport(id, revision, path);
        const answer = await dialog.showMessageBox(win, {
          type: 'warning', title: 'Exportar servidor MCP',
          message: '¿Guardar «' + server.name + '» en «' + basename(path) + '»?',
          detail: 'El archivo de Node.js incluirá la descripción y la plantilla en texto sin cifrar. ' +
            'La copia funcionará de forma independiente, aunque desactives o quites el servidor de ARCONTE. ' +
            'Esta operación no lo ejecuta ni modifica otros clientes.',
          buttons: ['Cancelar', 'Guardar copia'], defaultId: 0, cancelId: 0, noLink: true,
        });
        if (answer.response !== 1) return false;
        current();
        write();
        return true;
      } finally { choosing = false; }
    } catch (error) {
      throw sanitizeIpcError(error, method === 'exportServer'
        ? 'No se pudo guardar el servidor. Comprueba el nombre, los permisos y que el archivo sea nuevo.'
        : 'No se pudo completar la operación del servidor MCP.', { preserveErrorClasses: [LocalMcpError, ExtensionError] });
    }
  });
}
