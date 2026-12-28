import test from 'node:test';
import assert from 'node:assert/strict';
import {Code11,type Intent11} from '../../packages/core/src/lienzo-11-code.ts';
import {readTsx11,SourceError11} from '../../packages/core/src/lienzo-11-tsx.ts';
import {readCss11} from '../../packages/core/src/lienzo-11-css.ts';
import {aplicacion,proyecto} from '../fixtures/lienzo-11/aplicacion.ts';

const main='src/main.tsx#→montaje',shown='src/App.tsx#App.pantalla';
const open=(files=proyecto(),panel=false)=>new Code11(files,main,panel?{[shown]:'panel'}:{});
const labels=(c:Code11)=>c.view().pieces.map(p=>p.label);
const find=(c:Code11,label:string,n=0)=>c.view().pieces.filter(p=>p.label===label)[n]!;
const intent=(c:Code11,label:string,key:Intent11['key'],value:string,target='own',all=false,n=0):Intent11=>({piece:find(c,label,n).key,key,value,target,all});
const changed=(a:string,b:string)=>{const x=a.split('\n'),y=b.split('\n');assert.equal(x.length,y.length);return y.filter((l,i)=>l!==x[i]);};

test('LIENZO 1.1 · una aplicación React se lee con sus pantallas, estados y textos de error',()=>{
  const c=open(),v=c.view();
  assert.equal(v.tech,'react');
  assert.deepEqual(v.screens.map(s=>s.name),['Aplicación principal','App','Acceso','Boton','Panel','ayuda.html']);
  assert.deepEqual(labels(c),['main · Entrar en Muelle','h1 · Entrar en Muelle','form','input · Tu correo','input · Contraseña','button · Entrar'].map((l,i)=>i?l:'main'));
  assert.deepEqual(v.states.map(s=>[s.name,s.choices]),[['pantalla',['acceso','panel']],
    ['error',[null,'El correo o la contraseña no coinciden.','El servicio no responde. Inténtalo más tarde.']]]);
  const failed=new Code11(proyecto(),main,{[v.states[1]!.id]:'El servicio no responde. Inténtalo más tarde.'});
  const notice=find(failed,'p · El servicio no responde. Inténtalo más tarde.');
  assert.equal(failed.inspect(notice.key).fields[0]!.targets[0]!.file,'src/Acceso.tsx');
  assert.ok(labels(open(proyecto(),true)).includes('h1 · Reservas'));
  assert.ok(!c.html().includes('<script'));
});

test('LIENZO 1.1 · la segunda tarjeta de una lista señala su propio dato aunque otra sea idéntica',()=>{
  const c=open(proyecto(),true),cards=c.view().pieces.filter(p=>p.label==='strong · Sala sur');
  assert.equal(cards.length,2);
  const [second,third]=cards.map(p=>c.inspect(p.key));
  assert.equal(second!.note,'Elemento 2 de una pieza repetida');
  assert.deepEqual([second!.file,second!.line],['src/Panel.tsx',20]);
  assert.deepEqual([second,third].map(d=>d!.fields[0]!.targets[0]!.line),[7,8]);
  assert.deepEqual(second!.fields[0]!.targets[0]!.pieces,[second!.key]);
  const {files}=c.plan([{piece:second!.key,key:'text',value:"Sala d'Or <5>",target:'own',all:false}]);
  assert.deepEqual([...files.keys()],['src/Panel.tsx']);
  assert.deepEqual(changed(aplicacion['src/Panel.tsx']!,files.get('src/Panel.tsx')!),["  { id: 2, titulo: 'Sala d\\'Or <5>', nota: `Solo mañana` },"]);
  // El estilo de la etiqueta es común a las tres: hay que decidirlo.
  const ask=intent(c,'strong · Sala sur','color','#112233','inline');
  assert.equal(c.inspect(ask.piece).fields.find(f=>f.key==='color')!.targets[0]!.pieces.length,3);
  assert.throws(()=>c.plan([ask]),/afecta a más piezas/);
  assert.match(c.plan([{...ask,all:true}]).files.get('src/Panel.tsx')!,/<strong style=\{\{ color: '#112233' \}\}>/);
});

