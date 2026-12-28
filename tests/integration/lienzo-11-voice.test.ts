import test from 'node:test';
import assert from 'node:assert/strict';
import {bruma} from '../fixtures/lienzo-11/bruma.ts';
import {addBruma,applyBrandOperation,brumaData,brumaWork,checkProposal,emptyContext,maintainPaths,parseUnited,writeUnited,type Work11} from '../../packages/core/src/lienzo-11-document.ts';
import {reviseContent11} from '../../packages/core/src/lienzo-11-content.ts';
import {blankFree,freeLayer} from '../../packages/core/src/lienzo-11-free.ts';
import {blankGuide11,inspectVoice11,localeNotes11,setTranslation11,snippet11,translationChanges11,validateGuide11,voiceFixes11,type Guide11}
  from '../../packages/core/src/lienzo-11-voice.ts';

const source={template:bruma.prototypes[0]!,brand:bruma.brand,assets:{}};
const make=()=>brumaWork({prototype:source.template,groups:{},locks:[]},source);
const withTerms=(...terms:Guide11['terms']):Guide11=>({...blankGuide11(),terms});
function write(...texts:string[]):Work11{
  const doc=blankFree(),page=doc.pages[0]!;
  for(const text of texts)page.layers.push({...freeLayer('text',page,doc),text});
  return {doc,meta:emptyContext()};
}

test('LIENZO 1.1 · el manual se conserva al reabrir, al cambiar la marca y al incorporar Bruma',()=>{
  const work=make();
  const id=work.doc.pages[0]!.layers.find(l=>l.text.includes('sesión'))!.id;
  work.meta.guide=setTranslation11(withTerms({use:'cuenta',avoid:['sesión']}),id,'en-US','Sign in');
  const reopened=parseUnited(writeUnited(work,source),source);
  assert.deepEqual(reopened.meta.guide,work.meta.guide);
  const data=brumaData(work,source);
  assert.deepEqual(applyBrandOperation(work,data,source).meta.guide,work.meta.guide);
  const own={doc:blankFree(),meta:{...emptyContext(),guide:withTerms({use:'viaje',avoid:['trayecto']})}};
  const added=addBruma(own,source);
  assert.equal(added.meta.guide?.terms[0]?.use,'viaje');
  writeUnited(added,source);
  // Al borrar la capa se retira solo su traducción.
  const doc={...work.doc,pages:work.doc.pages.map(p=>({...p,layers:p.layers.filter(l=>l.id!==id)}))};
  const pruned=maintainPaths(work.meta,doc);
  assert.deepEqual(pruned.guide?.translations,{});
  assert.equal(pruned.guide?.terms.length,1);
});

test('LIENZO 1.1 · guardar el manual no permite cambiar el diseño ni otros datos',()=>{
  const work=make(),page=work.doc.start;
  const proposal={...work,page,title:'Manual',details:[],meta:{...work.meta,guide:blankGuide11()}};
  checkProposal(work,proposal,'voice');
  assert.throws(()=>checkProposal(work,{...proposal,doc:{...work.doc,name:'Otro'}},'voice'),/no puede cambiar/);
  assert.throws(()=>checkProposal(work,{...proposal,meta:{...proposal.meta,paths:{x:[[0,0],[1,1]]}}},'voice'),/no puede cambiar/);
  assert.throws(()=>checkProposal(work,{...proposal,meta:work.meta},'voice'),/no puede cambiar/);
});

