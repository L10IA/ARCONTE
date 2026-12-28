import assert from 'node:assert/strict';
import test from 'node:test';
import {bruma} from '../fixtures/lienzo-11/bruma.ts';
import {identity,parseCopy,serializeCopy,type Copy11} from '../../packages/core/src/lienzo-11-copy.ts';
import {defaults,withDetail} from '../../packages/core/src/lienzo-11-design.ts';
import {freeLayer,parseFree,type FreeDoc} from '../../packages/core/src/lienzo-11-free.ts';
import {example11,readVariables11} from '../../packages/core/src/lienzo-11-variables.ts';
import {fromBruma,syncToBruma,updateBruma,type BrumaOrigin} from '../../packages/core/src/lienzo-11-bruma.ts';

const {brand}=bruma,template=bruma.prototypes[0]!;
const data=():Copy11=>({prototype:structuredClone(template),groups:{acceso:{g:['saludo','intro']}},locks:[]});
const key=(id:string)=>identity('acceso',id);
const active=(doc:FreeDoc,origin:BrumaOrigin,id:string,page='acceso')=>
  doc.pages.find(p=>p.id===origin.pages[page])!.layers.find(l=>l.id===origin.layers[identity(page,id)])!;

test('Bruma conserva ids por página, fuente, grupos, candados, contraseña y vínculos en el documento libre',()=>{
  const copy=data();
  copy.locks=[key('entrar')];
  const {doc,origin}=fromBruma(copy,brand,{});
  assert.deepEqual(fromBruma(copy,brand,{}),{doc,origin});
  assert.deepEqual(parseFree(JSON.stringify(doc)),doc);
  assert.equal(doc.pages.length,2);
  assert.equal(active(doc,origin,'clave').secret,true);
  assert.equal(active(doc,origin,'clave').kind,'input');
  assert.equal(active(doc,origin,'entrar').locked,true);
  assert.equal(active(doc,origin,'entrar').target,origin.pages.viajes);
  assert.notEqual(origin.layers[key('saludo')],origin.layers[identity('viajes','saludo')]);
  assert.equal(new Set(Object.values(origin.layers)).size,9);
  assert.deepEqual(syncToBruma(doc,origin,brand),copy);
  assert.deepEqual(parseCopy(serializeCopy(syncToBruma(doc,origin)),template),copy);
});

test('La tercera pantalla añade un destino sin mover capas manuales, sin colisión y sin mutar la entrada',()=>{
  const copy=data();
  const {doc,origin}=fromBruma(copy,brand,{});
  const p=doc.pages[1]!;
  const additional=freeLayer('rect',p,doc);
  additional.id='bruma-layer-viajes-reserva';
  p.layers.push(additional);
  const snapshot=structuredClone(doc);
  const next=updateBruma(doc,origin,{...copy,prototype:withDetail(copy.prototype)},brand,{});
  assert.deepEqual(doc,snapshot);
  assert.equal(next.doc.pages.length,3);
  assert.deepEqual(next.doc.pages[1]!.layers.slice(0,p.layers.length),p.layers);
  assert.notEqual(next.origin.layers[identity('viajes','reserva')],additional.id);
  assert.equal(active(next.doc,next.origin,'reserva','viajes').target,next.origin.pages.reserva);
  assert.equal(active(next.doc,next.origin,'regresar','reserva').target,next.origin.pages.viajes);
  assert.deepEqual(parseFree(JSON.stringify(next.doc)),next.doc);
});

