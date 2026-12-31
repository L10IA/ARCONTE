import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { ProjectDelegationScope } from '../../packages/contracts/src/policy-broker.ts';
import type { ChatWorkTurn } from '../../packages/core/src/chat-work-service.ts';
import { PolicyBrokerService } from '../../packages/core/src/policy-broker-service.ts';
import { textConsent } from '../../apps/desktop/src/main/governance/chat-text-consent.ts';

const scope: ProjectDelegationScope = {
  agentId:'claude-code', operation:'team-step', projectId:'atlas', projectRoot:'C:/ejemplo',
  accountKey:'a'.repeat(64), model:'sonnet', rootIdentity:'1:8', targetPath:null,
  bundle:{sha256:'f'.repeat(64), bytes:38,label:'encargo'},
};
const turn: ChatWorkTurn = {
  project:{id:'atlas',name:'Atlas',root:scope.projectRoot},
  item:{id:'1',agent:'claude-code',model:'sonnet',instruction:'Un ejemplo',status:'waiting',actions:[]},
  signal:new AbortController().signal, context:'[]', prompt:'Propón una idea',
  textConsent:true, ready:async()=>{}, sending(){}, verify(){},
};
function lab(t: { after(run: () => void): void }) {
  const dir = mkdtempSync(join(tmpdir(), 'chat-text-consent-'));
  t.after(() => rmSync(dir, {recursive:true,force:true}));
  const policy = new PolicyBrokerService(dir);
  return { policy, check: (request=scope, input=turn, plain=true, content='Texto del encargo', free=false) => textConsent(policy,request,input,free,plain,content) };
}

test('Chat · «Permitir siempre» vale para cualquier modelo, modo y adjunto de la persona, y no concede nada más', async t => {
  const { policy, check } = lab(t);
  const once = check()!;
  assert.equal(once.skipDialog,false);
  once.commit();
  assert.equal((await policy.getSnapshot()).chatGrants,undefined, 'Permitir una vez no guarda nada.');
  const first = check()!;
  first.remember.chosen();
  first.commit();
  first.verify();
  const { chatGrants, grants } = await policy.getSnapshot();
  assert.deepEqual([chatGrants?.length, chatGrants![0]!.projectId, grants], [1, 'atlas', []]);
  assert.equal((await policy.evaluateAccess({ projectId:'atlas',capability:'network',agentId:'claude-code' })).allowed,false);
  assert.equal(policy.delegationGrantId(scope),null);
  assert.doesNotMatch(readFileSync(policy.statePath,'utf8'),/Texto del encargo|Propón una idea|a{64}|C:\/ejemplo/);

  const opus = { ...turn, item: { ...turn.item, model:'opus' } };
  assert.equal(check({...scope,model:'opus'},opus)!.skipDialog,true, 'Cambiar de modelo no vuelve a preguntar.');
  assert.equal(check(scope,{...turn,context:'{"conversation":[{}],"document":{"name":"a.md","text":"b"}}'})!.skipDialog,true, 'Tampoco un adjunto o el historial.');
  assert.equal(check(scope,{...turn,prompt:'Otro mensaje'})!.skipDialog,true);
});

test('Chat · se vuelve a preguntar si cambia la cuenta, el destino o la carpeta, o si el mensaje oculta algo', async t => {
  const { policy, check } = lab(t);
  const first = check()!;
  first.remember.chosen();
  first.commit();
  for (const other of [{rootIdentity:'2:3'},{projectRoot:'C:/otra'},{destination:'otro'},{accountKey:'b'.repeat(64)}]) {
    assert.equal(check({...scope,...other})!.skipDialog,false, JSON.stringify(other));
  }
  assert.equal(check(scope,turn,true,'Texto',true)!.skipDialog,false, 'Sin proyecto es otro permiso.');
  assert.equal(check({...scope,sessionId:'externa'}),undefined);
  assert.equal(check(scope,{...turn,textConsent:undefined}),undefined, 'Lo que no escribió la persona se revisa.');
  assert.equal(check(scope,turn,false),undefined, 'Un añadido desconocido se revisa.');
  assert.equal(check(scope,turn,true,'Texto\u202Eoculto'),undefined);

  const waiting = check()!, { id } = (await policy.getSnapshot()).chatGrants![0]!;
  await policy.revokePermission({grantId:id});
  assert.throws(() => waiting.verify(), /retiró/);
  const renew = check()!;
  renew.remember.chosen();
  renew.commit();
  assert.throws(() => waiting.verify(), /retiró/, 'Volver a permitirlo no rescata un envío ya retirado.');
  renew.verify();
});

test('Chat · el permiso nuevo sustituye a los de un solo modelo de versiones anteriores', async t => {
  const { policy, check } = lab(t);
  const old = { agent:'claude-code' as const, model:'sonnet', projectId:'atlas', mode:'direct' as const, accountHint:'a'.repeat(8) };
  policy.rememberChatText('1'.repeat(64), old);
  policy.rememberChatText('2'.repeat(64), {...old, mode:'auto'});
  policy.rememberChatText('3'.repeat(64), {...old, projectId:'otro'});
  assert.equal(check()!.skipDialog,false, 'Lo que se aprobó para menos no vale para más.');
  const next = check()!;
  next.remember.chosen();
  next.commit();
  assert.deepEqual((await policy.getSnapshot()).chatGrants!.map(({projectId,mode}) => [projectId,mode]), [['otro','direct'],['atlas',undefined]]);
});