test('LIENZO 1.1 · el manual rechaza términos contradictorios, repetidos, vacíos y datos ajenos',()=>{
  const {doc}=make();
  validateGuide11(blankGuide11(),doc);
  for(const [guide,error] of [
    [withTerms({use:'cuenta',avoid:['Cuenta ']}),/también figura/],
    [withTerms({use:'a1',avoid:['x']},{use:'b1',avoid:['X']}),/dos veces/],
    [withTerms({use:'cuenta',avoid:[]}),/recomendado/],
    [withTerms({use:'cuenta\u202e',avoid:['x']}),/recomendado/],
    [{...blankGuide11(),extra:1},/incompatibles/],
    [{...blankGuide11(),maxWords:2},/incompatibles/],
    [{...blankGuide11(),translations:{ajena:{'en-US':'Hi'}}},/incompatibles/],
    [{...blankGuide11(),translations:{[doc.pages[0]!.layers[0]!.id]:{'xx-XX':'Hi'}}},/incompatibles/],
  ] as const)assert.throws(()=>validateGuide11(guide,doc),error);
});

test('LIENZO 1.1 · la revisión respeta palabras completas, mayúsculas, variables y capas bloqueadas',()=>{
  const work=write('Abre tu Sesión','SESIÓN cerrada','Sesiones anteriores','Hola {sesión}, tu sesión sigue abierta','sesión protegida');
  work.doc.pages[0]!.layers[4]!.locked=true;
  const guide=withTerms({use:'cuenta',avoid:['sesión']});
  const findings=inspectVoice11(work,guide).filter(f=>f.kind==='term');
  assert.deepEqual(findings.map(f=>f.after),['Abre tu Cuenta','CUENTA cerrada','Hola {sesión}, tu cuenta sigue abierta',undefined]);
  const before=JSON.stringify(work);
  const {next}=reviseContent11(work,voiceFixes11(findings));
  assert.equal(JSON.stringify(work),before);
  assert.deepEqual(next.pages[0]!.layers.map(l=>l.text),['Abre tu Cuenta','CUENTA cerrada','Sesiones anteriores','Hola {sesión}, tu cuenta sigue abierta','sesión protegida']);
  assert.equal(inspectVoice11({...work,doc:next},guide).filter(f=>f.after).length,0);
});

test('LIENZO 1.1 · trato, longitud, errores técnicos y botones genéricos se señalan sin corregirlos',()=>{
  const work=write('Puedes entrar ahora','Usted puede entrar ahora','Error 500','GUARDADO CORRECTAMENTE');
  const page=work.doc.pages[0]!;
  page.layers.push({...freeLayer('button',page,work.doc),text:'Aceptar'});
  const found=inspectVoice11(work,{...blankGuide11(),maxWords:6});
  assert.deepEqual(found.map(f=>f.kind).sort(),['action','error','mixed','shout']);
  assert.ok(found.every(f=>!f.after));
  assert.equal(inspectVoice11(work,{...blankGuide11(),address:'usted'}).filter(f=>f.kind==='address').length,1);
  assert.match(inspectVoice11(write('Una frase con muchas palabras seguidas sin pausa'),{...blankGuide11(),maxWords:6})[0]!.detail,/8 palabras/);
  assert.deepEqual(snippet11('empty','tus reservas','usted')[0],'Todavía no tiene tus reservas.');
  assert.throws(()=>snippet11('empty',' ','tu'));
});

test('LIENZO 1.1 · llevar un idioma al documento informa de lo que falta y protege variables',()=>{
  const work=write('Hola {nombre}','Adiós','Sin versión');
  const [a,b]=work.doc.pages[0]!.layers;
  let guide=setTranslation11(blankGuide11(),a!.id,'en-US','Hi {name}');
  guide=setTranslation11(guide,b!.id,'en-US','Bye');
  const result=translationChanges11(work,guide,'en-US');
  assert.deepEqual([result.changes.length,result.missing.length,result.blocked.length],[1,1,1]);
  assert.equal(reviseContent11(work,result.changes).next.pages[0]!.layers[1]!.text,'Bye');
  assert.deepEqual(setTranslation11(guide,b!.id,'en-US',' ').translations[b!.id],undefined);
  assert.equal(localeNotes11('Llega el 04/07/2026 por $200 → 3 millas','ar-EG').length,4);
  assert.deepEqual(localeNotes11('Llega el 4 de julio','de-DE'),[]);
});
