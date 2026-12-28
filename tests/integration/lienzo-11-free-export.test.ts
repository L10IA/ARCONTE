import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {blankFree,freeLayer,type FreeKind} from '../../packages/core/src/lienzo-11-free.ts';
import {freeHTML,freeSVG,freeScriptHash} from '../../packages/core/src/lienzo-11-free-export.ts';

const demo=()=>{
  const doc=blankFree();
  const a=doc.pages[0]!;
  const b={...a,id:'otra',name:'Confirmación',layers:[] as typeof a.layers};
  doc.pages.push(b);
  const append=(kind:FreeKind,page=a)=>{
    const l=freeLayer(kind,page,doc);
    page.layers.push(l);
    return l;
  };
  const title=append('heading');
  const email=append('email');email.required=true;
  const forward=append('button');forward.target=b.id;
  const secret=append('text');secret.hidden=true;secret.text='Borrador secreto';
  const back=append('button',b);back.target=a.id;back.text='Regresar';
  append('ellipse',b);
  return {doc,a,b,append,title,email,forward,back};
};

test('LIENZO libre · el HTML conserva inicio, enlaces y restricciones de campos sin incluir capas ocultas',()=>{
  const {doc,a,b,email,forward}=demo();
  doc.start=b.id;
  const original=structuredClone(doc);
  const out=freeHTML(doc);
  assert.ok(out.includes('data-free-page="'+a.id+'" tabindex="-1" aria-label="Inicio" style="background:'+a.bg+'" hidden'));
  assert.ok(out.includes('data-free-layer="'+forward.id+'"'));
  assert.ok(out.includes('data-to="'+b.id+'"'));
  assert.ok(out.includes('data-to="'+a.id+'"'));
  assert.ok(out.includes('data-free-layer="'+email.id+'"'));
  assert.match(out,/<input [^>]*type="email"[^>]*autocomplete="off"[^>]* required>/);
  assert.doesNotMatch(out,/Borrador secreto|localStorage|sessionStorage|fetch\(|<form[ >]|<input [^>]*value=/);
  assert.deepEqual(doc,original);
});

test('LIENZO libre · todo texto se trata como dato y solo se autoriza el motor de navegación fijo',()=>{
  const {doc,a,email,title,b}=demo();
  const injected='"</title><script>alert(42)</script><img src=x onerror="';
  doc.name=title.text=email.text=a.name=injected;
  const out=freeHTML(doc);
  const scripts=Array.from(out.matchAll(/<script>([\s\S]*?)<\/script>/g));
  assert.equal(scripts.length,1);
  assert.equal(createHash('sha256').update(scripts[0]![1]!).digest('base64'),freeScriptHash);
  assert.ok(out.includes("script-src 'sha256-"+freeScriptHash+"'"));
  assert.ok(out.includes("default-src 'none'"));
  assert.ok(out.includes("form-action 'none'"));
  assert.ok(out.includes('&lt;script&gt;'));
  assert.doesNotMatch(out,/<img|<script>alert/);
  assert.doesNotMatch(freeSVG(doc,a.id),/<script|<img/);
  assert.doesNotMatch(freeSVG(doc,b.id),/alert\(42\)/);
});

test('LIENZO libre · el SVG contiene únicamente las figuras y textos visibles de la pantalla elegida',()=>{
  const {doc,a,b,append,title}=demo();
  title.text='Una & otra\nCon espacio';
  append('rect');
  const image=append('image');
  image.text='Marca <a>';
  image.src='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const out=freeSVG(doc,a.id);
  assert.match(out,/Una &amp; otra<\/tspan>/);
  assert.match(out,/Con espacio<\/tspan>/);
  assert.match(out,/Marca &lt;a&gt;/);
  assert.ok(out.includes('href="'+image.src+'"'));
  assert.ok(freeHTML(doc).includes('src="'+image.src+'"'));
  assert.doesNotMatch(out,/Regresar|Borrador secreto|<button|data-to|<script|<foreignObject/);
  assert.match(freeSVG(doc,b.id),/<ellipse /);
  assert.throws(()=>freeSVG(doc,'fuera'));
  image.src='https://example.invalid/nube.png';
  assert.throws(()=>freeHTML(doc));
  assert.throws(()=>freeSVG(doc,a.id));
});

test('LIENZO libre · un botón sin destino queda desactivado y un enlace externo se rechaza',()=>{
  const {doc,a,forward}=demo();
  delete forward.target;
  assert.match(freeHTML(doc),/<button [^>]+ disabled title="Sin destino">/);
  forward.target='https://example.invalid/';
  assert.throws(()=>freeHTML(doc));
  assert.throws(()=>freeSVG(doc,a.id));
});
