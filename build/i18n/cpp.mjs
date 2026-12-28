// Versión inglesa de la Barra. Igual que en la app, el código fuente queda en español y cada texto del
// catálogo se convierte al compilar:  L"Ajustes" → (hub::english() ? L"Settings" : L"Ajustes")
// Los literales contiguos cuentan como uno solo: "Primera parte " "segunda parte".
const ESCAPES = { n: '\n', t: '\t', r: '\r', 0: '\0' };

function decode(body) {
  return body.replace(/\\(x[0-9a-fA-F]+|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|[\s\S])/g, (_, code) => {
    if (/^[xuU]./.test(code)) return String.fromCodePoint(parseInt(code.slice(1), 16));
    return ESCAPES[code] ?? code;
  });
}

export const encode = text => JSON.stringify(text).slice(1, -1)
  .replace(/\\u([0-9a-f]{4})/g, (_, hex) => `\\${parseInt(hex, 16).toString(8).padStart(3, '0')}`);

/** Literales de texto de un archivo C++: { start, end, prefix, text, suffix, before, after }. */
export function cppLiterals(code) {
  const pattern = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|^[ \t]*#[^\n]*|(?<![\w])(L|u8)?R"([^()\\\s]*)\(([\s\S]*?)\)\2"|(?<![\w])(L|u8)?"((?:[^"\\\n]|\\[\s\S])*)"(s\b|sv\b)?|'(?:[^'\\\n]|\\.)+'/gm;
  const found = [];
  for (const match of code.matchAll(pattern)) {
    const raw = match[3] !== undefined;
    if (!raw && match[5] === undefined) continue;
    const item = {
      start: match.index, end: match.index + match[0].length, prefix: (raw ? match[1] : match[4]) ?? '',
      text: raw ? match[3] : decode(match[5]), suffix: match[6] ?? '', raw,
    };
    const last = found.at(-1);
    if (last && !last.suffix && /^\s*$/.test(code.slice(last.end, item.start))) {
      last.end = item.end; last.text += item.text; last.suffix = item.suffix; last.prefix ||= item.prefix;
    } else found.push(item);
  }
  for (const item of found) {
    item.before = code.slice(Math.max(0, item.start - 60), item.start);
    item.after = code.slice(item.end, item.end + 20);
    item.compared = /[!=]=\s*$/.test(item.before) || /^\s*[!=]=/.test(item.after);
  }
  return found;
}

export function localizeCpp(code, catalog, onMissing = () => {}) {
  let output = '';
  let at = 0;
  for (const item of cppLiterals(code)) {
    const english = catalog[item.text];
    if (english === undefined) { onMissing(item); continue; }
    if (english === null || english === item.text) continue;
    output += `${code.slice(at, item.start)}(hub::english() ? ${item.prefix}"${encode(english)}"${item.suffix} : ${code.slice(item.start, item.end)})`;
    at = item.end;
  }
  return output + code.slice(at);
}
