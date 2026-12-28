import test from 'node:test';
import assert from 'node:assert/strict';
import {bruma} from '../fixtures/lienzo-11/bruma.ts';
import {blankFree,freeLayer} from '../../packages/core/src/lienzo-11-free.ts';
import {identity} from '../../packages/core/src/lienzo-11-copy.ts';
import {options11} from '../../packages/core/src/lienzo-11-options.ts';
import {localChat} from '../../packages/core/src/lienzo-11-chat.ts';
import {drawingBrief,interpretReply,proposeDrawing,visitExample} from '../../packages/core/src/lienzo-11-drawing.ts';
import {addBruma,applyBrandOperation,brumaWork,brumaData,parseUnited,writeUnited,checkProposal,
  emptyContext,layerBinding,maintainPaths,styleAdditions,type Work11,type Proposal11} from '../../packages/core/src/lienzo-11-document.ts';

const source={template:bruma.prototypes[0]!,brand:bruma.brand,assets:{}};
function base(){return brumaWork({prototype:source.template,locks:[],groups:{}},source);}
function proposal(work:Work11,pick?:string):Proposal11{
  return {...structuredClone(work),page:work.doc.start,pick,title:'Ensayo',details:[]};
}
function link(work:Work11,page:string,item:string){
  return work.doc.pages.flatMap(p=>p.layers).find(l=>l.id===work.meta.origin!.layers[identity(page,item)])!;
}

test('Unificado · un solo archivo conserva dibujo, estructura, navegación y edición de chat',()=>{
  const before=base();
  const {next,paths,focusLayer,focusPage}=proposeDrawing(before.doc,before.doc.start,visitExample(),true);
  const mixed={...proposal(before),doc:styleAdditions(before,next,source),page:focusPage,pick:focusLayer,
    meta:{...before.meta,paths}};
  checkProposal(before,mixed,'sketch');
  const edit=localChat(mixed.doc,focusPage,focusLayer,'Texto "Ver el lago"');
  const changed={...mixed,doc:edit.next};
  checkProposal(mixed,changed,'chat',focusLayer);
  const raw=writeUnited(changed,source);
  const recovered=parseUnited(raw,source);
  assert.equal(writeUnited(recovered,source),raw);
  assert.equal(recovered.doc.pages.length,4);
  assert.equal(Object.keys(recovered.meta.paths).length,6);
  assert.equal(recovered.doc.pages[2]!.layers[0]!.text,'Ver el lago');
  assert.ok(recovered.doc.pages[0]!.layers.some(l=>l.kind==='button'&&l.skipValidation));
  assert.equal(before.doc.pages.length,2);
});

test('Unificado · el archivo antiguo se abre sin inventar reglas y Bruma se incorpora sin reemplazarlo',()=>{
  const doc=blankFree(768,1024);
  doc.pages[0]!.layers.push(freeLayer('text',doc.pages[0]!,doc));
  const old=parseUnited(JSON.stringify(doc),source);
  assert.deepEqual(old.meta,emptyContext());
  const joined=addBruma(old,source);
  checkProposal(old,joined,'bruma');
  assert.deepEqual(joined.doc.pages[0],doc.pages[0]);
  assert.equal(joined.doc.start,doc.start);
  assert.equal(joined.doc.w,768);
  assert.throws(()=>addBruma(joined,source));
  const empty=addBruma({doc:blankFree(390,780),meta:emptyContext()},source);
  assert.equal(empty.doc.pages.length,2);
});

test('Unificado · Bruma respeta el fondo y nombre de una portada sin piezas',()=>{
  for(const patch of [{name:'Portada'},{bg:'#ad0721'}]){
    const work={doc:blankFree(),meta:emptyContext()};
    Object.assign(work.doc.pages[0]!,patch);
    const change=addBruma(work,source);
    checkProposal(work,change,'bruma');
    const restored=parseUnited(writeUnited(change,source),source);
    assert.deepEqual(restored.doc.pages[0],work.doc.pages[0]);
    const replaces=addBruma({doc:blankFree(),meta:emptyContext()},source);
    assert.throws(()=>checkProposal(work,replaces,'bruma'),/pantalla/);
  }
});

test('Unificado · se rechazan referencias rotas, tipos incompatibles y trazos que exceden la hoja',()=>{
  const work=base(),raw=writeUnited(work,source);
  const key=identity('acceso','clave');
  for(const mutate of [
    (w:Work11)=>{w.meta.paths.ausente=[[0,0],[1,1]];},
    (w:Work11)=>{w.meta.paths[link(w,'acceso','entrar').id]=[[0,0],[2,1]];},
    (w:Work11)=>{w.meta.origin!.layers[key]=link(w,'acceso','entrar').id;},
    (w:Work11)=>{link(w,'acceso','clave').secret=false;},
    (w:Work11)=>{w.meta.origin!.pages.viajes=w.meta.origin!.pages.acceso!;}
  ]){
    const copy=JSON.parse(raw);
    mutate(copy);
    assert.throws(()=>parseUnited(JSON.stringify(copy),source));
  }
  assert.throws(()=>parseUnited(raw.slice(1),source));
  assert.equal(writeUnited(work,source),raw);
});

