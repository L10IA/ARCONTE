import { ipcMain } from 'electron';
import type { OrganizationSnapshot } from '../../../../../packages/contracts/src/organization.ts';
import { ExtensionError, ExtensionGuard } from '../../../../../packages/core/src/extension-review.ts';
import type { ChatInboxService } from '../../../../../packages/core/src/chat-inbox-service.ts';
import { LocalMcpError, LocalMcpService } from '../../../../../packages/core/src/local-mcp.ts';
import { RemoteRegistry } from '../../../../../packages/core/src/remote-mcp.ts';
import { SlashCatalog, labelCommands } from '../../../../../packages/core/src/slash-catalog.ts';
import { desktopChannels } from '../../desktop-api.ts';
import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import { electronSecretCipher } from './api-workers.ts';
import { chatAdmission, type ChatHost } from './chat-work.ts';
import { reviewBackend, nativeConfirmation } from './extension-agent.ts';
import { sanitizeIpcError } from './ipc-input.ts';

export function registerExtensionReview(host: ChatHost, inbox: ChatInboxService, org:()=>OrganizationSnapshot) {
  const {dataRoot,assertSender}=host;
  const guard=new ExtensionGuard(dataRoot,electronSecretCipher,{
    ...reviewBackend(host,inbox),
    describeTargets(ids){
      const entities=new Map(org().entities.filter(row=>!row.archivedAt).map(row=>[row.id,row.name]));
      return ids.slice(0,6).map(id=>{
        const label=entities.get(id)?.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,' ').slice(0,90);
        return (label||'Sin nombre')+' ('+id.replace(/[^a-z0-9-]/giu,'').slice(-8)+')';
      }).join(', ')+(ids.length>6?' y '+(ids.length-6)+' más':'');
    },
  });
  const remote=new RemoteRegistry(dataRoot,electronSecretCipher,guard,nativeConfirmation(host));
  const catalog=new SlashCatalog(dataRoot,host.project,new LocalMcpService(dataRoot,electronSecretCipher),remote);
  handleDesktopIpc(ipcMain,desktopChannels.extensions,assertSender,async (event,method,...args:unknown[])=>{
    try {
      const admission=chatAdmission(host);
      const verify=()=>{ admission(); assertSender(event); };
      verify();
      const [a,b,c,d]=args;
      if (method==='remote' && args.length===0) {
        const rows=remote.management();
        return [...labelCommands(rows.filter(row=>!row.needsReview)),...rows.filter(row=>row.needsReview)];
      }
      if (method==='removeRemote' && args.length===2 && typeof a==='string' && typeof b==='string') return remote.remove(a,b);
      if (method==='revokeRemote' && args.length===2 && typeof a==='string' && typeof b==='string') return remote.revoke(a,b);
      if (method==='discover' && args.length===1 && typeof a==='string') return await remote.discover(a,verify);
      if (method==='install' && args.length===2 && typeof a==='string' && Array.isArray(b)) return await remote.install(a,b,verify);
      if (a===null || typeof a==='string') {
        if (method==='commands' && args.length===1) return catalog.commands(a);
        if (method==='invoke' && args.length===4 && typeof b==='string' && typeof c==='string' && typeof d==='string')
          return await catalog.invoke(a,b,c,d,verify);
      }
      throw new Error();
    } catch (error) {
      throw sanitizeIpcError(error,'No se pudo verificar la extensión o la conexión. Revisa el servidor y actualiza la lista.',
        {preserveErrorClasses:[ExtensionError,LocalMcpError]});
    }
  });
  return guard;
}
