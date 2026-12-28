/**
 * arconteTextV1 has no expressions, variables, user regex, dynamic lookups,
 * imports, host objects or callbacks. A step can see only its string operand.
 * Keep changes to its semantics behind a new version and a fresh review.
 */
type Step = 'trim' | 'upper' | 'lower' | 'trim-lines' | 'nonempty-lines' | 'unique-lines' | 'sort-lines'
  | ['prepend' | 'append', string] | ['replace', string, string];

export const programNotice = 'Código de texto v1. Solo lee la entrada de / en este equipo, sin archivos, red ni procesos. Revisa el resultado antes de insertarlo.';
const maxText = 4000;
const readable = (s: string) => s.isWellFormed() && !/[\p{Cf}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029]/u.test(s);
const literal = (value: unknown): value is string => typeof value === 'string' && value.length <= 128 && readable(value) && !value.includes('\r');
function validStep(value: unknown): value is Step {
  if (typeof value === 'string') {
    return ['trim','upper','lower','trim-lines','nonempty-lines','unique-lines','sort-lines'].includes(value);
  }
  if (!Array.isArray(value) || !literal(value[1])) return false;
  if (value[0] === 'replace') return value.length === 3 && value[1].length > 0 && literal(value[2]);
  return value.length === 2 && (value[0] === 'prepend' || value[0] === 'append');
}

/** Only whitespace between JSON tokens can vary. Reject duplicate keys and
 * escape aliases that could hide a different string from the human reviewer. */
export function exactProgramJson(source: string, value: unknown) {
  let compact = '';
  let quoted = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!;
    if (quoted && c === '\\') { compact += c + source[++i]; continue; }
    if (c === '"') quoted = !quoted;
    if (quoted || !' \r\n\t'.includes(c)) compact += c;
  }
  return compact === JSON.stringify(value);
}

export function parseProgram(source: string): Step[] {
  if (typeof source !== 'string' || source.length > 8192 || !readable(source)) throw new Error('Usa código JSON legible de hasta 8192 caracteres.');
  let steps: unknown;
  try { steps = JSON.parse(source); }
  catch { throw new Error('El código debe ser una lista JSON de pasos.'); }
  if (!Array.isArray(steps) || !steps.length || steps.length > 16 || !steps.every(validStep) || !exactProgramJson(source, steps)) {
    throw new Error('Usa entre 1 y 16 pasos admitidos y literales visibles de hasta 128 caracteres. Evita escapes Unicode.');
  }
  return steps;
}

export function runTextProgram(source: string, input: string): string {
  const deadline = performance.now() + 50;
  const check = (size: number) => {
    if (size > maxText) throw new Error('La transformación supera los 4000 caracteres permitidos por paso.');
    if (performance.now() > deadline) throw new Error('El plugin superó el límite de tiempo.');
  };
  if (typeof input !== 'string' || input.length > maxText || !input.trim() || !readable(input)) {
    throw new Error('Escribe texto legible de hasta 4000 caracteres.');
  }
  let text = input.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
  for (const step of parseProgram(source)) {
    check(text.length);
    if (Array.isArray(step)) {
      if (step[0] === 'replace') {
        // Check the complete size before joining. $&, $' and friends are literal.
        const parts = text.split(step[1]);
        check(text.length + (parts.length - 1) * (step[2].length - step[1].length));
        text = parts.join(step[2]);
      } else {
        check(text.length + step[1].length);
        text = step[0] === 'prepend' ? step[1] + text : text + step[1];
      }
    } else switch (step) {
      case 'trim': text = text.trim(); break;
      case 'upper': text = text.toUpperCase(); break;
      case 'lower': text = text.toLowerCase(); break;
      case 'trim-lines': text = text.split('\n').map(line => line.trim()).join('\n'); break;
      case 'nonempty-lines': text = text.split('\n').filter(line => line.trim()).join('\n'); break;
      case 'unique-lines': text = [...new Set(text.split('\n'))].join('\n'); break;
      case 'sort-lines': text = text.split('\n').sort().join('\n'); break;
    }
    check(text.length);
  }
  return text;
}
