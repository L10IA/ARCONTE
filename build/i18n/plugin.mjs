// Conecta cada texto del código con su versión inglesa al compilar. El código fuente queda en español:
//   "Guardar"                 → (__en ? "Save" : "Guardar")
//   `Quedan ${n} tareas`      → (__en ? `${n} tasks left` : `Quedan ${n} tareas`)
// Solo cambia los literales que recibe una persona o un modelo. Las claves, comparaciones y expresiones
// regulares se respetan salvo que el catálogo las nombre para ese archivo, bajo "@ruta/del/archivo".
import { readFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { literals, toPlainJs } from './scan.mjs';

const LANGUAGE_MODULE = 'arconte-language';
// Lo usan los módulos que deciden el idioma, así que no puede depender de él.
export const LANGUAGE_LIST = 'packages/contracts/src/language.ts';
const BY_FILE = new Set(['compare', 'regex', 'key', 'index']);
const quoteTemplate = text => text.replace(/[\\`]/g, '\\$&').replace(/\$\{/g, '\\${');

const FROM_RUNTIME = `import { english as __en } from "${LANGUAGE_MODULE}";\n`;

export function localize(code, path, catalog, onMissing = () => {}, prelude = FROM_RUNTIME) {
  const edits = [];
  for (const item of literals(code)) {
    const scoped = catalog.scoped.get(path)?.has(item.text);
    if (item.role !== 'value' && !(BY_FILE.has(item.role) && scoped)) continue;
    const english = catalog.lookup(path, item.text);
    if (english === undefined) { onMissing(item); continue; }
    if (english === null || english === item.text) continue;
    edits.push({ start: item.start, end: item.end, english, item });
  }
  // Las plantillas pueden contener otras: cada edición genera su texto ya con las interiores resueltas.
  const render = (from, to) => {
    let output = '';
    let at = from;
    for (const edit of edits) {
      if (edit.start < at || edit.end > to) continue;
      output += code.slice(at, edit.start) + replacement(edit);
      at = edit.end;
    }
    return output + code.slice(at, to);
  };
  const replacement = ({ start, end, english, item }) => {
    if (item.type === 'regex') return `(__en ? ${english} : ${code.slice(start, end)})`;
    if (item.role === 'key') return `[__en ? ${JSON.stringify(english)} : ${JSON.stringify(item.text)}]`;
    if (item.type === 'string') return `(__en ? ${JSON.stringify(english)} : ${code.slice(start, end)})`;
    const inner = item.expressions.map(expression => render(expression.start, expression.end));
    const translated = english.split(/(\{\d+\})/).map(part => {
      const index = /^\{(\d+)\}$/.exec(part)?.[1];
      return index !== undefined && inner[index] !== undefined ? '${' + inner[index] + '}' : quoteTemplate(part);
    }).join('');
    let source = '';
    let at = start;
    item.expressions.forEach((expression, index) => { source += code.slice(at, expression.start) + inner[index]; at = expression.end; });
    return `(__en ? \`${translated}\` : ${source}${code.slice(at, end)})`;
  };
  if (edits.length === 0) return code;
  return prelude + render(0, code.length);
}

export function localizationPlugin({ catalog, runtime, root = process.cwd(), missing = new Map() }) {
  return {
    name: 'arconte-localization',
    setup(build) {
      build.onResolve({ filter: new RegExp(`^${LANGUAGE_MODULE}$`) }, () => ({ path: resolve(root, runtime) }));
      build.onLoad({ filter: /[\\/](?:apps|packages)[\\/].*\.(?:ts|tsx|mjs|js)$/ }, async ({ path }) => {
        const name = relative(root, path).replaceAll('\\', '/');
        if (name.startsWith('..') || name.includes('node_modules') || name.startsWith('apps/desktop/src/i18n/') || name === LANGUAGE_LIST) return undefined;
        const code = await toPlainJs(await readFile(path, 'utf8'), path);
        return { contents: localize(code, name, catalog, item => missing.set(`${name}\0${item.text}`, item)), loader: 'js' };
      });
    },
  };
}

// Un script suelto no pasa por esbuild y se ejecuta fuera de ARCONTE: decide el idioma por su cuenta.
export function localizeScript(code, path, catalog) {
  const shebang = /^#!.*\r?\n/.exec(code)?.[0] ?? '';
  const prelude = "const __en = !(process.env.ARCONTE_LANGUAGE || Intl.DateTimeFormat().resolvedOptions().locale).toLowerCase().startsWith('es');\n";
  return shebang + localize(code.slice(shebang.length), path, catalog, undefined, prelude);
}
