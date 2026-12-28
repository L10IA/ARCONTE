import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { ProjectEditorService } from '../../packages/core/src/project-editor-service.ts';

const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

function harness(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'arconte-rev-gov-editor-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataRoot = join(root, 'data');
  const projectRoot = join(root, 'project');
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(projectRoot, { recursive: true });
  let tick = 0;
  const service = new ProjectEditorService(dataRoot, {
    resolveProjectRoot: id => (id === 'p' ? projectRoot : null),
    now: () => new Date(Date.UTC(2026, 11, 8, 12, 0, tick++)),
  });
  return { projectRoot, service };
}

test('revisión 2026-12-08 · el editor conserva el BOM y restaura el original byte a byte', async t => {
  const { projectRoot, service } = harness(t);
  const file = join(projectRoot, 'bom.txt');
  const original = Buffer.concat([BOM, Buffer.from('línea uno\nlínea dos\n', 'utf8')]);
  writeFileSync(file, original);

  const opened = await service.openDocument({ projectId: 'p', relativePath: 'bom.txt' });
  assert.equal(opened.content, 'línea uno\nlínea dos\n', 'el contenido se entrega sin BOM');
  assert.equal(opened.sha256, sha256(original));

  const saved = await service.saveDocument({
    projectId: 'p', relativePath: 'bom.txt', content: 'línea uno\nlínea cambiada\n', expectedBaseSha256: opened.sha256,
  });
  const onDisk = readFileSync(file);
  assert.deepEqual(onDisk, Buffer.concat([BOM, Buffer.from('línea uno\nlínea cambiada\n', 'utf8')]), 'el BOM se conserva al guardar');
  assert.equal(saved.document.sha256, sha256(onDisk), 'la huella devuelta es la del archivo en disco');
  assert.equal(saved.document.byteSize, onDisk.byteLength);
  assert.equal(saved.document.content, 'línea uno\nlínea cambiada\n');

  // La versión inicial (el original con BOM) se puede restaurar y queda idéntica.
  const history = await service.listHistory({ projectId: 'p', relativePath: 'bom.txt' });
  const baseline = history.find(entry => entry.author === 'disk');
  assert.ok(baseline, 'debe existir la versión inicial previa al primer guardado');
  assert.equal(baseline.nextSha256, sha256(original));
  assert.equal(baseline.byteSize, original.byteLength);
  const restored = await service.restoreVersion({
    projectId: 'p', relativePath: 'bom.txt', versionId: baseline.versionId, expectedCurrentSha256: saved.document.sha256,
  });
  assert.deepEqual(readFileSync(file), original);
  assert.equal(restored.document.sha256, sha256(original));

  // Un segundo guardado encadena con la huella devuelta.
  const again = await service.saveDocument({
    projectId: 'p', relativePath: 'bom.txt', content: 'otra\n', expectedBaseSha256: restored.document.sha256,
  });
  assert.deepEqual(readFileSync(file), Buffer.concat([BOM, Buffer.from('otra\n', 'utf8')]));
  assert.equal(again.document.sha256, sha256(readFileSync(file)));
});

test('revisión 2026-12-08 · guardar un archivo CRLF desde contenido LF no reescribe los fines de línea', async t => {
  const { projectRoot, service } = harness(t);
  const file = join(projectRoot, 'crlf.md');
  const original = Buffer.from('# Título\r\n\r\nuno\r\ndos\r\n', 'utf8');
  writeFileSync(file, original);
  const opened = await service.openDocument({ projectId: 'p', relativePath: 'crlf.md' });

  // El área de texto de la interfaz normaliza a LF.
  const edited = opened.content.replace(/\r\n/g, '\n').replace('dos', 'tres');
  const saved = await service.saveDocument({
    projectId: 'p', relativePath: 'crlf.md', content: edited, expectedBaseSha256: opened.sha256,
  });
  assert.equal(readFileSync(file, 'utf8'), '# Título\r\n\r\nuno\r\ntres\r\n');
  assert.equal(saved.document.content, '# Título\r\n\r\nuno\r\ntres\r\n');
  assert.equal(saved.document.sha256, sha256(readFileSync(file)));
  assert.equal(saved.diff.addedLines, 1, 'solo cambia la línea editada');
  assert.equal(saved.diff.removedLines, 1);

  // Restaurar el original devuelve exactamente sus bytes.
  const baseline = (await service.listHistory({ projectId: 'p', relativePath: 'crlf.md' })).find(entry => entry.author === 'disk')!;
  await service.restoreVersion({
    projectId: 'p', relativePath: 'crlf.md', versionId: baseline.versionId, expectedCurrentSha256: saved.document.sha256,
  });
  assert.deepEqual(readFileSync(file), original);

  // Un archivo LF y uno nuevo se escriben tal cual; un contenido que ya trae CRLF no se toca.
  const lf = join(projectRoot, 'lf.txt');
  writeFileSync(lf, 'a\nb\n', 'utf8');
  const lfOpened = await service.openDocument({ projectId: 'p', relativePath: 'lf.txt' });
  await service.saveDocument({ projectId: 'p', relativePath: 'lf.txt', content: 'a\nc\n', expectedBaseSha256: lfOpened.sha256 });
  assert.equal(readFileSync(lf, 'utf8'), 'a\nc\n');
  await service.saveDocument({ projectId: 'p', relativePath: 'nuevo.txt', content: 'x\ny\n', expectedBaseSha256: null });
  assert.equal(readFileSync(join(projectRoot, 'nuevo.txt'), 'utf8'), 'x\ny\n');
  const crlfNow = await service.openDocument({ projectId: 'p', relativePath: 'crlf.md' });
  await service.saveDocument({
    projectId: 'p', relativePath: 'crlf.md', content: 'ya\r\ncon\r\ncrlf\r\n', expectedBaseSha256: crlfNow.sha256,
  });
  assert.equal(readFileSync(file, 'utf8'), 'ya\r\ncon\r\ncrlf\r\n');
});
