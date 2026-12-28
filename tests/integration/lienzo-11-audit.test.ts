import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm,symlink,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {build} from 'esbuild';
import {bruma} from '../fixtures/lienzo-11/bruma.ts';
import {attention11,auditUX11,backing11,fixUX11,lines11,report11,walk11} from '../../packages/core/src/lienzo-11-audit.ts';
import {charge11,consult11,readReview11,remaining11,reviewBrief11,spec11,specialists11,testCases11,validateReviewBrief,type Specialist11}
  from '../../packages/core/src/lienzo-11-specialists.ts';
import {fidelity11,repairFidelity11} from '../../packages/core/src/lienzo-11-fidelity.ts';
import {blankFree,freeLayer,type FreeLayer} from '../../packages/core/src/lienzo-11-free.ts';
import {freeHTML} from '../../packages/core/src/lienzo-11-free-export.ts';
import {brumaWork,checkProposal,emptyContext,type Work11} from '../../packages/core/src/lienzo-11-document.ts';
import {DirectSession11,validateDispatch} from '../../packages/core/src/lienzo-11-direct.ts';
import {packReact11} from '../../packages/core/src/lienzo-11-package.ts';
import {reactProject11} from '../../packages/core/src/lienzo-11-react.ts';

const source={template:bruma.prototypes[0]!,brand:bruma.brand,assets:{}};
function setup():Work11&{put:(kind:FreeLayer['kind'],values:Partial<FreeLayer>,page?:number)=>FreeLayer}{
  const doc=blankFree();
  doc.pages.push({id:'fin',name:'Final',bg:'#ffffff',layers:[]});
  return {doc,meta:emptyContext(),put(kind,values,n=0){
    const page=doc.pages[n]!,layer={...freeLayer(kind,page,doc),...values};
    page.layers.push(layer);return layer;
  }};
}
const rules=(work:Work11)=>auditUX11(work.doc).map(i=>i.rule);

test('LIENZO 1.1 · la auditoría localiza contraste, tamaño táctil, presión y pantallas sin salida',()=>{
  const work=setup();
  work.put('heading',{});
  const faint=work.put('text',{color:'#cccccc',size:11,text:'Solo quedan dos plazas'});
  const small=work.put('button',{text:'Aceptar',target:'fin',h:30,y:600});
  work.put('button',{text:'No, gracias, prefiero pagar más',target:'fin',y:700});
  work.put('heading',{},1);
  const issues=auditUX11(work.doc),found=issues.map(i=>i.rule);
  for(const rule of ['contraste','texto-pequeno','urgencia','objetivo-pequeno','accion-generica','rechazo-culpa','acciones-iguales','sin-salida','dos-nombres'])assert.ok(found.includes(rule),rule);
  assert.ok(issues.every((issue,i)=>!i||issues[i-1]!.level>=issue.level),'Se ordenan por prioridad');
  const chosen=issues.filter(i=>i.fix&&[faint.id,small.id].includes(i.id!));
  const before=JSON.stringify(work.doc),{doc,details}=fixUX11(work,chosen);
  assert.equal(JSON.stringify(work.doc),before);
  assert.equal(details.length,3);
  const proposal={doc,meta:work.meta,page:doc.start,title:'Arreglos',details};
  checkProposal(work,proposal,'audit');
  const again=auditUX11(doc).filter(i=>[faint.id,small.id].includes(i.id!)).map(i=>i.rule);
  for(const rule of ['contraste','texto-pequeno','objetivo-pequeno'])assert.ok(!again.includes(rule),rule);
  const altered=structuredClone(proposal);
  altered.doc.pages[0]!.layers[0]!.text='Otro título';
  assert.throws(()=>checkProposal(work,altered,'audit'),/solo puede cambiar/);
  assert.match(report11(work.doc,issues),/\| Alta \| Accesibilidad \|/);
});

