import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {bruma} from '../fixtures/lienzo-11/bruma.ts';
import {prototypePage,prototypeStyles,type SurfaceNode} from '../../apps/desktop/src/renderer/prototype-code.ts';
import {
  defaults, materialize, priorValues, reviseLayer, routes, validateDesign, validateMap, variables, withDetail,
} from '../../packages/core/src/lienzo-11-design.ts';
import {
  checkImpact, describeChanges, identity, parseCopy, serializeCopy, type Copy11,
} from '../../packages/core/src/lienzo-11-copy.ts';
import {packReact11,unpackLienzo11,packLienzo11} from '../../packages/core/src/lienzo-11-package.ts';

const template = bruma.prototypes[0]!;
const fresh = ():Copy11 => ({prototype:structuredClone(template),groups:{},locks:[]});
const roundTrip = (copy:Copy11)=>parseCopy(serializeCopy(copy),template);
const measure = (data:Copy11)=>new Map([390,768,1440].map(width=>[width,
  data.prototype.screens.flatMap(s=>s.elements.map((el,i)=>({
    screenId:s.id,elementId:el.id,x:0,y:i*50,width,height:40,
  }))),
]));
function elements(node:SurfaceNode):SurfaceNode[] {
  return [node,...node.children.flatMap(c=>typeof c==='string'?[]:elements(c))];
}

test('A3 · Los dos temas y la excepción local sobreviven al guardado y llegan a las dos pantallas',()=>{
  const base = structuredClone(bruma.brand);
  const design = defaults(base);
  design.mode='dark';
  design.dark.primary='#b4f0e3';
  design.font='Verdana';
  design.headingFont='Courier New';
  design.radius=0;
  const data = fresh();
  data.design=design;
  data.prototype=reviseLayer(data.prototype,'acceso','entrar',layer=>{layer.fill='#234567';});
  const copy=roundTrip(data);
  assert.deepEqual(copy,data);
  const brand=materialize(base,copy.design);
  assert.deepEqual(brand,{...base,...design.dark,font:'Verdana',headingFont:'Courier New',radius:0});
  assert.deepEqual(materialize(base,{...design,mode:'light'}),{...base,font:'Verdana',headingFont:'Courier New',radius:0});
  for(const page of copy.prototype.screens){
    const view=prototypePage(copy.prototype,page,brand,{});
    assert.equal(view.vars?.primary,design.dark.primary);
    assert.equal(view.vars?.radius,'0px');
    const button=elements(view).find(e=>e.tag==='button')!;
    assert.equal(button.vars?.fill,page.id==='acceso'?'#234567':undefined);
  }
  const tokens=JSON.parse(variables(base,copy.design));
  assert.deepEqual(tokens,{schema:'lienzo-variables/1',...design,units:'px',compactMax:570});
  assert.ok(prototypeStyles.includes('max-width: '+tokens.compactMax+'px'));
  assert.deepEqual(base,bruma.brand);
});

test('A3 · Ambos temas exigen contraste de texto, fuentes y colores válidos, incluso el tema inactivo',()=>{
  const d=defaults(bruma.brand);
  for(const patch of [
    {mode:'auto'},{radius:-1},{radius:33},{radius:1.5},{font:'url(fuente)'},{headingFont:'desconocida'},
    {light:{...d.light,accent:'#123'}},{dark:{...d.dark,accent:'red'}},{dark:{...d.dark,extra:'#ffffff'}},
    {light:{...d.light,ink:'#777777',background:'#ffffff'}},{dark:{...d.dark,ink:d.dark.background}},
  ]){
    const bad={...d,...patch};
    assert.throws(()=>validateDesign(bad));
    assert.throws(()=>parseCopy(JSON.stringify({...fresh(),schema:'bruma-1.1/2',design:bad}),template));
  }
  validateDesign({...d,radius:32,light:{...d.light,ink:'#767676',background:'#ffffff'}});
});

test('A3/C1 · Un cambio de marca se revisa en las dos pantallas y respeta los candados',()=>{
  const before=fresh();
  const after={...before,design:defaults(bruma.brand)};
  after.design.dark.primary='#abcdef';
  after.design.mode='dark';
  const all=before.prototype.screens.flatMap(s=>s.elements.map(el=>identity(s.id,el.id)));
  assert.deepEqual(new Set(describeChanges(before,after)),new Set(all));
  before.locks.push(identity('viajes','saludo'));
  assert.throws(()=>checkImpact(before,after,measure(before),measure(after)),/protegida/);
});

