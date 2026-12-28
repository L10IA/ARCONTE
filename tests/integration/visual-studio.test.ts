import { createTestSymlink } from '../fixtures/symlink-helpers.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { deflateSync } from 'node:zlib';
import {
  VisualStudioError,
  computeWcagContrastRatio,
  visualStudioLimits,
} from '../../packages/contracts/src/visual-studio.ts';
import { VisualStudioService } from '../../packages/core/src/visual-studio-service.ts';

const sha256 = (value: Buffer | string): string =>
  createHash('sha256').update(value).digest('hex');

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, 'ascii');
  const body = Buffer.concat([tag, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function createSolidPngBuffer(
  width: number,
  height: number,
  rgba: readonly [number, number, number, number] = [20, 80, 160, 255],
): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter None
    for (let x = 0; x < width; x++) {
      const px = rowStart + 1 + x * 4;
      raw[px] = rgba[0];
      raw[px + 1] = rgba[1];
      raw[px + 2] = rgba[2];
      raw[px + 3] = rgba[3];
    }
  }
  const idat = deflateSync(raw);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function createMinimalVp8lWebp(width: number, height: number, hasAlpha = true): Buffer {
  const vp8lPayload = Buffer.alloc(8, 0);
  vp8lPayload[0] = 0x2f;
  const packed =
    ((width - 1) & 0x3fff) |
    (((height - 1) & 0x3fff) << 14) |
    ((hasAlpha ? 1 : 0) << 28);
  vp8lPayload.writeUInt32LE(packed >>> 0, 1);

  const chunkHeader = Buffer.alloc(8);
  chunkHeader.write('VP8L', 0, 'ascii');
  chunkHeader.writeUInt32LE(vp8lPayload.length, 4);

  const webpTag = Buffer.from('WEBP', 'ascii');
  const riffSize = webpTag.length + chunkHeader.length + vp8lPayload.length;
  const riffHeader = Buffer.alloc(8);
  riffHeader.write('RIFF', 0, 'ascii');
  riffHeader.writeUInt32LE(riffSize, 4);

  return Buffer.concat([riffHeader, webpTag, chunkHeader, vp8lPayload]);
}

function createWorkspace(t: TestContext): {
  base: string;
  dataRoot: string;
  projectRoot: string;
  cleanRoot: string;
  outsideDir: string;
  projectId: string;
  cleanProjectId: string;
} {
  const root = resolve(tmpdir());
  const base = mkdtempSync(join(root, 'arconte-visual-studio-test-'));
  t.after(() => {
    assert.equal(dirname(resolve(base)), root);
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const dataRoot = join(base, 'data');
  const projectRoot = join(base, 'project-visual');
  const cleanRoot = join(base, 'project-clean');
  const outsideDir = join(base, 'outside');
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(join(projectRoot, 'assets'), { recursive: true });
  mkdirSync(join(projectRoot, 'web'), { recursive: true });
  mkdirSync(join(cleanRoot, 'web'), { recursive: true });
  mkdirSync(outsideDir, { recursive: true });

  return {
    base,
    dataRoot,
    projectRoot,
    cleanRoot,
    outsideDir,
    projectId: 'proj-visual',
    cleanProjectId: 'proj-clean',
  };
}

test('Fase 2C #6 galería, versionado SHA-256, filtros de seguridad y estado honesto', async t => {
  const w = createWorkspace(t);
  let codexAvailable = false;
  let tick = 0;

  const service = new VisualStudioService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'Visual', root: w.projectRoot }],
    checkCodexAvailability: () => codexAvailable,
    now: () => new Date(Date.UTC(2026, 10, 23, 12, 0, tick++)),
  });

  const initialSnap = await service.getSnapshot(w.projectId);
  assert.equal(initialSnap.delegatedImageGenerationStatus.usesBilledApi, false);
  assert.equal(initialSnap.delegatedImageGenerationStatus.status, 'unavailable');

  codexAvailable = true;
  const availableSnap = await service.getSnapshot(w.projectId);
  assert.equal(availableSnap.delegatedImageGenerationStatus.usesBilledApi, false);
  assert.equal(availableSnap.delegatedImageGenerationStatus.status, 'available-via-codex-desktop');

  const pngV1 = createSolidPngBuffer(24, 16, [12, 44, 88, 255]);
  const pngV1Path = join(w.projectRoot, 'assets', 'hero.png');
  writeFileSync(pngV1Path, pngV1);

  const webpBuf = createMinimalVp8lWebp(32, 20, true);
  writeFileSync(join(w.projectRoot, 'assets', 'badge.webp'), webpBuf);
  writeFileSync(join(w.projectRoot, 'assets', 'vector.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  writeFileSync(join(w.projectRoot, 'assets', 'corrupt.png'), Buffer.from('not-a-real-png'));

  const scan = await service.scanProjectImages({ projectId: w.projectId });
  assert.equal(scan.scannedFiles, 3);
  assert.equal(scan.newAssets, 2);
  assert.equal(scan.newVersions, 0);
  assert.equal(scan.assets.length, 2);
  assert.equal(scan.skippedFiles.length, 1);
  assert.ok(scan.skippedFiles.some(s => s.relativePath === 'assets/corrupt.png'));

  const heroAsset = scan.assets.find(a => a.relativePath === 'assets/hero.png')!;
  assert.equal(heroAsset.width, 24);
  assert.equal(heroAsset.height, 16);
  assert.equal(heroAsset.format, 'png');
  assert.equal(heroAsset.hasAlpha, true);
  assert.equal(heroAsset.currentVersion, 1);
  assert.equal(heroAsset.currentSha256, sha256(pngV1));

  // Persistencia metadata-only: jamás almacena blobs/base64 en JSON.
  const rawState = readFileSync(join(w.dataRoot, 'visual-studio', 'visual-studio-v1.json'), 'utf8');
  assert.equal(rawState.includes('data:image'), false);
  assert.equal(rawState.includes('iVBORw0KGgo'), false);

  // Deduplicación idempotente cuando el contenido no cambia.
  const dedup = await service.registerImageVersion({
    projectId: w.projectId,
    relativePath: 'assets/hero.png',
    provenance: 'user:recheck',
  });
  assert.equal(dedup.deduplicated, true);
  assert.equal(dedup.version.version, 1);

  // Nueva versión con contenido distinto enlaza parentVersion y parentSha256.
  const pngV2 = createSolidPngBuffer(48, 32, [200, 30, 30, 255]);
  writeFileSync(pngV1Path, pngV2);
  const v2Reg = await service.registerImageVersion({
    projectId: w.projectId,
    relativePath: 'assets/hero.png',
    provenance: 'codex-desktop:iter-2',
    notes: 'Ampliado a 48x32',
  });
  assert.equal(v2Reg.deduplicated, false);
  assert.equal(v2Reg.asset.currentVersion, 2);
  assert.equal(v2Reg.version.version, 2);
  assert.equal(v2Reg.version.parentVersion, 1);
  assert.equal(v2Reg.version.parentSha256, sha256(pngV1));
  assert.equal(v2Reg.asset.versions.length, 2);

  // Guardias de seguridad: prohíbe projectRoot en input, traversal .., UNC y archivos > maxImageBytes.
  await assert.rejects(
    () =>
      service.scanProjectImages({
        projectId: w.projectId,
        projectRoot: w.outsideDir,
      } as unknown as { projectId: string }),
    (err: unknown) => err instanceof VisualStudioError && err.code === 'unsafe-source',
  );
  await assert.rejects(
    () =>
      service.registerImageVersion({
        projectId: w.projectId,
        relativePath: '../outside/escape.png',
        provenance: 'test',
      }),
    (err: unknown) => err instanceof VisualStudioError && err.code === 'unsafe-source',
  );
  await assert.rejects(
    () =>
      service.registerImageVersion({
        projectId: w.projectId,
        relativePath: '\\\\server\\share\\hero.png',
        provenance: 'test',
      }),
    (err: unknown) => err instanceof VisualStudioError && err.code === 'unsafe-source',
  );
  await assert.rejects(
    () =>
      service.registerImageVersion({
        projectId: w.projectId,
        relativePath: 'assets/vector.svg',
        provenance: 'test',
      }),
    (err: unknown) => err instanceof VisualStudioError && err.code === 'unsupported-format',
  );

  // Archivo oversize (> 40 MB) rechazado fail-closed antes de decodificar.
  const oversizePath = join(w.projectRoot, 'assets', 'oversize.png');
  writeFileSync(oversizePath, pngV1);
  truncateSync(oversizePath, visualStudioLimits.maxImageBytes + 1);
  await assert.rejects(
    () =>
      service.registerImageVersion({
        projectId: w.projectId,
        relativePath: 'assets/oversize.png',
        provenance: 'test',
      }),
    (err: unknown) => err instanceof VisualStudioError && err.code === 'payload-too-large',
  );
  rmSync(oversizePath, { force: true });

  // Symlink rechazado (si el SO/permisos permiten crear symlink; en caso contrario se omite ese check puntual).
  const outsidePng = join(w.outsideDir, 'ext.png');
  writeFileSync(outsidePng, pngV1);
  const linkedPng = join(w.projectRoot, 'assets', 'link.png');
  await t.test('rechaza una imagen enlazada', async linkTest => {
    if (!createTestSymlink(linkTest, outsidePng, linkedPng, 'file')) return;
    await assert.rejects(
      () =>
        service.registerImageVersion({
          projectId: w.projectId,
          relativePath: 'assets/link.png',
          provenance: 'test',
        }),
      (err: unknown) => err instanceof VisualStudioError && err.code === 'unsafe-source',
    );
  });

  // Fallback a workspace-v1.json (AcpWorkspaceStore) cuando no se pasa getProjects.
  const fallbackDataRoot = join(w.base, 'fallback-data');
  mkdirSync(join(fallbackDataRoot, 'acp'), { recursive: true });
  writeFileSync(
    join(fallbackDataRoot, 'acp', 'workspace-v1.json'),
    JSON.stringify({
      format: 'arconte-acp-workspace',
      version: 1,
      projects: [
        {
          id: 'ws-1',
          name: 'Fallback',
          root: w.projectRoot,
          createdAt: '2026-11-23T12:00:00.000Z',
          requestedModel: null,
          confirmedModel: null,
          agentVersion: null,
          executablePath: null,
          preferences: {},
        },
      ],
      tasks: [],
    }),
    'utf8',
  );
  const fallbackService = new VisualStudioService(fallbackDataRoot);
  const fallbackScan = await fallbackService.scanProjectImages({ projectId: 'ws-1' });
  assert.ok(fallbackScan.assets.some(a => a.relativePath === 'assets/hero.png'));
});

test('Fase 2C #4 anotaciones visuales, marcado stale por SHA-256, resolve/reopen y límites', async t => {
  const w = createWorkspace(t);
  const service = new VisualStudioService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'Visual', root: w.projectRoot }],
  });

  const pngV1 = createSolidPngBuffer(40, 40, [10, 20, 30, 255]);
  const v1Sha = sha256(pngV1);
  const heroPath = join(w.projectRoot, 'assets', 'panel.png');
  writeFileSync(heroPath, pngV1);
  await service.registerImageVersion({
    projectId: w.projectId,
    relativePath: 'assets/panel.png',
    provenance: 'user:v1',
  });

  const pagePath = join(w.projectRoot, 'web', 'index.html');
  writeFileSync(pagePath, '<html lang="es"><body><h1>Panel</h1></body></html>', 'utf8');

  // Validaciones de límites de entrada.
  await assert.rejects(
    () =>
      service.addAnnotation({
        projectId: w.projectId,
        targetKind: 'image',
        targetRef: 'assets/panel.png',
        assetSha256: v1Sha,
        xPct: 105,
        yPct: 50,
        author: 'usuario-local',
        comment: 'Fuera de rango',
        severity: 'warning',
      }),
    (err: unknown) => err instanceof VisualStudioError && err.code === 'invalid-input',
  );
  await assert.rejects(
    () =>
      service.addAnnotation({
        projectId: w.projectId,
        targetKind: 'image',
        targetRef: 'assets/panel.png',
        assetSha256: v1Sha,
        xPct: 20,
        yPct: 30,
        author: 'usuario-local',
        comment: 'a'.repeat(visualStudioLimits.maxCommentChars + 1),
        severity: 'info',
      }),
    (err: unknown) => err instanceof VisualStudioError && err.code === 'invalid-input',
  );

  // Anotación anclada a v1 de imagen y otra a página HTML.
  const snap1 = await service.addAnnotation({
    projectId: w.projectId,
    targetKind: 'image',
    targetRef: 'assets/panel.png',
    assetSha256: v1Sha,
    xPct: 25.5,
    yPct: 75.25,
    author: 'usuario-local',
    comment: 'Ajustar contraste del icono en v1',
    severity: 'warning',
  });
  const imgAnn = snap1.annotations[0]!;
  assert.equal(imgAnn.stale, false);
  assert.equal(imgAnn.status, 'open');

  const snap2 = await service.addAnnotation({
    projectId: w.projectId,
    targetKind: 'page',
    targetRef: 'web/index.html',
    xPct: 50,
    yPct: 12,
    author: 'usuario-local',
    comment: 'Revisar jerarquía visual del header',
    severity: 'info',
  });
  const pageAnn = snap2.annotations.find(a => a.targetKind === 'page')!;
  assert.equal(pageAnn.stale, false);
  assert.equal(pageAnn.assetSha256, sha256('<html lang="es"><body><h1>Panel</h1></body></html>'));

  // Cambia la imagen a v2 -> anotación sobre v1 pasa a stale=true; anotación v2 tiene stale=false.
  const pngV2 = createSolidPngBuffer(60, 60, [250, 250, 250, 255]);
  writeFileSync(heroPath, pngV2);
  await service.registerImageVersion({
    projectId: w.projectId,
    relativePath: 'assets/panel.png',
    provenance: 'user:v2',
  });

  // Cambia también web/index.html -> anotación de página pasa a stale=true.
  writeFileSync(pagePath, '<html lang="es"><body><h1>Panel v2</h1></body></html>', 'utf8');

  const afterChanges = await service.getSnapshot(w.projectId);
  assert.equal(afterChanges.annotations.find(a => a.id === imgAnn.id)!.stale, true);
  assert.equal(afterChanges.annotations.find(a => a.id === pageAnn.id)!.stale, true);

  // Resolver y reabrir anotación.
  const resolvedSnap = await service.resolveAnnotation({
    annotationId: imgAnn.id,
    resolvedBy: 'claude-code',
    resolutionNote: 'Corregido en v2',
  });
  const resolved = resolvedSnap.annotations.find(a => a.id === imgAnn.id)!;
  assert.equal(resolved.status, 'resolved');
  assert.equal(resolved.resolvedBy, 'claude-code');
  assert.equal(resolved.resolutionNote, 'Corregido en v2');
  assert.ok(resolved.resolvedAt);

  const reopenedSnap = await service.reopenAnnotation({ annotationId: imgAnn.id });
  const reopened = reopenedSnap.annotations.find(a => a.id === imgAnn.id)!;
  assert.equal(reopened.status, 'open');
  assert.equal(reopened.resolvedAt, null);
  assert.equal(reopened.resolvedBy, null);

  // Límite de 200 anotaciones por proyecto.
  const bulkProject = 'proj-bulk';
  const bulkRoot = join(w.base, 'bulk-proj');
  mkdirSync(join(bulkRoot, 'assets'), { recursive: true });
  writeFileSync(join(bulkRoot, 'assets', 'dot.png'), pngV1);
  const bulkService = new VisualStudioService(w.dataRoot, {
    getProjects: () => [{ id: bulkProject, name: 'Bulk', root: bulkRoot }],
  });
  await bulkService.registerImageVersion({
    projectId: bulkProject,
    relativePath: 'assets/dot.png',
    provenance: 'bulk',
  });
  for (let i = 0; i < visualStudioLimits.maxAnnotationsPerProject; i++) {
    await bulkService.addAnnotation({
      projectId: bulkProject,
      targetKind: 'image',
      targetRef: 'assets/dot.png',
      xPct: 10,
      yPct: 10,
      author: 'tester',
      comment: `Nota ${i}`,
      severity: 'info',
    });
  }
  await assert.rejects(
    () =>
      bulkService.addAnnotation({
        projectId: bulkProject,
        targetKind: 'image',
        targetRef: 'assets/dot.png',
        xPct: 10,
        yPct: 10,
        author: 'tester',
        comment: 'Nota 201',
        severity: 'info',
      }),
    (err: unknown) => err instanceof VisualStudioError && err.code === 'limit-exceeded',
  );
});

