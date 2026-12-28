import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { LienzoError } from '../../packages/contracts/src/lienzo.ts';
import { encodePngFromRgba } from '../../packages/core/src/image-capability.ts';
import { LienzoService } from '../../packages/core/src/lienzo-service.ts';
import { composeLocalizedRetouchPng, executeLocalizedImageRetouch, hashUnmaskedPixels, validateRetouchMaskPng } from '../../packages/core/src/lienzo-retouch.ts';

const png = (pixels: number[]) => encodePngFromRgba(Buffer.from(pixels), 4, 4, 85);
const source = png(Array.from({ length: 64 }, (_, i) => (i * 13) % 256));
const patch = png(Array.from({ length: 64 }, (_, i) => (255 - i * 3) % 256));
const mask = (values: number[]) => png(values.flatMap(v => [255, 255, 255, v]));
const sha = (buffer: Buffer) => createHash('sha256').update(buffer).digest('hex');
const errorCode = (code: string) => (error: unknown) => error instanceof LienzoError && error.code === code;

test('dos zonas se componen localmente y el historial recupera la imagen original', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lienzo-l3a-'));
  try {
    const a = mask([255, 128, ...Array(14).fill(0)]), b = mask([0, 0, 255, 128, ...Array(12).fill(0)]);
    const first = composeLocalizedRetouchPng(source, a, patch);
    const second = composeLocalizedRetouchPng(first.buffer, b, patch);
    const ma = validateRetouchMaskPng(a, 4, 4).maskBytes, mb = validateRetouchMaskPng(b, 4, 4).maskBytes;
    assert.equal(hashUnmaskedPixels(source, ma), hashUnmaskedPixels(first.buffer, ma));
    assert.equal(hashUnmaskedPixels(first.buffer, mb), hashUnmaskedPixels(second.buffer, mb));
    const combined = Buffer.from(ma.map((v, i) => Math.max(v, mb[i]!)));
    assert.equal(hashUnmaskedPixels(source, combined), hashUnmaskedPixels(second.buffer, combined));
    assert.deepEqual(second.buffer.subarray(0, 8), source.subarray(0, 8));
    const service = new LienzoService(root);
    const doc = await service.createDocument({ projectId: 'p', name: 'Imagen' });
    const apply = (operations: Parameters<LienzoService['applyOperations']>[0]['operations']) => service.applyOperations({ projectId: 'p', documentId: doc.id, actor: 'user', operations });
    await apply([{ type: 'add-node', node: { id: 'img', frameId: null, kind: 'image', name: 'Imagen', x: 0, y: 0, width: 40, height: 40, imageRelativePath: 'original.png', imageSha256: sha(source) } }]);
    const operation = await executeLocalizedImageRetouch({ projectRoot: root, resultRelativePath: 'assets/one.png', nodeId: 'img', sourceBuffer: source, maskBuffer: a, instruction: 'Retocar la primera zona', dataLeavesDevice: false, provider: async () => patch });
    assert.deepEqual(readFileSync(join(root, 'assets/one.png')), first.buffer);
    const updated = await apply([operation]);
    assert.equal(updated.nodes[0]!.originalImageSha256, sha(source));
    const restored = await service.undo('p', doc.id, 'user');
    assert.equal(restored.nodes[0]!.imageSha256, sha(source));
    assert.equal(restored.nodes[0]!.imageRelativePath, 'original.png');
    assert.equal(restored.nodes[0]!.originalImageSha256, undefined);
    const other = await executeLocalizedImageRetouch({ projectRoot: root, resultRelativePath: 'assets/two.png', nodeId: 'img', sourceBuffer: source, maskBuffer: b, instruction: 'Retocar la segunda zona', dataLeavesDevice: false, provider: async () => patch });
    assert.equal((await apply([other])).nodes[0]!.originalImageSha256, sha(source));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('rechaza máscaras vacías, excesivas, con dimensiones incorrectas o sin firma PNG', () => {
  for (const bad of [mask(Array(16).fill(0)), mask(Array(16).fill(255)), Buffer.from('not a png')]) assert.throws(() => validateRetouchMaskPng(bad, 4, 4), errorCode('invalid-input'));
  assert.throws(() => validateRetouchMaskPng(mask([255, ...Array(15).fill(0)]), 3, 4), errorCode('invalid-input'));
  assert.throws(() => composeLocalizedRetouchPng(source, mask([255, ...Array(15).fill(0)]), Buffer.from('bad')), errorCode('invalid-input'));
});

test('bloquea datos privados y facturación sin consentimiento antes del proveedor', async () => {
  let calls = 0;
  const root = mkdtempSync(join(tmpdir(), 'lienzo-l3a-'));
  try {
    const base = { projectRoot: root, resultRelativePath: 'result.png', nodeId: 'img', sourceBuffer: source, maskBuffer: mask([255, ...Array(15).fill(0)]), instruction: 'Mejorar imagen', dataLeavesDevice: true, provider: async () => { calls++; return patch; } };
    await assert.rejects(() => executeLocalizedImageRetouch({ ...base, instruction: 'Contactar a alguien@example.com' }), errorCode('invalid-input'));
    await assert.rejects(() => executeLocalizedImageRetouch({ ...base, pinNotes: ['password=secret123'] }), errorCode('invalid-input'));
    await assert.rejects(() => executeLocalizedImageRetouch(base), errorCode('consent-required'));
    assert.equal(calls, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
