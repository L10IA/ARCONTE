import test from 'node:test';
import assert from 'node:assert/strict';
import {changeMarkup11,markupValue11,readMarkup11,viewMarkup11} from '../../packages/core/src/lienzo-11-markup.ts';

const page=`<!DOCTYPE html>\r\n<html lang="es">
<head><title>Viajes &amp; rutas</title><style>.a>b{color:red}</style><script>if (1<2) document.write('<p>no</p>')</script></head>
<body class=inicio>
  <!-- <button>comentario</button> -->
  <div class="card" style='color: #111111; background-image:url("data:image/png;base64,AA==;x")'><h2>  Lago &amp; bosque </h2><button type=button disabled>Reservar</button></div>
  <div class="card"><h2>Montaña</h2><button type="button">Reservar</button></div>
  <ul><li>Uno<li>Dos</ul>
  <img src="https://example.com/a.png" alt="">
  <input placeholder='Correo'><p>{{ precio }}</p><mi-pieza>x</mi-pieza><a :href="ruta">Ir</a>
  <p>Texto con <b>negrita</b></p>
</body></html>
`;
const read=()=>readMarkup11(page);
const find=(label:string,n=0)=>read().nodes.filter(node=>node.label===label)[n]!;

test('LIENZO 1.1 · el adaptador HTML localiza instancias repetidas y cambia solo la elegida',()=>{
  const doc=read();
  assert.equal(doc.title,'Viajes & rutas');
  assert.equal(doc.scripts,1);
  assert.deepEqual(doc.external,['https://example.com/a.png']);
  assert.equal(doc.nodes.filter(n=>n.label==='button · Reservar').length,2);
  const target=find('button · Reservar',1);
  const {next,details}=changeMarkup11(doc,page,target.id,{text:'Ver <fechas> & precios',background:'#112233',padding:'12'});
  assert.equal(details.length,3);
  assert.equal(next,page.replace('<h2>Montaña</h2><button type="button">Reservar</button>',
    '<h2>Montaña</h2><button style="background-color:#112233;padding:12px" type="button">Ver &lt;fechas&gt; &amp; precios</button>'));
  const again=readMarkup11(next);
  assert.equal(markupValue11(again,again.nodes[target.id]!,'text'),'Ver <fechas> & precios');
});

test('LIENZO 1.1 · conserva comillas, estilos ajenos, espacios y atributos sin comillas',()=>{
  const doc=read(),card=doc.nodes.find(n=>n.attrs.get('class')?.value==='card')!;
  const {next,warnings}=changeMarkup11(doc,page,card.id,{color:'#222222'});
  assert.match(next,/style="background-image:url\(&quot;data:image\/png;base64,AA==;x&quot;\);color:#222222"/);
  assert.match(warnings[0]!,/2 piezas interiores/);
  const title=find('h2 · Lago & bosque');
  assert.match(changeMarkup11(doc,page,title.id,{text:'Costa'}).next,/<h2> {2}Costa <\/h2>/);
  const image=doc.nodes.find(n=>n.tag==='img')!,input=doc.nodes.find(n=>n.tag==='input')!;
  assert.match(changeMarkup11(doc,page,image.id,{alt:'Vista "norte"'}).next,/alt="Vista &quot;norte&quot;"/);
  assert.match(changeMarkup11(doc,page,input.id,{placeholder:'Tu correo'}).next,/placeholder="Tu correo"/);
  const bare='<p title=hola>Uno</p>';
  assert.equal(changeMarkup11(readMarkup11(bare),bare,0,{color:'#000000'}).next,'<p style="color:#000000" title=hola>Uno</p>');
});

test('LIENZO 1.1 · plantillas, componentes y contenido de programas quedan en lectura',()=>{
  const doc=read();
  for(const [label,reason] of [['p · {{ precio }}',/plantilla/],['mi-pieza · x',/componente/],['a · Ir',/programa/]] as const){
    const node=find(label);
    assert.match(node.reason,reason);
    assert.throws(()=>changeMarkup11(doc,page,node.id,{text:'x'}),/solo lectura/);
  }
  const mixed=doc.nodes.filter(n=>n.tag==='p').at(-1)!;
  assert.ok(!mixed.edits.includes('text'),'Un párrafo con piezas dentro no se sustituye entero');
  assert.ok(!doc.nodes.some(n=>n.label.includes('comentario')||n.label.includes('no')&&n.tag==='p'&&!n.reason));
});

test('LIENZO 1.1 · rechaza revisiones antiguas, inyección, valores libres y estructuras ambiguas',()=>{
  const doc=read(),button=find('button · Reservar');
  assert.throws(()=>changeMarkup11(doc,page+' ',button.id,{text:'x'}),/archivo cambió/);
  assert.throws(()=>changeMarkup11(doc,page,button.id,{text:'Reservar'}),/no cambia/);
  assert.throws(()=>changeMarkup11(doc,page,button.id,{color:'red;}'} ),/paleta/);
  assert.throws(()=>changeMarkup11(doc,page,button.id,{padding:'9999'}),/límites/);
  assert.throws(()=>changeMarkup11(doc,page,button.id,{text:'{{ secreto }}'}),/plantilla/);
  assert.throws(()=>changeMarkup11(doc,page,button.id,{alt:'x'}),/no admite/);
  assert.throws(()=>changeMarkup11(doc,page,button.id,{onclick:'x'} as never),/no admite/);
  for(const bad of ['<div><span></div></span>','<div>','<p title="a>','</p>','<!-- sin fin','<script>','texto',' ','<a href="x" <b>'])assert.throws(()=>readMarkup11(bad),Error,bad);
  assert.match(readMarkup11('<p id=a id=b>x</p>').nodes[0]!.reason,/repetido/);
});

test('LIENZO 1.1 · la vista antepone una política sin programas ni red y marca la pieza',()=>{
  const doc=read(),html=viewMarkup11(doc,find('button · Reservar',1).id);
  const policy=html.indexOf('Content-Security-Policy');
  assert.ok(html.startsWith('<!DOCTYPE html>')&&policy>0&&policy<html.indexOf('<html'));
  assert.ok(!html.slice(0,html.indexOf('<html')).includes('script-src'));
  assert.equal(html.split(' data-lienzo-pick type="button"').length,2);
});
