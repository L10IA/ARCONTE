import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { OfficeDocumentError } from '../../packages/contracts/src/office-document.ts';
import {
  createMinimalOfficeBuffer,
  OfficeDocumentService,
} from '../../packages/core/src/office-document-service.ts';

test('E4-8: abre, modifica y guarda .docx, .xlsx y .pptx conservando partes intactas byte a byte y declarando limites', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'arconte-e48-'));
  try {
    const dataRoot = join(sandbox, 'data');
    const projectRoot = join(sandbox, 'project');
    mkdirSync(dataRoot, { recursive: true });
    mkdirSync(join(projectRoot, 'docs'), { recursive: true });

    const docxPath = join(projectRoot, 'docs', 'informe.docx');
    const xlsxPath = join(projectRoot, 'docs', 'tabla.xlsx');
    const pptxPath = join(projectRoot, 'docs', 'deck.pptx');

    writeFileSync(
      docxPath,
      createMinimalOfficeBuffer('docx', {
        paragraphs: ['Primer parrafo', 'Segundo parrafo'],
        extraPart: { name: 'word/styles.xml', content: '<w:styles><w:style w:type="paragraph"/></w:styles>' },
      }),
    );
    writeFileSync(
      xlsxPath,
      createMinimalOfficeBuffer('xlsx', {
        cells: { A1: 'Concepto', B1: '100' },
        extraPart: { name: 'xl/styles.xml', content: '<styleSheet/>' },
      }),
    );
    writeFileSync(
      pptxPath,
      createMinimalOfficeBuffer('pptx', {
        slides: [['Titulo Inicial', 'Subtitulo']],
        extraPart: { name: 'ppt/theme/theme1.xml', content: '<a:theme name="Office"/>' },
      }),
    );

    const svc = new OfficeDocumentService(dataRoot);
    assert.equal(svc.getFidelityMatrix().length, 3);

    // DOCX round-trip
    const docOpen = svc.openDocument({ projectId: 'proj-e48', projectRoot, relativePath: 'docs/informe.docx' });
    assert.equal(docOpen.content.format, 'docx');
    const stylesHashBefore = docOpen.partHashes['word/styles.xml'];
    const docSave = svc.applyEditsAndSave({
      projectId: 'proj-e48',
      projectRoot,
      relativePath: 'docs/informe.docx',
      expectedSha256: docOpen.sha256,
      operations: [
        { kind: 'docx-replace-paragraph', paragraphIndex: 1, text: 'Segundo actualizado & <verificado>' },
        { kind: 'docx-append-paragraph', text: 'Tercer parrafo nuevo' },
      ],
    });
    assert.equal(docSave.roundTripVerified, true);
    assert.ok(docSave.preservedUntouchedParts >= 2);
    const docReopen = svc.openDocument({ projectId: 'proj-e48', projectRoot, relativePath: 'docs/informe.docx' });
    assert.equal(docReopen.partHashes['word/styles.xml'], stylesHashBefore);
    assert.equal(docReopen.content.format, 'docx');
    if (docReopen.content.format === 'docx') {
      assert.deepEqual(docReopen.content.paragraphs, [
        'Primer parrafo',
        'Segundo actualizado & <verificado>',
        'Tercer parrafo nuevo',
      ]);
    }

    // XLSX round-trip
    const xlsOpen = svc.openDocument({ projectId: 'proj-e48', projectRoot, relativePath: 'docs/tabla.xlsx' });
    const xlsSave = svc.applyEditsAndSave({
      projectId: 'proj-e48',
      projectRoot,
      relativePath: 'docs/tabla.xlsx',
      expectedSha256: xlsOpen.sha256,
      operations: [
        { kind: 'xlsx-set-cell', sheetIndex: 0, cellRef: 'B1', value: '250' },
        { kind: 'xlsx-set-cell', sheetIndex: 0, cellRef: 'C2', value: 'Aprobado' },
      ],
    });
    assert.equal(xlsSave.roundTripVerified, true);
    const xlsReopen = svc.openDocument({ projectId: 'proj-e48', projectRoot, relativePath: 'docs/tabla.xlsx' });
    assert.equal(xlsReopen.partHashes['xl/styles.xml'], xlsOpen.partHashes['xl/styles.xml']);
    if (xlsReopen.content.format === 'xlsx') {
      assert.equal(xlsReopen.content.sheets[0]?.cells['A1'], 'Concepto');
      assert.equal(xlsReopen.content.sheets[0]?.cells['B1'], '250');
      assert.equal(xlsReopen.content.sheets[0]?.cells['C2'], 'Aprobado');
    }

    // PPTX round-trip
    const pptOpen = svc.openDocument({ projectId: 'proj-e48', projectRoot, relativePath: 'docs/deck.pptx' });
    const pptSave = svc.applyEditsAndSave({
      projectId: 'proj-e48',
      projectRoot,
      relativePath: 'docs/deck.pptx',
      expectedSha256: pptOpen.sha256,
      operations: [{ kind: 'pptx-replace-text', slideNumber: 1, textIndex: 0, text: 'Titulo Final 1.0' }],
    });
    assert.equal(pptSave.roundTripVerified, true);
    const pptReopen = svc.openDocument({ projectId: 'proj-e48', projectRoot, relativePath: 'docs/deck.pptx' });
    assert.equal(pptReopen.partHashes['ppt/theme/theme1.xml'], pptOpen.partHashes['ppt/theme/theme1.xml']);
    if (pptReopen.content.format === 'pptx') {
      assert.deepEqual(pptReopen.content.slides[0]?.texts, ['Titulo Final 1.0', 'Subtitulo']);
    }

    assert.equal(new OfficeDocumentService(dataRoot).listSaves('proj-e48').length, 3);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('E4-8: rechaza macros (.docm), deriva de sha256, paquetes corruptos y rutas fuera de raiz', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'arconte-e48-sec-'));
  try {
    const dataRoot = join(sandbox, 'data');
    const projectRoot = join(sandbox, 'project');
    mkdirSync(dataRoot, { recursive: true });
    mkdirSync(projectRoot, { recursive: true });
    writeFileSync(join(projectRoot, 'macro.docm'), createMinimalOfficeBuffer('docx'));
    writeFileSync(join(projectRoot, 'bad.docx'), Buffer.from('not-a-zip'));
    writeFileSync(join(projectRoot, 'ok.docx'), createMinimalOfficeBuffer('docx'));

    const svc = new OfficeDocumentService(dataRoot);
    assert.throws(
      () => svc.openDocument({ projectId: 'p', projectRoot, relativePath: 'macro.docm' }),
      (err: unknown) => err instanceof OfficeDocumentError && err.code === 'unsupported-format',
    );
    assert.throws(
      () => svc.openDocument({ projectId: 'p', projectRoot, relativePath: 'bad.docx' }),
      (err: unknown) => err instanceof OfficeDocumentError && err.code === 'corrupt-package',
    );
    assert.throws(
      () => svc.openDocument({ projectId: 'p', projectRoot, relativePath: '../escape.docx' }),
      (err: unknown) => err instanceof OfficeDocumentError && err.code === 'path-rejected',
    );
    assert.throws(
      () =>
        svc.applyEditsAndSave({
          projectId: 'p',
          projectRoot,
          relativePath: 'ok.docx',
          expectedSha256: '0'.repeat(64),
          operations: [{ kind: 'docx-append-paragraph', text: 'x' }],
        }),
      (err: unknown) => err instanceof OfficeDocumentError && err.code === 'stale-document',
    );
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});
