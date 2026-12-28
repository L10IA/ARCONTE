// Pendientes de las Fases 1, 2, 3 y 5 del plan de la revisión del 8-9 de diciembre de 2026 que el
// cotejo del 9 de diciembre encontró abiertos en b022391.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { redactSensitiveText } from '../../packages/core/src/privacy-redaction.ts';
// @ts-expect-error workers-mcp-server.mjs es un módulo ESM sin tipos.
import { responseReflectsKey } from '../../packages/mcp-bridges/src/workers-mcp-server.mjs';

const BS = String.fromCharCode(92);
const source = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

function assertFast(label: string, input: string, limitMs: number): string {
  const started = performance.now();
  const output = redactSensitiveText(input);
  const elapsed = performance.now() - started;
  assert.ok(elapsed < limitMs, `${label}: tardó ${elapsed.toFixed(0)} ms (límite ${limitMs} ms)`);
  return output;
}

test('1.2: una tira de barras inversas no congela el redactor (antes: 96 s con 200 000)', () => {
  assertFast('200 000 barras', BS.repeat(200_000), 3000);
  assertFast('barras y texto', `${BS.repeat(50_000)}servidor${BS.repeat(50_000)}`, 3000);
  assertFast('unidad y barras', `C:${BS.repeat(100_000)}`, 3000);
});

test('1.2: «pass=» repetido sin valor no congela el redactor (antes: 6,7 s con 40 000)', () => {
  assertFast('pass= x 40 000', 'pass='.repeat(40_000), 3000);
  assertFast('pass=1= x 30 000 con cierre', `${'pass=1='.repeat(30_000)}(`, 3000);
  assertFast('auth: x 40 000', 'auth: '.repeat(40_000), 3000);
});

test('1.2: acotar los patrones no cambia lo que se redacta', () => {
  const unc = `${BS}${BS}servidor${BS}compartido${BS}carpeta${BS}informe.txt`;
  assert.equal(redactSensitiveText(`copiado a ${unc} ayer`), 'copiado a <PRIVATE_PATH> ayer');
  const escaped = `${BS}${BS}${BS}${BS}servidor${BS}${BS}compartido${BS}${BS}informe.txt`;
  assert.doesNotMatch(redactSensitiveText(`"ruta": "${escaped}"`), /servidor|compartido/);
  const drive = `D:${BS}${BS}datos${BS}${BS}clientes${BS}${BS}lista.csv`;
  assert.doesNotMatch(redactSensitiveText(`abre ${drive}`), /clientes|lista/);

  // JSON dentro de JSON duplica las barras en cada nivel: 16 o 32 seguidas siguen siendo una ruta.
  for (const level of [8, 16, 32]) {
    const sep = BS.repeat(level);
    const nested = ['E:', 'clientes', 'Empresa Privada', 'contrato.docx'].join(sep);
    assert.doesNotMatch(redactSensitiveText('ruta ' + nested + ' fin'), /clientes|Empresa|contrato/, level + ' barras');
  }

  const shortSecret = ['abc', '12345', 'xyz'].join('');
  assert.equal(redactSensitiveText(`pass=${shortSecret}`), 'pass=[REDACTED:CREDENTIAL]');
  const longSecret = `${'Zq7'.repeat(250)}`;
  assert.equal(longSecret.length, 750);
  assert.doesNotMatch(redactSensitiveText(`db_pwd=${longSecret} fin`), /Zq7Zq7/, 'un valor de más de 512 caracteres se sigue redactando entero');
  assert.equal(redactSensitiveText('pass=' + longSecret), 'pass=[REDACTED:CREDENTIAL]', 'tampoco se parte un valor largo en un nombre corto');
  assert.equal(redactSensitiveText('let pass = true;'), 'let pass = true;', 'el código corriente no se toca');
  assert.equal(redactSensitiveText('pass=resultado(1)'), 'pass=resultado(1)', 'una llamada no es un secreto');
});

test('2.7: el puente de obreros reconoce la llave reflejada en sus variantes', () => {
  const key = ['nvapi', 'Sintetica', '0123456789', 'ABCDEFGHIJKLMNOP', 'qrstuv/+='].join('-');
  assert.equal(responseReflectsKey(`{"eco":"${key}"}`, key), true, 'literal');
  const escaped = JSON.stringify({ eco: key }).replace('S', `${BS}u0053`);
  assert.ok(!escaped.includes(key), 'la variante escapada no contiene la llave literal');
  assert.equal(responseReflectsKey(escaped, key), true, 'con un carácter escapado como \\uXXXX');
  assert.equal(responseReflectsKey(`{"url":"https://x.test/?k=${encodeURIComponent(key)}"}`, key), true, 'codificada en URL');
  assert.equal(responseReflectsKey(`{"b64":"${Buffer.from(key).toString('base64')}"}`, key), true, 'en base64');
  assert.equal(responseReflectsKey(`{"b64":"${Buffer.from(key).toString('base64url')}"}`, key), true, 'en base64url');
  assert.equal(responseReflectsKey(`{"trozo":"${key.slice(4, 30)}"}`, key), true, 'recortada');
  assert.equal(responseReflectsKey('{"choices":[{"message":{"content":"hola"}}]}', key), false, 'una respuesta normal pasa');
  assert.equal(responseReflectsKey('cualquier cosa', ''), false);
  assert.equal(responseReflectsKey('abc', 'abc'), true, 'la llave literal se detecta aunque sea corta');
  assert.equal(responseReflectsKey('YWJj', 'abc'), false, 'una llave de juguete demasiado corta no se busca en sus variantes');

  const bridge = source('packages/mcp-bridges/src/workers-mcp-server.mjs');
  assert.match(bridge, /if \(responseReflectsKey\(text, cfg\.key\)\) throw new WorkerFailure\(/);
  assert.doesNotMatch(bridge, /text\.includes\(cfg\.key\)/, 'la comparación literal no veía las variantes');
});

test('3.1: el corte por tiempo de QA usa taskkill por ruta absoluta del sistema', () => {
  const runner = source('packages/core/src/qa-runner.ts');
  assert.doesNotMatch(runner, /spawn\('taskkill'/, 'un taskkill resuelto por PATH puede ser un ejecutable ajeno');
  assert.match(runner, /spawn\(systemTaskkillPath\(\), \['\/PID', String\(child\.pid\), '\/T', '\/F'\]/);
});

test('5.7: la autocomprobación de módulos corre con límite de memoria', () => {
  const builtin = source('packages/core/src/forge-builtin-packages.ts');
  assert.match(builtin, /spawn\(nodeExecutable, \['--max-old-space-size=128', mainJsPath\]/);
});