test('LIENZO 1.1 · un componente compartido muestra sus otros usos y lo calculado queda en lectura',()=>{
  const c=open(proyecto(),true),exit=c.inspect(find(c,'button · Salir').key);
  const text=exit.fields.find(f=>f.key==='text')!;
  assert.deepEqual(text.targets.map(t=>[t.file,t.pieces.length,t.elsewhere.length]),[['src/Panel.tsx',1,0]],'el texto pertenece a su uso');
  assert.deepEqual(exit.path.map(p=>p.tag),['App','Panel','Boton']);
  const paper=exit.fields.find(f=>f.key==='background')!;
  assert.equal(paper.value,'#0b5c5c');
  assert.deepEqual(paper.targets.map(t=>[t.id,t.file,t.pieces.length]),[['rule','src/marca.css',2],['variable','src/marca.css',2],['inline','src/Boton.tsx',2]]);
  assert.deepEqual(paper.targets[2]!.elsewhere,[{file:'src/Acceso.tsx',line:22}]);
  const sum=c.inspect(find(c,'p · Total: 3').key).fields[0]!;
  assert.deepEqual([sum.targets,sum.reason],[[],'Su texto une varias partes']);
  const row=c.view().pieces.find(p=>p.note.startsWith('Muestra'))!;
  assert.equal(c.inspect(row.key).fields[0]!.targets.length,0);
  assert.throws(()=>c.plan([{piece:row.key,key:'text',value:'x',target:'own',all:true}]),/solo lectura/);
});

