import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { crc32 } from 'node:zlib';
import { externalRelease as release } from '../../packages/core/src/forge-external-catalog.ts';
import files from '../../packages/core/vendor/sheetjs-crc32.json' with { type: 'json' };

function observedGitBlob(bytes) {
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

test('La distribución conserva los dos objetos Git revisados de SheetJS y sus avisos', () => {
  const source = Buffer.from(files.source.join('\n'));
  const notice = Buffer.from(files.notice.join('\n'));
  assert.equal(observedGitBlob(source), '6bcecef97226559359be74d92ed248f04d4b94b8');
  assert.equal(observedGitBlob(notice), '9fd9d568d71c5009b5aa6cf1cb025344ce37f922');
  const module = JSON.parse(release.packageBytes.toString()).script;
  assert.ok(module.includes(source.toString()));
  assert.ok(module.includes(notice.toString()));
  assert.ok(module.includes(files.terms.join('\n')));
  assert.equal(createHash('sha256').update(source).digest('hex'), release.sourceSha256);
  assert.equal(createHash('sha256').update(notice).digest('hex'), release.licenseSha256);
});

test('El paquete sellado es estable, sin fuentes de red, y el vector tiene un oráculo independiente', () => {
  const copy = release.packageBytes;
  copy.fill(0);
  const actual = release.packageBytes;
  assert.equal(createHash('sha256').update(actual).digest('hex'), release.packageSha256);
  const manifest = JSON.parse(actual.toString());
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.id, release.id);
  assert.equal(manifest.version, release.version);
  assert.deepEqual(manifest.sources, []);
  assert.equal(crc32(Buffer.from(release.qaInput)).toString(16).toUpperCase(), release.qaOutput);
});
