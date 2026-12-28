import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {codeBridge11,type Lienzo11Editor} from '../../apps/desktop/src/main/lienzo-11/code.ts';
import {ProjectEditorService} from '../../packages/core/src/project-editor-service.ts';
import {Sealed11} from '../../packages/core/src/lienzo-11-sealed.ts';
import {blankBook11,parseBook11} from '../../packages/core/src/lienzo-11-code-book.ts';
import {aplicacion} from '../fixtures/lienzo-11/aplicacion.ts';

const cipher={isAvailable:()=>true,encrypt:(t:string)=>Buffer.from(t).reverse(),decrypt:(d:Buffer)=>Buffer.from(d).reverse().toString()};
const main='src/main.tsx#→montaje',panel={'src/App.tsx#App.pantalla':'panel'};
function setup(t:TestContext,wrap:(e:Lienzo11Editor)=>Lienzo11Editor=e=>e,extra:Record<string,string>={}){
  const base=mkdtempSync(join(tmpdir(),'lienzo-11-codigo-')),root=join(base,'app'),data=join(base,'data'),book=join(base,'book');
  t.after(()=>rmSync(base,{recursive:true,force:true}));
  for(const d of [root,data,book])mkdirSync(d);
  const put=(file:string,text:string|Buffer)=>{mkdirSync(dirname(join(root,file)),{recursive:true});writeFileSync(join(root,file),text);};
  for(const [file,text] of Object.entries({...aplicacion,...extra}))put(file,text);
  const editor=new ProjectEditorService(data,{resolveProjectRoot:()=>root});
  let alive=true;
  const registry=new Sealed11(book,'code',cipher,parseBook11,blankBook11);
  const bridge=codeBridge11({projectId:'uno',root:()=>root,editor:wrap(editor),alive:()=>alive,
    book:registry,capture:async(_h,width)=>({image:'',width,height:1,boxes:[]})});
  const text=(file:string)=>readFileSync(join(root,file),'utf8');
  const prints=()=>{const all:Record<string,string>={};const walk=(d:string,r:string)=>{for(const n of readdirSync(d)){const p=join(d,n);if(statSync(p).isDirectory())walk(p,r+n+'/');else all[r+n]=createHash('sha256').update(readFileSync(p)).digest('hex');}};walk(root,'');return all;};
  const {operations:op}=bridge;
  const open=()=>{const state=op.code(main,panel);return {...state,key:(label:string,n=0)=>state.view.pieces.filter(p=>p.label===label)[n]!.key};};
  return {root,put,text,prints,bridge,op,open,registry,close:()=>{alive=false;}};
}
const change=(piece:string,key:'text'|'color'|'background'|'fontSize',value:string,target='own',all=false)=>({piece,key,value,target,all});

test('LIENZO 1.1 · el proyecto se lee sin dependencias, secretos ni pruebas',t=>{
  const {open}=setup(t,e=>e,{'node_modules/x/index.tsx':'export const X=()=><p>No</p>','.env':'CLAVE=1','dist/a.tsx':'export const Y=()=><p>No</p>','src/App.test.tsx':'export const Z=()=><p>No</p>'});
  const {view,stale,omitted}=open();
  assert.deepEqual([...new Set(view.screens.map(s=>s.file))].sort(),['ayuda.html','src/Acceso.tsx','src/App.tsx','src/Boton.tsx','src/Panel.tsx','src/main.tsx']);
  assert.deepEqual([stale,omitted],[[],0]);
});

test('LIENZO 1.1 · el límite de lectura también cuenta los bytes que no son UTF-8',t=>{
  const {open,put}=setup(t);
  const invalid=Buffer.alloc(512*1024,0xff);
  for(let i=0;i<48;i++)put('zz/'+i+'.ts',invalid);
  // El proyecto ya consumió parte de los 24 MiB. Otro archivo de 512 KiB tampoco cabe.
  put('zz/final.ts',' '.repeat(invalid.length));
  assert.equal(open().omitted,49);
});

