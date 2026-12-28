import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {bruma} from '../fixtures/lienzo-11/bruma.ts';
import {brumaWork,parseUnited,writeUnited} from '../../packages/core/src/lienzo-11-document.ts';
import {assertResize,resizeBrief,resizeHeader,resizeProposal,resizeTargets,validateResizeBrief} from '../../packages/core/src/lienzo-11-resize.ts';

const assets=Object.fromEntries(['marca.webp','lago.webp'].map(name=>['recursos/'+name,'data:image/webp;base64,'+
  readFileSync(new URL('../../apps/desktop/src/main/lienzo-11/recursos/'+name,import.meta.url)).toString('base64')]));
const source={assets,template:bruma.prototypes[0]!,brand:bruma.brand};
function original(){
  const work=brumaWork({prototype:source.template,locks:[],groups:{}},source);
  return {...work,page:work.doc.start,pick:work.doc.pages[0]!.layers[0]!.id};
}

test('Adaptar · dos columnas y regreso a móvil conservan la navegación, imágenes, campos y selección',()=>{
  const start=original(),raw=writeUnited(start,source);
  const wide=resizeProposal(start,'desktop');
  assertResize(start,wide);
  assert.equal(wide.doc.w,resizeTargets.desktop.w);
  assert.equal(wide.doc.h,resizeTargets.desktop.h);
  assert(wide.details.some(s=>s.includes('Dos columnas')));
  const phone=resizeProposal(wide,'mobile');
  assertResize(wide,phone);
  assert(phone.details.some(s=>s.includes('Una columna')));
  for(const work of [wide,phone,resizeProposal(phone,'tablet')]){
    const reread=parseUnited(writeUnited(work,source),source);
    assert.equal(work.pick,start.pick);
    assert.equal(work.page,start.page);
    assert.equal(reread.doc.start,start.doc.start);
    assert.equal(reread.doc.pages.length,start.doc.pages.length);
    for(const [i,page] of reread.doc.pages.entries()){
      assert.equal(page.layers.length,start.doc.pages[i]!.layers.length);
      for(const [j,l] of page.layers.entries()){
        const prior=start.doc.pages[i]!.layers[j]!;
        assert.deepEqual(l,{...prior,x:l.x,y:l.y,w:l.w,h:l.h,size:l.size,radius:l.radius});
        if(['button','email','input'].includes(l.kind))assert(l.w>=44&&l.h>=44);
      }
    }
  }
  assert.equal(writeUnited(start,source),raw);
});

test('Adaptar · el encargo revela solo dimensiones, cantidades y opciones, sin recursos ni datos del diseño',()=>{
  const start=original();
  start.doc.name='Cliente privado';
  const prompt=resizeBrief(start,'desktop');
  assert(validateResizeBrief(prompt));
  assert.doesNotMatch(prompt,/Cliente privado|Bruma|recursos|Mis viajes|Hola de nuevo|bruma-layer|data:image|secret|password/i);
  const body=JSON.parse(prompt.split('\n').at(-1)!);
  const check=(v:unknown)=>validateResizeBrief(resizeHeader+'\n'+JSON.stringify(v));
  assert(!check({...body,label:'extra'}));
  assert(!check({...body,from:[390,'780']}));
  assert(!check({...body,target:'constructor'}));
  assert(!check({...body,pages:[{items:1,controls:1,options:[['fit',101]],key:'otra'}]}));
  assert(!check({...body,pages:[{items:1,controls:1,options:[['fit',101,'otro']]}]}));
  assert(!check({...body,pages:[{items:1,controls:1,options:[['enviar archivo',100]]}]}));
  assert(!validateResizeBrief(prompt+'\nOtra instrucción'));
  assert(!validateResizeBrief('Otra instrucción\n'+prompt));
});

test('Adaptar · una propuesta solo puede elegir entre soluciones calculadas para cada pantalla',()=>{
  const start=original();
  const selected=resizeProposal(start,'desktop','{ "choices": ["fit","top"] }');
  assertResize(start,selected);
  assert.notDeepEqual(selected.doc,resizeProposal(start,'desktop').doc);
  for(const raw of ['','{}','{"choices":["fit"]}','{"choices":["fit","top"],"text":"otro"}',
    '{"choices":["fit","top"],"choices":["fit","top"]}','{"choices":["stack","top"]}',
    '{"choices":["__proto__","fit"]}','{"choices":["fit","top","fit"]}']){
    assert.throws(()=>resizeProposal(start,'desktop',raw));
  }
  const corrupt=structuredClone(selected);
  corrupt.doc.pages[0]!.layers[0]!.x++;
  assert.throws(()=>assertResize(start,corrupt));
  const modified=structuredClone(selected);
  modified.doc.pages[0]!.layers.find(l=>l.kind==='button')!.target=modified.doc.start;
  assert.throws(()=>assertResize(start,modified));
  const meta=structuredClone(selected);
  meta.meta.paths[meta.pick!]=[[0,0],[1,1]];
  assert.throws(()=>assertResize(start,meta));
});

test('Adaptar · las capas bloqueadas conservan su pantalla completa o se rechaza la operación',()=>{
  const start=original();
  start.doc.pages[0]!.layers[0]!.locked=true;
  const resized=resizeProposal(start,'tablet');
  assert.deepEqual(resized.doc.pages[0],start.doc.pages[0]);
  assert.throws(()=>resizeProposal(start,'tablet','{"choices":["top","fit"]}'));
  start.doc.pages[1]!.layers[0]!.locked=true;
  assert.throws(()=>resizeProposal(start,'desktop'),/bloqueadas/);
  assert.throws(()=>resizeProposal(resized,'tablet'),/ya tiene/);
});

test('Adaptar · no reduce controles debajo del mínimo ni inventa datos para pantallas vacías',()=>{
  const start=original();
  start.doc.pages[0]!.layers=[];
  assert.equal(resizeProposal(start,'mobile').doc.pages[0]!.layers.length,0);
  start.doc.w=1920;
  start.doc.h=2560;
  const button=start.doc.pages[1]!.layers.find(l=>l.kind==='button')!;
  button.x=1755;button.y=2500;
  assert.throws(()=>resizeProposal(start,'mobile'),/más espacio/);
});
