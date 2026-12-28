import assert from 'node:assert/strict';
import {test} from 'node:test';
import {blankFree,freeLayer} from '../../packages/core/src/lienzo-11-free.ts';
import * as L from '../../packages/core/src/lienzo-11-learning.ts';
import {checkProposal,emptyContext,maintainPaths,parseUnited,writeUnited,type StudioSource} from '../../packages/core/src/lienzo-11-document.ts';

const source={template:{},brand:{},assets:{}} as unknown as StudioSource;
function sample(){
  const doc=blankFree(390,740),page=doc.pages[0]!;
  page.layers.push({...freeLayer('button',page,doc),name:'Pagar',text:'Pagar'});
  doc.pages.push({...structuredClone(page),id:'dos',name:'Dos, final',layers:[]});
  return doc;
}
const result=(decision:'keep'|'drop'|'repeat'='keep')=>({date:'2026-12-18',a:{sessions:80,goals:48},b:{sessions:70,goals:56},decision,note:'Solo móvil'});
const experiment=():L.Experiment11=>({id:'x',hypothesis:'Un texto claro ayuda',change:'Texto nuevo',page:'dos',target:5,stop:-2,sample:100});

test('LIENZO 1.1 · el registro exige permiso, rechaza datos personales y solo relaciona lo que existe',()=>{
  const doc=sample(),name=doc.pages[0]!.name;
  const csv='sesion;pantalla;evento;pieza;x;y\na;'+name+';vista;;;\na;'+name+';toque;Pagar;0.5;0.5\na;"Dos, final";meta;;;\nb;'+name+';vista;;;\nb;Otra;vista;;;\n';
  const d=L.readEvents11(csv,doc,true);
  assert.equal(d.sessions,2);assert.equal(d.ignored,1);
  assert.equal(L.pieces11(d,doc,doc.pages[0]!.id)[0]!.people,1);
  assert.deepEqual(L.points11(d,doc.pages[0]!.id),[{x:.5,y:.5}]);
  assert.deepEqual(L.exits11(d,doc).map(e=>[e.visits,e.left]),[[2,1],[1,0]]);
  assert.throws(()=>L.readEvents11(csv,doc,false),/permiso/);
  for(const who of ['ana@example.com','+52 55 5555 5555','10.0.0.1'])
    assert.throws(()=>L.readEvents11(csv+who+';'+name+';vista;;;\n',doc,true),/personales/);
  assert.throws(()=>L.readEvents11('session,screen,event,email\na,b,view,d',doc,true),/email/);
  assert.throws(()=>L.readEvents11('session,screen,event\na,"b,view',doc,true),/comillas/);
  assert.throws(()=>L.readEvents11('session,screen,event\na,Ninguna,view',doc,true),/Ninguna fila/);
});
test('LIENZO 1.1 · los datos de ejemplo son repetibles y sirven para recorrer el panel',()=>{
  const doc=sample(),raw=L.practice11(doc),d=L.readEvents11(raw,doc,true);
  assert.equal(raw,L.practice11(doc));
  assert.equal(d.ignored,0);assert.deepEqual(d.versions,['A','B']);assert.equal(L.mixed11(d),0);
  assert.ok(L.points11(d,doc.pages[0]!.id).length>20);assert.ok(L.ideas11(d,doc).length);
  assert.ok(L.paths11(d,doc)[0]!.route.includes('→'));
  const one=blankFree(390,740);
  assert.ok(L.readEvents11(L.practice11(one),one,true).sessions);
});
test('LIENZO 1.1 · la comparación sigue un ejemplo publicado y no afirma diferencias sin datos',()=>{
  // Newcombe 1998: 56 de 70 frente a 48 de 80, intervalo de 0,0524 a 0,3339.
  const c=L.compare11({sessions:80,goals:48},{sessions:70,goals:56});
  assert.ok(Math.abs(c.lo-.0524)<.0005&&Math.abs(c.hi-.3339)<.0005);
  assert.equal(c.clear,false);assert.equal(c.small,true);
  assert.equal(L.compare11({sessions:4000,goals:400},{sessions:4000,goals:520}).clear,true);
  assert.equal(L.sample11(.1,.02),3839);
  assert.throws(()=>L.sample11(.99,.02));assert.throws(()=>L.compare11({sessions:1,goals:2},{sessions:1,goals:0}));
  const money=L.impact11({sessions:4000,goals:400},{sessions:4000,goals:520},1000,10);
  assert.equal(money.expected,300);assert.ok(money.low<300&&money.high>300);
});
test('LIENZO 1.1 · los experimentos se conservan sin cambiar el diseño ni guardar el registro',()=>{
  const doc=sample(),list=[{...experiment(),result:result()}];
  const before={doc,meta:emptyContext()},after={doc,meta:{...before.meta,experiments:list}};
  const propose=(work:typeof after)=>()=>checkProposal(before,{...work,page:doc.pages[0]!.id,title:'',details:[]},'learn');
  propose(after)();
  assert.throws(propose({...after,doc:{...doc,name:'Otro'}}),/no puede cambiar/);
  const raw=writeUnited(after,source);
  assert.deepEqual(parseUnited(raw,source).meta.experiments,list);
  assert.deepEqual(maintainPaths(after.meta,doc).experiments,list);
  for(const bad of [[],[{...experiment(),extra:1}],[experiment(),experiment()],[{...experiment(),sample:0}],[{...experiment(),result:{...result(),a:{sessions:1,goals:2}}}]])
    assert.throws(()=>L.validateExperiments11(bad));
});
test('LIENZO 1.1 · los aprendizajes salen sin proyecto, pantallas ni recuentos',()=>{
  const out=L.writeLessons11(L.lessons11([{...experiment(),result:result('drop')},experiment()]));
  assert.doesNotMatch(out,/"dos"|sessions|goals|Solo móvil|sample/);
  const [lesson,...rest]=L.readLessons11(out);
  assert.equal(rest.length,0);assert.equal(lesson!.decision,'drop');assert.equal(lesson!.diff,20);
  for(const bad of ['','{}','{"schema":"lienzo-aprendizajes/1","lessons":[{"hypothesis":"a"}]}'])assert.throws(()=>L.readLessons11(bad),/aprendizajes/);
});
