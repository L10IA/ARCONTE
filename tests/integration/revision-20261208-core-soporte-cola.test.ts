import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { SupportBundleService } from '../../packages/core/src/support-bundle-service.ts';

function makeWorkspace(t: TestContext) {
  const sysTmp = resolve(tmpdir());
  const base = mkdtempSync(join(sysTmp, 'arconte-rev1208-soporte-'));
  t.after(() => {
    assert.equal(dirname(resolve(base)), sysTmp);
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const dataRoot = join(base, 'data');
  const exportDir = join(base, 'exports');
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(exportDir, { recursive: true });
  return { dataRoot, exportDir };
}

test('revisión 20261208 · la vista previa de soporte conserva la cola de un registro JSONL mayor que el tope de lectura', async t => {
  const w = makeWorkspace(t);
  const service = new SupportBundleService(w.dataRoot);
  await service.recordLog({ level: 'info', source: 'rev1208', message: 'entrada-inicial' });

  // Se escribe directo en el registro activo para superar los 4 MiB de lectura sin pasar por la
  // rotación. Cada línea mide ~1 KiB; con «é» al principio del relleno, el corte de la ventana
  // puede caer en mitad de un carácter multibyte y esa línea partida debe descartarse entera.
  const logPath = join(service.logsDir, 'arconte-support.jsonl');
  const filler = 'é'.repeat(480);
  const total = 6000;
  let chunk = '';
  for (let i = 0; i < total; i++) {
    chunk += `${JSON.stringify({
      timestamp: '2026-12-08T00:00:00.000Z',
      level: 'info',
      source: 'rev1208',
      message: `entrada-${String(i).padStart(5, '0')}`,
      metadata: { filler },
    })}\n`;
    if (chunk.length > 256 * 1024) {
      appendFileSync(logPath, chunk, 'utf8');
      chunk = '';
    }
  }
  appendFileSync(logPath, chunk, 'utf8');
  assert.ok(statSync(logPath).size > 4 * 1024 * 1024, 'el registro debe superar el tope de lectura');

  const preview = await service.previewSupportBundle({
    outputPath: join(w.exportDir, 'soporte.json'),
    includeSections: ['logs'],
  });

  const messages = preview.logExcerpt.map(entry => entry.message);
  assert.equal(messages.at(-1), `entrada-${String(total - 1).padStart(5, '0')}`, 'la entrada más reciente debe estar');
  assert.ok(!messages.includes('entrada-inicial'), 'la cabeza del registro queda fuera de la ventana');
  assert.ok(!messages.includes('entrada-00000'));
  assert.ok(
    preview.warnings.some(w2 => /excedió 4 MiB/.test(w2) && /más recientes/.test(w2)),
    `debe avisar del truncado: ${JSON.stringify(preview.warnings)}`,
  );
  assert.ok(
    !preview.warnings.some(w2 => /no analizable/.test(w2)),
    `la primera línea partida se descarta sin aviso de análisis: ${JSON.stringify(preview.warnings)}`,
  );
});

test('revisión 20261208 · un registro JSONL por debajo del tope se lee completo', async t => {
  const w = makeWorkspace(t);
  const service = new SupportBundleService(w.dataRoot);
  await service.recordLog({ level: 'info', source: 'rev1208', message: 'primera' });
  await service.recordLog({ level: 'info', source: 'rev1208', message: 'segunda' });
  const preview = await service.previewSupportBundle({
    outputPath: join(w.exportDir, 'soporte.json'),
    includeSections: ['logs'],
  });
  const messages = preview.logExcerpt.map(entry => entry.message);
  assert.deepEqual(messages, ['primera', 'segunda']);
  assert.ok(!preview.warnings.some(w2 => /excedió 4 MiB/.test(w2)));
});
