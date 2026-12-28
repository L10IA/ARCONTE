import assert from 'node:assert/strict';
import { test } from 'node:test';
import { splitCodexInstructions as split } from '../../packages/core/src/codex-instructions.ts';

test('Se conservan orden, continuaciones y saltos internos sin enviar comentarios de control', () => {
  const source = '\uFEFF# Estilo\r\n<!-- gestión\r\noculta -->\r\nEscribe en español.\r\nSé breve.\r\n' +
    '\r\n- Primera regla\r\n  segunda línea\r\n- Segunda regla\r\n1. Prueba\r\n2) Revisa\r\n\r\n' +
    'Otro tema\n===\nTexto <!--comentario-->visible.';
  const items = split(source);
  assert.deepEqual(items.map(x => x.text), [
    '# Estilo', 'Escribe en español.\r\nSé breve.', '- Primera regla\r\n  segunda línea',
    '- Segunda regla', '1. Prueba', '2) Revisa', 'Otro tema\n===', 'Texto visible.',
  ]);
  assert.ok(items.every(x => !x.blocked));
  assert.match(items[3]!.title, /Estilo/);
  assert.match(items.at(-1)!.title, /Otro tema/);
  assert.doesNotMatch(JSON.stringify(items), /gestión|comentario|oculta|<!--|-->/);
  assert.deepEqual(split('  \n<!-- oculto -->\n'), []);
});

test('No se divide un bloque de código por títulos, listas, saltos ni cierres cortos', () => {
  const fence = '\x60'.repeat(4);
  const first = fence + 'md\n# Ejemplo\n\n- regla\n~~~\n' + fence.slice(1) + '\n' + fence;
  const second = '~~~text\n# Otro\n\n1. ejemplo\n~~~~';
  const third = '    instrucción\n\n    - ejemplo';
  const unclosed = '~~~\n# Continuación\n\n- fin';
  assert.deepEqual(split([first, second, third, unclosed].join('\n\n')).map(x => x.text),
    [first, second, third.trim(), unclosed]);
  const privateCode = '~~~json\n\npassword: prueba\n# Otro\n~~~';
  assert.deepEqual(split(privateCode + '\nTexto').map(x => [x.blocked, x.text]), [[true, ''], [false, 'Texto']]);
});

test('Un encabezado con datos privados bloquea la rama completa y no aparece en títulos o texto', () => {
  const email = ['solo-pruebas', 'ejemplo.invalid'].join('@');
  const result = split('# Público\n## ' + email + '\nDetalle invisible\n### Anidado\n- Tema sensible\n## Visible\n- Retoma');
  assert.deepEqual(result.map(x => x.blocked), [false, true, true, true, true, false, false]);
  assert.ok(result.filter(x => x.blocked).every(x => x.text === '' && x.title === 'Fragmento protegido'));
  assert.doesNotMatch(JSON.stringify(result), /solo-pruebas|invisible|Anidado|sensible/);
  assert.match(result.at(-1)!.title, /Visible/);
});

test('Se bloquean controles ocultos antes del trim y secretos que cruzan separaciones', () => {
  for (const c of ['\x00', '\u202e', '\u2066', '\x1b', '\u200b', '\r', '\u0085', '\u2028', '\u000b']) {
    const [item] = split('Oculto' + c + 'texto');
    assert.equal(item?.blocked, true);
    assert.equal(item?.text, '');
    assert.doesNotMatch(item!.title, /Oculto|texto/);
  }
  assert.equal(split('Oculto\u000b')[0]?.blocked, true);
  assert.deepEqual(split('password:\n\nprueba123\n\nVisible').map(x => x.blocked), [true, true, false]);
  const key = ['-----BEGIN ', 'PRIVATE KEY-----\n\ninterior\n\n-----END ', 'PRIVATE KEY-----\n\nVisible'].join('');
  assert.deepEqual(split(key).map(x => x.blocked), [true, true, true, false]);
});

test('El id se vincula al contenido y a la posición, incluso con dos textos iguales', () => {
  const items = split('- Revisa\n- Revisa');
  assert.deepEqual(split('- Revisa\n- Revisa'), items);
  assert.notEqual(items[0]!.id, items[1]!.id);
  assert.notEqual(items[0]!.id, split('- Otro')[0]!.id);
  assert.ok(items.every(x => /^[a-f0-9]{64}$/.test(x.id)));
});

test('Se rechazan entradas ambiguas o excesivas sin devolver contenido parcial', () => {
  assert.throws(() => split('Antes\n<!-- control sin cierre'));
  assert.throws(() => split('<!-- a <!-- b --> continuación -->'));
  assert.equal(split('á'.repeat(32768))[0]?.text.length, 32768);
  assert.throws(() => split('á'.repeat(32769)));
  assert.equal(split('- fila\n'.repeat(100)).length, 100);
  assert.throws(() => split('- fila\n'.repeat(101)), /100/);
});