test('LIENZO 1.1 · la auditoría localiza textos cortados, piezas tapadas, solapes y orden de lectura',()=>{
  const at=(work:Work11,rule:string)=>auditUX11(work.doc).filter(i=>i.rule===rule).map(i=>i.id);
  const work=setup();
  const title=work.put('heading',{text:'Un título que ocupa bastante más de una línea',size:32,x:20,y:20,w:200,h:40});
  const low=work.put('button',{text:'Guardar cambios',x:20,y:600,w:200,h:48});
  const high=work.put('button',{text:'Volver al inicio',x:20,y:200,w:200,h:48});
  assert.deepEqual(at(work,'texto-cortado'),[title.id]);assert.deepEqual(at(work,'orden-lectura'),[high.id]);
  assert.deepEqual([at(work,'controles-superpuestos'),at(work,'pieza-tapada')],[[],[]]);
  const near=work.put('button',{text:'Abrir ayuda',x:100,y:620,w:200,h:48});
  assert.deepEqual(at(work,'controles-superpuestos'),[low.id]);
  const cover=work.put('rect',{x:0,y:190,w:150,h:70,fill:'#123456'});
  assert.deepEqual(at(work,'pieza-tapada'),[high.id]);
  // Una forma transparente, una capa oculta o una pieza separada no producen el aviso.
  cover.fill='transparent';near.hidden=true;title.h=160;
  for(const rule of ['texto-cortado','pieza-tapada','controles-superpuestos'])assert.deepEqual(at(work,rule),[],rule);
  assert.equal(lines11('una dos',16,400),1);assert.equal(lines11('una\ndos',16,400),2);assert.equal(lines11('x'.repeat(100),10,43),10);
  // El ejemplo incluido no acumula avisos falsos.
  const clean=auditUX11(brumaWork({prototype:source.template,groups:{},locks:[]},source).doc).map(i=>i.rule);
  for(const rule of ['texto-cortado','pieza-tapada','controles-superpuestos','textos-superpuestos','orden-lectura'])assert.ok(!clean.includes(rule),rule);
});
test('LIENZO 1.1 · la auditoría no propone arreglos sobre capas bloqueadas ni afirma contraste sobre fotos',()=>{
  const work=setup();
  const locked=work.put('text',{color:'#dddddd',locked:true});
  const issue=auditUX11(work.doc).find(i=>i.id===locked.id&&i.rule==='contraste')!;
  assert.throws(()=>fixUX11(work,[issue]),/protegida/);
  assert.throws(()=>fixUX11(work,[auditUX11(work.doc).find(i=>!i.fix)!]),/decisión tuya/);
  assert.throws(()=>fixUX11(work,[]),/al menos una/);
  work.put('image',{x:0,y:0,w:390,h:780});
  const over=work.put('text',{x:20,y:20,color:'#ffffff'});
  assert.equal(backing11(work.doc.pages[0]!,over),undefined);
  assert.ok(auditUX11(work.doc).some(i=>i.id===over.id&&i.rule==='fondo-variable'));
  assert.ok(!rules(brumaWork({prototype:source.template,groups:{},locks:[]},source)).includes('sin-salida'));
});

test('LIENZO 1.1 · los recorridos cuentan datos y acciones, y distinguen un destino inalcanzable',()=>{
  const work=setup();
  work.put('email',{});
  const next=work.put('button',{target:'fin',text:'Entrar'});
  const walk=walk11(work.doc,'fin','hurry');
  assert.deepEqual([walk.complete,walk.route.at(-1),walk.taps,walk.fields],[true,'Final',2,1]);
  next.h=30;
  assert.ok(walk11(work.doc,'fin','motor').barriers.some(b=>b.includes('56 px')));
  next.skipValidation=true;
  assert.equal(walk11(work.doc,'fin','hurry').taps,1);
  next.hidden=true;
  assert.equal(walk11(work.doc,'fin','first').complete,false);
  const focus=attention11(work.doc,work.doc.start);
  assert.ok(focus.length===1&&focus[0]!.share===100);
  assert.deepEqual(attention11(work.doc,'ajena'),[]);
});