test('LIENZO 1.1 · los cambios de estilo tocan solo su valor y conservan comentarios y formato',()=>{
  const c=open(proyecto(),true),css=aplicacion['src/marca.css']!;
  const one=(i:Intent11)=>c.plan([{...i,all:true}]);
  assert.deepEqual(changed(css,one(intent(c,'button · Salir','background','#112233','variable')).files.get('src/marca.css')!),['  --principal: #112233;']);
  assert.deepEqual(changed(css,one(intent(c,'button · Salir','color','#eeeeee','rule')).files.get('src/marca.css')!),['  color: #eeeeee; /* legible */']);
  assert.match(one(intent(c,'button · Salir','fontSize','18','rule')).files.get('src/marca.css')!,/border-radius: 8px;\n  font-size: 18px;\n\}/);
  const title=c.plan([intent(c,'h1 · Reservas','fontSize','32'),intent(c,'h1 · Reservas','padding','4','inline')]);
  assert.match(title.files.get('src/Panel.tsx')!,/<h1 style=\{\{ padding: '4px', color: '#142d32', fontSize: 32 \}\}>/);
  assert.match(one(intent(c,'span · Tarde','color','#101010','rule')).files.get('src/Panel.module.css')!,/\.nota \{ color: #101010; font-size: 14px; \}/);
  const card=one(intent(c,'li','padding','20','rule'));
  assert.deepEqual(card.changes[0]!.warnings,['Otra regla cambia esta propiedad en algunos estados o tamaños.']);
  assert.match(card.files.get('src/marca.css')!,/\{ padding: 20px; border-radius: 12px; \}[\s\S]*\{ padding: 8px; \}/);
  assert.deepEqual(one(intent(c,'button · Salir','color','#0b5c5d','rule')).changes[0]!.warnings[0],'El contraste entre texto y fondo no alcanza 4,5 a 1.');
  for(const [key,value] of [['color','red'],['fontSize','9999'],['text',' '],['text','a\u202eb']] as const)
    assert.throws(()=>one(intent(c,'h1 · Reservas',key,value)),Error,key+value);
});

test('LIENZO 1.1 · el estilo de Entrar avisa de los dos botones de Panel antes de ofrecerlo como cambio local',()=>{
  const c=open(),piece=find(c,'button · Entrar').key;
  const targets=c.inspect(piece).fields.find(f=>f.key==='background')!.targets;
  assert.deepEqual(targets.map(t=>t.id),['rule','variable','inline']);
  for(const t of targets){
    assert.deepEqual(t.pieces,[piece]);
    assert.equal(t.elsewhere.filter(site=>site.file==='src/Panel.tsx').length,2);
    assert.throws(()=>c.plan([{piece,key:'background',target:t.id,value:'#224466',all:false}]),/afecta a más piezas/);
  }
});

test('LIENZO 1.1 · variables encadenadas, alias de importación y dos llamadas en una línea conservan su alcance',()=>{
  const c=open(proyecto({
    'src/Panel.tsx':aplicacion['src/Panel.tsx']!.replace('import { Boton }','import { Boton as Accion }').replaceAll('<Boton ','<Accion '),
    'src/marca.css':aplicacion['src/marca.css']!+'\n:root { --otra: var( --principal ); }\n.aparte { color: var(--otra); }',
    'src/Extra.tsx':'export function Extra(){return <aside className="aparte">Otra pantalla</aside>}',
    'src/App.tsx':aplicacion['src/App.tsx']!.replace("return <Acceso alEntrar={() => setPantalla('panel')} />;",
      'return <><Acceso />{false && <Acceso />}</>;')
  }));
  const targets=c.inspect(find(c,'button · Entrar').key).fields.find(f=>f.key==='background')!.targets;
  const rule=targets.find(t=>t.id==='rule')!,variable=targets.find(t=>t.id==='variable')!;
  assert.equal(rule.elsewhere.filter(x=>x.file==='src/Panel.tsx').length,2);
  assert.ok(rule.elsewhere.some(x=>x.file==='src/App.tsx'));
  assert.ok(!rule.elsewhere.some(x=>x.file==='src/Extra.tsx'));
  assert.ok(variable.elsewhere.some(x=>x.file==='src/Extra.tsx'));
});

test('LIENZO 1.1 · el texto escrito por la persona no se convierte en código',()=>{
  const c=open(),text='{alert(1)} </h1><script>x</script> & `${a}`';
  const {files}=c.plan([intent(c,'h1 · Entrar en Muelle','text',text),intent(c,'input · Tu correo','placeholder','a"b\'c{d}')]);
  const source=files.get('src/Acceso.tsx')!;
  assert.equal(readTsx11(source).elements.length,readTsx11(aplicacion['src/Acceso.tsx']!).elements.length);
  assert.ok(open(proyecto({'src/Acceso.tsx':source})).view().pieces.some(p=>p.label==='h1 · '+text.slice(0,60)));
  assert.ok(source.includes('placeholder="a&quot;b\'c{d}"'));
});

test('LIENZO 1.1 · un destino dudoso o una clase calculada no termina en escritura',()=>{
  const twice=open(proyecto({'src/otra.css':'.boton { color: #222222; }\n','src/Boton.tsx':"import './otra.css';\n"+aplicacion['src/Boton.tsx']}));
  const ink=twice.inspect(find(twice,'button · Entrar').key).fields.find(f=>f.key==='color')!;
  assert.deepEqual(ink.targets.map(t=>t.id),['inline']);
  const dynamic=open(proyecto({'src/Boton.tsx':aplicacion['src/Boton.tsx']!.replace('className="boton"','className={elegir(tipo)}')}));
  const closed=dynamic.inspect(find(dynamic,'button · Entrar').key).fields.find(f=>f.key==='color')!;
  assert.deepEqual([closed.targets,closed.reason],[[],'Sus clases o sus estilos se calculan en el código']);
  const unused=open(proyecto({'src/vieja.css':'.boton { color: #ff0000; }\n'}));
  assert.equal(unused.inspect(find(unused,'button · Entrar').key).fields.find(f=>f.key==='color')!.value,'#ffffff','una hoja sin usar no cuenta');
});

test('LIENZO 1.1 · un archivo con error señala su línea y deja leer el resto',()=>{
  const c=open(proyecto({'src/Panel.tsx':aplicacion['src/Panel.tsx']!.replace('</ul>','')}));
  assert.deepEqual(c.view().problems.map(p=>[p.file,p.line]),[['src/Panel.tsx',29]]);
  assert.equal(labels(c)[1],'h1 · Entrar en Muelle');
  for(const bad of ['const a = (1;','const a = "x','<a><b></a>','`x${','/* x'])assert.throws(()=>readTsx11(bad),SourceError11,bad);
  for(const bad of ['.a {','.a { color }','.a { color: "x }','/* x','}'])assert.throws(()=>readCss11(bad),SourceError11,bad);
  assert.equal(readTsx11('const f=<T,>(a:T)=>a; type G=<T>(v:T)=>T; let n=a<b&&c>d; const r=/<a>[/]/g; const j=<></>;').elements.length,1);
});

test('LIENZO 1.1 · las páginas HTML del proyecto usan su propio adaptador',()=>{
  const c=new Code11(proyecto(),'ayuda.html'),note=c.view().pieces.find(p=>p.tag==='p')!;
  assert.deepEqual([c.tech,note.line],['html',3]);
  const {files}=c.plan([{piece:note.key,key:'text',value:'Pregunta en recepción.',target:'own',all:false},{piece:note.key,key:'color',value:'#000000',target:'own',all:false}]);
  assert.match(files.get('ayuda.html')!,/<p style="color:#000000">Pregunta en recepción\.<\/p>/);
  assert.throws(()=>new Code11(new Map([['a.txt','x']])),/No se encontraron pantallas/);
});
