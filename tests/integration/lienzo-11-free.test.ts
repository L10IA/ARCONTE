import assert from 'node:assert/strict';
import test from 'node:test';
import {
  blankFree,clonePage,freeLayer,issuesFree,parseFree,removePage,
  type FreeDoc,type FreeKind,type FreeLayer,type FreePage,
} from '../../packages/core/src/lienzo-11-free.ts';

const open=(doc:FreeDoc)=>parseFree(JSON.stringify(doc));
function add(doc:FreeDoc,page:FreePage,kind:FreeKind,patch:Partial<FreeLayer>={}){
  const layer={...freeLayer(kind,page,doc),...patch};
  page.layers.push(layer);
  return layer;
}
function sample(){
  const doc=blankFree();
  const first=doc.pages[0]!;
  const second=blankFree().pages[0]!;
  second.name='Confirmación';
  doc.pages.push(second);
  add(doc,first,'heading');
  add(doc,first,'email');
  add(doc,first,'button',{target:second.id});
  add(doc,second,'card');
  add(doc,second,'button',{target:first.id,text:'Volver'});
  return doc;
}

test('Crear a mano · documento vacío, contenido inicial y colocación acotada en tres tamaños',()=>{
  for(const [w,h] of [[280,320],[390,780],[1920,2560]] as const){
    const doc=blankFree(w,h),page=doc.pages[0]!;
    assert.deepEqual(open(doc),doc);
    assert.match(issuesFree(doc).join(' '),/visible/);
    const title=add(doc,page,'heading');
    assert.deepEqual(issuesFree(doc),[]);
    const other=add(doc,page,'heading');
    assert.notEqual(other.name,title.name);
    assert.ok(other.y>=title.y+title.h||other.x>=title.x+title.w);
    for(const kind of ['rect','ellipse','card','input','email','image','button','text'] as const)add(doc,page,kind);
    assert.deepEqual(open(doc),doc);
  }
  for(const [w,h] of [[279,320],[1921,320],[280,319],[280,2561],[280.5,330]] as const)
    assert.throws(()=>blankFree(w,h));
});

test('Crear a mano · distingue un borrador de una entrega y comprueba ida y regreso por botones visibles',()=>{
  const doc=sample(),first=doc.pages[0]!,second=doc.pages[1]!;
  const forward=first.layers.at(-1)!,back=second.layers.at(-1)!;
  assert.deepEqual(issuesFree(doc),[]);
  back.hidden=true;
  assert.match(issuesFree(doc).join(' '),/vuelta/);
  back.hidden=false;
  forward.hidden=true;
  assert.match(issuesFree(doc).join(' '),/desde el inicio/);
  forward.hidden=false;
  delete forward.target;
  first.layers[0]!.text=' ';
  const image=add(doc,first,'image');
  const warnings=issuesFree(open(doc)).join(' ');
  for(const message of [/destino/,/texto alternativo/,/imagen/,/Escribe un texto/])assert.match(warnings,message);
  image.hidden=true;
  assert.doesNotMatch(issuesFree(doc).join(' '),/imagen|alternativo/);
  forward.target=second.id;
  first.layers[0]!.text='Nueva visita';
  const third=blankFree().pages[0]!;
  doc.pages.push(third);
  back.target=third.id;
  const close=add(doc,third,'button',{target:first.id});
  assert.deepEqual(issuesFree(doc),[]);
  close.target=second.id;
  assert.equal(issuesFree(doc).filter(m=>m.includes('vuelta')).length,2);
});

test('Crear a mano · duplica al final, asigna nuevas claves y reubica enlaces a la propia pantalla',()=>{
  const doc=sample(),first=doc.pages[0]!,second=doc.pages[1]!;
  add(doc,first,'button',{locked:true,hidden:true,target:first.id});
  const original=structuredClone(doc);
  const next=clonePage(doc,first.id),copy=next.pages.at(-1)!;
  assert.equal(next.pages.length,3);
  assert.equal(next.start,doc.start);
  assert.notEqual(copy.id,first.id);
  assert.notEqual(copy.name,first.name);
  assert.equal(copy.layers[2]!.target,second.id);
  assert.equal(copy.layers[3]!.target,copy.id);
  assert.equal(copy.layers[3]!.locked,true);
  assert.equal(copy.layers[3]!.hidden,true);
  assert.equal(second.layers[1]!.target,first.id);
  copy.layers[0]!.text='Independiente';
  assert.deepEqual(doc,original);
  assert.deepEqual(open(next),next);
  assert.notEqual(clonePage(next,first.id).pages.at(-1)!.name,copy.name);
  assert.throws(()=>clonePage(doc,'inexistente'));
});

