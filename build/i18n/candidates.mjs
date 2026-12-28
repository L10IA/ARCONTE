// Decide qué literales son texto para personas. Se apoya en la función sintáctica del literal y en
// el vocabulario español del propio producto, sin listas de archivos escritas a mano.
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { LANGUAGE_LIST } from './plugin.mjs';
import { identifiers, literals, toPlainJs } from './scan.mjs';

const SPANISH = /[áéíóúñ¿¡«»]|\b(?:de|la|el|los|las|que|para|con|sin|una|por|se|del|al|en|es|su|tu|más|y|o)\b/iu;
const QUERY = /\b(?:SELECT|INSERT INTO|UPDATE \w+ SET|DELETE FROM|PRAGMA|CREATE (?:TABLE|INDEX|TRIGGER)|BEGIN IMMEDIATE)\b/;
const CODE_OWNERS = new Set(['className', 'type', 'key', 'id', 'href', 'htmlFor', 'd', 'role', 'channel', 'viewBox', 'fill', 'stroke',
  'autoComplete', 'data-testid', 'jsx()', 'jsxs()', 'querySelector()', 'querySelectorAll()', 'addEventListener()', 'removeEventListener()',
  'getElementById()', 'createElement()', 'setProperty()', 'icon', 'method', 'join()', 'RegExp()']);

// Scripts que el instalador entrega sueltos: los ejecutan Claude Code, Codex y Antigravity fuera de ARCONTE.
export const LOOSE_BRIDGES = ['mcp-stdio', 'bridge-policy', 'codex-mcp-server', 'claude-code-mcp-server', 'antigravity-mcp-server']
  .map(name => `packages/mcp-bridges/src/${name}.mjs`);

export async function productModules() {
  const shared = { bundle: true, write: false, metafile: true, logLevel: 'error' };
  const results = await Promise.all([
    build({ ...shared, entryPoints: ['apps/desktop/src/renderer/main.tsx'], platform: 'browser', format: 'iife', loader: { '.webp': 'file' }, outdir: 'out/i18n-renderer' }),
    build({ ...shared, entryPoints: ['apps/desktop/src/main/index.ts', 'apps/desktop/src/main/preload.ts', 'apps/desktop/src/main/preload-toolbar.ts'],
      platform: 'node', format: 'cjs', loader: { '.webp': 'dataurl' }, external: ['electron'], outdir: 'out/i18n-main' }),
  ]);
  const paths = results.flatMap(result => Object.keys(result.metafile.inputs))
    .filter(path => !path.includes('node_modules') && /\.(?:ts|tsx|mjs|js)$/.test(path) && !path.startsWith('apps/desktop/src/i18n/') && path !== LANGUAGE_LIST);
  return [...new Set([...paths, ...LOOSE_BRIDGES])];
}

const words = text => text.toLowerCase().match(/\p{L}{2,}/gu) ?? [];
export const isPhrase = text => /\s/.test(text.trim());
// Una palabra en minúsculas puede ser un identificador en un archivo y un plural visible en otro.
export const isFileScoped = text => !isPhrase(text) && /^[^\p{Lu}]*$/u.test(text);

export async function collect(paths) {
  const files = new Map();
  const names = new Set();
  for (const path of paths) {
    const code = await toPlainJs(await readFile(path, 'utf8'), path);
    files.set(path, literals(code).filter(item => typeof item.text === 'string'));
    identifiers(code).forEach(name => names.add(name));
  }
  for (const items of files.values()) for (const { text, role } of items) if (role === 'key' || role === 'compare') names.add(text);
  const vocabulary = new Set();
  for (const items of files.values()) for (const { text, role } of items) {
    if (role === 'value' && text.length < 600 && isPhrase(text) && SPANISH.test(text) && !QUERY.test(text)) words(text).forEach(word => vocabulary.add(word));
  }
  const candidate = item => {
    const { text, role, owner } = item;
    if (role !== 'value' || QUERY.test(text)) return false;
    if (/[áéíóúñ¿¡«»]/iu.test(text)) return true;
    // Un enlace suelto entre dos valores: «3 de 5», «De 1 a 64».
    if (/^ (?:a|al|con|de|del|e|en|o|por|u|y) $/u.test(text)) return true;
    if (!/\p{L}{2,}/u.test(text)) return false;
    if (CODE_OWNERS.has(owner)) return false;
    if (isPhrase(text)) return SPANISH.test(text) || words(text).some(word => word.length > 3 && vocabulary.has(word));
    const word = text.replace(/[^\p{L}]/gu, '');
    if (names.has(word) && !/^\p{Lu}\p{Ll}/u.test(word)) return false;
    return /^[^\p{L}]*\p{L}+[^\p{L}]*$/u.test(text) && !/\p{Ll}\p{Lu}/u.test(text) && words(text).every(word => vocabulary.has(word)) && !/[_/\\[\]{}<>=]/.test(text);
  };
  return { files, candidate, vocabulary };
}
