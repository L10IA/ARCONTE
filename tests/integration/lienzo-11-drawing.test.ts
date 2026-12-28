import assert from 'node:assert/strict';
import test from 'node:test';
import {blankFree,freeLayer,issuesFree,parseFree} from '../../packages/core/src/lienzo-11-free.ts';
import {boxInk,inkBox,interpretInk,newSheet,proposeDrawing,visitExample} from '../../packages/core/src/lienzo-11-drawing.ts';

test('El boceto local distingue línea, contorno, campo, acción y curva y explica sus elecciones',()=>{
  const doc=blankFree();
  for(const [kind,points] of [
    ['heading',[[.15,.09],[.85,.10]]],
    ['text',[[.15,.39],[.85,.39]]],
    ['input',boxInk(.15,.37,.7,.06)],
    ['button',boxInk(.15,.8,.7,.06)],
    ['card',boxInk(.15,.45,.7,.23)],
    ['ellipse',Array.from({length:25},(_,i)=>[.5+.3*Math.sin(Math.PI*i/12),.5+.15*Math.cos(Math.PI*i/12)])],
  ] as [string,number[][]][]){
    const ink=interpretInk(points,doc);
    assert.equal(ink.kind,kind);
    assert.ok(ink.reason.length>5);
  }
  for(const bad of [[],[[0,0]],[[0,0],[0,0]],[[0,0],[NaN,.9]],[[0,0],[1.01,.9]],Array(257).fill([.1,.4])]){
    assert.throws(()=>interpretInk(bad,doc));
  }
  const edge=inkBox(interpretInk([[.975,.998],[1,.998]],doc),doc);
  assert.equal(edge.x+edge.w,doc.w);
  assert.equal(edge.y+edge.h,doc.h);
});

test('Dos hojas generan seis capas, claves propias y rutas de ida y vuelta al reabrir',()=>{
  const doc=blankFree(),before=structuredClone(doc);
  const sheets=visitExample();
  const a=proposeDrawing(doc,doc.start,sheets,false);
  const b=proposeDrawing(doc,doc.start,sheets,false);
  assert.deepEqual(doc,before);
  assert.equal(a.next.pages.length,2);
  assert.equal(a.focusPage,doc.start);
  assert.equal(a.focusLayer,a.next.pages[0]!.layers[0]!.id);
  assert.deepEqual(issuesFree(a.next),[]);
  assert.deepEqual(parseFree(JSON.stringify(a.next)),a.next);
  assert.notEqual(a.focusLayer,b.focusLayer);
  for(const layer of a.next.pages.flatMap(p=>p.layers))assert.ok(a.paths[layer.id]!.length>1);
  assert.equal(a.next.pages[0]!.layers[1]!.required,true);
  const xy=a.paths[a.focusLayer!]![0]![0];
  sheets[0]!.inks[0]!.points[0]![0]=.99;
  assert.equal(a.paths[a.focusLayer!]![0]![0],xy);
});

test('Agregar conserva candados, piezas y navegación previa. Las pantallas nuevas se conectan sin pisar las existentes',()=>{
  const doc=blankFree();
  const p=doc.pages[0]!;
  p.layers.push({...freeLayer('card',p,doc),y:60,locked:true});
  const before=structuredClone(doc);
  assert.throws(()=>proposeDrawing(doc,doc.start,visitExample(),false),/bloqueada/);
  const result=proposeDrawing(doc,p.id,visitExample(),true);
  assert.equal(result.next.pages.length,3);
  const first=result.next.pages[1]!;
  assert.equal(result.next.pages[0]!.layers[1]!.target,first.id);
  assert.equal(first.layers.at(-1)!.target,p.id);
  assert.deepEqual(result.next.pages[0]!.layers[0],p.layers[0]);
  assert.deepEqual(issuesFree(result.next),[]);
  assert.deepEqual(doc,before);
});

test('Sin espacio se conserva el borrador con aviso en lugar de superponer botones',()=>{
  const doc=blankFree(),p=doc.pages[0]!;
  p.layers.push({...freeLayer('rect',p,doc),x:0,y:0,w:doc.w,h:doc.h,locked:true});
  const result=proposeDrawing(doc,p.id,visitExample(),true);
  assert.deepEqual(result.next.pages[0],p);
  assert(result.details.some(item=>item.includes('No hay espacio')));
  assert(issuesFree(result.next).some(issue=>issue.includes('camino desde el inicio')));
  assert.deepEqual(parseFree(JSON.stringify(result.next)),result.next);
});

test('El ajuste de rol y etiqueta se aplica a la capa correcta. Se rechazan hojas vacías o repetidas y enlaces externos',()=>{
  const doc=blankFree(),sheets=visitExample(),a=sheets[0]!;
  a.inks[1]!.kind='input';
  a.inks[1]!.text='Participante';
  const result=proposeDrawing(doc,doc.start,sheets,false);
  assert.equal(result.next.pages[0]!.layers[1]!.text,'Participante');
  assert.equal(result.next.pages[0]!.layers[1]!.kind,'input');
  assert.throws(()=>proposeDrawing(doc,doc.start,[newSheet('Vacía')],false));
  assert.throws(()=>proposeDrawing(doc,doc.start,[a,a],false));
  a.inks[2]!.target='https://example.invalid';
  assert.throws(()=>proposeDrawing(doc,doc.start,sheets,false),/destino/);
});
