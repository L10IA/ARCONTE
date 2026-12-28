import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ForgeService } from '../../packages/core/src/forge-service.ts';
import { createSolidPngBuffer, inspectImageBuffer } from '../../packages/core/src/image-capability.ts';
import { createSimplePdfBuffer, inspectPdfFile } from '../../packages/core/src/pdf-capability.ts';

function sha256(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

test('FORJA M5 aplica ciclo completo: bloqueo sin aprobar, sandbox desechable, aprobacion ligada a hash, ejecucion UI/agente, deshabilitar y rollback', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-forge-lifecycle-'));
  try {
    const dataRoot = join(root, 'data');
    const projectRoot = join(root, 'project');
    mkdirSync(projectRoot, { recursive: true });

    const samplePdf = join(projectRoot, 'origen.pdf');
    writeFileSync(samplePdf, createSimplePdfBuffer([{ text: 'Contrato inicial', widthPt: 612, heightPt: 792 }]));

    const service = new ForgeService({ dataRoot });
    const initial = await service.getSnapshot();
    const pdfCap = initial.capabilities.find(c => c.id === 'pdf-composer');
    assert.ok(pdfCap);
    assert.equal(pdfCap.status, 'draft');

    // No se puede activar ni ejecutar antes del sandbox + aprobacion
    await assert.rejects(
      () => service.approveAndActivate({ capabilityId: 'pdf-composer', approvedBy: 'usuario-local' }),
      /sandbox/i,
    );
    await assert.rejects(
      () => service.inspectPdf({ path: samplePdf, projectRoot, actor: 'agent' }),
      /sandbox|activarse/i,
    );

    // Origen untrusted nunca puede aprobarse
    await service.requestCapability({
      capabilityId: 'pdf-composer',
      sourceKind: 'imported-untrusted',
      version: '1.0.0-imported',
    });
    const { result: untrustedSandbox } = await service.runSandboxTests('pdf-composer');
    assert.equal(untrustedSandbox.passed, true);
    assert.equal(untrustedSandbox.cleanedUp, true);
    assert.equal(existsSync(untrustedSandbox.sandboxDir), false);
    await assert.rejects(
      () => service.approveAndActivate({ capabilityId: 'pdf-composer' }),
      /imported-untrusted/i,
    );

    // Solicitud legitima v1.0.0 -> sandbox -> aprobacion ligada a hash -> activo
    await service.requestCapability({
      capabilityId: 'pdf-composer',
      sourceKind: 'user-request',
      version: '1.0.0',
      originNote: 'Activacion solicitada por usuario',
    });
    const sb1 = await service.runSandboxTests('pdf-composer');
    assert.equal(sb1.result.passed, true);
    await service.approveAndActivate({ capabilityId: 'pdf-composer', approvedBy: 'usuario-local' });

    const inspected = await service.inspectPdf({ path: samplePdf, projectRoot, actor: 'agent' });
    assert.equal(inspected.pageCount, 1);

    // Nueva version 1.1.0 aprobada y luego rollback hacia 1.0.0
    await service.requestCapability({
      capabilityId: 'pdf-composer',
      sourceKind: 'user-request',
      version: '1.1.0',
      description: 'Compositor PDF v1.1.0 extendido',
    });
    // Cambio de hash bloquea ejecucion hasta aprobar v1.1.0
    await assert.rejects(
      () => service.inspectPdf({ path: samplePdf, projectRoot, actor: 'user' }),
      /Bloqueado/,
    );
    await service.runSandboxTests('pdf-composer');
    await service.approveAndActivate({ capabilityId: 'pdf-composer', approvedBy: 'usuario-local' });

    // Si el hash guardado en disco se altera, FORJA lo detecta y bloquea
    const stateRaw = JSON.parse(readFileSync(service.statePath, 'utf8'));
    const entry = stateRaw.capabilities.find((c: { id: string }) => c.id === 'pdf-composer');
    entry.packageSha256 = '0'.repeat(64);
    writeFileSync(service.statePath, JSON.stringify(stateRaw, null, 2));
    await assert.rejects(
      () => service.inspectPdf({ path: samplePdf, projectRoot, actor: 'agent' }),
      /Bloqueado/,
    );

    // Rollback a v1.0.0 vuelve a dejar operativa la version aprobada previa
    const afterRollback = await service.rollbackCapability({
      capabilityId: 'pdf-composer',
      targetVersion: '1.0.0',
    });
    const rolled = afterRollback.capabilities.find(c => c.id === 'pdf-composer')!;
    assert.equal(rolled.activeVersion, '1.0.0');
    assert.equal(rolled.status, 'active');

    // Deshabilitar detiene de inmediato tanto UI como agentes
    await service.disableCapability({ capabilityId: 'pdf-composer', reason: 'Pausa operativa' });
    await assert.rejects(
      () => service.inspectPdf({ path: samplePdf, projectRoot, actor: 'agent' }),
      /Bloqueado/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('pdf-composer combina, extrae y reordena paginas base 1 preservando texto, MediaBox, rotacion y SHA-256 original', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-forge-pdf-'));
  try {
    const dataRoot = join(root, 'data');
    const projectRoot = join(root, 'docs');
    mkdirSync(projectRoot, { recursive: true });

    const docA = join(projectRoot, 'anexo-a.pdf');
    const docB = join(projectRoot, 'anexo-b.pdf');
    writeFileSync(
      docA,
      createSimplePdfBuffer([
        { text: 'Portada A', widthPt: 612, heightPt: 792, rotate: 90 },
        { text: 'Detalle A2', widthPt: 612, heightPt: 792, rotate: 180 },
      ]),
    );
    writeFileSync(
      docB,
      createSimplePdfBuffer([{ text: 'Anexo B A4', widthPt: 595, heightPt: 842, rotate: 270 }]),
    );

    const hashA = sha256(docA);
    const hashB = sha256(docB);

    const service = new ForgeService({ dataRoot });
    await service.runSandboxTests('pdf-composer');
    await service.approveAndActivate({ capabilityId: 'pdf-composer', approvedBy: 'usuario-local' });

    const mergedPath = join(projectRoot, 'combinado.pdf');
    const mergeRes = await service.composePdf({
      operation: 'merge',
      inputPaths: [docA, docB],
      outputPath: mergedPath,
      projectRoot,
      actor: 'user',
    });
    assert.equal(mergeRes.pageCount, 3);
    assert.deepEqual(mergeRes.preservedRotations, [90, 180, 270]);
    assert.equal(sha256(docA), hashA);
    assert.equal(sha256(docB), hashB);

    const extractedPath = join(projectRoot, 'extracto.pdf');
    const extractRes = await service.composePdf({
      operation: 'extract',
      inputPaths: [mergedPath],
      outputPath: extractedPath,
      pages: [3, 1],
      projectRoot,
      actor: 'agent',
    });
    assert.equal(extractRes.pageCount, 2);
    const inspectedExtract = inspectPdfFile({ path: extractedPath, projectRoot });
    assert.equal(inspectedExtract.pages[0]?.widthPt, 595);
    assert.equal(inspectedExtract.pages[0]?.rotate, 270);
    assert.ok(inspectedExtract.pages[0]?.textPreview.includes('Anexo B A4'));
    assert.equal(inspectedExtract.pages[1]?.rotate, 90);
    assert.ok(inspectedExtract.pages[1]?.textPreview.includes('Portada A'));

    const reorderedPath = join(projectRoot, 'reordenado.pdf');
    const reorderRes = await service.composePdf({
      operation: 'reorder',
      inputPaths: [mergedPath],
      outputPath: reorderedPath,
      pages: [2, 3, 1],
      projectRoot,
      actor: 'user',
    });
    assert.equal(reorderRes.pageCount, 3);
    const inspectedReorder = inspectPdfFile({ path: reorderedPath, projectRoot });
    assert.ok(inspectedReorder.pages[0]?.textPreview.includes('Detalle A2'));
    assert.equal(inspectedReorder.pages[0]?.rotate, 180);

    // No permite sobrescribir entrada ni salir de projectRoot ni usar paginas 0 o > N
    await assert.rejects(
      () =>
        service.composePdf({
          operation: 'extract',
          inputPaths: [docA],
          outputPath: docA,
          pages: [1],
          projectRoot,
        }),
      /sobrescribir/,
    );
    await assert.rejects(
      () =>
        service.composePdf({
          operation: 'extract',
          inputPaths: [docA],
          outputPath: join(projectRoot, '..', 'escape.pdf'),
          pages: [1],
          projectRoot,
        }),
      /dentro del proyecto/,
    );
    await assert.rejects(
      () =>
        service.composePdf({
          operation: 'reorder',
          inputPaths: [docA],
          outputPath: join(projectRoot, 'mal.pdf'),
          pages: [1, 1],
          projectRoot,
        }),
      /exactamente una vez/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('image-optimizer previsualiza, redimensiona proporcionalmente, maneja transparencia en JPEG, convierte a PNG/JPEG/WebP y preserva SHA-256 original', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-forge-img-'));
  try {
    const dataRoot = join(root, 'data');
    const projectRoot = join(root, 'assets');
    mkdirSync(projectRoot, { recursive: true });

    const srcPath = join(projectRoot, 'logo-alpha.png');
    writeFileSync(srcPath, createSolidPngBuffer(64, 32, [34, 110, 210, 128]));
    const originalHash = sha256(srcPath);

    const service = new ForgeService({ dataRoot });
    await service.runSandboxTests('image-optimizer');
    await service.approveAndActivate({ capabilityId: 'image-optimizer', approvedBy: 'usuario-local' });

    const preview = await service.previewImage({
      inputPath: srcPath,
      targetFormat: 'jpeg',
      maxWidth: 32,
      quality: 75,
      backgroundHex: '#faf9f5',
      projectRoot,
      actor: 'user',
    });
    assert.equal(preview.targetWidth, 32);
    assert.equal(preview.targetHeight, 16);
    assert.equal(preview.alphaFlattened, true);
    assert.ok(preview.originalDataUrl.startsWith('data:image/png;base64,'));
    assert.ok(preview.previewDataUrl.startsWith('data:image/jpeg;base64,'));
    assert.ok(preview.warnings.some(w => w.includes('canal alfa')));

    const jpgOut = join(projectRoot, 'logo.jpg');
    const jpgResult = await service.optimizeImage({
      inputPath: srcPath,
      outputPath: jpgOut,
      targetFormat: 'jpeg',
      maxWidth: 32,
      quality: 75,
      backgroundHex: '#faf9f5',
      projectRoot,
      actor: 'agent',
    });
    assert.equal(jpgResult.inputUnchanged, true);
    assert.equal(sha256(srcPath), originalHash);
    const metaJpg = inspectImageBuffer(readFileSync(jpgOut), jpgOut);
    assert.equal(metaJpg.format, 'jpeg');
    assert.equal(metaJpg.width, 32);
    assert.equal(metaJpg.height, 16);
    assert.equal(metaJpg.hasAlpha, false);

    const webpOut = join(projectRoot, 'logo.webp');
    await service.optimizeImage({
      inputPath: srcPath,
      outputPath: webpOut,
      targetFormat: 'webp',
      maxWidth: 32,
      quality: 85,
      projectRoot,
      actor: 'user',
    });
    const metaWebp = inspectImageBuffer(readFileSync(webpOut), webpOut);
    assert.equal(metaWebp.format, 'webp');
    assert.equal(metaWebp.width, 32);
    assert.equal(metaWebp.height, 16);

    const pngOut = join(projectRoot, 'logo-small.png');
    await service.optimizeImage({
      inputPath: srcPath,
      outputPath: pngOut,
      targetFormat: 'png',
      maxHeight: 16,
      quality: 60,
      projectRoot,
      actor: 'user',
    });
    const metaPng = inspectImageBuffer(readFileSync(pngOut), pngOut);
    assert.equal(metaPng.format, 'png');
    assert.equal(metaPng.width, 32);
    assert.equal(metaPng.height, 16);
    assert.equal(metaPng.hasAlpha, true);
    assert.equal(sha256(srcPath), originalHash);

    await assert.rejects(
      () => service.inspectImage({ path: '\\\\servidor\\compartido\\secreto.png', actor: 'user' }),
      /UNC|dispositivo/i,
    );
    await assert.rejects(
      () => service.inspectImage({ path: 'C:\\Users\\demo\\.ssh\\clave.png', actor: 'user' }),
      /protegidos|credenciales/i,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