test('LIENZO 1.1 · el encargo de cada especialidad es mínimo, cabe en el canal y respeta el presupuesto',()=>{
  const work=setup();
  const secret=work.put('text',{name:'Nombre interno',hidden:true,text:'Dato oculto'});
  work.put('heading',{name:'Cabecera interna'});work.put('button',{target:'fin'});
  for(const role of Object.keys(specialists11) as Specialist11[]){
    assert.ok(Array.isArray(consult11(work,role)));
    const {prompt}=reviewBrief11(work,work.doc.start,role);
    for(const text of [secret.id,secret.text,'interna',work.doc.start])assert.ok(!prompt.includes(text),text);
    validateDispatch({scope:crypto.randomUUID(),ticket:crypto.randomUUID(),prompt,purpose:'review',consent:true});
    assert.throws(()=>validateDispatch({scope:crypto.randomUUID(),ticket:crypto.randomUUID(),prompt,purpose:'chat',consent:true}));
    assert.throws(()=>validateDispatch({scope:crypto.randomUUID(),ticket:crypto.randomUUID(),prompt:prompt.replace('No uses','Usa'),purpose:'review',consent:true}));
  }
  assert.equal(validateReviewBrief({specialty:'constructor',screen:[1,1],background:'#ffffff',pieces:[]}),false);
  let spent=charge11({},'ux',900);
  spent=charge11(spent,'ux',200);
  assert.deepEqual(remaining11(spent,'ux',{calls:3,characters:1000}),{calls:1,characters:0});
  assert.deepEqual(remaining11(spent,'ui',{calls:3,characters:1000}),{calls:3,characters:1000});
});

test('LIENZO 1.1 · la respuesta de una especialidad solo admite observaciones sobre piezas enviadas',async()=>{
  const work=setup();
  work.put('heading',{});
  const {prompt,ids}=reviewBrief11(work,work.doc.start,'writing');
  const note={piece:'P1',detail:'El título es genérico.',advice:'Nombra el servicio.'};
  const read=(value:unknown)=>readReview11(JSON.stringify(value),work,work.doc.start,ids);
  assert.equal(read({notes:[note]})[0]!.id,work.doc.pages[0]!.layers[0]!.id);
  for(const bad of [{notes:[]},{notes:[{...note,piece:'P9'}]},{notes:[{...note,code:'x'}]},{notes:[note],changes:{}},{notes:[{...note,detail:'x'.repeat(201)}]},[]])
    assert.throws(()=>read(bad),/incompatible/);
  const bridge=new DirectSession11(async input=>{
    const permit=await input.authorizeDispatch({key:'a'.repeat(64),label:'x'},input.signal,undefined,'demo');
    permit!();input.beforeSend();
    return {model:'demo',session:'hilo',output:'x'.repeat(8193)};
  });
  const c=bridge.choose('claude','demo',crypto.randomUUID(),[{id:'claude',name:'C',available:true,models:[{id:'demo',name:'D'}]}]);
  await assert.rejects(bridge.send({scope:c.scope,ticket:c.ticket,prompt,purpose:'review',consent:true}),/incompleta/);
});

test('LIENZO 1.1 · las pruebas y la especificación salen de los campos y destinos del documento',()=>{
  const work=setup();
  work.put('email',{text:'Correo | trabajo'});work.put('button',{text:'Entrar',target:'fin'});
  work.put('button',{text:'Volver',target:work.doc.start},1);
  const cases=testCases11(work);
  assert.deepEqual(cases.map(c=>c.title),['Abrir Final','Falta Correo | trabajo','Correo incorrecto','Solo con teclado','Abrir Inicio','Solo con teclado']);
  assert.match(spec11(work),/Correo \\\| trabajo/);
});

