import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { openLienzo11Journal, recoverLienzo11Journal } from '../../packages/core/src/lienzo-11-journal.ts';

const initial = {revision:7,text:'Entrar',note:'Conservar esta nota'};
const human = {...initial,note:'Cambio hecho por una persona'};
function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(),'lienzo-11-lab-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const source = join(root,'original.json');
  const write = (value: typeof initial)=>writeFileSync(source,JSON.stringify(value));
  write(initial);
  return {root,write,source,copy:join(root,'operacion','copia.json'),receipt:join(root,'operacion','registro.json')};
}
const read = (file: string) => readFileSync(file,'utf8');

test('C1 · Solo el editor recibe una capacidad de propuesta para un literal, sin destino ni ejecución', async t=>{
  const {root,source} = setup(t);
  const host = openLienzo11Journal(root);
  for (const channel of ['chat','lote','batch','mcp','restore','editor/otro']) assert.throws(()=>host.grant(channel),/denegado/);
  const port = host.grant('editor');
  assert.deepEqual(Object.keys(port),['propose']);
  for (const request of [{path:'otro.json',text:'Entrar'},{origin:'chat'},[{text:'x'}],{delete:true},
    {changes:{text:'x'}},{revision:7,text:'x'},'','x'.repeat(201),'\u0000']) {
    await assert.rejects(port.propose(request),/literal/);
  }
  assert.equal(read(source), JSON.stringify(initial));
  assert.deepEqual(readdirSync(root),['original.json']);
});

test('C1 · Revocación, bloqueo y cambio de capacidad invalidan permisos y decisiones anteriores', async t=>{
  const {root} = setup(t);
  const host = openLienzo11Journal(root);
  const port = host.grant('editor');
  const old = await port.propose('Continuar');
  host.setLocked(true);
  assert.throws(()=>host.grant('editor'),/protegida/);
  await assert.rejects(host.confirm(old,old.digest),/exacta/);
  host.setLocked(false);
  await assert.rejects(port.propose('Continuar'),/revocada/);
  const next = host.grant('editor');
  host.grant('editor');
  await assert.rejects(next.propose('Continuar'),/revocada/);
  const reviewing = host.grant('editor').propose('Continuar');
  host.revoke();
  await assert.rejects(reviewing,/revocada/);
  assert.equal(recoverLienzo11Journal(root),'clean');
});

test('C2 · La aprobación es exacta, de un solo uso y local al proyecto', async t=>{
  const {root,source,copy} = setup(t);
  const host = openLienzo11Journal(root);
  const port = host.grant('editor');
  const stale = await port.propose('Entrar ahora');
  const current = await port.propose('Continuar');
  const other = openLienzo11Journal(setup(t).root);
  const foreign = await other.grant('editor').propose('Continuar');
  for (const ticket of [stale,foreign,structuredClone(current),{...current,after:'Cambiar'}]) {
    await assert.rejects(host.confirm(ticket,ticket.digest),/exacta/);
  }
  await assert.rejects(host.confirm(current,stale.digest),/exacta/);
  assert.equal(existsSync(copy),false);
  await host.confirm(current,current.digest);
  assert.equal(recoverLienzo11Journal(root),'published');
  assert.equal(read(source),JSON.stringify(initial));
  assert.equal(read(copy),JSON.stringify({...initial,revision:8,text:'Continuar'}));
  await assert.rejects(host.confirm(current,current.digest),/exacta/);
  await assert.rejects(port.propose('De nuevo'),/revocada/);
});

test('C2 · Un solo escritor entre dos anfitriones con revisión previa', async t=>{
  const {root,copy} = setup(t);
  const a = openLienzo11Journal(root), b = openLienzo11Journal(root);
  const first = await a.grant('editor').propose('Uno');
  const second = await b.grant('editor').propose('Dos');
  await a.confirm(first,first.digest);
  await assert.rejects(b.confirm(second,second.digest),{code:'EEXIST'});
  assert.equal(read(copy),JSON.stringify({...initial,revision:8,text:'Uno'}));
});

test('C2 · Cambio de revisión o cambio humano con la misma revisión, incluso tras preparar el registro', async t=>{
  for (const stage of ['revision','same','prepared']) {
    const {root,write,source,copy} = setup(t);
    const next = stage==='revision'?{...initial,revision:8}:human;
    const host = openLienzo11Journal(root,phase=>{ if (stage===phase) write(next); });
    const ticket = await host.grant('editor').propose('Continuar');
    if(stage!=='prepared') write(next);
    await assert.rejects(host.confirm(ticket,ticket.digest),/original cambió/);
    assert.equal(read(source),JSON.stringify(next));
    assert.equal(existsSync(copy),false);
    assert.equal(recoverLienzo11Journal(root),stage==='prepared'?'conflict':'clean');
  }
});

