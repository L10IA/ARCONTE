import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LienzoChangeEvent } from '../../packages/contracts/src/lienzo.ts';
import { LienzoError, LienzoService } from '../../packages/core/src/lienzo-service.ts';
import { PERMISSIVE_LICENSES, classifySpdxExpression } from '../../packages/core/src/license-analyzer.ts';
import { createLienzoHandler } from '../../apps/desktop/src/main/governance/lienzo-handler.ts';

test('E6-5: OFL-1.1 es reconocida como licencia permisiva para fuentes tipográficas locales de LIENZO', () => {
  assert.equal(PERMISSIVE_LICENSES.has('OFL-1.1'), true);
  assert.equal(classifySpdxExpression('OFL-1.1'), 'permissive');
});

test('LIENZO rechaza un almacén mayor que el límite sin modificarlo', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-lienzo-limite-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'lienzo'));
  const state = join(root, 'lienzo', 'state-v1.json');
  const size = 64 * 1024 * 1024 + 1;
  writeFileSync(state, '');
  truncateSync(state, size);

  const service = new LienzoService(root);
  await assert.rejects(service.listDocuments('proyecto'), { code: 'limit-exceeded' });
  assert.equal(statSync(state).size, size);
});

test('LIENZO L0: documento infinito con marcos personalizados, texto, edición en vivo por agentes y undo/redo', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-lienzo-l0-'));
  try {
    const dataRoot = join(root, 'data');
    mkdirSync(dataRoot, { recursive: true });
    const service = new LienzoService(dataRoot);
    const events: LienzoChangeEvent[] = [];
    const unsubscribe = service.subscribe(evt => events.push(evt));

    const created = await service.createDocument({
      projectId: 'proj-design',
      name: 'Landing 1.0',
      initialFrame: { name: 'Desktop 1440', width: 1440, height: 900 },
    });
    assert.equal(created.frames.length, 1);
    assert.equal(created.tracks.length, 3);
    assert.equal(created.revision, 1);
    assert.equal(created.canUndo, false);

    // Usuario crea un marco personalizado adicional y un nodo de texto
    const afterUser = await service.applyOperations({
      projectId: 'proj-design',
      documentId: created.id,
      actor: 'user',
      expectedRevision: 1,
      operations: [
        {
          type: 'add-frame',
          frame: { id: 'frame-mobile', name: 'Mobile 390', x: 1600, y: 80, width: 390, height: 844, background: '#201e1c' },
        },
        {
          type: 'add-node',
          node: {
            id: 'node-hero-title',
            frameId: 'frame-mobile',
            kind: 'text',
            name: 'Hero Title',
            x: 1624,
            y: 120,
            width: 342,
            height: 64,
            text: 'Diseña en LIENZO, construye en ARCONTE',
            style: { fontSize: 24, fontWeight: 700, fill: 'transparent' },
          },
        },
      ],
    });
    assert.equal(afterUser.frames.length, 2);
    assert.equal(afterUser.nodes.length, 1);
    assert.equal(afterUser.nodes[0]?.text, 'Diseña en LIENZO, construye en ARCONTE');
    assert.equal(afterUser.revision, 2);
    assert.equal(afterUser.canUndo, true);

    // Agente edita en vivo el timeline multipista y el texto del wireframe
    const afterAgent = await service.applyOperations({
      projectId: 'proj-design',
      documentId: created.id,
      actor: 'claude-code',
      expectedRevision: 2,
      operations: [
        {
          type: 'add-clip',
          clip: {
            id: 'clip-intro',
            trackId: 'trk-video',
            label: 'Intro producto',
            startSec: 0,
            durationSec: 5.5,
            assetRelativePath: 'assets/generated/hero.png',
          },
        },
        {
          type: 'add-clip',
          clip: {
            id: 'clip-caption',
            trackId: 'trk-text',
            label: 'Subtítulo 1',
            startSec: 0.5,
            durationSec: 4,
            text: 'De wireframe a producto real',
          },
        },
      ],
    });
    assert.equal(afterAgent.lastActor, 'claude-code');
    assert.equal(afterAgent.clips.length, 2);
    assert.equal(afterAgent.revision, 3);
    assert.equal(events.at(-1)?.actor, 'claude-code');
    assert.equal(events.at(-1)?.kind, 'operations');

    // Undo revierte atómicamente el lote del agente (historial por actor, L1a) y Redo lo recupera
    const undone = await service.undo('proj-design', created.id, 'claude-code');
    assert.equal(undone.clips.length, 0);
    assert.equal(undone.nodes.length, 1, 'el lote del usuario se conserva');
    assert.equal(undone.canRedo, true);

    const redone = await service.redo('proj-design', created.id, 'claude-code');
    assert.equal(redone.clips.length, 2);
    assert.equal(redone.canRedo, false);

    // Fail-closed ante rutas inseguras y conflictos de revisión
    await assert.rejects(
      () =>
        service.applyOperations({
          projectId: 'proj-design',
          documentId: created.id,
          expectedRevision: 1,
          operations: [{ type: 'update-viewport', patch: { zoom: 1.25 } }],
        }),
      (err: unknown) => err instanceof LienzoError && err.code === 'conflict',
    );
    await assert.rejects(
      () =>
        service.applyOperations({
          projectId: 'proj-design',
          documentId: created.id,
          operations: [
            {
              type: 'add-node',
              node: {
                frameId: null,
                kind: 'image',
                name: 'Traversal',
                x: 0,
                y: 0,
                width: 100,
                height: 100,
                imageRelativePath: '../secret.png',
              },
            },
          ],
        }),
      (err: unknown) => err instanceof LienzoError && err.code === 'unsafe-path',
    );

    unsubscribe();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('LIENZO IPC handler: rechaza métodos desconocidos, propiedades prohibidas y proyectos no registrados', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-lienzo-ipc-'));
  try {
    const dataRoot = join(root, 'data');
    mkdirSync(dataRoot, { recursive: true });
    const service = new LienzoService(dataRoot);
    const handle = createLienzoHandler(service, () => ['proj-ok']);

    await assert.rejects(() => handle('unknownMethod', 'proj-ok'), /desconocida/);
    await assert.rejects(() => handle('listDocuments', 'proj-otro'), /no está registrado/);
    await assert.rejects(
      () => handle('createDocument', { projectId: 'proj-ok', name: 'Bad', statePath: '/tmp/x' }),
      /no permitida/,
    );

    const created = (await handle('createDocument', { projectId: 'proj-ok', name: 'Seguro' })) as { id: string };
    assert.ok(created.id.startsWith('lienzo-'));
    const listed = (await handle('listDocuments', 'proj-ok')) as Array<{ id: string }>;
    assert.equal(listed.length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