test('LIENZO 1.1 · la fidelidad mide cada criterio y corrige solo la desviación elegida',()=>{
  const work=setup();
  const button=work.put('button',{text:'Reservar & pagar',target:'fin'});work.put('email',{});
  work.put('heading',{text:'Uno "dos"'},1);
  const html=freeHTML(work.doc),perfect=fidelity11(work.doc,html);
  assert.deepEqual([perfect.score,perfect.deviations.length,perfect.extra],[100,0,0]);
  const changed=html.replace('Reservar &amp; pagar','Comprar').replace('background:'+button.fill,'background:#ff0000');
  const result=fidelity11(work.doc,changed);
  assert.deepEqual(result.deviations.map(d=>d.criterion),['text','color']);
  assert.ok(result.score<100&&result.score>80);
  const fixed=repairFidelity11(work.doc,changed,[result.deviations[1]!]);
  assert.equal(fixed,html.replace('Reservar &amp; pagar','Comprar'));
  assert.equal(repairFidelity11(work.doc,changed,result.deviations),html);
  assert.throws(()=>repairFidelity11(work.doc,html,result.deviations),/cambió/);
  const missing=fidelity11(work.doc,html.replace(/<button[^>]*>.*?<\/button>/,''));
  assert.equal(missing.deviations[0]!.repairable,false);
  assert.throws(()=>fidelity11(work.doc,'<p>Otra página</p>'),/identificadores/);
});

const folder=await mkdtemp(join(tmpdir(),'lienzo-11-react-'));
after(()=>rm(folder,{recursive:true,force:true,maxRetries:5}));
test('LIENZO 1.1 · el proyecto React del documento compila, pasa los tipos y dibuja la pantalla inicial',async()=>{
  const work=setup();
  const pixel='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  work.doc.name='</title><script>alert(1)</script>';
  work.put('heading',{text:'Hola <b>{nombre}</b>'});work.put('email',{});work.put('image',{src:pixel,text:'Lago'});work.put('image',{src:pixel,text:'Otra'});
  work.put('button',{target:'fin'});work.put('text',{text:'Privado',hidden:true});
  const files=reactProject11(work.doc);
  assert.deepEqual(Object.keys(files).filter(f=>f.startsWith('recursos/')),['recursos/imagen-1.png']);
  assert.ok(!new TextDecoder().decode(files['datos.json']).includes('Privado'));
  assert.ok(!new TextDecoder().decode(files['index.html']).includes('<script>'));
  await assert.rejects(packReact11(files),/no permitido/);
  assert.deepEqual(await packReact11(files,'document'),await packReact11(reactProject11(work.doc),'document'));
  await assert.rejects(packReact11({...files,'recursos/otra.png':Uint8Array.of(1)},'document'),/no permitido/);
  for(const [name,bytes] of Object.entries(files)){await mkdir(dirname(join(folder,name)),{recursive:true});await writeFile(join(folder,name),bytes);}
  await symlink(join(process.cwd(),'node_modules'),join(folder,'node_modules'),'junction');
  const tsc=spawnSync(process.execPath,[createRequire(import.meta.url).resolve('typescript/package.json').replace('package.json','bin/tsc'),'--noEmit','-p',folder],{encoding:'utf8'});
  assert.equal(tsc.status,0,tsc.stdout+tsc.stderr);
  const outfile=join(folder,'salida.cjs');
  await build({stdin:{contents:"import {renderToStaticMarkup} from 'react-dom/server';import App from './App';process.stdout.write(renderToStaticMarkup(<App/>));",
    resolveDir:folder,loader:'tsx'},bundle:true,jsx:'automatic',platform:'node',format:'cjs',outfile,logLevel:'silent'});
  const html=spawnSync(process.execPath,[outfile],{encoding:'utf8'}).stdout;
  assert.ok(html.includes('Hola &lt;b&gt;{nombre}&lt;/b&gt;')&&html.includes('src="recursos/imagen-1.png"')&&!html.includes('Privado'),html.slice(0,400));
});
