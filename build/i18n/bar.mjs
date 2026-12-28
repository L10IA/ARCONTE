// Prepara la copia bilingüe del código de la Barra que compila CMake.
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cppLiterals, localizeCpp } from './cpp.mjs';

const bar = resolve(dirname(fileURLToPath(import.meta.url)), '../../packages/arconte-bar');
const SPANISH = /[áéíóúñ¿¡«»]|\b(?:de|la|el|los|las|que|para|con|sin|una|por|se|del|al|en|no|más)\b/iu;
const words = text => text.toLowerCase().match(/\p{L}{3,}/gu) ?? [];

export async function readBar(root = bar) {
  const catalog = JSON.parse(await readFile(join(root, 'i18n/en.json'), 'utf8'));
  const files = new Map();
  for (const name of (await readdir(join(root, 'src'))).sort()) files.set(name, await readFile(join(root, 'src', name), 'utf8'));
  return { catalog, files };
}

/** Textos en español sin versión inglesa, entradas sobrantes y variables o espacios que cambian. */
export function auditBar({ catalog, files }) {
  const texts = new Set([...files.values()].flatMap(code => cppLiterals(code).map(item => item.text)));
  const vocabulary = new Set(Object.entries(catalog).filter(([, english]) => english).flatMap(([text]) => words(text)));
  const edges = text => `${/^\s*/.exec(text)[0]}|${/\s*$/.exec(text)[0]}`;
  return {
    missing: [...texts].filter(text => !(text in catalog) && (SPANISH.test(text) || (/^\p{Lu}\p{Ll}+(?: |$)/u.test(text) && words(text).length > 0 && words(text).every(word => vocabulary.has(word))))),
    obsolete: Object.keys(catalog).filter(text => !texts.has(text)),
    invalid: Object.entries(catalog).filter(([text, english]) => english !== null && (!english.trim() || edges(text) !== edges(english)
      || /[¿¡áéíóúñ«»]/iu.test(english) || (text.match(/\0/g) ?? []).length !== (english.match(/\0/g) ?? []).length)).map(([text]) => text),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { catalog, files } = await readBar();
  const output = join(bar, 'build', 'src');
  await mkdir(output, { recursive: true });
  for (const name of await readdir(output)) if (!files.has(name)) await rm(join(output, name));
  for (const [name, code] of files) {
    const localized = localizeCpp(code, catalog);
    // Solo se reescribe lo que cambia para no recompilar de más.
    if (await readFile(join(output, name), 'utf8').catch(() => null) !== localized) await writeFile(join(output, name), localized);
  }
}
