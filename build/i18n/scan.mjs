// Localiza los textos de un módulo ya transpilado por esbuild. Trabajar sobre esa salida evita
// depender de un analizador de TSX: el texto JSX ya es un literal y los tipos han desaparecido.
import { transform } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';

const REGEX_AFTER = new Set(['return', 'typeof', 'case', 'in', 'of', 'delete', 'void', 'throw', 'new', 'else', 'do', 'yield', 'await', 'instanceof']);
const COMPARE = new Set(['===', '!==', '==', '!=']);
const COMPARE_CALLS = new Set(['includes', 'startsWith', 'endsWith', 'indexOf', 'lastIndexOf', 'split', 'has', 'test', 'match', 'getAttribute', 'querySelector', 'querySelectorAll']);
const PUNCTUATORS = ['>>>=', '...', '===', '!==', '**=', '<<=', '>>=', '>>>', '&&=', '||=', '??=', '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<', '>>', '**'];

export async function toPlainJs(source, path) {
  const extension = extname(path).slice(1);
  const loader = { ts: 'ts', tsx: 'tsx', mjs: 'js', js: 'js', cjs: 'js' }[extension];
  const { code } = await transform(source, {
    loader, jsx: 'automatic', target: 'esnext', charset: 'utf8', sourcefile: path, legalComments: 'none',
  });
  return code;
}