test('E1 · El mapa de Bruma se amplía una sola vez, conserva el formato anterior y admite volver por otra ruta',()=>{
  const old=fresh();
  assert.equal(JSON.parse(serializeCopy(old)).schema,'bruma-1.1/1');
  assert.deepEqual(roundTrip(old),old);
  const added=withDetail(old.prototype);
  assert.deepEqual(old.prototype,template);
  assert.throws(()=>withDetail(added));
  assert.deepEqual(routes(added).map(({from,button,to})=>[from,button.id,to]),[
    ['acceso','entrar','viajes'],['viajes','volver','acceso'],
    ['viajes','reserva','reserva'],['reserva','regresar','viajes'],
  ]);
  const rerouted=reviseLayer(added,'reserva','regresar',e=>{e.targetId='acceso';});
  validateMap(rerouted);
  const data={...old,prototype:rerouted,groups:{reserva:{par:['fechas','llegada']}},locks:[identity('reserva','saludo')]};
  assert.equal(JSON.parse(serializeCopy(data)).schema,'bruma-1.1/2');
  assert.deepEqual(roundTrip(data),data);
  assert.deepEqual(reviseLayer(rerouted,'reserva','regresar',e=>{e.targetId='viajes';}),added);
  assert.throws(()=>parseCopy(JSON.stringify({schema:'bruma-1.1/1',...data}),template));
});

test('E1 · Un destino inexistente, circular sobre sí mismo, inaccesible o sin regreso impide reabrir',()=>{
  const map=withDetail(fresh().prototype);
  for(const [id,to] of [['volver','ausente'],['volver','viajes'],['reserva','acceso'],['volver','reserva']] as const){
    const prototype=reviseLayer(map,'viajes',id,e=>{e.targetId=to;});
    assert.throws(()=>validateMap(prototype));
    assert.throws(()=>roundTrip({...fresh(),prototype}));
  }
  assert.throws(()=>roundTrip({...fresh(),prototype:reviseLayer(map,'viajes','detalle',e=>{e.targetId='acceso';})}));
  const full=fresh().prototype;
  const items=full.screens[1]!.elements;
  while(items.length<64) items.push({id:'copia-'+items.length,kind:'text',text:'Otra capa'});
  assert.throws(()=>withDetail(full));
});

test('C3 · Restaurar solo el fondo conserva la edición posterior, la otra pantalla y el valor heredado',()=>{
  const original=fresh().prototype;
  const colored=reviseLayer(original,'acceso','saludo',e=>{e.fill='#133456';});
  const changed=reviseLayer(colored,'acceso','saludo',e=>{e.text='Buen día';e.fontSize=22;});
  const current=reviseLayer(changed,'viajes','saludo',e=>{e.text='Cambio posterior';});
  const values=priorValues([changed,colored,original].map(prototype=>({prototype})),'acceso',current.screens[0]!.elements[0]!);
  assert.equal(values.get('text'),'Hola de nuevo');
  assert.ok(values.has('fontSize') && values.get('fontSize')===undefined);
  assert.ok(values.has('fill') && values.get('fill')===undefined);
  const restored=reviseLayer(current,'acceso','saludo',e=>{delete e.fill;});
  const before={...fresh(),prototype:current}, after={...fresh(),prototype:restored};
  assert.deepEqual(describeChanges(before,after),[identity('acceso','saludo')]);
  assert.deepEqual(roundTrip(after),after);
  assert.equal(restored.screens[0]!.elements[0]!.text,'Buen día');
  assert.equal(restored.screens[0]!.elements[0]!.fontSize,22);
  assert.equal(restored.screens[1]!.elements[0]!.text,'Cambio posterior');
  assert.equal(current.screens[0]!.elements[0]!.fill,'#133456');
});

