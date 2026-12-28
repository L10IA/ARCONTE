// Catálogo inglés. La clave es el texto español del código. `null` significa «revisado, no se traduce».
// Un texto propio de un archivo, o con un sentido distinto en él, va bajo "@ruta/del/archivo".
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const CATALOG_DIR = 'apps/desktop/src/i18n/en';

export async function loadCatalog(root = process.cwd()) {
  const shared = new Map();
  const scoped = new Map();
  const duplicates = [];
  const directory = join(root, CATALOG_DIR);
  for (const name of (await readdir(directory)).filter(item => item.endsWith('.json')).sort()) {
    for (const [key, value] of Object.entries(JSON.parse(await readFile(join(directory, name), 'utf8')))) {
      const target = key.startsWith('@') && value && typeof value === 'object'
        ? (scoped.get(key.slice(1)) ?? scoped.set(key.slice(1), new Map()).get(key.slice(1))) : shared;
      for (const [text, translation] of target === shared ? [[key, value]] : Object.entries(value)) {
        if (target.has(text)) duplicates.push(`${name}: ${text}`);
        target.set(text, translation);
      }
    }
  }
  return {
    shared, scoped, duplicates,
    // Devuelve undefined si el texto falta, null si se revisó y se queda igual.
    lookup(path, text) {
      const local = scoped.get(path);
      return local?.has(text) ? local.get(text) : shared.get(text);
    },
  };
}
