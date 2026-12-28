import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PdfViewerError } from '../../packages/contracts/src/pdf-viewer.ts';
import { createSimplePdfBuffer } from '../../packages/core/src/pdf-capability.ts';
import { PdfViewerService } from '../../packages/core/src/pdf-viewer-service.ts';

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

test('E4-3: abre PDF real, busca texto sin regex, anota redactando secretos y promueve extraccion sin alterar original', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'arconte-e43-'));
  try {
    const dataRoot = join(sandbox, 'data');
    const projectRoot = join(sandbox, 'project');
    mkdirSync(dataRoot, { recursive: true });
    mkdirSync(join(projectRoot, 'docs'), { recursive: true });

    const pdfBytes = createSimplePdfBuffer([
      { text: 'Contrato ARCONTE pagina uno objetivo presupuesto' },
      { text: 'Anexo tecnico pagina dos arquitectura presupuesto final' },
    ]);
    const pdfPath = join(projectRoot, 'docs', 'espec.pdf');
    writeFileSync(pdfPath, pdfBytes);
    const originalSha = sha256(pdfBytes);

    const svc = new PdfViewerService(dataRoot);
    const opened = svc.openDocument({
      projectId: 'proj-e43',
      projectRoot,
      relativePath: 'docs/espec.pdf',
    });
    assert.equal(opened.pageCount, 2);
    assert.equal(opened.sha256, originalSha);

    const search = svc.searchDocument({
      projectId: 'proj-e43',
      projectRoot,
      relativePath: 'docs/espec.pdf',
      query: 'PRESUPUESTO',
    });
    assert.equal(search.totalMatches, 2);
    assert.deepEqual(
      search.matches.map(m => m.pageNumber),
      [1, 2],
    );

    const syntheticSecret = ['sk', 'proj', 'supersecreto1234567890abcd'].join('-');
    const ann = svc.addAnnotation({
      projectId: 'proj-e43',
      projectRoot,
      relativePath: 'docs/espec.pdf',
      pageNumber: 2,
      comment: `Revisar presupuesto con ${syntheticSecret}`,
      rect: { x: 0.1, y: 0.2, width: 0.5, height: 0.15 },
      expectedDocumentSha256: originalSha,
    });
    assert.equal(ann.stale, false);
    assert.ok(!ann.comment.includes(syntheticSecret));
    assert.ok(ann.comment.includes('[REDACTED:API_KEY]'));

    const action = svc.promoteAnnotationToAction({
      annotationId: ann.annotationId,
      targetKind: 'extract-pages',
      projectRoot,
      targetOutputRelativePath: 'docs/extracto-p2.pdf',
    });
    assert.equal(action.targetKind, 'extract-pages');
    assert.ok(action.composeResult);
    assert.equal(action.composeResult.pageCount, 1);
    assert.equal(sha256(readFileSync(pdfPath)), originalSha);

    const reopened = new PdfViewerService(dataRoot);
    const viewAfter = reopened.openDocument({
      projectId: 'proj-e43',
      projectRoot,
      relativePath: 'docs/espec.pdf',
    });
    assert.equal(viewAfter.annotations.length, 1);
    assert.equal(viewAfter.annotations[0]?.stale, false);
    assert.equal(viewAfter.actions.length, 1);

    const resolved = reopened.resolveAnnotation({
      annotationId: ann.annotationId,
      note: 'Validado en revision',
    });
    assert.equal(resolved.status, 'resolved');

    // Deriva en disco marca anotaciones previas como stale y bloquea nuevas con expectedDocumentSha256 antiguo
    writeFileSync(pdfPath, createSimplePdfBuffer([{ text: 'Version nueva del PDF' }]));
    const staleView = reopened.openDocument({
      projectId: 'proj-e43',
      projectRoot,
      relativePath: 'docs/espec.pdf',
    });
    assert.equal(staleView.annotations[0]?.stale, true);

    assert.throws(
      () =>
        reopened.addAnnotation({
          projectId: 'proj-e43',
          projectRoot,
          relativePath: 'docs/espec.pdf',
          pageNumber: 1,
          comment: 'Con hash viejo',
          expectedDocumentSha256: originalSha,
        }),
      (err: unknown) => err instanceof PdfViewerError && err.code === 'stale-document',
    );
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('E4-3: rechaza traversal, rutas sensibles, extensiones no PDF y paginas fuera de rango', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'arconte-e43-sec-'));
  try {
    const dataRoot = join(sandbox, 'data');
    const projectRoot = join(sandbox, 'project');
    mkdirSync(dataRoot, { recursive: true });
    mkdirSync(join(projectRoot, '.git'), { recursive: true });
    writeFileSync(join(projectRoot, 'sample.pdf'), createSimplePdfBuffer([{ text: 'Una pagina' }]));
    writeFileSync(join(projectRoot, 'notes.txt'), 'hola');
    writeFileSync(join(projectRoot, '.git', 'secret.pdf'), createSimplePdfBuffer([{ text: 'no' }]));

    const svc = new PdfViewerService(dataRoot);
    assert.throws(
      () => svc.openDocument({ projectId: 'p', projectRoot, relativePath: '../outside.pdf' }),
      (err: unknown) => err instanceof PdfViewerError && err.code === 'path-rejected',
    );
    assert.throws(
      () => svc.openDocument({ projectId: 'p', projectRoot, relativePath: '.git/secret.pdf' }),
      (err: unknown) => err instanceof PdfViewerError && err.code === 'path-rejected',
    );
    assert.throws(
      () => svc.openDocument({ projectId: 'p', projectRoot, relativePath: 'notes.txt' }),
      (err: unknown) => err instanceof PdfViewerError && err.code === 'path-rejected',
    );
    assert.throws(
      () =>
        svc.addAnnotation({
          projectId: 'p',
          projectRoot,
          relativePath: 'sample.pdf',
          pageNumber: 3,
          comment: 'Fuera',
        }),
      (err: unknown) => err instanceof PdfViewerError && err.code === 'invalid-input',
    );
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});