function unescape(raw) {
  // Los literales provienen de esbuild, así que solo contienen escapes válidos de JavaScript.
  return raw.replace(/\\(u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|\r\n|[\s\S])/g, (_, all, point, unit, byte) => {
    if (point) return String.fromCodePoint(parseInt(point, 16));
    if (unit || byte) return String.fromCharCode(parseInt(unit ?? byte, 16));
    return { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0', '\n': '', '\r\n': '' }[all] ?? all;
  });
}

// Devuelve una lista plana de tokens. Una plantilla es un token con sus partes y, por cada
// expresión, los tokens que contiene.
export function tokenize(code, start = 0, untilBrace = false) {
  const tokens = [];
  let index = start;
  let depth = 0;
  const push = token => { tokens.push(token); };
  while (index < code.length) {
    const char = code[index];
    if (/\s/.test(char)) { index++; continue; }
    if (code.startsWith('//', index)) { const end = code.indexOf('\n', index); index = end < 0 ? code.length : end; continue; }
    if (code.startsWith('/*', index)) { index = code.indexOf('*/', index) + 2; continue; }
    if (char === '"' || char === "'") {
      let end = index + 1;
      while (code[end] !== char) end += code[end] === '\\' ? 2 : 1;
      push({ type: 'string', start: index, end: end + 1, text: unescape(code.slice(index + 1, end)) });
      index = end + 1;
      continue;
    }
    if (char === '`') {
      const token = { type: 'template', start: index, parts: [], expressions: [] };
      let end = index + 1;
      let from = end;
      while (code[end] !== '`') {
        if (code[end] === '\\') { end += 2; continue; }
        if (code[end] === '$' && code[end + 1] === '{') {
          token.parts.push(unescape(code.slice(from, end)));
          const inner = tokenize(code, end + 2, true);
          token.expressions.push({ start: end + 2, end: inner.end, tokens: inner.tokens });
          end = inner.end + 1;
          from = end;
          continue;
        }
        end++;
      }
      token.parts.push(unescape(code.slice(from, end)));
      token.end = end + 1;
      push(token);
      index = end + 1;
      continue;
    }
    const word = /^[\p{ID_Start}$_#][\p{ID_Continue}$\u200c\u200d]*/u.exec(code.slice(index, index + 200));
    if (word) { push({ type: 'word', start: index, end: index + word[0].length, value: word[0] }); index += word[0].length; continue; }
    const number = /^(0[xXbBoO][\da-fA-F_]+n?|(\d[\d_]*\.?[\d_]*|\.\d[\d_]*)([eE][+-]?\d+)?n?)/.exec(code.slice(index, index + 100));
    if (number) { push({ type: 'number', start: index, end: index + number[0].length }); index += number[0].length; continue; }
    if (char === '/') {
      const last = tokens.at(-1);
      const regex = !last || (last.type === 'word' && REGEX_AFTER.has(last.value)) ||
        (last.type === 'punct' && ![')', ']', '}', '++', '--'].includes(last.value));
      if (regex) {
        let end = index + 1;
        let inClass = false;
        while (code[end] !== '/' || inClass) {
          if (code[end] === '\\') end++;
          else if (code[end] === '[') inClass = true;
          else if (code[end] === ']') inClass = false;
          end++;
        }
        end++;
        while (/[a-z]/.test(code[end] ?? '')) end++;
        push({ type: 'regex', start: index, end, text: code.slice(index, end) });
        index = end;
        continue;
      }
    }
    const value = PUNCTUATORS.find(item => code.startsWith(item, index)) ?? char;
    if (untilBrace) {
      if (value === '{') depth++;
      if (value === '}') { if (depth === 0) return { tokens, end: index }; depth--; }
    }
    push({ type: 'punct', start: index, end: index + value.length, value });
    index += value.length;
  }
  return { tokens, end: index };
}

function roleOf(tokens, at) {
  const previous = tokens[at - 1];
  const next = tokens[at + 1];
  if (previous?.type === 'word' && ['from', 'import'].includes(previous.value)) return 'module';
  if (previous?.value === '(' && ['import', 'require'].includes(tokens[at - 2]?.value)) return 'module';
  if (previous?.type === 'word' && previous.value === 'case') return 'compare';
  if (COMPARE.has(previous?.value) || COMPARE.has(next?.value)) return 'compare';
  if (previous?.value === '(' && COMPARE_CALLS.has(tokens[at - 2]?.value)) return 'compare';
  if (next?.value === ':' && ['{', ','].includes(previous?.value)) {
    // `{ "clave": valor }` frente a `cond ? a, "b" : c`: el segundo no aparece en la salida de esbuild.
    return 'key';
  }
  if (next?.type === 'word' && next.value === 'in') return 'key';
  if (previous?.value === '[' && next?.value === ']' && (tokens[at - 2]?.type === 'word' && !REGEX_AFTER.has(tokens[at - 2].value) || [')', ']'].includes(tokens[at - 2]?.value))) return 'index';
  if (!previous || (previous.value === ';' && next?.value === ';')) return 'directive';
  return 'value';
}

// Propiedad o llamada que recibe el literal. Sirve de contexto a quien traduce.
function ownerOf(tokens, at) {
  let depth = 0;
  for (let index = at - 1; index >= Math.max(0, at - 400); index--) {
    const value = tokens[index].value;
    if ([')', ']', '}'].includes(value)) depth++;
    else if (['(', '[', '{'].includes(value)) {
      if (depth > 0) { depth--; continue; }
      if (value === '(' && tokens[index - 1]?.type === 'word') return `${tokens[index - 1].value}()`;
    } else if (depth === 0 && value === ':' && ['word', 'string'].includes(tokens[index - 1]?.type) && ['{', ','].includes(tokens[index - 2]?.value)) {
      return tokens[index - 1].value ?? tokens[index - 1].text;
    } else if (depth === 0 && value === '=' && tokens[index - 1]?.type === 'word') return `${tokens[index - 1].value} =`;
    else if (depth === 0 && value === ';') return '';
  }
  return '';
}

export function literals(code) {
  const found = [];
  const visit = tokens => {
    tokens.forEach((token, at) => {
      if (token.type === 'string') found.push({ ...token, role: roleOf(tokens, at), owner: ownerOf(tokens, at) });
      if (token.type === 'regex') found.push({ ...token, role: 'regex', owner: '' });
      // Una clave sin comillas también puede llegar a la pantalla, por ejemplo como nombre de campo.
      if (token.type === 'word' && tokens[at + 1]?.value === ':' && ['{', ','].includes(tokens[at - 1]?.value)) {
        found.push({ ...token, text: token.value, role: 'key', owner: '' });
      }
      if (token.type === 'template') {
        const tagged = tokens[at - 1]?.type === 'word' && !REGEX_AFTER.has(tokens[at - 1].value) || [')', ']'].includes(tokens[at - 1]?.value);
        const text = token.parts.map((part, index) => index < token.expressions.length ? `${part}{${index}}` : part).join('');
        found.push({ ...token, text, role: tagged ? 'tagged' : roleOf(tokens, at), owner: ownerOf(tokens, at) });
        token.expressions.forEach(expression => visit(expression.tokens));
      }
    });
  };
  visit(tokenize(code).tokens);
  return found;
}

export async function literalsOfFile(path) {
  return literals(await toPlainJs(await readFile(path, 'utf8'), path));
}

// Nombres usados como identificador en el código. Un literal que coincide con uno es casi siempre una clave.
export function identifiers(code) {
  const names = new Set();
  const visit = tokens => tokens.forEach(token => {
    if (token.type === 'word') names.add(token.value);
    token.expressions?.forEach(expression => visit(expression.tokens));
  });
  visit(tokenize(code).tokens);
  return names;
}
