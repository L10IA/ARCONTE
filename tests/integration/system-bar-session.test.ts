import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { connectSystemBar, SystemBarSession } from '../../apps/desktop/src/main/system-bar-session.ts';
import type { AgentEvent } from '../../packages/contracts/src/event.ts';
import { barBounds } from '../../apps/desktop/src/main/bar-surface.ts';
import { PreferencesService } from '../../packages/core/src/preferences-service.ts';
import { notificationDefaults } from '../../packages/contracts/src/preferences.ts';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('Avisos · solo abre preferencias tras negociar ambas capacidades y nunca acepta decisiones',()=>{
  const {bar,outgoing,navigation}=fixture();
  bar.bindCenter({connect(){},open(){},disconnect(){}});
  bar.receive('push-v1\nready\npush-v1\nnotification-settings\ncenter-v1\nnotification-settings\n');
  assert.equal(bar.managesPush,false);
  assert.deepEqual(navigation,[]);
  bar.receive('push-v1\npush-v1\nallow\nallow-always\nnotification-settings x\nnotification-settings\n');
  assert.deepEqual(navigation,['notification-settings']);
  assert.equal(bar.managesPush,true);
  assert.deepEqual(outgoing,[{kind:'online'},{kind:'push-managed'}]);
  bar.close();
  bar.receive('notification-settings\n');
  assert.equal(navigation.length,1);
});

test('Avisos · consentimiento completo por perfil, sin activación por datos inválidos o antiguos',t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'arconte-push-prefs-')));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const prefs=new PreferencesService(root);
  const saved:boolean[]=[];
  const stop=prefs.onNotifications(p=>saved.push(p.enabled));
  assert.equal(prefs.get().notifications?.enabled,false);
  const chosen={...notificationDefaults,enabled:true,task:false};
  prefs.update({notifications:chosen});
  assert.deepEqual(new PreferencesService(root).get().notifications,chosen);
  for(const value of [{enabled:true},{...chosen,enabled:'true'},{...chosen,internal:true},null]) {
    assert.throws(()=>prefs.update({notifications:value as unknown as typeof chosen}));
    assert.deepEqual(prefs.get().notifications,chosen);
  }
  assert.deepEqual(saved,[true]);
  stop();
  prefs.update({notifications:{...chosen,enabled:false}});
  assert.deepEqual(saved,[true]);
  assert.equal(prefs.get().notifications?.task,false);
  for(const notifications of [undefined,{enabled:true},{...chosen,update:1}]){
    writeFileSync(prefs.statePath,JSON.stringify({...prefs.get(),notifications}));
    assert.deepEqual(prefs.get().notifications,notificationDefaults);
  }
});

test('Barra · los avisos solo llevan metadatos y una referencia de presentación, nunca un permiso ni el hilo', () => {
  const {bar,outgoing,navigation}=fixture();
  const calls:string[]=[];
  const ref='7a0c7eb5-0692-49b2-bc07-a1a7ec012345';
  bar.bindCenter({connect:()=>calls.push('connect'),open:id=>calls.push(id??'open'),disconnect:()=>calls.push('close')});
  bar.receive('center-v1\ninbox\nready\ninbox\n');
  assert.deepEqual(calls,[]);
  bar.receive('center-v1\ncenter-v1\nallow\nallow-always\nreply contenido\ninbox privado\ninbox a/b\ninbox\ninbox '+ref+'\n');
  assert.deepEqual(calls,['connect','open',ref]);
  const event={agent:'texto privado',status:'question' as const,pending:145,ref:'privado',body:'contenido'};
  bar.attention(event);
  bar.attention({...event,agent:'claude-code',pending:1,ref});
  bar.attention({...event,pending:NaN});
  assert.deepEqual(outgoing,[{kind:'online'},{kind:'attention',agent:'other',status:'question',pending:99},
    {kind:'attention',agent:'claude-code',status:'question',pending:1,ref}]);
  bar.close();
  bar.close();
  bar.receive('inbox\n');
  assert.deepEqual(calls,['connect','open',ref,'close']);
  assert.deepEqual(navigation,[]);
});

test('Barra · el panel y los permisos quedan bajo la franja en pantallas pequeñas y secundarias',()=>{
  for(const area of [{x:-1280,y:40,width:1280,height:610},{x:0,y:82,width:320,height:406},
    {x:1280,y:-300,width:1920,height:840}]) {
    for(const width of [462,504,820]) {
      const bounds=barBounds(area,width,740);
      assert.ok(bounds.x>=area.x && bounds.y>=area.y && bounds.x+bounds.width<=area.x+area.width &&
        bounds.y+bounds.height<=area.y+area.height);
    }
  }
});

function fixture() {
  const outgoing: {kind:string; id?:string}[] = [];
  const navigation: string[] = [];
  let focus = 0;
  let resume: (() => void) | undefined;
  const signal = new AbortController();
  const bar = new SystemBarSession(line => { outgoing.push(JSON.parse(line)); return true; },
    view => navigation.push(view), () => focus++);
  function review() {
    return bar.review('codex', signal.signal, cb => { resume = cb; return () => { resume = undefined; }; });
  }
  return { bar, outgoing, navigation, signal, review, focus: () => focus, foreground: () => resume?.() };
}

