import test from 'node:test';
import assert from 'node:assert/strict';
import {arrange11,copy11,drop11,gaps11,restyle11,shift11,snap11,within11} from '../../packages/core/src/lienzo-11-arrange.ts';
import {blankFree,freeLayer,parseFree,type FreeKind,type FreeLayer} from '../../packages/core/src/lienzo-11-free.ts';
import {projectDrag11} from '../../apps/desktop/src/renderer/lienzo-11/free-gesture.ts';

function scene(){
  const doc=blankFree(390,780),page=doc.pages[0]!;
  const add=(kind:FreeKind,x:number,y:number,w:number,h:number,more:Partial<FreeLayer>={})=>{
    const l={...freeLayer(kind,page,doc),x,y,w,h,...more};page.layers.push(l);return l;
  };
  return {doc,page,a:add('button',20,40,100,44),b:add('text',60,120,200,60),c:add('card',200,400,150,90),d:add('image',10,600,80,80,{locked:true})};
}
const at=(layers:FreeLayer[],id:string)=>layers.find(l=>l.id===id)!;

test('LIENZO 1.1 · varias piezas se alinean y se reparten sin mover las protegidas',()=>{
  const {doc,page,a,b,c,d}=scene(),before=structuredClone(page),all=[a.id,b.id,c.id,d.id];
  const left=arrange11(page,all,'left',doc);
  assert.deepEqual([a,b,c].map(l=>at(left.layers,l.id).x),[20,20,20]);
  assert.deepEqual(left.skipped,[d.name]);assert.equal(at(left.layers,d.id),d);
  assert.deepEqual([a,b,c].map(l=>{const n=at(arrange11(page,all,'right',doc).layers,l.id);return n.x+n.w;}),[350,350,350]);
  assert.deepEqual([a,b,c].map(l=>{const n=at(arrange11(page,all,'middle',doc).layers,l.id);return n.y+n.h/2;}),[265,265,265]);
  const column=arrange11(page,all,'column',doc).layers,rows=[a,b,c].map(l=>at(column,l.id));
  assert.equal(rows[1]!.y-rows[0]!.y-rows[0]!.h,rows[2]!.y-rows[1]!.y-rows[1]!.h);
  assert.deepEqual([rows[0]!.y,rows[2]!.y],[40,400]);
  // Una sola pieza se alinea con la pantalla y repartir dos no tiene sentido.
  assert.equal(at(arrange11(page,[a.id],'center',doc).layers,a.id).x,145);
  assert.throws(()=>arrange11(page,[a.id,b.id],'column',doc),/tres piezas/);
  assert.throws(()=>arrange11(page,[a.id,b.id,c.id],'row',doc),/no caben/);
  assert.throws(()=>arrange11(page,[d.id],'left',doc),/candado/);
  assert.throws(()=>arrange11(page,['otra'],'left',doc),/elegir/);
  assert.deepEqual(page,before);
});
test('LIENZO 1.1 · el conjunto se mueve entero, se detiene en el borde y se elige con un recuadro',()=>{
  const {doc,page,a,b,c,d}=scene();
  const moved=shift11(page,[a.id,b.id,d.id],-500,30,doc).layers;
  assert.deepEqual([at(moved,a.id).x,at(moved,b.id).x,at(moved,a.id).y,at(moved,b.id).y],[0,40,70,150]);
  assert.equal(at(moved,d.id).y,600);
  assert.deepEqual(within11(page,{x:130,y:200},{x:10,y:30}),[a.id,b.id]);
  assert.deepEqual(within11({...page,layers:page.layers.map(l=>l===a?{...l,hidden:true}:l)},{x:10,y:30},{x:130,y:200}),[b.id]);
  assert.deepEqual(drop11(page,[c.id,d.id]).layers.map(l=>l.id),[a.id,b.id,d.id]);
});
test('LIENZO 1.1 · al soltar manda el punto final aunque falte un movimiento o siga pendiente la vista previa',()=>{
  const doc=blankFree(390,780),page=doc.pages[0]!;
  const pieces=[[30,70],[90,210],[150,500]].map(([x,y],i)=>({
    ...freeLayer('button',page,doc),x:x!,y:y!,w:120,h:50,locked:i===2
  }));
  page.layers=pieces;
  const group=pieces.slice(0,2).map(l=>l.id),before=structuredClone(page);
  for(const factor of [.25,.4653846153846154,1,4]){
    const start={x:758.2283935546875,y:471.0709228515625,factor,base:pieces[0]!,size:false,pointer:1,group};
    const sample=(dx:number,altKey=false)=>({clientX:start.x+dx*factor,clientY:start.y,shiftKey:false,altKey});
    const at=(dx:number,alt=false)=>projectDrag11(start,sample(dx,alt),page,doc,false,true);
    assert.equal(at(0),undefined);
    assert.deepEqual(at(31)!.shift,{x:30,y:0});
    // A 400 % dos unidades ya son ocho píxeles en pantalla, fuera del radio de seis.
    const final=at(factor===4?61:62)!;
    if(factor===4)assert.equal(at(62)!.shift!.x,62);
    assert.deepEqual(final.shift,{x:60,y:0});
    assert.equal(final.aid!.lines.find(l=>l.axis==='x')!.at,270);
    const moved=shift11(page,group,final.shift!.x,final.shift!.y,doc).layers;
    assert.deepEqual(moved.map(p=>[p.x,p.y]),[[90,70],[150,210],[150,500]]);
    assert.equal(moved[1]!.x+moved[1]!.w,270);
    assert.deepEqual(at(62,true)!.shift,{x:62,y:0});
    assert.deepEqual(projectDrag11({...start,started:true},sample(0),page,doc,false,true)!.shift,{x:0,y:0});
  }
  assert.deepEqual(page,before);
});
test('LIENZO 1.1 · el punto de suelta respeta Alt y Mayús en movimiento individual y tamaño',()=>{
  const {page,doc,a}=scene();
  const start={base:a,pointer:1,size:false,x:120,y:200,factor:.5};
  const sample={clientX:140,clientY:200,altKey:true,shiftKey:false};
  const moved=projectDrag11(start,sample,page,doc,false,true)!.moving!;
  assert.deepEqual([moved.x,moved.y],[60,40]);
  const grown=projectDrag11({...start,size:true},{...sample,shiftKey:true},page,doc,false,true)!.moving!;
  assert.deepEqual([grown.w,grown.h],[140,62]);
  assert.deepEqual([a.x,a.y,a.w,a.h],[20,40,100,44]);
});
test('LIENZO 1.1 · las guías ajustan a bordes y centros cercanos y miden la distancia real',()=>{
  const doc={w:400,h:800},other={x:100,y:100,w:100,h:40};
  const near=snap11({x:103,y:300,w:60,h:20},[other],doc,5);
  assert.deepEqual([near.x,near.y],[100,300]);
  assert.deepEqual(near.lines,[{axis:'x',at:100,from:100,to:320}]);
  assert.equal(snap11({x:109,y:300,w:60,h:20},[other],doc,5).lines.length,0);
  // Centro de la pantalla en los dos ejes.
  const middle=snap11({x:172,y:388,w:60,h:20},[],doc,5);
  assert.deepEqual([middle.x,middle.y,middle.lines.length],[170,390,2]);
  // Nunca empuja fuera de la pantalla.
  assert.equal(snap11({x:-3,y:10,w:60,h:20},[{x:-40,y:0,w:37,h:5}],doc,4).x,0);
  const gaps=Object.fromEntries(gaps11({x:120,y:200,w:50,h:50},[other,{x:200,y:210,w:20,h:20}],doc).map(g=>[g.side,g.value]));
  assert.deepEqual(gaps,{left:120,right:30,top:60,bottom:550});
});
test('LIENZO 1.1 · el estilo conjunto solo llega a las piezas que lo admiten',()=>{
  const {page,a,b,c,d}=scene(),all=[a.id,b.id,c.id,d.id];
  const size=restyle11(page,all,{size:20});
  assert.deepEqual([a,b,c].map(l=>at(size.layers,l.id).size),[20,20,20]);assert.deepEqual(size.skipped,[d.name]);
  const image={...page,layers:page.layers.map(l=>({...l,locked:false}))};
  const fill=restyle11(image,all,{fill:'#123456'});
  assert.equal(at(fill.layers,d.id).fill,at(image.layers,d.id).fill);assert.deepEqual(fill.skipped,[d.name]);
  assert.equal(at(fill.layers,a.id).text,a.text);
  for(const bad of [{},{size:3},{fill:'red'},{radius:1.5},{target:'x'}])assert.throws(()=>restyle11(page,all,bad as never),/Revisa/);
});
test('LIENZO 1.1 · copiar a otra pantalla crea claves nuevas y no deja un enlace a sí misma',()=>{
  const {doc,page,a,b,d}=scene();
  const second={...page,id:crypto.randomUUID(),name:'Segunda',layers:[]};
  doc.pages.push(second);a.target=second.id;
  const result=copy11(doc,page.id,[a.id,b.id,d.id],second.id),added=result.doc.pages[1]!.layers;
  assert.equal(added.length,2);assert.deepEqual(result.skipped,[d.name]);
  assert.deepEqual([added[0]!.x,added[0]!.y,added[0]!.target],[a.x,a.y,undefined]);assert.deepEqual(result.unlinked,[a.name]);
  assert.equal(new Set([...page.layers,...added].map(l=>l.id)).size,6);
  assert.deepEqual(Object.values(result.copies),[a.id,b.id]);
  assert.equal(result.doc.pages[0],page);
  parseFree(JSON.stringify(result.doc));
  const here=copy11(doc,page.id,[a.id],page.id).doc.pages[0]!.layers.at(-1)!;
  assert.deepEqual([here.x,here.y,here.target,here.name],[38,58,second.id,a.name+' copia']);
  const full={...doc,pages:doc.pages.map(p=>p===second?{...p,layers:Array.from({length:119},()=>({...b,id:crypto.randomUUID()}))}:p)};
  assert.throws(()=>copy11(full,page.id,[a.id,b.id],second.id),/sitio/);
});
