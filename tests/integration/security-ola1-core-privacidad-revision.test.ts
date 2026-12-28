import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiWorkerError, assertResponseDoesNotReflectKey } from '../../packages/core/src/api-worker-client.ts';
import { findOutboundPrivateData } from '../../packages/core/src/outbound-privacy.ts';
import { redactSensitiveValue, verifyNoKnownSensitivePatterns } from '../../packages/core/src/privacy-redaction.ts';
// @ts-expect-error -- módulo ESM sin declaración .d.ts
import { containsPrivateData } from '../../packages/mcp-bridges/src/mcp-stdio.mjs';
// @ts-expect-error -- módulo ESM sin declaración .d.ts
import { isSensitiveProjectPath } from '../../packages/mcp-bridges/src/workers-mcp-server.mjs';

// Hallazgos de la revisión independiente de 07846ad (zona/core-privacidad). Todo lo que parece una
// credencial se compone en tiempo de ejecución.

const dashes = '-'.repeat(5);
const marker = (kind: 'BEGIN' | 'END', label: string) => `${dashes}${kind} ${label}${dashes}`;
const body: [string, string, string] = [0, 1, 2].map(i => String.fromCharCode(77 + i).repeat(64)) as [string, string, string];
const tail = 'TUFSQ0FET1JGSU5BTA==';

test('una llave PEM registrada por líneas en un arreglo se omite entera y el verificador no la da por limpia', () => {
  for (const label of ['RSA PRIVATE KEY', 'PRIVATE KEY', 'ML-DSA-65 PRIVATE KEY', 'PGP PRIVATE KEY BLOCK', 'OPENSSH PRIVATE KEY']) {
    const lines = ['antes', marker('BEGIN', label), ...body, tail, marker('END', label), 'después'];
    const { value } = redactSensitiveValue(lines);
    assert.deepEqual(value.slice(1, -1).every(line => line === '[REDACTED:PRIVATE_KEY]'), true, label);
    assert.equal(value[0], 'antes');
    assert.equal(value.at(-1), 'después', `${label}: lo que sigue al pie no se toca`);
    const flat = JSON.stringify(value);
    for (const leaked of [...body, tail]) assert.equal(flat.includes(leaked), false, label);
    assert.equal(verifyNoKnownSensitivePatterns(value).clean, true, label);
    // El cuerpo y el pie filtrados sin la cabecera: el pie delata la llave.
    assert.equal(verifyNoKnownSensitivePatterns([...body, marker('END', label)]).clean, false, label);
  }
  // También en un Set, y sin pie (se omite hasta el final).
  const unterminated = redactSensitiveValue(new Set(['x', marker('BEGIN', 'RSA PRIVATE KEY'), body[0], 'y'])).value as unknown as string[];
  assert.deepEqual(unterminated, ['x', '[REDACTED:PRIVATE_KEY]', '[REDACTED:PRIVATE_KEY]', '[REDACTED:PRIVATE_KEY]']);
  // Un pie suelto en otro campo (la cabecera llegó en otro valor) también se redacta.
  const loose = redactSensitiveValue({ cola: `${tail}\n${marker('END', 'RSA PRIVATE KEY')}` }).value;
  assert.equal(JSON.stringify(loose).includes(marker('END', 'RSA PRIVATE KEY')), false);
  // Una llave completa en un solo elemento no arrastra a los siguientes.
  const whole = [marker('BEGIN', 'PRIVATE KEY'), ...body, marker('END', 'PRIVATE KEY')].join('\n');
  assert.deepEqual(redactSensitiveValue([whole, 'siguiente']).value, ['[REDACTED:PRIVATE_KEY]', 'siguiente']);
});

test('la cabecera partida por un salto, con guion o PGP se redacta y el verificador la detecta', () => {
  const variants = [
    `${dashes}BEGIN RSA\nPRIVATE KEY${dashes}\n${body[0]}\n${marker('END', 'RSA PRIVATE KEY')}`,
    `${dashes}BEGIN RSA\\nPRIVATE KEY${dashes}\\n${body[0]}\\n${marker('END', 'RSA PRIVATE KEY')}`,
    `${marker('BEGIN', 'ML-DSA-65 PRIVATE KEY')}\n${body[0]}\n${marker('END', 'ML-DSA-65 PRIVATE KEY')}`,
    `${marker('BEGIN', 'PGP PRIVATE KEY BLOCK')}\n${body[0]}\n${marker('END', 'PGP PRIVATE KEY BLOCK')}`,
  ];
  for (const text of variants) {
    assert.equal(verifyNoKnownSensitivePatterns(text).clean, false, text.slice(0, 40));
    const { value } = redactSensitiveValue({ log: text });
    assert.equal(JSON.stringify(value).includes(body[0]), false, text.slice(0, 40));
    assert.equal(verifyNoKnownSensitivePatterns(value).clean, true, text.slice(0, 40));
  }
});

