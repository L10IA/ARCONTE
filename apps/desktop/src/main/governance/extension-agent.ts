import { randomUUID } from 'node:crypto';
import { dialog } from 'electron';
import { scratch, type ChatInboxService } from '../../../../../packages/core/src/chat-inbox-service.ts';
import { ExtensionError, type ReviewBackend } from '../../../../../packages/core/src/extension-review.ts';
import { defaultModelFor } from '../../../../../packages/core/src/team-execution-verdicts.ts';
import { runChatTurn, type ChatHost } from './chat-work.ts';
import type { ConfirmRemote } from '../../../../../packages/core/src/remote-mcp.ts';

export function nativeConfirmation(host: ChatHost): ConfirmRemote {
  return async (message,detail,action,offerAlways)=>{
    const parent=host.parent();
    if (!parent || parent.isDestroyed()) return false;
    const result=await dialog.showMessageBox(parent,{
      type:'warning', title:'ARCONTE · Extensiones',message,detail,
      buttons:offerAlways ? ['Cancelar',action,'Permitir siempre'] : ['Cancelar',action],
      defaultId:0,cancelId:0,noLink:true,
    });
    if (host.parent()!==parent || parent.isDestroyed()) return false;
    return offerAlways && result.response===2 ? 'always' : result.response===1;
  };
}

export function reviewBackend(host: ChatHost, inbox: ChatInboxService): ReviewBackend {
  return {
    async ask(prompt,names,admit) {
      const parent=host.parent();
      if (!parent) throw new ExtensionError('Abre ARCONTE para revisar la instalación.');
      const {response}=await dialog.showMessageBox(parent,{
        type:'question',title:'Seguridad de extensiones',message:'¿Qué agente revisará esta instalación?',
        detail:names.join('\n')+'\n\nLa revisión usa tu sesión y puede consumir cuota. Antes de enviar verás el contenido íntegro. El agente no recibe herramientas, historial ni archivos del proyecto.',
        buttons:['Cancelar','Codex','Claude Code'], defaultId:0,cancelId:0,noLink:true,
      });
      if (response!==1 && response!==2) throw new ExtensionError('La revisión se canceló. No se guardaron cambios.');
      admit();
      const agent=response===1?'codex':'claude-code';
      const model=defaultModelFor(agent);
      try {
        const output=await inbox.trackExtensionReview(agent,model,async signal=>{
          const target=scratch(host.dataRoot);
          const project={...target.project,name:'Revisión de seguridad de extensiones'};
          const {queue}=host;
          const id=randomUUID();
          let sent=false;
          try {
            const ttlMs=15000;
            let lease=queue.acquireLease({workspaceId:project.id,projectRoot:project.root,agentId:'desktop:extension-review',runId:id,ttlMs});
            const lost=new AbortController();
            const stop=AbortSignal.any([signal,lost.signal,AbortSignal.timeout(360_000)]);
            const verify=()=>{
              stop.throwIfAborted();
              admit();
              target.verify();
              queue.assertActiveLease(lease);
            };
            const timer=setInterval(()=>{
              try { admit(); lease=queue.renewLease(lease,ttlMs); }
              catch { lost.abort(); }
            },ttlMs/3);
            try {
              verify();
              const result=await runChatTurn({...host,memory:undefined,savings:undefined},{
                project,securityReview:true,signal:stop,verify,context:'[]',prompt,
                item:{id,agent,model,status:'waiting',instruction:prompt,actions:[]},
                ready:async signal=>{signal.throwIfAborted();verify();},
                sending:()=>{verify(); if(sent) throw new Error(); sent=true;},
              },true);
              verify();
              if (!sent) throw new Error();
              return result;
            } finally {
              clearInterval(timer);
              queue.releaseLease(lease);
            }
          } finally { await target.close(); }
        });
        return {agent,output};
      } catch {
        throw new ExtensionError('La revisión no se completó. Comprueba la sesión y el permiso de envío del agente. No se instaló nada.');
      }
    },
    async accept(agent,names,hash) {
      return await nativeConfirmation(host)('¿Aplicar los cambios revisados?',names.join('\n')+
        '\n\n'+(agent==='codex'?'Codex':'Claude Code')+' evaluó el contenido como de bajo riesgo. No garantiza el comportamiento de terceros. Instalar no autoriza consultas remotas.\n\nRevisión '+hash,'Aplicar cambios')===true;
    },
  };
}