test('Barra • solo acepta destinos conocidos en el canal activo y no exporta el contenido del evento', () => {
  const { bar, outgoing, navigation } = fixture();
  bar.receive('tasks\nrea');
  bar.receive('dy\nforge\nlienzo\nch');
  bar.receive('at\nfile:///privado\nallow\n');
  assert.deepEqual(navigation, ['forge','lienzo','chat']);
  const row: AgentEvent = {schemaVersion: 1, payloadVersion: 1, eventId: 'private-id', correlationId: 'private',
    taskId:'private', runId:'desktop:private', expectedRevision: 8, actor:'private', timestamp:'private',
    type:'run.status', status:'running'};
  bar.event(row);
  bar.event({...row, status:'succeeded'});
  assert.deepEqual(outgoing, [{kind:'online'}, {kind:'status', status:'succeeded', project:true}]);
  bar.close();
  bar.receive('ready\nhome\n');
  assert.equal(navigation.length, 3);
});

test('Barra • denegar resuelve solo la solicitud vigente y revisar exige el diálogo original', async () => {
  const f = fixture();
  assert.equal(await f.review(), 'review');
  f.bar.receive('ready\n');
  const first = f.review();
  const request = f.outgoing.at(-1)!;
  assert.equal(request.kind, 'permission');
  f.bar.receive('allow ' + request.id + '\nreview stale\n');
  assert.equal(f.outgoing.length, 2);
  f.bar.receive('deny ' + request.id + '\n');
  assert.equal(await first, 'deny');
  const second = f.review();
  const current = f.outgoing.at(-1)!;
  assert.notEqual(current.id, request.id);
  f.bar.receive('deny ' + request.id + '\nreview ' + current.id + '\n');
  assert.equal(await second, 'review');
  assert.equal(f.focus(), 1);
  assert.equal(f.outgoing.at(-1)?.kind, 'resolved');
});

test('Barra • al desconectarse o volver a Desktop conserva la revisión y al cancelar deniega', async () => {
  for (const reason of ['close','foreground','abort','overflow']) {
    const f = fixture();
    f.bar.receive('ready\n');
    const pending = f.review();
    if (reason === 'abort') f.signal.abort();
    if (reason === 'close') f.bar.close();
    if (reason === 'foreground') f.foreground();
    if (reason === 'overflow') f.bar.receive('a'.repeat(4100));
    assert.equal(await pending, reason === 'abort' ? 'deny' : 'review');
    assert.equal(f.focus(), 0);
  }
});

function linkedBar(timeout = 5000) {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() });
  const navigation: string[] = [];
  const conn = connectSystemBar(child, view => navigation.push(view), () => {}, timeout);
  return { ...conn, child, navigation };
}

test('Barra • espera confirmación privada y el cierre solo afecta a la sesión enlazada', async () => {
  const a = linkedBar();
  const b = linkedBar();
  a.child.stdout.write('rea');
  assert.equal(a.session.connected, false);
  a.session.syncTheme();
  assert.equal(a.child.stdin.read(), null);
  a.child.stdout.write('dy\n');
  await a.startup;
  b.child.stdout.write('ready\n');
  await b.startup;
  assert.equal(a.session.connected, true);
  assert.deepEqual(JSON.parse(a.child.stdin.read().toString()), {kind: 'online'});
  a.session.syncTheme();
  assert.deepEqual(JSON.parse(a.child.stdin.read().toString()), {kind: 'theme'});
  a.session.close();
  assert.ok(a.child.stdin.destroyed && a.child.stdout.destroyed);
  assert.ok(b.session.connected && !b.child.stdin.destroyed && !b.child.stdout.destroyed);
  b.session.close();
});

test('Barra • una instancia previa, una salida temprana o el tiempo agotado no dan control de la Barra', async () => {
  for (const reason of ['existing','early','error','timeout']) {
    const { child, session, startup, navigation } = linkedBar(reason === 'timeout' ? 8 : 5000);
    if (reason === 'existing') child.emit('exit', 2);
    if (reason === 'early') child.emit('exit', 0);
    if (reason === 'error') child.emit('error', new Error('spawn'));
    await startup;
    assert.ok(session.disconnected && !session.connected);
    assert.ok(child.stdin.destroyed && child.stdout.destroyed);
    session.receive('ready\nchat\n');
    assert.deepEqual(navigation, []);
  }
});

test('Barra • ante desbordamiento o fin del canal libera ambos extremos y devuelve el permiso al diálogo', async () => {
  for (const reason of ['overflow','eof','error']) {
    const { child, session, startup } = linkedBar();
    child.stdout.write('ready\n');
    await startup;
    const pending = session.review('codex', new AbortController().signal, () => () => {});
    if (reason === 'overflow') child.stdout.write('x'.repeat(4097));
    if (reason === 'eof') child.stdout.end();
    if (reason === 'error') child.stdin.emit('error', new Error('pipe'));
    assert.equal(await pending, 'review');
    assert.ok(session.disconnected && child.stdin.destroyed && child.stdout.destroyed);
  }
});