test('Fase 2C #12 contraste WCAG 2.1 exacto y auditoría visual/accesibilidad honesta', async t => {
  const blackWhite = computeWcagContrastRatio('#000000', '#ffffff');
  assert.equal(blackWhite.ratio, 21);
  assert.equal(blackWhite.aaNormal, true);
  assert.equal(blackWhite.aaaNormal, true);

  const passAa = computeWcagContrastRatio('#767676', '#ffffff');
  assert.ok(passAa.ratio >= 4.54 && passAa.ratio <= 4.55);
  assert.equal(passAa.aaNormal, true);
  assert.equal(passAa.aaaNormal, false);

  const failAa = computeWcagContrastRatio('#777777', '#ffffff');
  assert.ok(failAa.ratio >= 4.46 && failAa.ratio <= 4.48);
  assert.equal(failAa.aaNormal, false);
  assert.equal(failAa.aaLarge, true);

  const w = createWorkspace(t);
  const emptyProjectId = 'proj-empty';
  const emptyRoot = join(w.base, 'empty-root');
  mkdirSync(emptyRoot, { recursive: true });

  const service = new VisualStudioService(w.dataRoot, {
    getProjects: () => [
      { id: w.projectId, name: 'Visual', root: w.projectRoot },
      { id: w.cleanProjectId, name: 'Clean', root: w.cleanRoot },
      { id: emptyProjectId, name: 'Empty', root: emptyRoot },
    ],
  });

  // Proyecto sin archivos auditables ni pares -> 'no-targets'.
  const noTargets = await service.runVisualA11yAudit({ projectId: emptyProjectId });
  assert.equal(noTargets.status, 'no-targets');

  // Proyecto con fallos variados y fondo gradiente indeterminable.
  writeFileSync(
    join(w.projectRoot, 'web', 'bad.html'),
    [
      '<html>',
      '<body>',
      '  <h1>Encabezado 1</h1>',
      '  <h3>Salto a H3</h3>',
      '  <img src="../assets/wide.png">',
      '  <button></button>',
      '  <input type="text" placeholder="Sin label">',
      '</body>',
      '</html>',
    ].join('\n'),
    'utf8',
  );
  writeFileSync(
    join(w.projectRoot, 'web', 'styles.css'),
    [
      '@keyframes pulse { from { opacity: 0.4; } to { opacity: 1; } }',
      '.card { animation: pulse 1s infinite; color: #777777; background: #ffffff; }',
      '.banner { color: var(--fg); background: linear-gradient(90deg, #111111, #222222); }',
    ].join('\n'),
    'utf8',
  );
  // Imagen > 4096px de ancho (comprime muy pequeño en PNG) para disparar image-oversize-weight.
  writeFileSync(
    join(w.projectRoot, 'assets', 'wide.png'),
    createSolidPngBuffer(4200, 4, [0, 0, 0, 255]),
  );

  const report = await service.runVisualA11yAudit({
    projectId: w.projectId,
    colorPairs: [
      { label: 'gris-bajo', foreground: '#777777', background: '#ffffff' },
      { label: 'gradiente', foreground: '#000000', background: 'linear-gradient(#ffffff, #eeeeee)' },
    ],
  });
  assert.equal(report.status, 'needs-fixes');
  assert.ok(report.counts.errors >= 1);
  assert.ok(report.counts.undeterminable >= 1);
  const rules = new Set(report.findings.map(f => f.ruleId));
  for (const expectedRule of [
    'missing-lang-attr',
    'heading-order-skip',
    'img-missing-alt',
    'button-empty-label',
    'input-missing-label',
    'missing-reduced-motion',
    'wcag-contrast-fail',
    'wcag-contrast-undeterminable',
    'image-oversize-weight',
  ] as const) {
    assert.ok(rules.has(expectedRule), `Debe reportar la regla ${expectedRule}`);
  }

  // Proyecto limpio con HTML accesible y reduced-motion -> 'pass', y solo pair indeterminable -> 'undeterminable'.
  writeFileSync(
    join(w.cleanRoot, 'web', 'good.html'),
    [
      '<html lang="es">',
      '<body>',
      '  <h1>Inicio</h1>',
      '  <h2>Subsección</h2>',
      '  <img src="hero.png" alt="Diagrama principal">',
      '  <button aria-label="Guardar cambios">Guardar</button>',
      '  <label for="email">Correo</label>',
      '  <input id="email" type="email">',
      '</body>',
      '</html>',
    ].join('\n'),
    'utf8',
  );
  writeFileSync(
    join(w.cleanRoot, 'web', 'clean.css'),
    '@media (prefers-reduced-motion: reduce) { * { animation: none; } }\n.btn { color: #000000; background-color: #ffffff; }\n',
    'utf8',
  );

  const passReport = await service.runVisualA11yAudit({
    projectId: w.cleanProjectId,
    colorPairs: [{ foreground: '#000000', background: '#ffffff' }],
  });
  assert.equal(passReport.status, 'pass');
  assert.equal(passReport.findings.length, 0);

  const undeterminableReport = await service.runVisualA11yAudit({
    projectId: w.cleanProjectId,
    colorPairs: [{ foreground: 'var(--brand)', background: 'url(/bg.png)' }],
  });
  assert.equal(undeterminableReport.status, 'undeterminable');
  assert.ok(undeterminableReport.counts.undeterminable >= 1);
});