test('Crear a mano · conserva la última pantalla, candados y enlaces entrantes aunque estén ocultos',()=>{
  const doc=sample(),first=doc.pages[0]!,second=doc.pages[1]!;
  second.layers[1]!.hidden=true;
  assert.throws(()=>removePage(doc,first.id),/Confirmación/);
  delete second.layers[1]!.target;
  first.layers[1]!.locked=true;
  assert.throws(()=>removePage(doc,first.id),/Desbloquea/);
  first.layers[1]!.locked=false;
  const remaining=removePage(doc,first.id);
  assert.equal(remaining.start,second.id);
  assert.equal(remaining.pages.length,1);
  assert.equal(doc.start,first.id);
  assert.equal(doc.pages.length,2);
  assert.throws(()=>removePage(remaining,second.id),/al menos una/);
  assert.throws(()=>removePage(remaining,'inexistente'));
  assert.deepEqual(open(remaining),remaining);
});

test('Crear a mano · rechaza claves extra, referencias ajenas, coordenadas inválidas y estilos ejecutables',()=>{
  assert.throws(()=>parseFree('{'));
  assert.throws(()=>parseFree('{"schema":"lienzo-free/1","__proto__":{}}'));
  const original=sample();
  const attacks:Array<(doc:FreeDoc,p:FreePage,l:FreeLayer)=>void>=[
    d=>{Object.assign(d,{projectId:'otro'});},
    d=>{d.start='otra';},
    d=>{d.pages=[];},
    d=>{d.pages[1]!.id=d.pages[0]!.id;},
    (_,p)=>{p.name='';},
    (_,p)=>{p.bg='transparent';},
    (_,p,l)=>{l.id=p.id;},
    (_,p,l)=>{l.id=p.layers[1]!.id;},
    (_,p)=>{p.layers[2]!.target='https://example.invalid';},
    (_,p)=>{p.layers[2]!.target='inexistente';},
    (_,p)=>{p.layers[2]!.target=p.layers[1]!.id;},
    (_,p)=>{p.layers[2]!.hidden=true;p.layers[2]!.target='faltante';},
    (_,p,l)=>{l.target=p.id;},
    (_,p,l)=>{l.text='\ud800';},
    (_,p,l)=>{l.text='\u202e';},
    (_,p,l)=>{l.id='constructor';},
    (_,p,l)=>{l.x=-1;},
    (_,p,l)=>{l.y=1.5;},
    (d,p,l)=>{l.w=d.w+1;},
    (_,p,l)=>{l.h=11;},
    (_,p,l)=>{l.size=99999;},
    (_,p,l)=>{l.radius=-1;},
    (_,p,l)=>{l.fill='url(https://example.invalid)';},
    (_,p,l)=>{l.color='#123456;position:fixed';},
    (_,p,l)=>{l.required=true;},
    (_,p,l)=>{Object.assign(l,{onload:'run()'});},
    (_,p,l)=>{Object.assign(l,{kind:'__proto__'});},
    (_,p,l)=>{Object.assign(l,{locked:'false'});},
    (_,p,l)=>{Object.assign(l,{align:['center']});},
  ];
  for(const change of attacks){
    const doc=structuredClone(original),page=doc.pages[0]!;
    change(doc,page,page.layers[0]!);
    assert.throws(()=>open(doc),String(change));
  }
});

test('Crear a mano · solo admite imágenes locales con firma, formato y tamaño compatibles',()=>{
  const doc=blankFree();
  const photo=add(doc,doc.pages[0]!,'image',{text:'Paisaje al amanecer'});
  const png='data:image/png;base64,';
  photo.src=png+'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  assert.deepEqual(open(doc),doc);
  assert.deepEqual(issuesFree(doc),[]);
  for(const src of ['https://example.invalid/photo.png','file:///image.jpg','data:image/svg+xml;base64,PHN2Zy8+',
    photo.src.replace('png','jpeg'),png+btoa('<svg/>'),png+'ABC',png+'AAAA====',png+btoa('\x89PNG\r\n\x1a\n'+'a'.repeat(1024*1024))]){
    photo.src=src;
    assert.throws(()=>open(doc),/imagen local/);
  }
});

test('Crear a mano · los topes de pantallas y capas se respetan al crear y reabrir',()=>{
  const doc=blankFree(),first=doc.pages[0]!;
  while(doc.pages.length<32)doc.pages.push(blankFree().pages[0]!);
  assert.throws(()=>clonePage(doc,first.id),/32/);
  doc.pages.push(blankFree().pages[0]!);
  assert.throws(()=>open(doc),/32/);
  doc.pages.pop();
  while(first.layers.length<120)add(doc,first,'rect',{hidden:true});
  assert.deepEqual(open(doc),doc);
  assert.throws(()=>freeLayer('text',first,doc),/120/);
  first.layers.push(first.layers[0]!);
  assert.throws(()=>open(doc),/120/);
});
