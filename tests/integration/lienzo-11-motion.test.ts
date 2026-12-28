import test from 'node:test';
import assert from 'node:assert/strict';
import {cost11,ease11,easeCSS11,motionCSS11,motionFromText11,motionProblem11,pose11,presets11,validateLibrary11,type Motion11} from '../../packages/core/src/lienzo-11-motion.ts';
import {blankFree,freeLayer,parseFree} from '../../packages/core/src/lienzo-11-free.ts';
import {freeHTML,freeScriptHash,freeSVG} from '../../packages/core/src/lienzo-11-free-export.ts';
import {checkProposal,emptyContext,parseUnited,writeUnited} from '../../packages/core/src/lienzo-11-document.ts';
import {consult11} from '../../packages/core/src/lienzo-11-specialists.ts';
import {bruma} from '../fixtures/lienzo-11/bruma.ts';

const source={template:bruma.prototypes[0]!,brand:bruma.brand,assets:{}};
const rise=presets11.rise!.motion,spring={spring:{stiffness:180,damping:10}};
function setup(motion:Motion11=rise){
  const doc=blankFree(),page=doc.pages[0]!,l=freeLayer('rect',page,doc);
  l.motion=motion;page.layers.push(l);
  return {doc,page,l};
}
test('LIENZO 1.1 · los movimientos incluidos son válidos y acaban como el diseño',()=>{
  for(const [k,p] of Object.entries(presets11)){
    assert.equal(motionProblem11(p.motion),'',k);
    assert.deepEqual(pose11(p.motion,9999),{at:100,x:0,y:0,scale:100,rotate:0,opacity:100},k);
  }
  const bad:[Partial<Motion11>,RegExp][]=[[{duration:79},/incompatibles/],[{repeat:0},/incompatibles/],[{ease:{curve:[2,0,1,1]}},/incompatibles/],
    [{duration:4000,repeat:2},/5 segundos/],[{frames:rise.frames.slice(0,1)},/dos a ocho/],
    [{frames:[rise.frames[0]!,{...rise.frames[1]!,y:10}]},/último fotograma/],[{frames:[rise.frames[0]!,{...rise.frames[0]!,at:0},rise.frames[1]!]},/Ordena/]];
  for(const [change,message] of bad)assert.match(motionProblem11({...rise,...change}),message);
  const {doc,l}=setup();
  l.motion={...rise,on:'click'} as unknown as Motion11;
  assert.throws(()=>parseFree(JSON.stringify(doc)),/movimiento/);
});
test('LIENZO 1.1 · la curva y el muelle siguen valores conocidos y coinciden con el CSS',()=>{
  assert.ok(Math.abs(ease11({curve:[0,0,1,1]},.5)-.5)<1e-6);
  // ease de CSS: cubic-bezier(.25,.1,.25,1) vale 0,8024 a mitad del tiempo.
  assert.ok(Math.abs(ease11({curve:[.25,.1,.25,1]},.5)-.8024)<1e-3);
  assert.ok(Math.max(...Array.from({length:99},(_,i)=>ease11(spring,i/99)))>1.05);
  assert.ok(Math.abs(ease11(spring,.999)-1)<.01);
  assert.match(easeCSS11(spring),/^linear\(0,.*,1\)$/);
  assert.equal(pose11(rise,0).y,32);
});
test('LIENZO 1.1 · la salida anima con CSS, respeta el movimiento reducido y conserva el programa fijo',()=>{
  const {doc,page,l}=setup();
  page.enter={kind:'slide',duration:300};
  const html=freeHTML(doc);
  assert.match(html,/@keyframes p0\{from\{opacity:0;translate:12% 0\}\}/);
  assert.ok(html.includes('[data-free-layer="'+l.id+'"]{animation:m1 420ms')&&html.includes('prefers-reduced-motion:reduce'));
  assert.ok(html.includes(freeScriptHash));
  l.motion={...rise,on:'scroll'};assert.match(freeHTML(doc),/@supports \(animation-timeline:view\(\)\)/);
  l.motion={...rise,on:'press'};assert.match(freeHTML(doc),/:active\{animation/);
  assert.match(motionCSS11(doc,n=>n+'px',4),/1680ms/);
  l.motion=rise;
  assert.match(freeSVG(doc,page.id,0),/<g opacity="0"/);
  assert.equal(freeSVG(doc,page.id),freeSVG({...doc,pages:[{...page,layers:[{...l,motion:undefined}]}]},page.id));
});
test('LIENZO 1.1 · una frase en español o inglés produce solo movimientos válidos',()=>{
  const cases:[string,Motion11['on'],number,number][]=[['Que aparezca desde abajo en 600 ms','enter',600,0],['slide in from the left after 200 ms','enter',420,200],
    ['rebotar al pulsar','press',900,0],['pulse slowly on hover','hover',720,0],['Sube 80 px al desplazar','scroll',420,0]];
  for(const [text,on,duration,delay] of cases){const m=motionFromText11(text);assert.deepEqual([m.on,m.duration,m.delay],[on,duration,delay],text);}
  assert.equal(motionFromText11('Sube 80 px al desplazar').frames[0]!.y,80);
  assert.throws(()=>motionFromText11('hazlo bonito'),/Prueba con/);
  assert.throws(()=>motionFromText11('aparecer en 9 s'));
});
test('LIENZO 1.1 · el coste avisa de exceso, efectos caros y destellos',()=>{
  const {doc,page,l}=setup();
  assert.deepEqual(cost11(doc).warnings,[]);
  l.fx={blur:10};assert.match(cost11(doc).warnings[0]!,/efecto costoso/);
  const still={x:0,y:0,scale:100,rotate:0};
  l.fx=undefined;l.motion={...rise,duration:300,repeat:4,frames:[0,25,50,75,100].map((at,i)=>({at,...still,opacity:i%2?0:100}))};
  assert.equal(motionProblem11(l.motion),'');assert.match(cost11(doc).warnings[0]!,/parpadea/);
  for(let i=0;i<13;i++)page.layers.push({...freeLayer('rect',page,doc),motion:rise});
  assert.ok(cost11(doc).warnings.some(w=>w.includes('a la vez')));
  assert.ok(consult11({doc,meta:emptyContext()},'motion').some(n=>n.detail.includes('parpadea')));
});
test('LIENZO 1.1 · animar no puede cambiar la composición y la biblioteca se conserva',()=>{
  const {doc,page,l}=setup();
  const before={doc:{...doc,pages:[{...page,layers:[{...l,motion:undefined}]}]},meta:emptyContext()};
  const meta={...emptyContext(),motions:[{name:'Mi entrada',motion:rise}]};
  const after={doc,meta,page:page.id,title:'',details:[]};
  checkProposal(before,after,'motion');
  assert.throws(()=>checkProposal(before,{...after,doc:{...doc,pages:[{...page,layers:[{...l,x:l.x+1}]}]}},'motion'),/composición/);
  assert.deepEqual(parseUnited(writeUnited(after,source),source).meta.motions,meta.motions);
  for(const bad of [[],[{name:'',motion:rise}],[...meta.motions,...meta.motions],[{name:'a',motion:{}}],[{name:'a',motion:rise,x:1}]])assert.throws(()=>validateLibrary11(bad),/biblioteca/);
});
