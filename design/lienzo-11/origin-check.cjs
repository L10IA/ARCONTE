'use strict';
// LIENZO B1.1. Solo inspección. Ejecutar con Node y LIENZO_NODE_MODULES apuntando a node_modules.
// El analizador de Playwright se usa solo en este ensayo. No se compila ni ejecuta el TSX.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { isAbsolute, join } = require('node:path');
const modules = process.env.LIENZO_NODE_MODULES;
assert.ok(modules && isAbsolute(modules), 'Indica la ruta absoluta de LIENZO_NODE_MODULES.');
const { babelParse, traverse, types: t } = require(join(modules, 'playwright/lib/transform/babelBundle.js'));

const file = 'src/Panel.tsx';
const source = `function Tarjeta({ titulo, tono }: { titulo: string, tono: string }) {
  return <article style={{ color: tono }}>{titulo}</article>;
}
export function Panel({ filas }: { filas: string[] }) {
  return <section aria-label="Regiones 🧭">
    <Tarjeta titulo="Norte" tono="navy" />
    <Tarjeta titulo="Sur" tono="teal" />
    {filas.map(nombre => <Tarjeta key={nombre} titulo={nombre} tono="gray" />)}
  </section>;
}`;
const hash = s => createHash('sha256').update(s, 'utf8').digest('hex');
const range = node => [node.start, node.end]; // UTF-16, intervalo [inicio, fin), incluidas las comillas.
const marker = 'data-lienzo-origen';

function inspect(path, text) {
  const revision = hash(text);
  const tree = babelParse(text, path, true);
  const bySite = new Map();
  const byDefinition = new Map();
  const tags = [];
  const inserts = [];
  traverse(tree, {
    JSXOpeningElement(p) {
      const node = p.node;
      if (!t.isJSXIdentifier(node.name, { name: 'Tarjeta' })) return;
      const definition = p.scope.getBinding(node.name.name)?.path.node;
      assert.ok(t.isFunctionDeclaration(definition), 'El ejemplo requiere una definición local.');
      const shared = [path, revision, definition.start, definition.end].join(':');
      const token = hash([path, revision, node.start, node.end].join(':'));
      const sites = byDefinition.get(shared) ?? [];
      sites.push(token);
      byDefinition.set(shared, sites);
      const attribute = name => node.attributes.filter(a => t.isJSXAttribute(a) && a.name.name === name);
      assert.equal(attribute(marker).length, 0);
      const props = attribute('tono');
      const literal = props.length === 1 && t.isStringLiteral(props[0].value) &&
        !node.attributes.some(a => t.isJSXSpreadAttribute(a)) ? range(props[0].value) : null;
      // Este ejemplo cubre llamadas directas a .map, no todas las formas de repetición de React.
      const repeated = p.findParent(q => q.isCallExpression() && t.isMemberExpression(q.node.callee) &&
        t.isIdentifier(q.node.callee.property, { name: 'map' }));
      bySite.set(token, { path, revision, jsx: range(node), literal, repeated: !!repeated });
      // Solo se instrumenta el árbol en memoria. El componente no tiene que reenviar atributos al DOM.
      node.attributes.push(t.jsxAttribute(t.jsxIdentifier(marker), t.stringLiteral(token)));
      inserts.push([node.name.end, ' ' + marker + '="' + token + '"']);
      tags.push(attribute(marker)[0].value.value);
    },
  });
  function resolve(token, currentFile, currentText) {
    const site = bySite.get(token);
    if (!site || currentFile !== site.path) return { status: 'desconocido' };
    if (hash(currentText) !== site.revision) return { status: 'obsoleto' };
    if (site.repeated || !site.literal) return { status: 'ambiguo', sharedSite: site.jsx };
    return { status: 'localizado', ...site };
  }
  const instrumented = inserts.reverse().reduce((s,[i,v]) => s.slice(0,i) + v + s.slice(i), text);
  return { tags, byDefinition, resolve, instrumented };
}

const result = inspect(file, source);
assert.equal(result.byDefinition.size, 1);
assert.equal(new Set(result.tags).size, 3);
assert.deepEqual([...result.byDefinition.values()][0], result.tags);
const [north, south, list] = result.tags;
for (const [tag, title, color] of [[north, 'Norte', 'navy'], [south, 'Sur', 'teal']]) {
  const site = result.resolve(tag, file, source);
  assert.equal(site.status, 'localizado');
  assert.equal(site.path, file);
  assert.equal(site.revision, hash(source));
  assert.equal(source.slice(...site.jsx), `<Tarjeta titulo="${title}" tono="${color}" />`);
  assert.equal(source.slice(...site.literal), JSON.stringify(color));
  console.log(title, file, 'JSX', site.jsx, 'tono', site.literal, color);
}
const ambiguous = result.resolve(list, file, source);
assert.equal(ambiguous.status, 'ambiguo');
assert.equal('literal' in ambiguous, false);
assert.equal(result.resolve(south, file, source.replace('navy', 'blue')).status, 'obsoleto');
assert.equal(result.resolve(south, 'src/Otro.tsx', source).status, 'desconocido');
assert.equal(result.resolve('no-existe', file, source).status, 'desconocido');
assert.equal(source.includes(marker), false);
console.log('OK. Una definición compartida, tres sitios TSX, dos rangos exactos.');
console.log('Lista ambigua', ambiguous.sharedSite, 'sin rango de intervención. Revisión, archivo y marca inválidos rechazados.');
console.log('SHA-256 TSX', hash(source));
console.log('Solo AST. Sin seleccionar en pantalla, ejecutar el proyecto ni autorizar escrituras.');
module.exports = {file, source, result, marker};
