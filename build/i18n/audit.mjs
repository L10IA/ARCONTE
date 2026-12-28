// Comprueba el catálogo inglés contra el código: nada sin traducir, nada sobrante y ningún texto
// traducido que el programa compare todavía en español.
import { collect, isFileScoped, productModules } from './candidates.mjs';
import { loadCatalog } from './catalog.mjs';

const placeholders = text => (text.match(/\{\d+\}/g) ?? []).sort().join();
// {{texto}} es el único marcador que escribe una persona: en inglés se muestra como {{text}}.
const markers = text => (text.replaceAll('{{texto}}', '{{text}}').match(/\[[a-z][\w-]*:[\w-]+\]|\{\{\w+\}\}/g) ?? []).sort().join();
const isRegex = text => /^\/[^/\s*].*\/[a-z]*$/u.test(text) && /[\\^$(|]/.test(text);
const parseRegex = text => new RegExp(text.slice(1, text.lastIndexOf('/')), text.slice(text.lastIndexOf('/') + 1));
const edges = text => `${/^\s*/.exec(text)[0]}|${/\s*$/.exec(text)[0]}`;

function translationProblem(text, english) {
  if (typeof english !== 'string') return 'la traducción no es un texto';
  if (!english.trim() && text.trim()) return 'la traducción está vacía';
  if (isRegex(text)) {
    try { return isRegex(english) && parseRegex(english) ? undefined : 'la traducción no es una expresión regular'; }
    catch { return 'la expresión regular no es válida'; }
  }
  if (placeholders(text) !== placeholders(english)) return 'cambian las variables';
  if (markers(text) !== markers(english)) return 'cambian los códigos';
  if (edges(text) !== edges(english)) return 'cambian los espacios de los extremos';
  if (/[«»¿¡áéíóúñ]/iu.test(english)) return 'quedan caracteres del español';
  return undefined;
}

// Etiquetas de una palabra y frases sueltas que no aparecen en ningún otro texto en español:
// si el inglés del catálogo tampoco las conoce, alguien debe revisarlas.
const CODE = /[_/\\[\]{}<>=;#@]|\p{Ll}\p{Lu}|\d\w|\w[.-]\w/u;
const ENDING = /(?:ad[oa]s?|id[oa]s?|iv[oa]s?|dor(?:es|as?)?|ndo|ones|ario|ente)$/u;
function unknownLabel({ text, role, owner }, english) {
  if (role !== 'value' || owner === 'className') return false;
  const plain = text.replace(/\{\d+\}/g, '');
  if (CODE.test(plain)) return false;
  const words = plain.toLowerCase().match(/\p{L}{3,}/gu) ?? [];
  if (/^[^\p{L}]*\p{Lu}&?\p{Ll}[\p{Ll}&]+[^\p{L}]*$/u.test(plain)) return words.join('').length > 2 && !english.has(plain.toLowerCase().replace(/[^\p{L}]/gu, ''));
  return /\s/.test(plain.trim()) && words.some(word => ENDING.test(word) && !english.has(word));
}

export async function audit(root = process.cwd(), catalog) {
  catalog ??= await loadCatalog(root);
  const { files, candidate } = await collect(await productModules());
  const problems = { missing: [], obsolete: [], invalid: [], compared: [], duplicates: catalog.duplicates };
  const everywhere = new Set();
  const english = new Set([...catalog.shared.values(), ...[...catalog.scoped.values()].flatMap(entries => [...entries.values()])]
    .flatMap(value => value?.toLowerCase().replaceAll('&', '').match(/\p{L}{3,}/gu) ?? []));
  for (const [path, items] of files) {
    const reported = new Set();
    for (const item of items) {
      everywhere.add(item.text);
      if (reported.has(item.role + item.text)) continue;
      reported.add(item.role + item.text);
      const translation = catalog.lookup(path, item.text);
      if (translation === undefined && (candidate(item) || unknownLabel(item, english))) problems.missing.push({ path, owner: item.owner, scoped: isFileScoped(item.text), text: item.text });
      // Un valor traducido deja de coincidir con una comparación que sigue en español.
      if (item.role === 'compare' && typeof translation === 'string' && !catalog.scoped.get(path)?.has(item.text)) {
        problems.compared.push({ path, owner: item.owner, text: item.text });
      }
    }
  }
  for (const [text, english] of catalog.shared) {
    if (!everywhere.has(text)) problems.obsolete.push({ text });
    const reason = english !== null && translationProblem(text, english);
    if (reason) problems.invalid.push({ text, reason });
  }
  for (const [path, entries] of catalog.scoped) for (const [text, english] of entries) {
    if (!files.get(path)?.some(item => item.text === text)) problems.obsolete.push({ path, text });
    const reason = english !== null && translationProblem(text, english);
    if (reason) problems.invalid.push({ path, text, reason });
  }
  return problems;
}