test('C1 · Revocar después de preparar el registro impide la publicación', async t=>{
  const {root,copy} = setup(t);
  const host = openLienzo11Journal(root,phase=>{ if (phase==='prepared') host.revoke(); });
  const ticket = await host.grant('editor').propose('Confirmar');
  await assert.rejects(host.confirm(ticket,ticket.digest),/revocada/);
  assert.equal(recoverLienzo11Journal(root),'interrupted');
  assert.equal(existsSync(copy),false);
});

for (const stop of ['prepared','published']) {
  test('C2 · Cierre forzado del subproceso en '+stop+' y recuperación sin repetir escrituras', t=>{
    const {root,source,copy} = setup(t);
    const url = new URL('../../packages/core/src/lienzo-11-journal.ts',import.meta.url);
    const code = [
      'import {openLienzo11Journal} from '+JSON.stringify(url.href)+';',
      'import {writeSync} from "node:fs";',
      'const host=openLienzo11Journal('+JSON.stringify(root)+',phase=>{',
      'if(phase==='+JSON.stringify(stop)+'){ writeSync(1,phase); process.kill(process.pid,"SIGKILL"); }});',
      'const ticket=await host.grant("editor").propose("Continuar");',
      'await host.confirm(ticket,ticket.digest);',
    ].join('\n');
    const child = spawnSync(process.execPath,['--input-type=module','-e',code],{
      cwd:root,encoding:'utf8',timeout:15_000,
    });
    assert.ifError(child.error);
    assert.equal(child.stdout,stop,child.stderr);
    assert.ok(child.signal==='SIGKILL'||(process.platform==='win32'&&child.status!==0));
    const expected = stop==='prepared'?'interrupted':'published';
    for(let i=0;i<2;i++) assert.equal(recoverLienzo11Journal(root),expected);
    assert.equal(read(source),JSON.stringify(initial));
    assert.equal(existsSync(copy),stop==='published');
    if(stop==='published') assert.equal(read(copy),JSON.stringify({...initial,revision:8,text:'Continuar'}));
    assert.throws(()=>openLienzo11Journal(root).grant('editor'),/reservada/);
  });
}

test('C2 · Las modificaciones posteriores y la corrupción no provocan restauraciones destructivas', async t=>{
  const {root,source,write,copy,receipt} = setup(t);
  const host = openLienzo11Journal(root);
  const ticket = await host.grant('editor').propose('Continuar');
  await host.confirm(ticket,ticket.digest);
  write(human);
  assert.equal(recoverLienzo11Journal(root),'conflict');
  assert.equal(read(source),JSON.stringify(human));
  write(initial);
  writeFileSync(copy,JSON.stringify(human));
  assert.throws(()=>recoverLienzo11Journal(root),/dañada/);
  assert.equal(read(copy),JSON.stringify(human));
  writeFileSync(receipt,'{}');
  assert.throws(()=>recoverLienzo11Journal(root),/Registro dañado/);
  assert.equal(read(receipt),'{}');
});

test('C1 · El candado, desbloqueo y revocación de otro anfitrión retiran propuestas previas', async t=>{
  const {root,copy} = setup(t);
  const a = openLienzo11Journal(root), b = openLienzo11Journal(root);
  const pending = await b.grant('editor').propose('Editar');
  a.setLocked(true);
  assert.throws(()=>b.grant('editor'),/protegida/);
  a.setLocked(false);
  await assert.rejects(b.confirm(pending,pending.digest),/revocada/);
  const next = await b.grant('editor').propose('Otro texto');
  a.revoke();
  await assert.rejects(b.confirm(next,next.digest),/revocada/);
  assert.equal(existsSync(copy),false);
});

test('C2 · Recuperar con recibo independiente exige el mismo contenido y aprobación', async t=>{
  const {root} = setup(t);
  const a = openLienzo11Journal(root);
  const ticket = await a.grant('editor').propose('Abrir');
  await a.confirm(ticket,ticket.digest);
  assert.equal(recoverLienzo11Journal(root,ticket),'published');
  assert.throws(()=>recoverLienzo11Journal(root,{...ticket,after:'Cambió'}),/aprobación/);
  assert.throws(()=>recoverLienzo11Journal(root,{...ticket,digest:'0'.repeat(64)}),/aprobación/);
});
