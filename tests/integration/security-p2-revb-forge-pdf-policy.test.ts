import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import type { IpcMain } from 'electron';
import { composePdfFiles, createSimplePdfBuffer, inspectPdfFile, rewritePdfTextWithDeps, scanPdfObjects } from '../../packages/core/src/pdf-capability.ts';
import { PolicyBrokerService } from '../../packages/core/src/policy-broker-service.ts';
import { registerPolicy } from '../../apps/desktop/src/main/governance/policy.ts';

test('el escaneo PDF adversarial y las referencias largas terminan rápido con salida exacta', () => {
  const streamPayload = '1 endstreamX '.repeat(14_000);
  const longRefs = `${'1 '.repeat(90_000)}Rfoo`;
  const t1 = performance.now();
  const r1 = scanPdfObjects(Buffer.from(`${'1 '.repeat(90_000)}objX`, 'latin1'));
  assert.ok(performance.now() - t1 < 500, 'caso objX excedió 500 ms');
  assert.equal(r1.objects.size, 0);

  const t2 = performance.now();
  const r2 = scanPdfObjects(Buffer.from(`1 0 obj\n<< >>\nstream\n${streamPayload}\nendstream\nendobj`, 'latin1'));
  assert.ok(performance.now() - t2 < 500, 'caso endstreamX excedió 500 ms');
  assert.equal(r2.objects.get(1)?.stream?.toString('latin1'), streamPayload);

  const t3 = performance.now();
  const r3 = rewritePdfTextWithDeps(longRefs, id => id, false);
  assert.ok(performance.now() - t3 < 500, 'caso Rfoo excedió 500 ms');
  assert.equal(r3, longRefs);

  // Casos borde: comentario % antes de obj, \r\n + /Length indirecto, literales con octal y delimitadores ] ) > sin espacio.
  const edged = scanPdfObjects(
    Buffer.from(
      '% 99 0 obj comentario falso\r\n1 0 obj\r\n<< /Length 2 0 R >>\r\nstream\r\nBT (\\101 %no comentario) Tj ET\r\nendstream\r\nendobj\r\n2 0 obj\r\n27\r\nendobj\r\n',
      'latin1',
    ),
  );
  assert.equal(edged.objects.has(99), false);
  assert.equal(edged.objects.get(1)?.stream?.toString('latin1'), 'BT (\\101 %no comentario) Tj ET');

  const rewritten = rewritePdfTextWithDeps('[(texto)4 0 R << /A 1 >>5 0 R] /1 0 R % 6 0 R\n', id => id + 10, false);
  assert.equal(rewritten, '[(texto)14 0 R << /A 1 >>15 0 R] /1 0 R % 6 0 R\n');
});

