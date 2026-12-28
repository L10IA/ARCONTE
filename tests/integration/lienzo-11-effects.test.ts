import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm,symlink,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {build} from 'esbuild';
import {fxCSS11,fxNotes11,fxProblem11,fxSVG11,pathData11,pointsOK11,strokeToPath11,tidyFx11,type Fx11} from '../../packages/core/src/lienzo-11-effects.ts';
import {blankFree,freeLayer,issuesFree,parseFree,type FreeLayer} from '../../packages/core/src/lienzo-11-free.ts';
import {freeHTML,freeSVG} from '../../packages/core/src/lienzo-11-free-export.ts';
import {fidelity11,repairFidelity11} from '../../packages/core/src/lienzo-11-fidelity.ts';
import {reactProject11} from '../../packages/core/src/lienzo-11-react.ts';
import {applyMarks11,readMark11} from '../../packages/core/src/lienzo-11-marks.ts';
import {checkProposal,emptyContext} from '../../packages/core/src/lienzo-11-document.ts';

const full:Fx11={shadow:{x:0,y:8,blur:20,color:'#000000',alpha:30},gradient:{to:'#ffffff',angle:90},opacity:80,rotate:15,
  brightness:110,contrast:90,saturate:50,blur:2,mask:'arch',blend:'multiply'};