test('Fase 2C serialización concurrente withLock y persistencia entre instancias', async t => {
  const w = createWorkspace(t);
  const makeService = () =>
    new VisualStudioService(w.dataRoot, {
      getProjects: () => [{ id: w.projectId, name: 'Visual', root: w.projectRoot }],
    });

  const serviceA = makeService();
  const png = createSolidPngBuffer(16, 16, [0, 128, 255, 255]);
  writeFileSync(join(w.projectRoot, 'assets', 'logo.png'), png);
  await serviceA.registerImageVersion({
    projectId: w.projectId,
    relativePath: 'assets/logo.png',
    provenance: 'user:init',
  });

  // 10 anotaciones en paralelo no deben pisarse al persistir JSON en disco.
  await Promise.all(
    Array.from({ length: 10 }, (_, idx) =>
      serviceA.addAnnotation({
        projectId: w.projectId,
        targetKind: 'image',
        targetRef: 'assets/logo.png',
        xPct: idx * 5,
        yPct: 40,
        author: `user-${idx}`,
        comment: `Comentario concurrente #${idx}`,
        severity: 'info',
      }),
    ),
  );

  const serviceB = makeService();
  const reloaded = await serviceB.getSnapshot(w.projectId);
  assert.equal(existsSync(reloaded.statePath), true);
  assert.equal(reloaded.assets.length, 1);
  assert.equal(reloaded.annotations.length, 10);
});

