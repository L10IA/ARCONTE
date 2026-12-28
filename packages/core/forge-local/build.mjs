// Offline developer tool. Neither the compiler nor these inputs are needed in Desktop.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const mode = process.argv[2] ?? '--check';
assert.ok(process.argv.length <= 3 && ['--check', '--write'].includes(mode));
const folder = import.meta.dirname;
const target = join(folder, '..', 'src', 'forge-local-images.ts');
const build = mkdtempSync(join(folder, '.build-'));
const scratch = [];

function compile(name) {
  const obj = join(build, name + '.o');
  const wasm = join(build, name + '.wasm');
  scratch.push(obj, wasm);
  const options = { cwd: folder, windowsHide: true, stdio: ['ignore', 'inherit', 'inherit'] };
  execFileSync('clang', [
    '--target=wasm32-unknown-unknown', '-std=c17', '-Oz', '-Wall', '-Wextra', '-Werror',
    '-ffreestanding', '-fno-builtin', '-fno-stack-protector', '-nostdlib',
    '-c', name + '.c', '-o', obj,
  ], options);
  execFileSync('wasm-ld', [
    '--no-entry', '--strip-all', '--export=run', '--export-memory', '--stack-first',
    '-z', 'stack-size=32768', '--initial-memory=524288', '--max-memory=524288',
    obj, '-o', wasm,
  ], options);
  const bytes = readFileSync(wasm);
  const module = new WebAssembly.Module(bytes);
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  assert.deepEqual(WebAssembly.Module.exports(module).map(e => e.kind + ':' + e.name).sort(),
    ['function:run', 'memory:memory']);
  const { memory, run } = new WebAssembly.Instance(module).exports;
  assert.equal(run.length, 1);
  assert.equal(memory.buffer.byteLength, 524288);
  assert.throws(() => memory.grow(1), RangeError);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  console.log(name, bytes.length, sha256);
  return "  " + name + ": Object.freeze({\n    base64: '" + bytes.toString('base64') +
    "',\n    sha256: '" + sha256 + "',\n  } as const),";
}

try {
  const source = [
    '// Generated from packages/core/forge-local. Run node build.mjs --write there to regenerate.',
    'export const localImages = Object.freeze({',
    compile('csv'), compile('crc'),
    '} as const);', '',
  ].join('\n');
  if (mode === '--write') {
    mkdirSync(join(folder, '..', 'src'), { recursive: true });
    writeFileSync(target, source);
  } else {
    assert.equal(readFileSync(target, 'utf8').replaceAll('\r\n', '\n'), source, 'The local images are out of date');
  }
} finally {
  for (const file of scratch) if (existsSync(file)) unlinkSync(file);
  rmdirSync(build);
}
