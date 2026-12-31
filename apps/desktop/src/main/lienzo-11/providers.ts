import {homedir} from 'node:os';
import {join} from 'node:path';
import {resolveCodexExecutable,validateNativeExecutable} from '../../../../../packages/core/src/security-primitives.ts';
import {recheckOutsideChat,type PairedCodex} from '../../../../../packages/core/src/codex-pairing.ts';
import {cliAgentModels} from '../../../../../packages/contracts/src/cli-agent-project.ts';
import {runCliAgent} from '../../../../../packages/agents/src/cli-agent-runner.ts';
import {probeCodexModels,runCodexAppServer} from '../../../../../packages/agents/src/codex-app-server.ts';
import type {Client11,Provider11,Model11,Runner11} from '../../../../../packages/core/src/lienzo-11-direct.ts';

function executable(provider:Provider11){
  if(provider==='claude'){
    const home=validateNativeExecutable(join(homedir(),'.local','bin','claude.exe'),'claude.exe');
    const local=process.env.LOCALAPPDATA;
    return home??(local?validateNativeExecutable(join(local,'Programs','Claude','claude.exe'),'claude.exe'):null);
  }
  try{return validateNativeExecutable(resolveCodexExecutable({requireExisting:true}),'codex.exe');}
  catch{return null;}
}
function failure(provider:Provider11,detail:string|null){
  const name=provider==='claude'?'Claude Code':'Codex';
  if(/cuota|usage.limit|spend.limit|rate.limit|quota|límite de uso/i.test(detail??''))
    return Error(name+' no tiene cuota para esta consulta. No se cambió de cliente.');
  if(/instrucciones externas/i.test(detail??''))return Error('Codex cargó instrucciones externas. No se envió tu encargo. Abre «Emparejar Codex» en el menú «Más» del chat para elegir cuáles usar.');
  if(/emparejar/i.test(detail??''))return Error(recheckOutsideChat);
  if(/sesión|suscripción|cuenta|auth|login/i.test(detail??''))return Error('Comprueba la sesión y la cuenta activa en '+name+'.');
  if(/model/i.test(detail??''))return Error('El modelo elegido no está confirmado. Revisa los modelos disponibles en '+name+'.');
  if(/aisl|protegid|herramienta|instrucciones|perfil|configur/i.test(detail??''))return Error('Se bloqueó el envío porque no se pudo aislar el perfil de '+name+'.');
  return Error(name+' no completó la petición. Revisa el cliente o usa el intercambio manual.');
}
export function providers11(cwd:string,pairing:PairedCodex){
  const native={codex:executable('codex'),claude:executable('claude')};
  let models:Model11[]=[];
  function clients():Client11[]{
    return [{id:'claude',name:'Claude Code',available:!!native.claude,models:cliAgentModels.claude.map(({id,name})=>({id,name}))},
      {id:'codex',name:'Codex',available:!!native.codex,models}];
  }
  async function catalog(){
    if(!native.codex)throw Error('Codex no está disponible.');
    const paired=pairing.bindOutsideChat();
    try{
      const info=await probeCodexModels({executable:native.codex,cwd,clientVersion:'1.1.0',pairedHome:paired?.home,pairedAccount:paired?.account});
      const found=info.models.map(m=>({id:m.model||m.id,name:m.model||m.id})).filter(m=>/^[\w.:-]{1,100}$/.test(m.id));
      models=found.sort((a,b)=>Number(b.id===info.effectiveDefaultModel)-Number(a.id===info.effectiveDefaultModel));
      if(!models.length)throw Error('Sin modelos.');
      return models;
    }catch(error){
      if(/emparejar/i.test(String(error)))throw Error(recheckOutsideChat);
      throw Error('No se pudo comprobar el catálogo de Codex. Revisa la sesión del cliente.');
    }
  }
  const run:Runner11=async({provider,model,prompt,resume,signal,authorizeDispatch,beforeSend})=>{
    const bin=native[provider];
    if(!bin||bin!==executable(provider))throw Error('El cliente cambió. Cierra y vuelve a abrir el estudio.');
    const common={executable:bin,cwd,prompt,signal,authorizeDispatch,beforeSend};
    if(provider==='claude'){
      const out=await runCliAgent({...common,provider:'claude',model,
        sessionId:resume,readOnly:true,allowedTools:[]});
      if(out.status!=='completed'||out.message)throw failure(provider,out.message);
      return {output:out.output,model:out.effectiveModel??null,session:out.sessionId};
    }
    let observed:string|null=null;
    const out=await runCodexAppServer({...common,pairing:pairing.bindOutsideChat(),clientVersion:'1.1.0',file:'',content:'',
      requestedModel:model,rejectModelReroute:true,ephemeral:false,resumeThreadId:resume,
      sandboxMode:'read-only',allowNetwork:false,onModel:value=>{observed=value;}});
    if(out.status!=='completed'||out.message)throw failure(provider,out.message);
    return {output:out.output,model:observed,session:out.threadId};
  };
  return {clients,catalog,run};
}
