'use strict';
// LIENZO B2 · Un ejemplo cerrado. La vista es una proyección estática, sin DOM ni ejecución de TSX.
// Node 26. LIENZO_NODE_MODULES, argv[2] directorio externo, argv[3] raíz de la zona (opcional).
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const modules = process.env.LIENZO_NODE_MODULES;
assert(process.argv[2] && modules && path.isAbsolute(modules));
const zone = fs.realpathSync(process.argv[3] || path.join(__dirname, '../..'));
const out = path.resolve(process.argv[2]);
const { babelParse, traverse, types: t } = require(path.join(modules, 'playwright/lib/transform/babelBundle.js'));
const hash = text => createHash('sha256').update(text).digest('hex');
const file = 'src/Panel.tsx';
const revision = copy => hash(JSON.stringify([file, copy.tsx, 'src/Panel.css', copy.css]));
const cut = (s, [start, end], value) => s.slice(0, start) + value + s.slice(end);

// Extraer únicamente el literal del caso B1. No importar su código ni cargar proyectos.
const fixture = path.join(zone, 'design/lienzo-11/origin-check.cjs');
const raw = fs.readFileSync(fixture, 'utf8');
const literal = babelParse(raw, 'origin-check.cjs', false).program.body
  .filter(n => t.isVariableDeclaration(n)).flatMap(d => d.declarations).find(d => d.id.name === 'source').init;
assert(t.isTemplateLiteral(literal) && literal.expressions.length === 0);
const original = literal.quasis[0].value.cooked;
assert.equal(hash(original), '4233288e29577af1dfa9b8895081603f7ec4e9430815e7bb43d06a500ddb5de9');

// Gramática de prueba deliberadamente pequeña. Una regla de padding por clase local.
// No se infiere la cascada ni se elimina ningún comentario al parchear el texto original.
function rules(css) {
  const result = new Map();
  const lexer = /(?:\s+|\/\*[\s\S]*?\*\/|\.([a-z-]+)\s*\{\s*padding\s*:\s*(\d{1,2}px)\s*;\s*\})/dy;
  while (lexer.lastIndex < css.length) {
    const m = lexer.exec(css);
    if (!m || (m[1] && result.has(m[1]))) throw new SyntaxError('Regla incompatible o duplicada.');
    if (m[1]) result.set(m[1], { value: m[2], range: m.indices[2] });
  }
  return result;
}

function index(copy) {
  const { tsx, css } = copy;
  const tree = babelParse(tsx, file, true);
  const classes = rules(css);
  const sites = new Map();
  const owners = new Set();
  const view = [];
  const sourceHash = hash(tsx);
  const prop = (node, name) => {
    const attrs = node.attributes.filter(a => t.isJSXAttribute(a) && a.name.name === name);
    if (attrs.length !== 1 || !t.isStringLiteral(attrs[0].value) ||
        node.attributes.some(a => t.isJSXSpreadAttribute(a))) return null;
    return attrs[0].value;
  };
  traverse(tree, {
    JSXOpeningElement(p) {
      const node = p.node;
      const ownClass = prop(node, 'className')?.value;
      if (classes.has(ownClass)) {
        if (owners.has(ownClass)) throw new SyntaxError('La clase local se ha reutilizado.');
        owners.add(ownClass);
      }
      if (!t.isJSXIdentifier(node.name, { name: 'Tarjeta' })) return;
      assert(t.isFunctionDeclaration(p.scope.getBinding('Tarjeta')?.path.node));
      const tag = hash([file, sourceHash, node.start, node.end].join(':')); // Misma marca que B1.
      const tone = prop(node, 'tono');
      const title = prop(node, 'titulo');
      const parent = p.parentPath.parentPath.node;
      const local = t.isJSXElement(parent) ? prop(parent.openingElement, 'className')?.value : null;
      const cssRule = classes.get(local);
      const repeated = p.findParent(q => q.isCallExpression() && t.isMemberExpression(q.node.callee) &&
        t.isIdentifier(q.node.callee.property, { name: 'map' }));
      const readOnly = !!repeated || !tone || !title;
      sites.set(tag, { jsx: [node.start, node.end], readOnly,
        color: readOnly ? null : [tone.start, tone.end], padding: readOnly ? null : cssRule?.range });
      view.push({ tag, title: title?.value ?? 'Lista', color: tone?.value, padding: cssRule?.value, readOnly });
    },
  });
  return { revision: revision(copy), sites, view };
}

// Solo se guarda en memoria la copia de esta prueba. El token TSX solo no protege el CSS.
function change(copy, base, tag, color, padding) {
  if (revision(copy) !== base.revision) throw new Error('Revisión obsoleta');
  const site = base.sites.get(tag);
  if (!site || site.readOnly || !site.padding) throw new Error('Solo lectura');
  assert.match(color, /^#[0-9a-f]{6}$/);
  assert.match(padding, /^\d{1,2}px$/);
  return {
    tsx: cut(copy.tsx, site.color, JSON.stringify(color)),
    css: cut(copy.css, site.padding, padding),
  };
}

function refresh(previous, draft) {
  try { return { draft, valid: index(draft), stale: false }; }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    // Babel incluye la ruta absoluta en el mensaje. La evidencia conserva solo posición y código.
    const fault = { code: error.reasonCode ?? 'syntax', line: error.loc?.line, column: error.loc?.column };
    return { draft, valid: previous.valid, stale: true, error: fault };
  }
}