test('composición PDF conserva páginas, texto y escapes octales tras relectura', () => {
  const root = mkdtempSync(join(tmpdir(), 'pdf-revb-'));
  try {
    const input = join(root, 'input.pdf');
    const output = join(root, 'output.pdf');
    writeFileSync(input, createSimplePdfBuffer([{ text: 'Primera' }, { text: 'Segunda', rotate: 90 }]));
    const result = composePdfFiles({ operation: 'reorder', inputPaths: [input], outputPath: output, pages: [2, 1], projectRoot: root });
    const inspected = inspectPdfFile({ path: output, projectRoot: root });
    assert.equal(result.pageCount, 2);
    assert.equal(inspected.pages.length, 2);
    assert.match(inspected.pages[0]!.textPreview, /Segunda/);
    assert.equal(inspected.pages[0]!.rotate, 90);
    assert.match(inspected.pages[1]!.textPreview, /Primera/);
    assert.ok(result.inputReceipts[0]!.unchanged);

    // Verifica decodificación octal literal (\101 => 'A') sin cortar el literal.
    const octalPdf = join(root, 'octal.pdf');
    writeFileSync(
      octalPdf,
      Buffer.from(
        '%PDF-1.4\n' +
        '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n' +
        '2 0 obj\n<< /Type /Pages /Count 1 /Kids [3 0 R] >>\nendobj\n' +
        '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>\nendobj\n' +
        '4 0 obj\n<< /Length 14 >>\nstream\nBT (\\101B) Tj ET\nendstream\nendobj\n' +
        'trailer\n<< /Size 5 /Root 1 0 R >>\n',
        'latin1',
      ),
    );
    const octalInspected = inspectPdfFile({ path: octalPdf, projectRoot: root });
    assert.equal(octalInspected.pages[0]?.textPreview, 'AB');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('el broker rechaza autoaprobación y veredictos inválidos sin guardar cambios', async () => {
  const root = mkdtempSync(join(tmpdir(), 'policy-revb-'));
  try {
    const broker = new PolicyBrokerService(root);
    const input = { projectId: 'p', title: 'Cambio', plannerAgent: 'antigravity', implementerAgent: 'codex', reviewerAgent: 'claude-code' } as const;
    await assert.rejects(broker.createWorkflow({ ...input, reviewerAgent: 'codex' }), /revisor.*distinto.*implementador.*autoaprobación/i);
    const created = await broker.createWorkflow(input);
    const workflowId = created.workflows[0]!.id;
    const tracked = join(root, 'tracked.txt');
    writeFileSync(tracked, 'evidencia');
    await broker.recordImplementation({ workflowId, trackedFilePaths: [tracked] });
    const original = readFileSync(broker.statePath, 'utf8');
    await assert.rejects(broker.verifyAndReviewWorkflow({ workflowId, verdict: 'other' as never }), /veredicto.*inválido/i);
    assert.equal(readFileSync(broker.statePath, 'utf8'), original);
    const state = JSON.parse(original);
    state.workflows[0].reviewerAgent = state.workflows[0].implementerAgent;
    const tampered = JSON.stringify(state);
    writeFileSync(broker.statePath, tampered);
    await assert.rejects(broker.verifyAndReviewWorkflow({ workflowId, verdict: 'approved' }), /revisor.*distinto.*implementador.*autoaprobación/i);
    assert.equal(readFileSync(broker.statePath, 'utf8'), tampered);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('IPC de permisos valida remitente antes del servicio y bloquea prototipos peligrosos', async () => {
  let listener: Parameters<IpcMain['handle']>[1] | undefined;
  let touched = 0;
  const policy = new Proxy({} as PolicyBrokerService, { get() { touched++; throw new Error('servicio tocado'); } });
  const ipc = { handle: (_channel: string, callback: Parameters<IpcMain['handle']>[1]) => { listener = callback; } };
  registerPolicy(() => { throw new Error('remitente rechazado'); }, policy, ipc);
  await assert.rejects(async () => listener!({} as never, 'getSnapshot', {}), /remitente rechazado/);
  assert.equal(touched, 0);
  registerPolicy(() => {}, policy, ipc);
  for (const value of [new Date(), Object.create({ inherited: true }), ...['__proto__', 'constructor', 'prototype'].map(key => ({ nested: Object.defineProperty({}, key, { value: 1 }) }))]) {
    await assert.rejects(async () => listener!({} as never, 'grantPermission', value), /prototipo|campo IPC/i);
  }
  assert.equal(touched, 0);
  await assert.rejects(async () => listener!({} as never, 'unknown', {}), /Operación de permisos desconocida/);

  const cyclicPolicy = { getSnapshot: async () => ({ permissions: [], auditLog: [], workflows: [] }) } as unknown as PolicyBrokerService;
  registerPolicy(() => {}, cyclicPolicy, ipc);
  const cyclic: Record<string, unknown> = {};
  Object.defineProperty(cyclic, 'self', { value: cyclic, enumerable: false });
  const snap = await listener!({} as never, 'getSnapshot', cyclic) as { workflows: unknown[] };
  assert.deepEqual(snap.workflows, []);
});