test('C3 · Se conserva el valor más reciente sin remontar una discontinuidad de identidad',()=>{
  const first=fresh().prototype;
  const prior=reviseLayer(first,'acceso','saludo',e=>{e.text='Intermedio';});
  const current=reviseLayer(prior,'acceso','saludo',e=>{e.text='Actual';});
  const layer=current.screens[0]!.elements[0]!;
  assert.equal(priorValues([{prototype:prior},{prototype:first}],'acceso',layer).get('text'),'Intermedio');
  const gap=structuredClone(prior);
  gap.screens[0]!.elements.shift();
  assert.equal(priorValues([{prototype:gap},{prototype:first}],'acceso',layer).size,0);
  assert.throws(()=>reviseLayer(gap,'acceso','saludo',()=>{}));
});

// Solo se comprueba el contenedor de salida. Los bytes de ensayo no se ejecutan como proyecto.
const paths=['index.html','estilos.css','main.tsx','App.tsx','package.json','tsconfig.json',
  'datos.json','README.md','recursos/marca.webp','recursos/lago.webp'];
const files=()=>Object.fromEntries(paths.map(path=>[path,new TextEncoder().encode('Prueba de '+path)]));

test('D3 · ZIP React independiente, determinista y con manifiesto verificable, sin entrada al editor',async()=>{
  const input=files();
  const saving=packReact11(input);
  input['App.tsx']!.fill(0);
  const zip=await saving;
  const expected=files();
  assert.deepEqual(zip,await packReact11(Object.fromEntries(Object.entries(expected).reverse())));
  await assert.rejects(unpackLienzo11(zip));
  await assert.rejects(packLienzo11({...expected,'lienzo.json':Uint8Array.of(1)}));
  const data=Buffer.from(zip);
  let cursor=0;
  const entries=new Map<string,Buffer>();
  while(data.readUInt32LE(cursor)===0x04034b50){
    const size=data.readUInt32LE(cursor+22), length=data.readUInt16LE(cursor+26);
    const path=data.toString('utf8',cursor+30,cursor+30+length);
    assert.equal(data.readUInt16LE(cursor+8),0);
    assert.ok(!entries.has(path));
    cursor+=30+length+data.readUInt16LE(cursor+28);
    entries.set(path,data.subarray(cursor,cursor+size));
    cursor+=size;
  }
  assert.equal(data.readUInt32LE(cursor),0x02014b50);
  assert.deepEqual([...entries.keys()].sort(),[...paths,'manifiesto.json'].sort());
  const manifest=JSON.parse(entries.get('manifiesto.json')!.toString('utf8'));
  assert.deepEqual(manifest,{format:'lienzo-react-1.1',version:1,files:[...paths].sort().map(path=>{
    const bytes=expected[path]!;
    assert.deepEqual(entries.get(path),Buffer.from(bytes));
    return {path,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
  })});
});

test('D3 · Se necesitan exactamente los diez archivos no vacíos, sin rutas adicionales o ambiguas',async()=>{
  for(const path of paths){
    const input=files();
    delete input[path];
    await assert.rejects(packReact11(input));
    await assert.rejects(packReact11({...input,[path]:new Uint8Array()}));
  }
  for(const name of ['app.tsx','extra.md','lienzo.json','manifiesto.json','../App.tsx','recursos\\marca.webp']){
    await assert.rejects(packReact11({...files(),[name]:Uint8Array.of(1)}));
  }
});

test('C3 · Restaurar valores en distinto orden no crea diferencias falsas ni activa el candado',()=>{
  const a=fresh(),b=fresh();
  a.prototype=reviseLayer(a.prototype,'acceso','entrar',x=>{x.fontSize=16;x.fill='#aabbcc';});
  b.prototype=reviseLayer(b.prototype,'acceso','entrar',x=>{x.fill='#aabbcc';x.fontSize=16;});
  a.locks=b.locks=[identity('acceso','entrar')];
  assert.deepEqual(checkImpact(a,b,measure(a),measure(b)),[]);
});
test('A3 · Editar la paleta oculta conserva las capas visibles bloqueadas hasta activar ese tema',()=>{
  const a=fresh();
  a.design=defaults(bruma.brand);
  a.locks=[identity('viajes','volver')];
  const b=structuredClone(a);
  b.design!.dark.primary='#f3ba79';
  assert.deepEqual(checkImpact(a,b,measure(a),measure(b)),[]);
  b.design!.mode='dark';
  assert.throws(()=>checkImpact(a,b,measure(a),measure(b)),/protegida/);
});