test('workers-mcp bloquea toda la familia .env*', () => {
  const env = ['.', 'env'].join('');
  for (const name of [env, `${env}.local`, `${env}rc`, `${env}-production`, `${env}_local`, `${env}~`, `config/${env}rc`, `${env.toUpperCase()}RC`]) {
    assert.equal(isSensitiveProjectPath(name), true, name);
  }
  for (const name of ['environment.md', 'docs/env.md', 'src/envelope.ts']) {
    assert.equal(isSensitiveProjectPath(name), false, name);
  }
});

test('la llave no puede volver escapada en JSON, recortada ni partida (S-10)', () => {
  const key = ['nvapi', 'Q'.repeat(10) + 'w'.repeat(10) + 'E'.repeat(10) + 'r'.repeat(10) + 'T'.repeat(10)].join('-');
  const escaped = [...key].map(ch => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`).join('');
  const halves = [key.slice(0, key.length / 2), key.slice(key.length / 2)];
  const reflected = [
    `{"model":"${escaped}"}`,
    `{"choices":[{"message":{"content":"${key.replace('-', '\\u002d')}"}}]}`,
    `{"data":[{"id":"${key.slice(0, -3)}"}]}`,
    `{"a":"${halves[0]}","b":"${halves[1]}"}`,
    `{"id":"${key.slice(5, 29)}"}`,
  ];
  for (const text of reflected) {
    assert.throws(() => assertResponseDoesNotReflectKey(text, key), (error: unknown) => error instanceof ApiWorkerError, text.slice(0, 30));
  }
  for (const text of ['{"model":"modelo-normal","choices":[]}', `{"id":"${key.slice(0, 12)}"}`, 'no es json']) {
    assert.doesNotThrow(() => assertResponseDoesNotReflectKey(text, key), text);
  }
});

test('las rutas de perfil escapadas o codificadas se detectan, y los escapes del código no parecen rutas UNC', () => {
  const user = 'Persona Prueba';
  const escaped = ['C:', 'Users', user, 'proyecto'].join('\\\\');
  const encoded = `C%3A%5CUsers%5C${encodeURIComponent(user)}%5Cx`;
  const unc = ['', '', 'servidor', 'carpeta', 'x'].join('\\');
  const escapedUnc = ['', '', '', '', 'servidor', '', 'carpeta'].join('\\');
  // Forma larga, host con guion bajo y host no ASCII (la segunda revisión los vio sin detectar).
  const longUnc = ['', '', '?', 'UNC', 'servidor', 'carpeta', 'x'].join('\\');
  const underscoreHost = ['', '', '_servidor', 'carpeta', 'x'].join('\\');
  const accentHost = ['', '', 'sérvidor', 'carpeta', 'x'].join('\\');
  for (const text of [escaped, encoded, unc, escapedUnc, longUnc, underscoreHost, accentHost, '/home//alguien/x']) {
    assert.ok(findOutboundPrivateData([{ source: 'x', text }]).length > 0, text);
    assert.equal(containsPrivateData(text), true, text);
  }
  const codeLike = [
    String.raw`const UNC = /\\\\[^\\/\s]+\\/;`,
    String.raw`if (path.startsWith('\\\\?\\')) return;`,
    String.raw`const DEVICE = '\\\\.\\pipe\\';`,
    String.raw`const LONG = '\\\\?\\UNC\\';`,
    String.raw`const share = '\\\\' + host + '\\' + name;`,
    'const share = `\\\\\\\\${host}\\\\${name}`;',
  ];
  for (const text of codeLike) {
    assert.deepEqual(findOutboundPrivateData([{ source: 'x.ts', text }]).filter(hit => hit.rule === 'unc-path'), [], text);
  }
});