test('LIENZO 1.1 · se aprueba una parte, se escribe solo esa parte y se puede restaurar',async t=>{
  const {op,open,text,prints}=setup(t),before=prints();
  const {key,revision}=open();
  const draft=await op.codePropose([change(key('strong · Sala sur'),'text','Sala este'),change(key('button · Salir'),'background','#112233','variable',true),
    change(key('h1 · Reservas'),'fontSize','30')],revision);
  assert.deepEqual(prints(),before,'preparar no escribe');
  assert.deepEqual(draft.files.map(f=>f.file).sort(),['src/Panel.tsx','src/marca.css']);
  assert.ok(draft.files[0]!.lines.some(l=>l.kind==='add'&&l.text.includes('Sala este')));
  const done=await op.codeApply(draft.id,[0,1]);
  assert.deepEqual(done.author,{kind:'person',name:'Tú'});
  assert.match(text('src/Panel.tsx'),/titulo: 'Sala este'/);
  assert.match(text('src/Panel.tsx'),/fontSize: 28/,'lo rechazado no se escribe');
  assert.match(text('src/marca.css'),/--principal: #112233;/);
  const after=prints();
  assert.deepEqual(Object.keys(before).filter(f=>before[f]!==after[f]).sort(),['src/Panel.tsx','src/marca.css']);
  await assert.rejects(op.codeApply(draft.id,[2]),/ya no está disponible/);
  const again=open();
  assert.ok(again.key('strong · Sala este'));
  assert.equal(again.history.length,1);
  await op.codeUndo(done.id);
  assert.deepEqual(prints(),before,'restaurar devuelve los bytes exactos');
  await assert.rejects(op.codeUndo(done.id),/ya no se puede/);
});

test('LIENZO 1.1 · una edición humana concurrente invalida la propuesta y la restauración',async t=>{
  const {op,open,put,text}=setup(t),{key,revision}=open();
  const draft=await op.codePropose([change(key('strong · Sala sur'),'text','Sala este')],revision);
  put('src/Boton.tsx',text('src/Boton.tsx')+'\n// mío\n');
  await assert.rejects(op.codeApply(draft.id,[0]),/cambió después de preparar/);
  assert.equal(text('src/Panel.tsx'),aplicacion['src/Panel.tsx']);
  assert.throws(()=>op.codePropose([change(key('strong · Sala sur'),'text','Sala este')],revision),/Vuelve a elegir/);
  const next=open(),second=await op.codePropose([change(next.key('strong · Sala sur'),'text','Sala este')],next.revision);
  const done=await op.codeApply(second.id,[0]);
  put('src/Panel.tsx',text('src/Panel.tsx')+'// mío\n');
  await assert.rejects(op.codeUndo(done.id),/cambió después/);
  assert.ok(text('src/Panel.tsx').endsWith('// mío\n'));
});

test('LIENZO 1.1 · un fallo a mitad de la escritura devuelve todos los archivos',async t=>{
  let writes=0;
  const {op,open,prints}=setup(t,e=>({saveDocument:i=>++writes===2?Promise.reject(Error('disco')):e.saveDocument(i),restoreVersion:i=>e.restoreVersion(i),
    listHistory:i=>e.listHistory(i),diffContent:i=>e.diffContent(i)}));
  const before=prints(),{key,revision}=open();
  const draft=await op.codePropose([change(key('strong · Sala sur'),'text','Sala este'),change(key('button · Salir'),'color','#eeeeee','rule',true)],revision);
  await assert.rejects(op.codeApply(draft.id,[0,1]),/conservan su versión anterior/);
  assert.equal(writes,2);
  assert.deepEqual(prints(),before);
  assert.equal(open().history.length,0);
  await op.codeApply(draft.id,[0,1]);
  assert.notDeepEqual(prints(),before,'la misma propuesta se puede reintentar');
});

test('LIENZO 1.1 · un error de sintaxis conserva la última vista y el archivo de la persona',async t=>{
  const {op,open,put,text}=setup(t),first=open();
  const stamp=op.codeStamp();
  // La fecha de un archivo avanza a saltos de unos 16 ms, y este cambio no varía su tamaño.
  await new Promise(done=>setTimeout(done,50));
  put('src/marca.css',aplicacion['src/marca.css']!.replace('#0b5c5c','#223344'));
  assert.notEqual(op.codeStamp(),stamp);
  const edited=open(),paper=op.codePiece(edited.key('button · Salir'),edited.revision).fields.find(f=>f.key==='background')!;
  assert.equal(paper.value,'#223344','el cambio hecho en el archivo se ve sin reabrir');
  const broken=text('src/Panel.tsx').replace('</ul>','');
  put('src/Panel.tsx',broken);
  const held=open();
  assert.deepEqual(held.stale.map(p=>[p.file,p.line]),[['src/Panel.tsx',29]]);
  assert.deepEqual(held.view.pieces,first.view.pieces);
  assert.equal(op.codePiece(held.key('h1 · Reservas'),held.revision).line,16,'se puede consultar');
  await assert.rejects(async()=>op.codePropose([change(held.key('h1 · Reservas'),'text','X')],held.revision),/error de sintaxis/);
  assert.equal(text('src/Panel.tsx'),broken);
  put('src/Panel.tsx',aplicacion['src/Panel.tsx']!);
  assert.deepEqual(open().stale,[]);
});

test('LIENZO 1.1 · los bloqueos se comprueban al proponer y al escribir',async t=>{
  const {op,open,prints}=setup(t),before=prints(),{key,revision}=open();
  const draft=await op.codePropose([change(key('button · Salir'),'text','Cerrar')],revision);
  op.codeLocks([{component:'Boton',kind:'content'}]);
  await assert.rejects(op.codeApply(draft.id,[0]),/El contenido de Boton está bloqueado/);
  await assert.rejects(op.codePropose([change(key('button · Salir'),'text','Cerrar')],revision),/bloqueado/);
  assert.deepEqual(prints(),before);
  const style=await op.codePropose([change(key('button · Salir'),'color','#eeeeee','rule',true)],revision);
  await op.codeApply(style.id,[0]);
  op.codeLocks([{component:'',kind:'style'}]);
  const now=open();
  await assert.rejects(op.codePropose([change(now.key('h1 · Reservas'),'color','#000000')],now.revision),/todo el proyecto está bloqueado/);
  assert.throws(()=>op.codeLocks([{component:'x',kind:'logic'} as never]),/incompatibles/);
});

test('LIENZO 1.1 · se conservan el fin de línea y la marca inicial del archivo',async t=>{
  const crlf=Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),Buffer.from(aplicacion['src/Boton.tsx']!.replaceAll('\n','\r\n'))]);
  const {op,open,put,root}=setup(t);
  put('src/Boton.tsx',crlf);
  const {key,revision}=open();
  const draft=await op.codePropose([change(key('button · Salir'),'color','#eeeeee','inline',true)],revision);
  await op.codeApply(draft.id,[0]);
  const bytes=readFileSync(join(root,'src/Boton.tsx'));
  assert.equal(bytes.toString(),crlf.toString().replace('<button type',"<button style={{ color: '#eeeeee' }} type"));
});

