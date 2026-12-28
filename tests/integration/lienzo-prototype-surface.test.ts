import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { defaultBrand, type ProtoScreen, type Prototype } from '../../packages/contracts/src/lienzo-prototype.ts';
import { prototypeCode, prototypePage, prototypeStyles, type SurfaceNode } from '../../apps/desktop/src/renderer/prototype-code.ts';

const login: ProtoScreen = {
  id: 'entry', name: 'Acceso', sourceDocumentId: 'private-doc', sourceFrameId: 'original', sourceRevision: 3,
  kind: 'login', elements: [
    { id: 'h', kind: 'heading', text: 'Bienvenido' },
    { id: 'mail', kind: 'email', text: 'Correo', required: true },
    { id: 'pwd', kind: 'password', text: 'Contraseña', required: true },
    { id: 'next', kind: 'button', text: 'Entrar', targetId: 'panel' },
  ],
};
const panel: ProtoScreen = {
  ...login, id: 'panel', kind: 'dashboard', name: 'Actividad', elements: [
    { id: 'title', kind: 'heading', text: 'Panel de actividad' },
    { id: 'metric', kind: 'card', text: '12\nProyectos activos' },
    { id: 'back', kind: 'button', text: 'Cerrar sesión', targetId: 'entry' },
  ],
};
const prototype: Prototype = { id: 'demo', name: 'Dos pantallas', startId: 'entry', screens: [login, panel] };
const walk = (node: SurfaceNode): SurfaceNode[] =>
  [node, ...node.children.flatMap(child => typeof child === 'string' ? [] : walk(child))];

test('LIENZO exporta la misma hoja y un único motor fijo con hashes de CSP, sin dependencias ni envíos', () => {
  const code = prototypeCode(prototype, defaultBrand, {});
  for (const tag of ['script', 'style']) {
    const matches = [...code.matchAll(new RegExp('<' + tag + '>([\\s\\S]*?)</' + tag + '>', 'g'))];
    assert.equal(matches.length, 1);
    const body = matches[0]![1]!;
    const digest = createHash('sha256').update(body).digest('base64');
    assert.ok(code.includes(tag + "-src 'sha256-" + digest + "'"));
    if (tag === 'style') assert.equal(body, prototypeStyles);
  }
  for (const directive of ['default-src', 'base-uri', 'form-action', 'connect-src', 'frame-src', 'object-src']) {
    assert.ok(code.includes(directive + " 'none'"));
  }
  assert.doesNotMatch(code, /unsafe-inline|unsafe-eval|<form|\shref=|\saction=|localStorage|sessionStorage|fetch\(|private-doc/);
  assert.match(code, /data-proto-screen="panel"[^>]+hidden/);
  assert.match(code, /data-proto-target="panel"/);
  assert.match(code, /data-proto-target="entry"/);
  // El ejemplo de la plantilla también viaja en los dos bundles del instalador.
  assert.match(code, /placeholder="nombre@example\.org"/);
  assert.doesNotMatch(code, /[\w.+-]+@(?!example\.org\b)[\w.-]+\.[a-z]{2,}/i);
  assert.match(code, />12<\/strong>/);
  assert.match(code, />Proyectos activos<\/span>/);
});

test('LIENZO permite leer la propuesta con título, campos y destinos sin ejecutar controles ni enlaces', () => {
  const review = walk(prototypePage(prototype, login, defaultBrand, {}, { readOnly: true, editing: true }));
  assert.equal(review.find(item => item.tag === 'h1')?.children[0], 'Bienvenido');
  assert.deepEqual(review.filter(item => item.attrs['aria-label'] === 'Campo obligatorio').map(item => item.attrs['data-proto-element']), ['mail','pwd']);
  const button = review.find(item => item.attrs['data-proto-element'] === 'next')!;
  assert.equal(button.attrs['aria-label'], 'Botón hacia Actividad');
  assert.equal(button.children[0], 'Entrar');
  assert.ok(review.every(item => !['button','input'].includes(item.tag) && !['button','form','alert'].includes(String(item.attrs.role))
    && !('data-proto-target' in item.attrs) && !('data-edit' in item.attrs) && item.attrs.tabindex !== 0));
});

test('LIENZO mantiene las mismas capas al editar, prueba los campos solo en vista y refleja los cambios en el código', () => {
  const view = walk(prototypePage(prototype, login, defaultBrand, {}));
  const editor = walk(prototypePage(prototype, login, defaultBrand, {}, { editing: true, selectedId: 'pwd' }));
  const ids = (nodes: SurfaceNode[]) => nodes.map(n => n.attrs['data-proto-element']).filter(Boolean);
  assert.deepEqual(ids(view), ids(editor));
  assert.equal(view.filter(n => n.tag === 'input' && n.attrs.required).length, 2);
  assert.equal(view.find(n => n.attrs.type === 'password')?.attrs.minlength, 8);
  assert.equal(editor.filter(n => n.tag === 'input').length, 0);
  assert.equal(editor.find(n => n.attrs['aria-pressed'] === 'true')?.attrs['data-proto-element'], 'pwd');
  const changed: ProtoScreen = { ...login, elements: [{ id: 'title', kind: 'heading', text: 'Tu nueva portada' }] };
  const changedPrototype = { ...prototype, screens: [changed] };
  assert.match(prototypeCode(changedPrototype, defaultBrand, {}), /Tu nueva portada/);
  assert.doesNotMatch(prototypeCode(changedPrototype, defaultBrand, {}), /Bienvenido/);
});

test('LIENZO trata textos, destinos, imágenes y marca como datos, incluso cuando la entrada no viene del editor', () => {
  const text = '</title><script>ejecutar()</script><img src=x onerror="salir()">';
  const item: ProtoScreen = { ...login, kind: 'custom', elements: [
    { id: '"><x>', kind: 'button', targetId: 'https://externo.invalid', text },
    { id: 'image', kind: 'image', text: 'muestra', imagePath: 'foto' },
    { id: 'shape', kind: 'shape', text: '', fill: 'url(https://externo.invalid)', x: -2, y: 70, width: 500, height: 300 },
  ] };
  const app = { ...prototype, name: text, screens: [item] };
  const brand = { ...defaultBrand, font: 'x;}</style><script>ejecutar()</script>', name: text, logoPath: 'logo' };
  const code = prototypeCode(app, brand, { foto: 'https://externo.invalid', logo: 'data:image/svg+xml;base64,WA==' });
  assert.doesNotMatch(code, /externo\.invalid|<img\b|<script>ejecutar|data:image\/svg|<x>/);
  assert.match(code, /&lt;script&gt;ejecutar/);
  assert.match(code, /data-proto-target=""/);
  const shape = walk(prototypePage(app, item, brand, {})).find(n => n.attrs['data-proto-element'] === 'shape');
  assert.deepEqual(shape?.vars, { x: '0%', y: '70%', w: '100%', h: '30%' });
  const png = 'data:image/png;base64,QUJD';
  assert.ok(prototypeCode(app, brand, { foto: png }).includes('src="' + png + '"'));
});

test('LIENZO corrige el contraste de la marca para botones y textos difíciles de leer', () => {
  const page = prototypePage(prototype, login, {
    ...defaultBrand, ink: '#eeeeee', background: '#ffffff', primary: '#fbfbfb',
  }, {});
  assert.equal(page.vars?.ink, '#000000');
  assert.equal(page.vars?.on, '#000000');
  assert.equal(page.vars?.link, '#000000');
});
