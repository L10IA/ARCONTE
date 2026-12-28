// Pure data tests for the checked-in images. No Desktop, compiler, external tool or VM.
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { crc32 } from 'node:zlib';
import { localImages } from '../src/forge-local-images.ts';

const SIZE = 65536;
const INPUT = SIZE * 2;
const OUTPUT = SIZE * 3;
function adapter(name) {
  const { base64, sha256 } = localImages[name];
  const wasm = Buffer.from(base64, 'base64');
  assert.equal(createHash('sha256').update(wasm).digest('hex'), sha256);
  const module = new WebAssembly.Module(wasm);
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  const { run, memory } = new WebAssembly.Instance(module).exports;
  assert.equal(memory.buffer.byteLength, 8 * SIZE);
  assert.throws(() => memory.grow(1), RangeError);
  const bytes = new Uint8Array(memory.buffer);
  assert.equal(run(-1), -1);
  assert.equal(run(SIZE + 1), -1);
  return data => {
    const value = Buffer.from(data);
    assert.ok(value.length <= SIZE);
    bytes.fill(0x9b, INPUT - 16);
    bytes.set(value, INPUT);
    const result = run(value.length);
    assert.ok(result !== 0 && result <= SIZE);
    assert.equal(bytes[INPUT - 1], 0x9b);
    assert.deepEqual(Buffer.from(bytes.subarray(INPUT, INPUT + value.length)), value);
    assert.equal(bytes[OUTPUT + SIZE], 0x9b);
    if (result < 0) return result;
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(OUTPUT, OUTPUT + result));
  };
}

test('ABI fija, sin imports, sin crecimiento y con UTF-8 estricto', () => {
  assert.ok(Object.isFrozen(localImages));
  for (const name of ['csv', 'crc']) {
    assert.ok(Object.isFrozen(localImages[name]));
    const execute = adapter(name);
    for (const hex of ['80', 'c1bf', 'df', 'e09faf', 'eda080', 'f08fbfbf', 'f4908080', 'f5808080', 'e282']) {
      assert.equal(execute(Buffer.from('610a' + hex, 'hex')), -2);
    }
  }
});

test('CRC-32 sobre los bytes exactos, incluida la entrada vacía y el límite', () => {
  const crc = adapter('crc');
  assert.equal(crc('123456789'), 'CBF43926');
  assert.equal(crc(''), '00000000');
  for (const value of ['piñón', '\0\r\n', '🔥', '\ufeffinicio', 'x'.repeat(SIZE), '😀'.repeat(SIZE/4)]) {
    assert.equal(crc(value), crc32(Buffer.from(value)).toString(16).toUpperCase().padStart(8, '0'));
  }
});

test('CSV conserva comillas, saltos, valores vacíos, Unicode y caracteres de control', () => {
  const csv = adapter('csv');
  assert.equal(csv('Fruta\r\npera\r\nmanzana\r\nuva\r\n'), '[{"Fruta":"pera"},{"Fruta":"manzana"},{"Fruta":"uva"}]');
  assert.deepEqual(JSON.parse(csv('\ufeff"Descripción",Dato\r\n"🍎, ""roja""","uno\r\ndos"\r\n=1+2,')), [
    { Descripción: '🍎, "roja"', Dato: 'uno\r\ndos' }, { Descripción: '=1+2', Dato: '' },
  ]);
  assert.deepEqual(JSON.parse(csv('"a""b",z\r,\\\u0000\t\u001f')), [{ 'a"b': '', z: '\\\u0000\t\u001f' }]);
  assert.deepEqual(JSON.parse(csv('h\n""')), [{ h: '' }]);
});

test('CSV rechaza ambigüedad, cabeceras repetidas, filas irregulares y límites excedidos', () => {
  const csv = adapter('csv');
  for (const input of ['a,b\n1', 'a\n1,2', 'a\n"rota', 'a\n"x"z', 'a\nx"y', 'a\n', 'a,b\n1,\n2']) {
    assert.equal(csv(input), -3);
  }
  for (const input of ['', ',\n1,2', '  \nx', '"",x\n1,2', 'a,A\n1,2', 'h,"h"\nx,y', 'h\0z\n1']) {
    assert.equal(csv(input), -4);
  }
  assert.equal(csv('a'.repeat(257) + '\nx'), -5);
  assert.equal(csv(Array.from({ length: 129 }, (_, i) => 'h' + i).join(',') + '\nx'), -5);
  assert.equal(csv('a\n' + 'x\n'.repeat(4097)), -5);
  assert.equal(csv('a\n' + 'x'.repeat(SIZE - 2)), -6);
  assert.equal(csv('a\n' + 'x'.repeat(SIZE - 10)).length, SIZE);
  assert.equal(csv('a\nok'), '[{"a":"ok"}]');
});

test('CSV compara 64 tablas deterministas con valores entrecomillados', () => {
  const csv = adapter('csv');
  let seed = 2941;
  const pick = n => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n;
  const choices = ['A', '"', ',', 'ñ', '\t', '\r', '\n', '🪶', '\\', '0', '\u0001', '='];
  const field = () => Array.from({ length: pick(22) }, () => choices[pick(choices.length)]).join('');
  const quote = s => '"' + s.replaceAll('"', '""') + '"';
  for (let i = 0; i < 64; i++) {
    const rows = Array.from({ length: pick(10)+1 }, () => ({ a: field(), b: field() }));
    const data = rows.map(r => [quote(r.a), quote(r.b)].join(',')).join('\r\n');
    assert.deepEqual(JSON.parse(csv('a,b\r\n' + data)), rows);
  }
});
