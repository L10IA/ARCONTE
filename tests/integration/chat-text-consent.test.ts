import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { ProjectDelegationScope } from '../../packages/contracts/src/policy-broker.ts';
import type { ChatWorkTurn } from '../../packages/core/src/chat-work-service.ts';
import { PolicyBrokerService } from '../../packages/core/src/policy-broker-service.ts';
import { textConsent } from '../../apps/desktop/src/main/governance/chat-text-consent.ts';

test('Chat · el permiso persistente de texto no autoriza adjuntos, memoria, otras modalidades ni red general', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'chat-text-consent-'));
  t.after(() => rmSync(dir, {recursive:true,force:true}));
  const policy = new PolicyBrokerService(dir);
  const scope: ProjectDelegationScope = {
    agentId:'claude-code', operation:'team-step', projectId:'atlas', projectRoot:'C:/ejemplo',
    accountKey:'a'.repeat(64), model:'sonnet', rootIdentity:'1:8', targetPath:null,
    bundle:{sha256:'f'.repeat(64), bytes:38,label:'encargo'},
  };
  const turn: ChatWorkTurn = {
    project:{id:'atlas',name:'Atlas',root:scope.projectRoot},
    item:{id:'1',agent:'claude-code',model:'sonnet',instruction:'Un ejemplo',status:'waiting',actions:[]},
    signal:new AbortController().signal, context:'[]', prompt:'Propón una idea',
    textConsent:{mode:'individual'}, ready:async()=>{}, sending(){}, verify(){},
  };
  const check = (request=scope, input=turn, effort='high', plain=true, references=0) =>
    textConsent(policy,request,input,false,plain,references,'Texto del encargo',effort);
  const once = check()!;
  assert.equal(once.skipDialog,false);
  once.commit();
  assert.equal((await policy.getSnapshot()).chatGrants,undefined);
  const first = check()!;
  first.remember.chosen();
  first.commit();
  first.verify();
  const snapshot = await policy.getSnapshot();
  const stored = snapshot.chatGrants![0]!;
  assert.equal(snapshot.chatGrants?.length,1);
  assert.equal(stored.projectId,'atlas');
  assert.equal(snapshot.grants.length,0);
  assert.equal((await policy.evaluateAccess({
    projectId:'atlas',capability:'network',agentId:'claude-code',
  })).allowed,false);
  assert.equal(policy.delegationGrantId(scope),null);
  assert.doesNotMatch(readFileSync(policy.statePath,'utf8'),/Texto del encargo|Propón una idea|a{64}|C:\/ejemplo/);
  const another = check({...scope,bundle:{sha256:'3'.repeat(64),bytes:32,label:'otro'}},
    {...turn,prompt:'Otro mensaje'})!;
  assert.equal(another.skipDialog,true);
  another.verify();
  assert.equal(check(scope,turn,'low')!.skipDialog,false);
  assert.equal(check({...scope,rootIdentity:'2:3'})!.skipDialog,false);
  assert.equal(check({...scope,projectRoot:'C:/otra'})!.skipDialog,false);
  assert.equal(check({...scope,destination:'otro'})!.skipDialog,false);
  assert.equal(check({...scope,accountKey:'b'.repeat(64)})!.skipDialog,false);
  assert.equal(check({...scope,sessionId:'externa'}),undefined);
  assert.equal(check(scope,{...turn,textConsent:{mode:'mentions'}})!.skipDialog,false);
  assert.equal(check(scope,{...turn,textConsent:undefined}),undefined);
  assert.equal(check(scope,{...turn,context:'[{"path":"demo","text":"prueba"}]'}),undefined);
  assert.equal(check(scope,turn,'high',false),undefined);
  assert.equal(check(scope,turn,'high',true,1),undefined);
  const direct = {...turn,textConsent:{mode:'direct' as const},context:'{"conversation":[]}'};
  const send = check(scope,direct)!;
  assert.equal(send.skipDialog,false);
  send.remember.chosen();
  send.commit();
  assert.ok(check(scope,direct)?.skipDialog);
  assert.equal(check(scope,{...direct,context:'{"conversation":[],"document":{}}'}),undefined);
  const oldHistory = {...direct,context:'{"conversation":[{}]}',textConsent:{...direct.textConsent,history:true}};
  assert.equal(check(scope,oldHistory)!.skipDialog,false);
  assert.equal(textConsent(policy,scope,direct,true,true,0,'Otro mensaje','high')?.skipDialog,false);
  await policy.revokePermission({grantId:stored.id});
  assert.throws(() => another.verify(), /retiró/);
  const renew = check()!;
  renew.remember.chosen();
  renew.commit();
  assert.throws(() => another.verify(), /retiró/);
  renew.verify();
});
