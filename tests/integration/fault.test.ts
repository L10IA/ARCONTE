import assert from 'node:assert/strict';
import test from 'node:test';
import { faultMessage } from '../../packages/contracts/src/fault.ts';

test('Un fallo imprevisto se explica sin enseñar rutas ni el mensaje original', () => {
  const at = (code: unknown) => Object.assign(new Error('EBUSY: C:\\Users\\alguien\\secreto.txt'), { code });
  assert.match(faultMessage(at('EBUSY'), 'Falló.'), /Otro programa/);
  assert.equal(faultMessage(at('ERR_SQLITE_ERROR'), 'Falló.'), 'Falló. Código: ERR_SQLITE_ERROR.');
  for (const other of [at(5), at('C:\\Users\\alguien'), new Error('secreto'), null, 'texto']) assert.equal(faultMessage(other, 'Falló.'), 'Falló.');
});
