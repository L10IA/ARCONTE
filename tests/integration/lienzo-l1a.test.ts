import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LienzoChangeEvent, LienzoDocument } from '../../packages/contracts/src/lienzo.ts';
import { LienzoError, LienzoService } from '../../packages/core/src/lienzo-service.ts';
import { createLienzoHandler, toLienzoChangePayload } from '../../apps/desktop/src/main/governance/lienzo-handler.ts';

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const SHA_C = 'c'.repeat(64);
const SHA_D = 'd'.repeat(64);

function isLienzoError(code: string) {
  return (err: unknown) => err instanceof LienzoError && err.code === code;
}

async function withService(
  name: string,
  work: (ctx: { service: LienzoService; doc: LienzoDocument; events: LienzoChangeEvent[]; setNow: (iso: string) => void }) => Promise<void>,
) {
  const root = mkdtempSync(join(tmpdir(), `arconte-lienzo-l1a-${name}-`));
  try {
    const dataRoot = join(root, 'data');
    mkdirSync(dataRoot, { recursive: true });
    let now = new Date('2026-12-04T12:00:00.000Z');
    const service = new LienzoService(dataRoot, { now: () => now });
    const events: LienzoChangeEvent[] = [];
    service.subscribe(evt => events.push(evt));
    const doc = await service.createDocument({ projectId: 'proj-l1a', name: 'Pieza L1a' });
    await work({ service, doc, events, setNow: iso => { now = new Date(iso); } });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('L1a-1: el handler IPC fija actor=user aunque el payload intente suplantar a claude-code', async () => {
  await withService('ipc', async ({ service, doc }) => {
    const handle = createLienzoHandler(service, () => ['proj-l1a']);
    const result = (await handle('applyOperations', {
      projectId: 'proj-l1a',
      documentId: doc.id,
      actor: 'claude-code',
      operations: [{ type: 'add-track', track: { id: 'trk-ipc', kind: 'graphics', name: 'Gráficos' } }],
    })) as LienzoDocument;
    assert.equal(result.lastActor, 'user');
    assert.equal(result.canUndo, true, 'el lote queda en el historial del usuario');

    // El agente no puede deshacer lo que llegó por IPC: no está en su historial.
    const agentView = await service.undo('proj-l1a', doc.id, 'claude-code');
    assert.equal(agentView.tracks.some(t => t.id === 'trk-ipc'), true);

    // undo por IPC actúa sobre el historial del usuario, aunque se envíe otro actor.
    const undone = (await handle('undo', { projectId: 'proj-l1a', documentId: doc.id, actor: 'codex' })) as LienzoDocument;
    assert.equal(undone.tracks.some(t => t.id === 'trk-ipc'), false);
    assert.equal(undone.lastActor, 'user');
    const redone = (await handle('redo', { projectId: 'proj-l1a', documentId: doc.id })) as LienzoDocument;
    assert.equal(redone.tracks.some(t => t.id === 'trk-ipc'), true);

    // El aviso que cruza a la ventana solo lleva metadatos, nunca el documento.
    const payload = toLienzoChangePayload({
      ...{ projectId: 'proj-l1a', documentId: doc.id, revision: 9, actor: 'codex', kind: 'operations', updatedAt: 'x' },
      ...({ frames: [{ id: 'leak' }], touched: { clipIds: ['c1'] } } as object),
    } as LienzoChangeEvent);
    assert.deepEqual(Object.keys(payload ?? {}).sort(), ['actor', 'documentId', 'kind', 'projectId', 'revision', 'touched', 'updatedAt']);
    assert.equal(toLienzoChangePayload({ ...payload!, actor: 'intruso' as never }), null);
  });
});

test('L1a-2: lotes concurrentes desde la misma baseRevision se reconcilian si son disjuntos y chocan si se cruzan', async () => {
  await withService('concurrencia', async ({ service, doc, events }) => {
    const base = doc.revision;
    const fromClaude = await service.applyOperations({
      projectId: 'proj-l1a',
      documentId: doc.id,
      actor: 'claude-code',
      baseRevision: base,
      operations: [{ type: 'add-clip', clip: { id: 'clip-claude', trackId: 'trk-video', label: 'Toma A', startSec: 0, durationSec: 4 } }],
    });
    const fromCodex = await service.applyOperations({
      projectId: 'proj-l1a',
      documentId: doc.id,
      actor: 'codex',
      baseRevision: base,
      operations: [{ type: 'add-clip', clip: { id: 'clip-codex', trackId: 'trk-text', label: 'Subtítulo', startSec: 0, durationSec: 4 } }],
    });
    assert.equal(fromClaude.revision, base + 1);
    assert.equal(fromCodex.revision, base + 2);
    assert.deepEqual(fromCodex.clips.map(c => c.id).sort(), ['clip-claude', 'clip-codex'], 'reconciliado sin pérdida');
    assert.deepEqual(events.at(-1)?.touched, { clipIds: ['clip-codex'] });

    // Mismo clip desde una base atrasada: conflicto, sin sobrescribir.
    const sharedBase = fromCodex.revision;
    await service.applyOperations({
      projectId: 'proj-l1a',
      documentId: doc.id,
      actor: 'claude-code',
      baseRevision: sharedBase,
      operations: [{ type: 'update-clip', clipId: 'clip-codex', patch: { label: 'Versión Claude' } }],
    });
    await assert.rejects(
      () =>
        service.applyOperations({
          projectId: 'proj-l1a',
          documentId: doc.id,
          actor: 'codex',
          baseRevision: sharedBase,
          operations: [{ type: 'update-clip', clipId: 'clip-codex', patch: { label: 'Versión Codex' } }],
        }),
      isLienzoError('conflict'),
    );
    const conflictEvent = events.at(-1)!;
    assert.equal(conflictEvent.kind, 'conflict');
    assert.equal(conflictEvent.actor, 'codex');
    assert.deepEqual(conflictEvent.touched?.clipIds, ['clip-codex']);

    // Clips distintos pero superpuestos en el tiempo dentro de la misma pista: conflicto.
    const overlapBase = (await service.getDocument('proj-l1a', doc.id)).revision;
    await service.applyOperations({
      projectId: 'proj-l1a',
      documentId: doc.id,
      actor: 'claude-code',
      baseRevision: overlapBase,
      operations: [{ type: 'add-clip', clip: { id: 'clip-b-roll', trackId: 'trk-audio', label: 'Voz A', startSec: 10, durationSec: 5 } }],
    });
    await assert.rejects(
      () =>
        service.applyOperations({
          projectId: 'proj-l1a',
          documentId: doc.id,
          actor: 'codex',
          baseRevision: overlapBase,
          operations: [{ type: 'add-clip', clip: { id: 'clip-musica', trackId: 'trk-audio', label: 'Música', startSec: 12, durationSec: 5 } }],
        }),
      isLienzoError('conflict'),
    );
    assert.equal(events.at(-1)?.kind, 'conflict');

    // En la misma pista pero sin solaparse en el tiempo: se reconcilia.
    const ok = await service.applyOperations({
      projectId: 'proj-l1a',
      documentId: doc.id,
      actor: 'codex',
      baseRevision: overlapBase,
      operations: [{ type: 'add-clip', clip: { id: 'clip-musica', trackId: 'trk-audio', label: 'Música', startSec: 15, durationSec: 5 } }],
    });

    const final = await service.getDocument('proj-l1a', doc.id);
    assert.equal(final.revision, ok.revision);
    assert.equal(final.clips.find(c => c.id === 'clip-codex')?.label, 'Versión Claude', 'el conflicto no sobrescribió');
    assert.deepEqual(final.clips.map(c => c.id).sort(), ['clip-b-roll', 'clip-claude', 'clip-codex', 'clip-musica']);
  });
});

test('L1a-3: undo de claude-code revierte solo su lote y conserva los de codex y user', async () => {
  await withService('undo', async ({ service, doc, events }) => {
    await service.applyOperations({
      projectId: 'proj-l1a',
      documentId: doc.id,
      actor: 'user',
      operations: [{ type: 'add-node', node: { id: 'node-user', frameId: null, kind: 'rect', name: 'Caja', x: 0, y: 0, width: 40, height: 40 } }],
    });
    await service.applyOperations({
      projectId: 'proj-l1a',
      documentId: doc.id,
      actor: 'claude-code',
      operations: [
        { type: 'add-node', node: { id: 'node-claude', frameId: null, kind: 'text', name: 'Título', x: 0, y: 80, width: 200, height: 40, text: 'Hola' } },
        { type: 'add-clip', clip: { id: 'clip-claude', trackId: 'trk-video', label: 'Intro', startSec: 0, durationSec: 3 } },
      ],
    });
    await service.applyOperations({
      projectId: 'proj-l1a',
      documentId: doc.id,
      actor: 'codex',
      operations: [{ type: 'add-clip', clip: { id: 'clip-codex', trackId: 'trk-text', label: 'Rótulo', startSec: 0, durationSec: 3 } }],
    });

    const undone = await service.undo('proj-l1a', doc.id, 'claude-code');
    assert.deepEqual(undone.nodes.map(n => n.id), ['node-user']);
    assert.deepEqual(undone.clips.map(c => c.id), ['clip-codex']);
    assert.equal(undone.canRedo, true);
    assert.equal(events.at(-1)?.kind, 'undo');
    assert.equal(events.at(-1)?.actor, 'claude-code');

    const userView = await service.getDocument('proj-l1a', doc.id);
    assert.equal(userView.canUndo, true, 'el historial del usuario sigue intacto');
    assert.equal(userView.canRedo, false);

    const redone = await service.redo('proj-l1a', doc.id, 'claude-code');
    assert.deepEqual(redone.nodes.map(n => n.id).sort(), ['node-claude', 'node-user']);
    assert.deepEqual(redone.clips.map(c => c.id).sort(), ['clip-claude', 'clip-codex']);

    // Si otro actor editó después lo que tocó claude-code, deshacer no destruye ese cambio.
    await service.applyOperations({
      projectId: 'proj-l1a',
      documentId: doc.id,
      actor: 'user',
      operations: [{ type: 'update-node', nodeId: 'node-claude', patch: { text: 'Hola, editado a mano' } }],
    });
    await assert.rejects(() => service.undo('proj-l1a', doc.id, 'claude-code'), isLienzoError('conflict'));
    const kept = await service.getDocument('proj-l1a', doc.id);
    assert.equal(kept.nodes.find(n => n.id === 'node-claude')?.text, 'Hola, editado a mano');
    assert.equal(kept.clips.some(c => c.id === 'clip-claude'), true);
  });
});

test('L1a-4: lockedBy/leaseUntil bloquea a otros agentes y la persona usuaria siempre prevalece', async () => {
  await withService('locks', async ({ service, doc, setNow }) => {
    await service.applyOperations({
      projectId: 'proj-l1a',
      documentId: doc.id,
      actor: 'claude-code',
      operations: [
        {
          type: 'add-clip',
          clip: {
            id: 'clip-lock',
            trackId: 'trk-video',
            label: 'Bloqueado',
            startSec: 0,
            durationSec: 2,
            lockedBy: 'claude-code',
            leaseUntil: '2026-12-04T12:05:00.000Z',
          },
        },
        { type: 'update-track', trackId: 'trk-audio', patch: { lockedBy: 'claude-code', leaseUntil: '2026-12-04T12:05:00.000Z' } },
      ],
    });

    await assert.rejects(
      () =>
        service.applyOperations({
          projectId: 'proj-l1a',
          documentId: doc.id,
          actor: 'codex',
          operations: [{ type: 'update-clip', clipId: 'clip-lock', patch: { label: 'Intento de Codex' } }],
        }),
      isLienzoError('locked'),
    );
    await assert.rejects(
      () =>
        service.applyOperations({
          projectId: 'proj-l1a',
          documentId: doc.id,
          actor: 'codex',
          operations: [{ type: 'add-clip', clip: { id: 'clip-voz', trackId: 'trk-audio', label: 'Voz', startSec: 0, durationSec: 2 } }],
        }),
      isLienzoError('locked'),
    );
    // Un agente tampoco puede bloquear a nombre de otro.
    await assert.rejects(
      () =>
        service.applyOperations({
          projectId: 'proj-l1a',
          documentId: doc.id,
          actor: 'codex',
          operations: [{ type: 'update-track', trackId: 'trk-text', patch: { lockedBy: 'claude-code', leaseUntil: '2026-12-04T12:05:00.000Z' } }],
        }),
      isLienzoError('invalid-input'),
    );

    // El dueño del bloqueo sí puede editar.
    await service.applyOperations({
      projectId: 'proj-l1a',
      documentId: doc.id,
      actor: 'claude-code',
      operations: [{ type: 'update-clip', clipId: 'clip-lock', patch: { label: 'Ajuste de Claude' } }],
    });

    // La persona usuaria siempre gana y puede romper el bloqueo.
    const byUser = await service.applyOperations({
      projectId: 'proj-l1a',
      documentId: doc.id,
      actor: 'user',
      operations: [{ type: 'update-clip', clipId: 'clip-lock', patch: { label: 'Decisión humana', lockedBy: null, leaseUntil: null } }],
    });
    const clip = byUser.clips.find(c => c.id === 'clip-lock')!;
    assert.equal(clip.label, 'Decisión humana');
    assert.equal(clip.lockedBy, null);

    // Con el bloqueo roto, Codex ya puede editar el clip; la pista sigue bloqueada hasta que vence.
    await service.applyOperations({
      projectId: 'proj-l1a',
      documentId: doc.id,
      actor: 'codex',
      operations: [{ type: 'update-clip', clipId: 'clip-lock', patch: { label: 'Codex tras liberar' } }],
    });
    setNow('2026-12-04T12:06:00.000Z');
    const afterLease = await service.applyOperations({
      projectId: 'proj-l1a',
      documentId: doc.id,
      actor: 'codex',
      operations: [{ type: 'add-clip', clip: { id: 'clip-voz', trackId: 'trk-audio', label: 'Voz', startSec: 0, durationSec: 2 } }],
    });
    assert.equal(afterLease.clips.some(c => c.id === 'clip-voz'), true, 'el lease vencido ya no bloquea');
  });
});

test('L1a-5: nodo button accesible y seguro, y retouch-image con tres SHA-256 verificados', async () => {
  await withService('button-retouch', async ({ service, doc }) => {
    const apply = (operations: Parameters<LienzoService['applyOperations']>[0]['operations'], actor: 'user' | 'codex' = 'user') =>
      service.applyOperations({ projectId: 'proj-l1a', documentId: doc.id, actor, operations });
    const button = { frameId: null, kind: 'button' as const, name: 'Cerrar', x: 0, y: 0, width: 40, height: 40 };

    await assert.rejects(() => apply([{ type: 'add-node', node: { ...button, id: 'btn-x', buttonVariant: 'icon-only' } }]), isLienzoError('invalid-input'));
    for (const href of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<b>x</b>', 'java\tscript:alert(1)', '//evil.example', 'https://evil.example']) {
      await assert.rejects(
        () => apply([{ type: 'add-node', node: { ...button, id: 'btn-href', buttonVariant: 'primary', buttonHref: href } }]),
        isLienzoError('unsafe-path'),
        `rechaza ${href}`,
      );
    }
    await assert.rejects(
      () => apply([{ type: 'add-node', node: { ...button, kind: 'rect', id: 'rect-btn', buttonVariant: 'primary' } }]),
      isLienzoError('invalid-input'),
    );

    const withButtons = await apply([
      { type: 'add-node', node: { ...button, id: 'btn-x', buttonVariant: 'icon-only', accessibleName: 'Cerrar diálogo' } },
      { type: 'add-node', node: { ...button, id: 'btn-cta', name: 'CTA', buttonVariant: 'primary', buttonHref: '#contacto' } },
      { type: 'add-node', node: { ...button, id: 'btn-ruta', name: 'Precios', buttonVariant: 'outline', buttonHref: '/precios?plan=pro' } },
    ]);
    assert.equal(withButtons.nodes.find(n => n.id === 'btn-x')?.accessibleName, 'Cerrar diálogo');
    assert.equal(withButtons.nodes.find(n => n.id === 'btn-cta')?.buttonHref, '#contacto');
    // Quitar el nombre accesible de un icon-only también se rechaza.
    await assert.rejects(() => apply([{ type: 'update-node', nodeId: 'btn-x', patch: { accessibleName: '  ' } }]), isLienzoError('invalid-input'));

    await apply([
      {
        type: 'add-node',
        node: { id: 'img-hero', frameId: null, kind: 'image', name: 'Hero', x: 0, y: 0, width: 400, height: 300, imageRelativePath: 'assets/hero.png', imageSha256: SHA_A },
      },
    ]);
    const retouch = {
      type: 'retouch-image' as const,
      nodeId: 'img-hero',
      sourceSha256: SHA_A,
      maskSha256: SHA_B,
      patchSha256: SHA_C,
      resultRelativePath: 'assets/hero.retocada.png',
      instruction: 'Quitar el reflejo de la ventana',
    };
    await assert.rejects(() => apply([{ ...retouch, maskSha256: 'no-es-sha' }]), isLienzoError('invalid-input'));
    await assert.rejects(() => apply([{ ...retouch, patchSha256: undefined as unknown as string }]), isLienzoError('invalid-input'));
    await assert.rejects(() => apply([{ ...retouch, resultRelativePath: '../fuera.png' }]), isLienzoError('unsafe-path'));
    await assert.rejects(() => apply([{ ...retouch, sourceSha256: SHA_D }]), isLienzoError('conflict'));
    await assert.rejects(() => apply([{ ...retouch, nodeId: 'btn-cta' }]), isLienzoError('invalid-input'));

    const first = await apply([retouch], 'codex');
    const node = first.nodes.find(n => n.id === 'img-hero')!;
    assert.equal(node.imageRelativePath, 'assets/hero.retocada.png');
    assert.equal(node.imageSha256, SHA_C);
    assert.equal(node.originalImageSha256, SHA_A);
    assert.deepEqual(node.lastRetouch, { sourceSha256: SHA_A, maskSha256: SHA_B, patchSha256: SHA_C, instruction: 'Quitar el reflejo de la ventana' });

    // Un segundo retoque encadena sobre el resultado y conserva el original.
    const second = await apply([{ ...retouch, sourceSha256: SHA_C, patchSha256: SHA_D, resultRelativePath: 'assets/hero.v2.png' }], 'codex');
    const node2 = second.nodes.find(n => n.id === 'img-hero')!;
    assert.equal(node2.originalImageSha256, SHA_A);
    assert.equal(node2.imageSha256, SHA_D);

    // Deshacer los retoques del agente devuelve la imagen original intacta.
    await service.undo('proj-l1a', doc.id, 'codex');
    const restored = await service.undo('proj-l1a', doc.id, 'codex');
    const original = restored.nodes.find(n => n.id === 'img-hero')!;
    assert.equal(original.imageSha256, SHA_A);
    assert.equal(original.imageRelativePath, 'assets/hero.png');
    assert.equal(original.originalImageSha256, undefined);
  });
});