function setup(){
  const doc=blankFree(),page=doc.pages[0]!;
  const put=(kind:FreeLayer['kind'],values:Partial<FreeLayer>={})=>{const l={...freeLayer(kind,page,doc),...values};page.layers.push(l);return l;};
  return {doc,page,put};
}
test('LIENZO 1.1 · los efectos validan límites, colores y piezas compatibles',()=>{
  assert.equal(fxProblem11(full,'rect'),'');
  for(const bad of [{},{x:1},{opacity:5},{opacity:'80'},{rotate:1.5},{gradient:{to:'url(x)',angle:0}},{blend:'url(x)'},{shadow:{...full.shadow,color:'red;}'}},[]])
    assert.ok(fxProblem11(bad,'rect'),JSON.stringify(bad));
  for(const kind of ['button','input','email','text'] as const)assert.match(fxProblem11({mask:'circle'},kind),/máscara/);
  assert.ok(fxProblem11({gradient:full.gradient},'image'));
  assert.equal(tidyFx11({opacity:100,rotate:0}),undefined);
  const {doc,put}=setup();
  const l=put('rect',{fx:full});
  assert.deepEqual(parseFree(JSON.stringify(doc)).pages[0]!.layers[0]!.fx,full);
  l.fx={opacity:500};
  assert.throws(()=>parseFree(JSON.stringify(doc)),/efecto/);
});
test('LIENZO 1.1 · HTML y SVG describen los mismos efectos y sin efectos la salida no cambia',()=>{
  const {doc,page,put}=setup();
  const l=put('rect',{x:10,y:10,w:100,h:60,fill:'#112233'});
  const before=freeSVG(doc,page.id);
  assert.ok(!/filter|<defs>|mix-blend/.test(before+freeHTML(doc).split('<body>')[1]));
  l.fx=full;
  const css=fxCSS11(l,n=>n+'px'),svg=fxSVG11(l,'a'),html=freeHTML(doc);
  assert.match(css.filter!,/^brightness\(1\.1\) contrast\(0\.9\) saturate\(0\.5\) blur\(2px\) drop-shadow\(0px 8px 20px rgba\(0,0,0,0\.3\)\)$/);
  assert.equal(css['clip-path'],'inset(0 round 50px 50px 0 0)');
  assert.ok(html.includes('linear-gradient(90deg,#112233,#ffffff)')&&html.includes('mix-blend-mode:multiply'));
  assert.ok(svg.defs.includes('feFlood')&&svg.attrs.includes('opacity="0.8"')&&svg.fill==='url(#ag)'&&svg.turn===' rotate(15 50 30)');
  assert.match(freeSVG(doc,page.id),/filter id="fx0f"/);
  assert.equal(fxNotes11([l]).length,4);assert.deepEqual(fxNotes11([{...l,fx:undefined}]),[]);
});
test('LIENZO 1.1 · los trazos se validan, se simplifican y conservan su forma en cada salida',()=>{
  assert.equal(pathData11([[0,0],[1000,500]],100,60),'M0 0L100 30');
  assert.match(pathData11([[0,0],[500,1000],[1000,0]],100,60,true,true),/^M0 0C.*Z$/);
  const ring=strokeToPath11(Array.from({length:60},(_,i)=>[50+40*Math.cos(i/59*2*Math.PI),50+40*Math.sin(i/59*2*Math.PI)]));
  assert.ok(ring.closed&&pointsOK11(ring.points)&&ring.points.length<30);
  assert.throws(()=>strokeToPath11([[1,1]]),/más largo/);
  const {doc,page,put}=setup(),l=put('path',{w:100,h:60});
  parseFree(JSON.stringify(doc));
  assert.ok(!issuesFree(doc).some(i=>i.includes('Escribe un texto')));
  for(const bad of [{points:[[0,0]]},{points:[[0,0],[1001,2]]},{line:41},{line:0},{points:undefined}] as unknown as Partial<FreeLayer>[])
    assert.throws(()=>parseFree(JSON.stringify({...doc,pages:[{...page,layers:[{...l,...bad}]}]})),/trazo/,JSON.stringify(bad));
  assert.throws(()=>parseFree(JSON.stringify({...doc,pages:[{...page,layers:[{...freeLayer('rect',page,doc),line:3}]}]})));
  const d=pathData11(l.points!,100,60,false,true);
  assert.ok(freeHTML(doc).includes('<path d="'+d+'"/>')&&freeSVG(doc,page.id).includes('<path d="'+d+'"'));
  const html=freeHTML(doc);
  assert.equal(fidelity11(doc,html).score,100);
  const changed=html.replace('color:'+l.color+';overflow','color:#ff0000;overflow'),found=fidelity11(doc,changed);
  assert.ok(changed!==html&&found.score<100);
  assert.equal(fidelity11(doc,repairFidelity11(doc,changed,found.deviations)).score,100);
});
test('LIENZO 1.1 · una marca se interpreta sobre la pieza y solo aplica lo elegido',()=>{
  const {doc,page,put}=setup();
  const a=put('rect',{x:40,y:40,w:100,h:60}),b=put('card',{x:40,y:200,w:200,h:100}),locked=put('rect',{x:40,y:400,w:100,h:60,locked:true});
  const arrow={points:[[60,60],[120,90],[160,160]] as [number,number][]};
  const zig={points:Array.from({length:12},(_,i)=>[i%2?230:50,205+i*8] as [number,number])};
  const circle={points:Array.from({length:30},(_,i)=>[280+50*Math.cos(i/29*2*Math.PI),80+50*Math.sin(i/29*2*Math.PI)] as [number,number])};
  assert.deepEqual([readMark11(page,arrow).layer,readMark11(page,arrow).options[0]],[a.id,'move']);
  assert.deepEqual([readMark11(page,zig).layer,readMark11(page,zig).options[0]],[b.id,'hide']);
  assert.deepEqual(readMark11(page,circle).options,['card','ignore']);
  assert.deepEqual(readMark11(page,{points:[[50,410],[200,600]]}).options,['ignore']);
  const {next,details}=applyMarks11(doc,page.id,[arrow,zig,circle],['move','hide','card']),layers=next.pages[0]!.layers;
  assert.deepEqual([layers[0]!.x,layers[0]!.y,layers[1]!.hidden,layers.length,details.length],[140,140,true,4,3]);
  assert.equal(layers[2],locked);
  const before={doc,meta:emptyContext()};
  checkProposal(before,{doc:next,meta:before.meta,page:page.id,title:'',details},'marks');
  assert.throws(()=>applyMarks11(doc,page.id,[circle],['hide']),/no corresponde/);
  assert.throws(()=>applyMarks11(doc,page.id,[arrow],['ignore']),/al menos una/);
  const sneaky=structuredClone(next);sneaky.pages[0]!.layers[0]!.text='otro';
  assert.throws(()=>checkProposal(before,{doc:sneaky,meta:before.meta,page:page.id,title:'',details},'marks'),/excede/);
});
const folder=await mkdtemp(join(tmpdir(),'lienzo-11-efectos-'));
after(()=>rm(folder,{recursive:true,force:true}));
test('LIENZO 1.1 · el proyecto React conserva trazos, efectos y movimiento',async()=>{
  const {doc,put}=setup();
  put('path',{text:'Onda'});put('rect',{fx:full,motion:{on:'enter',duration:400,delay:0,repeat:1,ease:{curve:[0,0,1,1]},
    frames:[{at:0,x:0,y:20,scale:100,rotate:0,opacity:0},{at:100,x:0,y:0,scale:100,rotate:0,opacity:100}]}});
  const files=reactProject11(doc);
  for(const [name,bytes] of Object.entries(files)){await mkdir(dirname(join(folder,name)),{recursive:true});await writeFile(join(folder,name),bytes);}
  await symlink(join(process.cwd(),'node_modules'),join(folder,'node_modules'),'junction');
  const tsc=spawnSync(process.execPath,[createRequire(import.meta.url).resolve('typescript/package.json').replace('package.json','bin/tsc'),'--noEmit','-p',folder],{encoding:'utf8'});
  assert.equal(tsc.status,0,tsc.stdout+tsc.stderr);
  const outfile=join(folder,'salida.cjs');
  await build({stdin:{contents:"import {renderToStaticMarkup} from 'react-dom/server';import App from './App';process.stdout.write(renderToStaticMarkup(<App/>));",
    resolveDir:folder,loader:'tsx'},bundle:true,jsx:'automatic',platform:'node',format:'cjs',outfile,logLevel:'silent'});
  const html=spawnSync(process.execPath,[outfile],{encoding:'utf8'}).stdout;
  assert.ok(/<svg[^>]+aria-label="Onda"[^>]*><path d="M/.test(html)&&html.includes('mix-blend-mode:multiply')&&html.includes('viewBox='),html.slice(0,600));
  assert.match(new TextDecoder().decode(files['estilos.css']),/@keyframes m0.*prefers-reduced-motion/s);
});
