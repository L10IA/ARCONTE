import assert from 'node:assert/strict';
import {test} from 'node:test';
import {blankFree,freeLayer,parseFree} from '../../packages/core/src/lienzo-11-free.ts';
import {freeSVG} from '../../packages/core/src/lienzo-11-free-export.ts';
import {presets11} from '../../packages/core/src/lienzo-11-motion.ts';
import {entrancePose11,film11,frame11} from '../../packages/core/src/lienzo-11-video.ts';
import {webm11,type Chunk11} from '../../packages/core/src/lienzo-11-webm.ts';

function sample(){
  const doc=blankFree(391,741),page=doc.pages[0]!;
  page.layers.push({...freeLayer('button',page,doc),motion:{...presets11.rise!.motion,duration:600}});
  doc.pages.push({...structuredClone(page),id:'dos',name:'Dos',layers:[],enter:{kind:'slide',duration:400}});
  return parseFree(JSON.stringify(doc));
}
test('LIENZO 1.1 · el vídeo recorre cada pantalla, espera al movimiento y acaba en reposo',()=>{
  const doc=sample(),ids=doc.pages.map(p=>p.id),film=film11(doc,ids,1000,30);
  assert.deepEqual(film.shots.map(s=>[s.first,s.frames,s.settle]),[[0,48,600],[48,42,400]]);
  assert.equal(film.duration,3000);assert.equal(film.frames,90);
  assert.equal(film.w%2+film.h%2,0);
  const times=Array.from({length:film.frames},(_,i)=>frame11(film,i));
  assert.ok(times.every((f,i)=>!i||f.time>times[i-1]!.time));
  assert.equal(times[47]!.still,true);assert.equal(times[48]!.opens,true);
  // Fotogramas con contenido distinto durante el movimiento, e iguales entre sí al terminar.
  const draw=(i:number)=>freeSVG(doc,times[i]!.shot.page,times[i]!.ms);
  assert.notEqual(draw(0),draw(6));assert.equal(draw(20),draw(40));
  assert.deepEqual(entrancePose11(film.shots[1]!.enter,400),{x:0,y:0,scale:1,opacity:1});
  assert.deepEqual(entrancePose11(film.shots[1]!.enter,0),{x:.12,y:0,scale:1,opacity:0});
  assert.throws(()=>frame11(film,90));assert.throws(()=>film11(doc,[],1000,30),/pantalla/);
  assert.throws(()=>film11(doc,['otra'],1000,30));assert.throws(()=>film11(doc,ids,1000,25));
  assert.throws(()=>film11(doc,Array(10).fill(ids[0]),10000,30),/60 segundos/);
});

type Node={id:number;at:number;body:Uint8Array;children:Node[]};
const masters=new Set([0x1a45dfa3,0x18538067,0x1549a966,0x1654ae6b,0xae,0xe0,0x1c53bb6b,0xbb,0xb7,0x1f43b675]);
/** Lector EBML mínimo, escrito aparte del generador. */
function read(b:Uint8Array,base=0):Node[]{
  const list:Node[]=[];
  for(let i=0;i<b.length;){
    const at=i+base,n=Math.clz32(b[i]!)-23;
    let id=0;for(let k=0;k<n;k++)id=id*256+b[i++]!;
    const m=Math.clz32(b[i]!)-23;
    let size=b[i++]!&(255>>m);for(let k=1;k<m;k++)size=size*256+b[i++]!;
    assert.ok(i+size<=b.length,'tamaño');
    const body=b.subarray(i,i+size);
    list.push({id,at,body,children:masters.has(id)?read(body,base+i):[]});i+=size;
  }
  return list;
}
const value=(n?:Node)=>n?.body.reduce((s,v)=>s*256+v,0);
test('LIENZO 1.1 · el WebM tiene pista, tiempos e índice que apunta a cada fotograma completo',()=>{
  const chunks:Chunk11[]=Array.from({length:90},(_,i)=>({data:new Uint8Array([i,7]),time:Math.round(i*1000/30),key:i%30===0}));
  const [head,segment,...rest]=read(webm11(chunks,390,740,3000));
  assert.equal(rest.length,0);assert.equal(head!.id,0x1a45dfa3);
  const find=(id:number)=>segment!.children.filter(n=>n.id===id);
  const track=find(0x1654ae6b)[0]!.children[0]!,size=track.children.find(n=>n.id===0xe0)!;
  assert.equal(new TextDecoder().decode(track.children.find(n=>n.id===0x86)!.body),'V_VP8');
  assert.deepEqual(size.children.map(value),[390,740]);
  const clusters=find(0x1f43b675),start=segment!.children[0]!.at;
  assert.equal(clusters.length,3);
  const cues=find(0x1c53bb6b)[0]!.children;
  assert.deepEqual(cues.map(c=>[value(c.children[0]),value(c.children[1]!.children.find(n=>n.id===0xf1))]),
    clusters.map(c=>[value(c.children[0]),c.at-start]));
  const blocks=clusters.flatMap(c=>c.children.slice(1).map(n=>{
    const v=new DataView(n.body.buffer,n.body.byteOffset,n.body.byteLength);
    return {data:n.body.slice(4),time:value(c.children[0])!+v.getInt16(1),key:!!(n.body[3]!&0x80)};
  }));
  assert.deepEqual(blocks,chunks);
  assert.throws(()=>webm11(chunks.slice(1),1,1,3000));assert.throws(()=>webm11([chunks[0]!,chunks[0]!],1,1,3000));
});