test('Fase 2C remediación: getAssetThumbnail, stale en disco al resolver/borrar, JSX/CSS honesto y no revivir archivados', async t => {
  const w = createWorkspace(t);
  const service = new VisualStudioService(w.dataRoot, {
    getProjects: () => [
      { id: w.projectId, name: 'Visual', root: w.projectRoot },
      { id: w.cleanProjectId, name: 'Clean', root: w.cleanRoot },
    ],
  });

  // 1) getAssetThumbnail redimensiona PNG > maxDimension y rechaza projectRoot/assetId inválido.
  const bigPng = createSolidPngBuffer(640, 320, [10, 120, 220, 255]);
  writeFileSync(join(w.projectRoot, 'assets', 'wide-banner.png'), bigPng);
  const regBig = await service.registerImageVersion({
    projectId: w.projectId,
    relativePath: 'assets/wide-banner.png',
    provenance: 'user:banner',
  });

  const thumb = await service.getAssetThumbnail({
    projectId: w.projectId,
    assetId: regBig.asset.id,
    maxDimension: 160,
  });
  assert.equal(thumb.assetId, regBig.asset.id);
  assert.ok(thumb.dataUrl.startsWith('data:image/'));
  assert.ok(thumb.width <= 160 && thumb.height <= 160);
  assert.equal(thumb.width, 160);
  assert.equal(thumb.height, 80);

  await assert.rejects(
    () =>
      service.getAssetThumbnail({
        projectId: w.projectId,
        assetId: regBig.asset.id,
        projectRoot: w.outsideDir,
      } as unknown as { projectId: string; assetId: string }),
    (err: unknown) => err instanceof VisualStudioError && err.code === 'unsafe-source',
  );
  await assert.rejects(
    () => service.getAssetThumbnail({ projectId: w.projectId, assetId: 'missing-id' }),
    (err: unknown) => err instanceof VisualStudioError && err.code === 'not-found',
  );
  await assert.rejects(
    () => service.getAssetThumbnail({ projectId: w.projectId, assetId: regBig.asset.id, maxDimension: 0 }),
    (err: unknown) => err instanceof VisualStudioError && err.code === 'invalid-input',
  );

  // 2) Refresco real en disco y persistencia de stale tras resolveAnnotation y borrado de archivo.
  const imgAnnSnap = await service.addAnnotation({
    projectId: w.projectId,
    targetKind: 'image',
    targetRef: 'assets/wide-banner.png',
    xPct: 15,
    yPct: 20,
    author: 'usuario-local',
    comment: 'Pin inicial en banner',
    severity: 'warning',
  });
  const bannerAnn = imgAnnSnap.annotations[0]!;
  assert.equal(bannerAnn.stale, false);

  // Modificamos el PNG en disco SIN volver a llamar registerImageVersion y luego resolvemos.
  writeFileSync(join(w.projectRoot, 'assets', 'wide-banner.png'), createSolidPngBuffer(320, 160, [255, 0, 0, 255]));
  const resolvedAfterEdit = await service.resolveAnnotation({
    annotationId: bannerAnn.id,
    resolvedBy: 'codex',
    resolutionNote: 'Revisado tras cambio en disco',
  });
  assert.equal(resolvedAfterEdit.annotations.find(a => a.id === bannerAnn.id)!.stale, true);

  // Al borrar el archivo en disco, reabrir mantiene y persiste stale=true, y getSnapshot reporta asset-missing en auditoría.
  rmSync(join(w.projectRoot, 'assets', 'wide-banner.png'));
  const reopenedDeleted = await service.reopenAnnotation({ annotationId: bannerAnn.id });
  assert.equal(reopenedDeleted.annotations.find(a => a.id === bannerAnn.id)!.stale, true);

  const reloadedAfterDelete = new VisualStudioService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'Visual', root: w.projectRoot }],
  });
  const persistedSnap = await reloadedAfterDelete.getSnapshot(w.projectId);
  assert.equal(persistedSnap.annotations.find(a => a.id === bannerAnn.id)!.stale, true);

  const missingAssetAudit = await service.runVisualA11yAudit({ projectId: w.projectId });
  assert.ok(
    missingAssetAudit.findings.some(
      f => f.ruleId === 'asset-missing' && f.severity === 'undeterminable',
    ),
  );

  // 3) JSX con onLoad={() => ok()} no se trunca; {...props} marca undeterminable sin error falso; CSS var(--x) -> undeterminable.
  writeFileSync(
    join(w.cleanRoot, 'web', 'Widget.tsx'),
    [
      'export const Widget = (props: Record<string, unknown>) => (',
      '  <section>',
      '    <img src="ok.png" onLoad={() => console.log("ok")} alt="Vista segura" />',
      '    <img src="spread.png" onLoad={() => ok()} {...props} />',
      '    <button onClick={() => ok()} aria-label="Guardar">Guardar</button>',
      '    <button {...props} />',
      '  </section>',
      ');',
    ].join('\n'),
    'utf8',
  );
  writeFileSync(
    join(w.cleanRoot, 'web', 'theme.css'),
    '.card { color: var(--x); background-color: #ffffff; }\n',
    'utf8',
  );
  // Archivo > maxAuditFileBytes -> 'file-too-large' (undeterminable), y archivo binario -> 'audit-target-unreadable' (undeterminable).
  const hugeHtmlPath = join(w.cleanRoot, 'web', 'huge.html');
  writeFileSync(hugeHtmlPath, '<html lang="es"><body></body></html>', 'utf8');
  truncateSync(hugeHtmlPath, visualStudioLimits.maxAuditFileBytes + 128);
  writeFileSync(join(w.cleanRoot, 'web', 'binary.html'), Buffer.from([0x3c, 0x00, 0x3e]));

  const jsxAudit = await service.runVisualA11yAudit({ projectId: w.cleanProjectId });
  assert.equal(jsxAudit.status, 'undeterminable');
  assert.equal(jsxAudit.counts.errors, 0);
  assert.equal(jsxAudit.counts.warnings, 0);
  assert.ok(jsxAudit.findings.some(f => f.ruleId === 'img-missing-alt' && f.severity === 'undeterminable'));
  assert.ok(jsxAudit.findings.some(f => f.ruleId === 'button-empty-label' && f.severity === 'undeterminable'));
  assert.ok(jsxAudit.findings.some(f => f.ruleId === 'wcag-contrast-undeterminable' && f.severity === 'undeterminable'));
  assert.ok(jsxAudit.findings.some(f => f.ruleId === 'file-too-large' && f.severity === 'undeterminable'));
  assert.ok(jsxAudit.findings.some(f => f.ruleId === 'audit-target-unreadable' && f.severity === 'undeterminable'));

  // 4) Validación runtime de colorPairs inválidos -> VisualStudioError('invalid-input').
  await assert.rejects(
    () =>
      service.runVisualA11yAudit({
        projectId: w.cleanProjectId,
        colorPairs: 'not-an-array' as unknown as [],
      }),
    (err: unknown) => err instanceof VisualStudioError && err.code === 'invalid-input',
  );
  await assert.rejects(
    () =>
      service.runVisualA11yAudit({
        projectId: w.cleanProjectId,
        colorPairs: [{ foreground: 123 as unknown as string, background: '#ffffff' }],
      }),
    (err: unknown) => err instanceof VisualStudioError && err.code === 'invalid-input',
  );

  // 5) No revivir proyectos archivados cuando getProjects está definido pero omite el proyecto.
  const archivedDataRoot = join(w.base, 'archived-data');
  mkdirSync(join(archivedDataRoot, 'acp'), { recursive: true });
  writeFileSync(
    join(archivedDataRoot, 'acp', 'workspace-v1.json'),
    JSON.stringify({
      format: 'arconte-acp-workspace',
      version: 1,
      projects: [
        {
          id: 'archived-ws',
          name: 'Archived',
          root: w.projectRoot,
          createdAt: '2026-11-23T12:00:00.000Z',
          requestedModel: null,
          confirmedModel: null,
          agentVersion: null,
          executablePath: null,
          preferences: {},
        },
      ],
      tasks: [],
    }),
    'utf8',
  );
  const activeOnlyService = new VisualStudioService(archivedDataRoot, {
    getProjects: () => [],
  });
  await assert.rejects(
    () => activeOnlyService.scanProjectImages({ projectId: 'archived-ws' }),
    (err: unknown) => err instanceof VisualStudioError && err.code === 'project-not-found',
  );

  // 6) Validación estricta por elemento en loadState() -> 'incompatible-store'.
  const corruptDataRoot = join(w.base, 'corrupt-store-data');
  mkdirSync(join(corruptDataRoot, 'visual-studio'), { recursive: true });
  writeFileSync(
    join(corruptDataRoot, 'visual-studio', 'visual-studio-v1.json'),
    JSON.stringify({
      format: 'arconte-visual-studio',
      version: 1,
      updatedAt: null,
      assets: [{ id: 'bad-asset-missing-fields' }],
      annotations: [],
      audits: [],
    }),
    'utf8',
  );
  const corruptService = new VisualStudioService(corruptDataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'Visual', root: w.projectRoot }],
  });
  await assert.rejects(
    () => corruptService.getSnapshot(w.projectId),
    (err: unknown) => err instanceof VisualStudioError && err.code === 'incompatible-store',
  );
});
