import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readScreenReviewDocument } from '../../packages/storage/src/screen-review-document.ts';

test('review reads a UTF-8 snapshot without changing the project result', () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-review-'));
  try {
    const path = join(root, 'resultado.md'); const content = '# Revisión\nÁrboles, análisis y métricas.\n'; writeFileSync(path, content);
    const before = readFileSync(path); assert.equal(readScreenReviewDocument(root, 'resultado.md'), content); assert.deepEqual(readFileSync(path), before);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('review rejects unsupported, escaping and non-text results', () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-review-'));
  try {
    writeFileSync(join(root, 'active.html'), '<script>1</script>');
    writeFileSync(join(root, 'invalid.txt'), Buffer.from([0xc3, 0x28]));
    writeFileSync(join(root, 'binary.txt'), Buffer.from([65, 0, 66]));
    assert.throws(() => readScreenReviewDocument(root, '../outside.txt'), /dentro del proyecto/);
    assert.throws(() => readScreenReviewDocument(root, 'active.html'), /documentos de texto/);
    assert.throws(() => readScreenReviewDocument(root, 'invalid.txt'), /UTF-8/);
    assert.throws(() => readScreenReviewDocument(root, 'binary.txt'), /no es un documento/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('review enforces its size limit without modifying an oversized result', () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-review-'));
  try {
    const content = Buffer.alloc(2 * 1024 * 1024 + 1, 65); const path = join(root, 'large.txt'); writeFileSync(path, content);
    assert.throws(() => readScreenReviewDocument(root, 'large.txt'), /2 MiB/); assert.deepEqual(readFileSync(path), content);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
