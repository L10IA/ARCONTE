import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { BarActivityFeed } from '../../apps/desktop/src/main/governance/bar-activity.ts';
import { TaskService } from '../../packages/core/src/task-service.ts';
import { WorkQueueService } from '../../packages/core/src/work-queue-service.ts';
import { DurableProjectDispatch } from '../../packages/core/src/durable-project-dispatch.ts';
import { CodexProjectService } from '../../packages/core/src/codex-project-service.ts';
import { CliAgentService } from '../../packages/core/src/cli-agent-service.ts';
import { AcpWorkspaceStore } from '../../packages/storage/src/acp-workspace-store.ts';

function fixture(t, cli) {
  const root=mkdtempSync(join(tmpdir(),'arconte-native-reply-'));
  const folder=join(root,'atlas');
  mkdirSync(folder);
  const store=new AcpWorkspaceStore(root);
  store.state.projects.push({id:'atlas',name:'Atlas',root:folder,createdAt:new Date().toISOString(),
    requestedModel:null,confirmedModel:null,preferences:{},agentVersion:null,executablePath:null});
  store.save();
  const tasks=new TaskService(join(root,'arconte.sqlite'));
  const dispatch=new DurableProjectDispatch(tasks,new WorkQueueService(root));
  const feed=new BarActivityFeed();
  const model=cli?'claude-opus-5-5':'gpt-synthetic';
  const calls=[];
  const options={alive:true,key:'a'.repeat(64),approve:()=>true};
  const submit=request=>cli?dispatch.runClaude(service,request):dispatch.runCodex(service,request);
  const shared={
    dataRoot:root, readExtensionInstructions:()=>'',
    observeTurn:message=>feed.project(message),
    replyHost:{submit, bindWindow:()=>()=>options.alive},
    authorizeDispatch:async ()=>options.approve()?()=>{}:null,
    async execute(input) {
      const permit=await input.authorizeDispatch({key:options.key,label:'Fixture'},input.signal,undefined,model);
      if(!permit) return {status:'cancelled',output:'',message:null};
      permit();
      calls.push(input);
      if(cli) input.onStreamEvent({type:'session',sessionId:'native-id'});
      else { input.onModel(model,'1'); input.onIdentity('native-id','turn-'+calls.length); }
      return {status:'completed',output:'¿De qué color?',message:null,
        ...(cli?{sessionId:'native-id',effectiveModel:model}:{threadId:'native-id',turnId:'turn-'+calls.length})};
    }
  };
  const service=cli?new CliAgentService({...shared,executableFor:()=>process.execPath}):
    new CodexProjectService({...shared,executable:process.execPath,clientVersion:'test',
      probeModels:async()=>({models:[],effectiveDefaultModel:null,cliVersion:null})});
  t.after(async()=>{await service.close();tasks.close();rmSync(root,{recursive:true,force:true,maxRetries:3});});
  async function start(persist=true) {
    await submit({projectId:'atlas',file:'',prompt:'Necesito una propuesta.',model,dispatchId:randomUUID(),
      ...(cli?{provider:'claude',readOnly:true,continueSession:persist}:{sandboxMode:'read-only',ephemeral:!persist})});
    for(let i=0;i<100 && service.hasActiveWork;i++) await delay(5);
    const notice=feed.list()[0];
    assert.equal(notice?.status,'question');
    return notice;
  }
  return {feed,calls,options,start,folder};
}

for (const cli of [false,true]) {
  const name=cli?'Claude Code':'Codex';
  test(name+' · Barra reanuda solo el hilo exacto mediante el despacho duradero', async t=>{
    const {feed,calls,start}=fixture(t,cli);
    const notice=await start();
    assert.equal(notice.canReply,true);
    assert.doesNotMatch(JSON.stringify(notice),/native-id/);
    assert.equal(await feed.reply(notice.id,'Verde'),'completed');
    assert.equal(await feed.reply(notice.id,'Rojo'),'refused');
    assert.equal(calls.length,2);
    const input=calls[1];
    assert.equal(cli?input.sessionId:input.resumeThreadId,'native-id');
    assert.equal(input.file,'');
    assert.equal(input.prompt,'Verde');
    if(cli){assert.deepEqual(input.allowedTools,[]);assert.equal(input.visualImageMcp,undefined);}
  });
  test(name+' · Barra excluye sesiones independientes de estudio',async t=>{
    const f=fixture(t,cli);
    const notice=await f.start(false);
    assert.equal(notice.canReply,false);
    assert.equal(await f.feed.reply(notice.id,'Rojo'),'refused');
    assert.equal(f.calls.length,1);
  });
  for(const cause of ['account','directory','window','denied']) {
    test(name+' · sin respuesta de Barra al cambiar '+cause,async t=>{
      const f=fixture(t,cli);
      const notice=await f.start();
      assert.equal(notice.canReply,true);
      if(cause==='account') f.options.key='b'.repeat(64);
      f.options.approve=()=>{
        if(cause==='window') f.options.alive=false;
        if(cause==='directory'){renameSync(f.folder,f.folder+'-old');mkdirSync(f.folder);}
        return cause!=='denied';
      };
      assert.equal(await f.feed.reply(notice.id,'Rojo'),'refused');
      assert.equal(f.calls.length,1);
    });
  }
}