const b1 = index({ tsx: original, css: '' });
const selected = b1.sites.get(b1.view.find(v => v.title === 'Sur').tag);
const southern = original.slice(...selected.jsx);
assert.equal(southern, '<Tarjeta titulo="Sur" tono="teal" />');
// Añadir solo al ejemplo copiado un contenedor local y comentarios con literales idénticos.
const copy = Object.freeze({
  tsx: '// Conservar tono="teal" 🍃\r\n' + cut(original, selected.jsx, '<div className="sur-local">' + southern + '</div>'),
  css: '/* Conservar padding: 8px; */\r\n.otra { padding: 8px; }\r\n.sur-local { padding: 8px; }\r\n',
});
const start = index(copy);
const [north, south, list] = start.view;
assert.throws(() => index({ ...copy, css: copy.css + '.sur-local { padding: 2px; }' }), /duplicada/);
assert.throws(() => index({ ...copy, tsx: copy.tsx.replace('<section ', '<section className="sur-local" ') }), /reutilizado/);
assert.throws(() => change(copy, start, list.tag, '#123456', '14px'), /Solo lectura/);
assert.throws(() => change(copy, start, b1.view[1].tag, '#123456', '14px'), /Solo lectura/);

const changed = change(copy, start, south.tag, '#204b8c', '14px');
assert.equal(changed.tsx, copy.tsx.replace(southern, '<Tarjeta titulo="Sur" tono="#204b8c" />'));
assert.equal(changed.css, copy.css.replace('.sur-local { padding: 8px;', '.sur-local { padding: 14px;'));
const visual = refresh({ valid: start }, changed);
assert(!visual.stale);
assert.equal(visual.valid.view[1].color, '#204b8c');
assert.equal(visual.valid.view[1].padding, '14px');

// Edición manual que desplaza los rangos. La misma revisión no puede reutilizarse.
const manual = {
  tsx: '// Nota humana\r\n' + changed.tsx.replace('#204b8c', 'indigo'),
  css: changed.css.replace('14px', '7px'),
};
assert.throws(() => change({ ...changed, css: manual.css }, visual.valid, visual.valid.view[1].tag, '#123456', '15px'), /obsoleta/);
assert.throws(() => change(manual, visual.valid, visual.valid.view[1].tag, '#123456', '15px'), /obsoleta/);
const reverse = refresh(visual, manual);
const [n2, s2, l2] = reverse.valid.view;
assert(!reverse.stale && n2.color === north.color && l2.readOnly && l2.color === list.color);
assert(s2.tag !== visual.valid.view[1].tag && s2.color === 'indigo' && s2.padding === '7px');
const again = change(manual, reverse.valid, s2.tag, '#204b8c', '14px');
assert.equal(again.tsx, '// Nota humana\r\n' + changed.tsx);
assert.equal(again.css, changed.css);

const broken = { ...manual, tsx: manual.tsx.replace('tono="indigo"', 'tono={') };
const failure = refresh(reverse, broken);
assert(failure.stale && failure.draft.tsx === broken.tsx);
assert(failure.error.line > 0 && failure.error.column >= 0);
assert.equal(failure.valid, reverse.valid);
assert.throws(() => change(failure.draft, failure.valid, s2.tag, '#123456', '11px'), /obsoleta/);
assert.deepEqual(refresh(failure, manual), reverse);
assert.equal(hash(original), '4233288e29577af1dfa9b8895081603f7ec4e9430815e7bb43d06a500ddb5de9');
assert.equal(fs.readFileSync(fixture, 'utf8'), raw);

const report = {
  scope: 'B2, proyección sintáctica en copia de ejemplo. Sin DOM ni ejecución de proyecto.',
  source: { file, revision: hash(original), selected: selected.jsx },
  steps: [start, visual.valid, reverse.valid].map(({ revision, view }) => ({ revision, view })),
  evidence: { before: copy, after: changed, manual, brokenDraft: broken.tsx, error: failure.error,
    lastValidRevision: failure.valid.revision, recovered: true },
};
const target = fs.existsSync(out) ? fs.realpathSync(out) : path.join(fs.realpathSync(path.dirname(out)), path.basename(out));
for (const root of [zone, fs.realpathSync(modules)]) {
  const rel = path.relative(root, target);
  assert(path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep), 'Se requiere una carpeta de salida externa.');
}
if (!fs.existsSync(out)) fs.mkdirSync(out);
fs.writeFileSync(path.join(out, 'code-copy.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
console.log('B2 OK. Sur: teal/8px → #204b8c/14px → indigo/7px. Comentarios y demás usos intactos.');
console.log('Lista y marca caducada en lectura. Revisiones TSX/CSS, borrador inválido, última vista y recuperación comprobados.');
// Only the fixed, valid in-memory fixtures reach the browser test. Never load an external source file.
module.exports = {copy,changed,manual,broken,revision,refresh,index};