test('Unificado · el chat no mueve otra capa, cambia un bloqueo o reemplaza el recorrido',()=>{
  const work=base(),button=link(work,'acceso','entrar');
  for(const mutate of [
    (w:Work11)=>{link(w,'acceso','saludo').text='Otro título';},
    (w:Work11)=>{link(w,'acceso','entrar').locked=true;},
    (w:Work11)=>{w.doc.start=w.doc.pages[1]!.id;},
    (w:Work11)=>{w.doc.pages[0]!.layers.reverse();},
    (w:Work11)=>{w.meta.paths[button.id]=[[0,0],[1,1]];}
  ]){
    const draft=proposal(work,button.id);
    link(draft,'acceso','entrar').text='Ver viajes';
    mutate(draft);
    assert.throws(()=>checkProposal(work,draft,'chat',button.id));
  }
  button.locked=true;
  const locked=proposal(work,button.id);
  link(locked,'acceso','entrar').text='Mover';
  assert.throws(()=>checkProposal(work,locked,'chat',button.id),/protegida/);
});

test('Unificado · el dato de reserva activo coincide con su capa, incluso al reabrir',()=>{
  const work=base();
  const bound=applyBrandOperation(work,{...brumaData(work,source),flow:{state:'ready',booking:'bosque',rules:[]}},source);
  const summary=link(bound,'viajes','detalle');
  assert.equal(layerBinding(bound.meta,summary.id),'text');
  const change={...proposal(bound,summary.id),page:bound.doc.pages[1]!.id};
  link(change,'viajes','detalle').text='Texto ajeno';
  assert.throws(()=>checkProposal(bound,change,'chat',summary.id),/vinculados/);
  assert.throws(()=>writeUnited(change,source),/escenario/);
  assert.match(link(parseUnited(writeUnited(bound,source),source),'viajes','detalle').text,/bosque/);
});

test('Unificado · las piezas nuevas heredan la marca y los trazos se copian o retiran con sus capas',()=>{
  const doc=blankFree(390,780);
  const work={doc,meta:emptyContext()};
  const design=options11(source.brand,undefined)[2]!.design;
  const styled=applyBrandOperation(work,{...brumaData(work,source),design},source);
  const current=styled.doc.pages[0]!;
  const entry=freeLayer('button',current,styled.doc);
  const added=styleAdditions(styled,{...styled.doc,pages:[{...current,layers:[entry]}]},source);
  const button=added.pages[0]!.layers[0]!;
  assert.equal(button.fill,design.dark.primary);
  assert.equal(button.radius,design.radius);
  const meta=maintainPaths({...styled.meta,paths:{old:[[0,0],[1,1]]}},added,{[entry.id]:'old'});
  assert.deepEqual(Object.keys(meta.paths),[button.id]);
  assert.deepEqual(maintainPaths(meta,styled.doc).paths,{});
  const changed=proposal({doc:added,meta});
  changed.doc.pages[0]!.bg='#ffffff';
  assert.throws(()=>checkProposal({doc:added,meta},changed,'sketch'));
});

test('Unificado · el boceto compartido excluye identificadores privados y limita la propuesta del agente',()=>{
  const sheets=visitExample();
  const prompt=drawingBrief(sheets,'Una visita de prueba');
  for(const s of sheets)assert(!prompt.includes(s.key));
  const pieces=sheets.flatMap((s,i)=>s.inks.map((ink,j)=>({id:(i+1)+'.'+(j+1),kind:ink.kind,
    text:ink.text,to:ink.target?(i===0?2:1):0})));
  const next=interpretReply(sheets,JSON.stringify({pieces}));
  assert.equal(next[0]!.inks[2]!.target,sheets[1]!.key);
  assert.deepEqual(next[1]!.inks[2]!.points,sheets[1]!.inks[2]!.points);
  for(const patch of [{to:0},{to:1},{to:'https://example.invalid'},{kind:'script'},{id:'2.3'},{html:'<b>'}]){
    const altered=pieces.map((p,i)=>i===2?{...p,...patch}:p);
    assert.throws(()=>interpretReply(sheets,JSON.stringify({pieces:altered})));
  }
  assert.throws(()=>interpretReply(sheets,JSON.stringify({pieces:pieces.slice(1)})));
  assert.throws(()=>interpretReply(sheets,JSON.stringify({pieces,other:1})));
  assert.throws(()=>drawingBrief(sheets,''));
});
