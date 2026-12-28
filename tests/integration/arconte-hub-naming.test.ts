import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';

const repoRoot = resolve(import.meta.dirname, '..', '..');

// El hub se llama Arconte Hub. El nombre anterior no puede aparecer en ningún archivo
// versionado ni en su ruta, en ninguna variante (espacio, guion, guion bajo, pegado o con tilde).
// El patrón se arma en tiempo de ejecución para que este archivo no lo contenga.
const retiredName = new RegExp('iv' + '[aá]n[\\s_-]*hub', 'i');

function decode(bytes: Buffer): string | null {
  if (bytes.subarray(0, 8000).includes(0)) {
    const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe;
    return utf16 ? bytes.subarray(2).toString('utf16le') : null;
  }
  return bytes.toString('utf8');
}

test('ningún archivo versionado usa el nombre retirado del hub', () => {
  const listed = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  assert.equal(listed.status, 0, `git ls-files falló: ${listed.stderr}`);
  const files = listed.stdout.split('\0').filter(Boolean);
  assert.ok(files.length > 100, 'La lista de archivos del repositorio es sospechosamente corta.');

  const offenders: string[] = [];
  for (const file of files) {
    if (retiredName.test(file.normalize('NFC'))) {
      offenders.push(`${file} (nombre de archivo)`);
      continue;
    }
    let bytes: Buffer;
    try {
      bytes = readFileSync(join(repoRoot, file));
    } catch {
      continue; // Borrado en el árbol de trabajo y aún en el índice.
    }
    const text = decode(bytes);
    if (text === null) continue;
    const lines = text.normalize('NFC').split(/\r?\n/);
    lines.forEach((line, index) => {
      if (retiredName.test(line)) offenders.push(`${file}:${index + 1}`);
    });
  }
  assert.deepEqual(offenders, [], `Usa «Arconte Hub» en lugar del nombre anterior:\n${offenders.join('\n')}`);
});