test('LIENZO 1.1 · Acceso no puede modificar los estilos de Panel si está bloqueado, ni siquiera al elegir todos',async t=>{
  const {op,prints}=setup(t),before=prints();
  const {view,revision}=op.code(main,{});
  const enter=view.pieces.find(p=>p.label==='button · Entrar')!.key,card=view.pieces.find(p=>p.label==='main')!.key;
  const requests=[
    change(enter,'background','#224466','rule',true),
    change(enter,'background','#224466','variable',true),
    change(enter,'background','#224466','inline',true),
    {piece:card,key:'padding',value:'24',target:'rule',all:true},
  ];
  const drafts=await Promise.all(requests.map(row=>op.codePropose([row],revision)));
  op.codeLocks([{component:'Panel',kind:'style'}]);
  for(const [index,row] of requests.entries()){
    await assert.rejects(op.codePropose([row],revision),/estilo de Panel está bloqueado/);
    await assert.rejects(op.codeApply(drafts[index]!.id,[0]),/estilo de Panel está bloqueado/);
  }
  assert.deepEqual(prints(),before);
  await op.codePropose([change(view.pieces.find(p=>p.tag==='h1')!.key,'color','#224466','inline')],revision);
});

test('LIENZO 1.1 · la aprobación parcial mantiene el autor y no permite atribuirle ediciones nuevas',async t=>{
  const {bridge,op,text}=setup(t);
  const author={kind:'agent' as const,name:'Cliente de prueba'};
  const review=op.code(main,{});
  const snapshot=bridge.snapshot();
  const login=review.view.pieces.find(p=>p.label==='button · Entrar')!.key;
  const title=review.view.pieces.find(p=>p.tag==='h1')!.key;
  const one=change(login,'text','Ingresar'),two=change(title,'text','Bienvenida');
  const proposal=await bridge.prepare([one,two],{...snapshot,revision:review.revision},author,'');
  const another=op.code(main,panel);
  assert.throws(()=>op.codePropose([two],another.revision,proposal.id),/Vuelve a elegir/);
  op.code(main,{});
  assert.throws(()=>op.codePropose([{...two,value:'Otra cosa'}],review.revision,proposal.id),/Vuelve a elegir/);
  assert.throws(()=>op.codePropose([two,one],review.revision,proposal.id),/Vuelve a elegir/);
  const partial=await op.codePropose([two],review.revision,proposal.id);
  assert.deepEqual(partial.author,author);
  const done=await op.codeApply(partial.id,[0]);
  assert.deepEqual(done.author,author);
  assert.deepEqual(op.code(main,{}).history.at(-1)!.author,author);
  assert.match(text('src/Acceso.tsx'),/<h1>Bienvenida<\/h1>/);
  assert.match(text('src/Acceso.tsx'),/texto="Entrar"/);
});