test('Bruma solo actualiza propiedades heredadas y conserva trazos y excepciones de edición manual',()=>{
  const copy=data();
  const {doc,origin}=fromBruma(copy,brand,{});
  const p=doc.pages[0]!;
  const button=active(doc,origin,'entrar');
  Object.assign(button,{x:13,w:333,text:'Abrir',fill:'#2e1841',size:19,radius:2,hidden:true});
  p.layers.unshift(freeLayer('ellipse',p,doc));
  const edit=syncToBruma(doc,origin,brand);
  const field=edit.prototype.screens[0]!.elements.find(e=>e.id==='entrar')!;
  assert.equal(field.text,'Abrir');
  assert.equal(field.fill,'#2e1841');
  assert.equal(field.fontSize,19);
  assert.equal(edit.prototype.screens[0]!.elements.length,5);
  const design={...defaults(brand),mode:'dark' as const,radius:17};
  const result=updateBruma(doc,{...origin,data:edit},{...edit,design},brand,{});
  assert.deepEqual(result.doc.pages[0]!.layers[0],p.layers[0]);
  assert.equal(result.doc.pages[0]!.bg,design.dark.background);
  const answer=active(result.doc,result.origin,'entrar');
  assert.deepEqual([answer.x,answer.w,answer.text,answer.fill,answer.size,answer.radius,answer.hidden],[13,333,'Abrir','#2e1841',19,2,true]);
  assert.equal(active(result.doc,result.origin,'correo').radius,17);
});

test('Flujos y biblioteca sobreviven a una vuelta, las condiciones no absorben sus valores calculados',async()=>{
  const copy=data();
  copy.prototype=withDetail(copy.prototype);
  copy.flow={booking:'lago',state:'ready',rules:[{page:'acceso',id:'entrar',when:'confirmed',alternate:'reserva'}]};
  const lib=await readVariables11(example11(),defaults(brand));
  copy.design=lib.library.base;
  copy.library=lib.library;
  const {doc,origin}=fromBruma(copy,brand,{});
  assert.equal(active(doc,origin,'entrar').target,origin.pages.reserva);
  assert.deepEqual(syncToBruma(doc,origin,brand),copy);
  const renewed=structuredClone(copy);
  renewed.flow!.booking='bosque';
  const changed=updateBruma(doc,origin,renewed,brand,{});
  assert.equal(active(changed.doc,changed.origin,'entrar').target,origin.pages.viajes);
  assert.match(active(changed.doc,changed.origin,'llegada','reserva').text,/16:30/);
  assert.deepEqual(parseCopy(serializeCopy(syncToBruma(changed.doc,changed.origin,brand)),template),renewed);
  active(doc,origin,'entrar').locked=true;
  assert.throws(()=>updateBruma(doc,origin,renewed,brand,{}),/Desbloquea/);
});

test('Un ajuste de marca no resucita capas borradas ni captura una ruta libre ajena a Bruma',()=>{
  const copy=data();
  const {doc,origin}=fromBruma(copy,brand,{});
  const p=doc.pages[0]!;
  p.layers=p.layers.filter(l=>l.id!==origin.layers[key('intro')]);
  doc.pages.push({id:'manual',name:'Boceto',bg:'#ffffff',layers:[]});
  active(doc,origin,'entrar').target='manual';
  const next=syncToBruma(doc,origin);
  assert.deepEqual(next,copy);
  const changed=updateBruma(doc,origin,{...next,design:{...defaults(brand),radius:3}},brand,{});
  assert.equal(active(changed.doc,changed.origin,'entrar').target,'manual');
  assert.equal(active(changed.doc,changed.origin,'intro'),undefined);
  assert.deepEqual(changed.doc.pages.at(-1),doc.pages.at(-1));
});

test('Lista extensa y regreso sin mover otras capas, ni invadir una nota dibujada',()=>{
  const copy=data();
  const initial=fromBruma(copy,brand,{});
  const three=updateBruma(initial.doc,initial.origin,{...copy,prototype:withDetail(copy.prototype)},brand,{});
  const extreme:Copy11={...three.origin.data,flow:{state:'extreme',booking:'bosque',rules:[]}};
  const full=updateBruma(three.doc,three.origin,extreme,brand,{});
  const get=(r:typeof full)=>active(r.doc,r.origin,'detalle','viajes');
  assert.ok(get(full).h>get(three).h);
  assert.ok(get(full).h+get(full).y<=active(full.doc,full.origin,'volver','viajes').y);
  const back=updateBruma(full.doc,full.origin,three.origin.data,brand,{});
  assert.deepEqual(back.doc,three.doc);
  const trips=three.doc.pages[1]!;
  trips.layers.push({...freeLayer('rect',trips,three.doc),x:24,y:454,h:52});
  assert.throws(()=>updateBruma(three.doc,three.origin,extreme,brand,{}),/espacio/);
});
