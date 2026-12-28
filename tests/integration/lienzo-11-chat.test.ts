import test from 'node:test';
import assert from 'node:assert/strict';
import {blankFree,freeLayer,parseFree,type FreeKind} from '../../packages/core/src/lienzo-11-free.ts';
import {agentBrief,agentChat,localChat} from '../../packages/core/src/lienzo-11-chat.ts';

function setup(kind:FreeKind='button'){
  const doc=blankFree();
  const start=doc.pages[0]!;
  const layer=freeLayer(kind,start,doc);
  layer.x=16;
  layer.text=kind==='rect'||kind==='ellipse'?'':'Inicio de prueba';
  start.layers.push(layer);
  const other={...start,id:'next',name:'Confirmación',layers:[{...layer,id:'other',text:'Texto privado'}]};
  doc.pages.push(other);
  const local=(input:string)=>localChat(doc,start.id,layer.id,input);
  const agent=(json:string)=>agentChat(doc,start.id,layer.id,json);
  const brief=(text:string)=>agentBrief(doc,start.id,layer.id,text);
  return {doc,start,layer,other,local,agent,brief};
}
test('Chat local · varias instrucciones son una propuesta aislada y conservan los literales',()=>{
  const {doc,local,other}=setup();
  const before=structuredClone(doc);
  const {next,details}=local('Cambia el texto a «Amarillo, azul y rojo» y pon el fondo en #224488, tamaño 23; color blanco.');
  const item=next.pages[0]!.layers[0]!;
  assert.equal(item.text,'Amarillo, azul y rojo');
  assert.equal(item.fill,'#224488');
  assert.equal(item.size,23);
  assert.equal(item.color,'#ffffff');
  assert.equal(details.length,3);
  assert.deepEqual(doc,before);
  assert.equal(next.pages[1],other);
  assert.deepEqual(parseFree(JSON.stringify(next)),next);
  assert.equal(local('texto "Azul"').next.pages[0]!.layers[0]!.text,'Azul');
  assert.equal(local('título: Café grande').next.pages[0]!.layers[0]!.text,'Café grande');
});
test('Chat local · alcance geométrico, tamaños y alineación',()=>{
  const {doc,local,layer}=setup();
  const moved=local('Mueve 8 px a la derecha y mueve 15 píxeles abajo, radio 22');
  assert.deepEqual(moved.next.pages[0]!.layers[0],{...layer,x:layer.x+8,y:layer.y+15,radius:22});
  const box=local('X 24, Y 40, ancho 200, alto 64, alinea al centro');
  assert.deepEqual(box.next.pages[0]!.layers[0],{...layer,x:24,y:40,w:200,h:64,align:'center'});
  const center=local('Centra horizontalmente, centra verticalmente');
  assert.equal(center.next.pages[0]!.layers[0]!.x,Math.round((doc.w-layer.w)/2));
  assert.equal(center.next.pages[0]!.layers[0]!.y,Math.round((doc.h-layer.h)/2));
  for(const msg of ['Alto 10','Ancho 960','Mueve 160 px a la izquierda','Radio 2700','Tamaño 4'])assert.throws(()=>local(msg));
});
test('Chat local · rutas solo por nombre de pantalla interno, con y sin acentos',()=>{
  const {doc,local,other}=setup();
  for(const msg of ['Enlaza a "Confirmación"','Conecta con la pantalla Confirmacion','destino: Confirmación']){
    assert.equal(local(msg).next.pages[0]!.layers[0]!.target,other.id);
  }
  assert.throws(()=>local('Enlaza a "https://example.invalid"'));
  doc.pages.push({...other,id:'copia',name:'CONFIRMACION',layers:[]});
  assert.throws(()=>local('Enlaza a Confirmación'),/comparten/);
  assert.throws(()=>setup('text').local('Enlaza a Confirmación'),/botón/);
});
test('Chat local · rechazo total ante errores, duplicados y operaciones ajenas',()=>{
  const {doc,local}=setup();
  const before=structuredClone(doc);
  for(const msg of ['','Borra todas las capas','Color verde, lanza una consulta','Texto "a", texto "b"',
    'Texto "sin cierre','Texto "hola" borra el proyecto','Fondo rojo y cambia el destino a http://x',
    'Fondo url(imagen)','Color #fff','Fondo #112233 y fondo verde','Tamaño 3cm','Mueve 5 px y borra']){
    assert.throws(()=>local(msg),msg);
  }
  assert.deepEqual(doc,before);
  assert.throws(()=>setup('rect').local('Color blanco'),/texto/);
  assert.throws(()=>setup('ellipse').local('Radio 10'),/elipse/);
  assert.throws(()=>setup('image').local('Fondo azul'),/imagen/);
});
test('Chat · bloqueo, selección y visibilidad se comprueban en los dos caminos',()=>{
  const {doc,start,local,brief,agent,layer}=setup();
  assert.throws(()=>localChat(doc,start.id,undefined,'Fondo rojo'),/Selecciona/);
  assert.throws(()=>agentChat(doc,'otra',layer.id,'{}'),/Selecciona/);
  layer.hidden=true;
  assert.throws(()=>local('Fondo verde'),/Muestra/);
  assert.throws(()=>brief('Mejora el título'),/Muestra/);
  layer.hidden=false;layer.locked=true;
  assert.throws(()=>local('Color azul'),/Desbloquea/);
  assert.throws(()=>brief('Cambia el texto'),/Desbloquea/);
  assert.throws(()=>agent('{"changes":{"Texto 1":"Otro"}}'),/Desbloquea/);
});
test('Agente · encargo mínimo y diferencias solo para la selección',()=>{
  const {doc,brief,agent,layer}=setup();
  layer.target='next';
  const prompt=brief('Acorta la etiqueta');
  assert.match(prompt,/Inicio de prueba/);
  assert.doesNotMatch(prompt,/Texto privado|target|next|Confirmación|Mi prototipo|Inicio de prueba privada/);
  assert(!prompt.includes(layer.id));
  const changes={'Texto 1':'¡Continúa!','Color 1':'#CCDDFF','Fondo 1':'#182131','Tamaño 1':20};
  const result=agent(JSON.stringify({changes}));
  assert.equal(result.details.length,4);
  assert.deepEqual(result.next.pages[0]!.layers[0],{...layer,text:'¡Continúa!',color:'#ccddff',fill:'#182131',size:20});
  assert.equal(doc.pages[0]!.layers[0]!.text,'Inicio de prueba');
  assert.deepEqual(parseFree(JSON.stringify(result.next)),result.next);
  assert.throws(()=>setup('image').brief('Cambia la imagen'),/imagen/);
});
test('Agente · datos estrictos, una sola clave por propiedad y destinos inmutables',()=>{
  const {agent}=setup();
  const invalid=['{}','null','[]','{"changes":[]}','{"changes":{"Texto 1":"A","Texto 1":"B"}}',
    '{"changes":{"Texto 1":"x"},"url":"ejecutar"}','{"changes":{"__proto__":"x"}}',
    '{"changes":{"Fondo 1":"url(x)"}}','{"changes":{"Tamaño 1":"14"}}','{"changes":{"Tamaño 1":14.5}}',
    '{"changes":{"Tamaño 1":121}}','{"changes":{"Texto 2":"x"}}','{"changes":{"target":"next"}}',
    '{"changes":{"Texto 1":"ok","x":0}}','{"changes":{"Texto 1":" "}}','a'.repeat(17000)];
  for(const raw of invalid)assert.throws(()=>agent(raw));
  assert.throws(()=>setup('rect').agent('{"changes":{"Texto 1":"rojo"}}'));
  assert.equal(setup('rect').agent('{"changes":{"Fondo 1":"#123456"}}').details.length,1);
});
