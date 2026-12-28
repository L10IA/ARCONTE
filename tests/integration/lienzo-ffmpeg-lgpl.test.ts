import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { LienzoDocument } from '../../packages/contracts/src/lienzo.ts';
import { buildLienzoFfmpegRenderPlan, ForgeFfmpegError, renderLienzoVideoWithFfmpeg, resolveForgeFfmpegPath, verifyFfmpegLgplBinary, verifyFfmpegLgplVersionOutput, type ForgeFfmpegExec } from '../../packages/core/src/forge-ffmpeg-service.ts';

const cleanVersion = 'ffmpeg version 7.1\nconfiguration: --enable-libvpx --disable-gpl\n';
const doc: LienzoDocument = {
  schemaVersion: 1, id: 'demo', projectId: 'project', name: 'Demo', revision: 2, lastActor: 'user',
  viewport: { panX: 0, panY: 0, zoom: 1, gridSize: 10, snapToGrid: false },
  frames: [], nodes: [], tokens: [], tracks: [{ id: 'video', kind: 'video', name: 'Video' }],
  clips: [{ id: 'clip', trackId: 'video', label: 'Clip', startSec: 0, durationSec: 2, assetRelativePath: 'assets/video.mp4' }],
  canUndo: false, canRedo: false, createdAt: '', updatedAt: '',
};

function hasCode(code: string) {
  return (error: unknown) => error instanceof ForgeFfmpegError && error.code === code;
}

test('FFmpeg exige salida de versión sin GPL ni nonfree', async () => {
  for (const output of ['ffmpeg version 7.1\nconfiguration: --enable-gpl', 'ffmpeg version 7.1\nconfiguration: --enable-nonfree', 'sin versión']) {
    assert.throws(() => verifyFfmpegLgplVersionOutput(output), hasCode('license-denied'));
  }
  assert.deepEqual(verifyFfmpegLgplVersionOutput(cleanVersion), { version: '7.1', license: 'LGPL' });
  const exec: ForgeFfmpegExec = (file, args, options, callback) => {
    assert.equal(file, 'ffmpeg');
    assert.deepEqual(args, ['-version']);
    assert.equal(options.shell, false);
    callback(null, cleanVersion, '');
  };
  assert.equal((await verifyFfmpegLgplBinary('ffmpeg', exec)).version, '7.1');
});

test('el plan rechaza rutas peligrosas y líneas de tiempo inválidas', () => {
  const root = mkdtempSync(join(tmpdir(), 'lienzo-ffmpeg-'));
  try {
    for (const asset of ['concat:a|b', 'https://example.invalid/a', '../secreto', 'assets/../a', 'C:\\secreto', '\\\\servidor\\archivo', '.git/config', 'file:video']) {
      const unsafeDoc = { ...doc, clips: [{ ...doc.clips[0]!, assetRelativePath: asset }] };
      assert.throws(() => buildLienzoFfmpegRenderPlan(unsafeDoc, { projectRoot: root, format: 'mp4' }), hasCode('unsafe-path'), asset);
    }
    assert.throws(() => buildLienzoFfmpegRenderPlan({ ...doc, clips: [{ ...doc.clips[0]!, trackId: 'missing' }] }, { projectRoot: root, format: 'mp4' }), hasCode('invalid-timeline'));
    assert.throws(() => buildLienzoFfmpegRenderPlan({ ...doc, id: '../escape' }, { projectRoot: root, format: 'mp4' }), hasCode('unsafe-path'));
    const plan = buildLienzoFfmpegRenderPlan(doc, { projectRoot: root, format: 'mp4', width: 321, height: 9999, fps: 80 });
    assert.deepEqual([plan.width, plan.height, plan.fps, plan.durationSec], [320, 1080, 60, 2]);
    if (process.platform !== 'win32') {
      symlinkSync(root, join(root, 'link'), 'dir');
      assert.throws(() => buildLienzoFfmpegRenderPlan({ ...doc, clips: [{ ...doc.clips[0]!, assetRelativePath: 'link/video.mp4' }] }, { projectRoot: root, format: 'mp4' }), hasCode('unsafe-path'));
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('renderiza MP4 y WebM sin red con ejecutor simulado', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lienzo-ffmpeg-'));
  try {
    const dataRoot = join(root, 'data');
    const projectRoot = join(root, 'project');
    const binary = join(dataRoot, 'forge', 'tools', 'ffmpeg-lgpl', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
    mkdirSync(join(dataRoot, 'forge', 'tools', 'ffmpeg-lgpl'), { recursive: true });
    mkdirSync(projectRoot);
    writeFileSync(binary, 'simulado');
    assert.equal(resolveForgeFfmpegPath(dataRoot, {}), binary);
    const content = Buffer.from('video simulado');
    const expectedHash = createHash('sha256').update(content).digest('hex');
    const calls: string[][] = [];
    const exec: ForgeFfmpegExec = (file, args, options, callback) => {
      assert.equal(file, binary);
      assert.equal(options.shell, false);
      assert.ok(options.timeout && options.timeout <= 120_000);
      calls.push(args);
      if (args[0] === '-version') callback(null, cleanVersion, '');
      else {
        assert.equal(args[args.indexOf('-protocol_whitelist') + 1], 'file');
        assert.ok(!args.includes('libx264') && !args.includes('libx265'));
        writeFileSync(args.at(-1)!, content);
        callback(null, '', '');
      }
    };
    for (const format of ['mp4', 'webm'] as const) {
      const result = await renderLienzoVideoWithFfmpeg({ dataRoot, projectRoot, doc, format, execImpl: exec });
      assert.equal(result.relativePath, `assets/lienzo/renders/lienzo-demo-r2.${format}`);
      assert.equal(result.sha256, expectedHash);
      assert.equal(result.sizeBytes, content.length);
      assert.equal(result.license, 'LGPL');
      assert.equal(result.ffmpegVersion, '7.1');
      assert.equal(calls.at(-1)![calls.at(-1)!.indexOf('-c:v') + 1], format === 'mp4' ? 'mpeg4' : 'libvpx');
    }
    assert.equal(calls.length, 4);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