test('LIENZO 1.1 · un componente intermedio fuera de la pantalla no oculta el bloqueo de su contenedor',async t=>{
  const wrapped=aplicacion['src/Panel.tsx']!.replace('<Boton texto="Salir" tipo="button" />','<Acciones />')
    .replace('<Boton texto="Nueva reserva" tipo="button" />','')+'\nfunction Acciones(){return <Boton texto="Salir"/>}\n';
  const {op}=setup(t,e=>e,{'src/Panel.tsx':wrapped});
  const {view,revision}=op.code(main,{});
  const row=change(view.pieces.find(p=>p.label==='button · Entrar')!.key,'background','#224466','rule',true);
  op.codeLocks([{component:'Panel',kind:'style'}]);
  await assert.rejects(op.codePropose([row],revision),/estilo de Panel está bloqueado/);
});

for(const reason of ['cierre','registro'])test('LIENZO 1.1 · restauración interrumpida por '+reason+' conserva código e historial',async t=>{
  let interrupt=()=>{};
  const {op,open,prints,close,registry}=setup(t,e=>({
    saveDocument:i=>e.saveDocument(i),listHistory:i=>e.listHistory(i),diffContent:i=>e.diffContent(i),
    async restoreVersion(input){const result=await e.restoreVersion(input);interrupt();return result;}
  }));
  const {key,revision}=open();
  const draft=await op.codePropose([change(key('strong · Sala sur'),'text','Sala este'),change(key('button · Salir'),'color','#eeeeee','rule',true)],revision);
  const applied=await op.codeApply(draft.id,[0,1]);
  assert.equal(applied.files.length,2);
  const saved=prints();
  if(reason==='cierre')interrupt=close;
  else registry.update=()=>{throw Error('disco');};
  await assert.rejects(op.codeUndo(applied.id),/Los archivos quedan como estaban/);
  assert.deepEqual(prints(),saved);
  assert.equal(registry.read().value.history.at(-1)?.undone,false);
});
