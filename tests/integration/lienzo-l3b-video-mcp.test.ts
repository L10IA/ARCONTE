import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { LienzoChangeEvent } from '../../packages/contracts/src/lienzo.ts';
import { openLienzoMcpBroker } from '../../packages/agents/src/lienzo-mcp-broker.ts';
import { LienzoService } from '../../packages/core/src/lienzo-service.ts';
import {
  buildLienzoVideoRenderPlan,
  sampleLienzoVideoAtTime,
  validateLienzoVideoTimeline,
} from '../../packages/core/src/lienzo-video-motion.ts';

const repoRoot = resolve(import.meta.dirname, '../..');
// Doble en Node del relevo nativo; mcp-relay.test.ts comprueba que los dos se comportan igual.
const relay = join(repoRoot, 'tests/integration/mcp-relay-node.mjs');

async function callStdioMcp(env: Record<string, string>, messages: object[]): Promise<Array<Record<string, unknown>>> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [relay], {
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.once('error', rejectPromise);
    child.once('close', code => {
      if (code !== 0 && !stdout.trim()) {
        rejectPromise(new Error(`MCP stdio salió con código ${code}: ${stderr}`));
        return;
      }
      const parsed = stdout
        .trim()
        .split(/\r?\n/)
        .filter(Boolean)
        .map(line => JSON.parse(line) as Record<string, unknown>);
      resolvePromise(parsed);
    });
    for (const msg of messages) {
      child.stdin.write(JSON.stringify(msg) + '\n');
    }
    child.stdin.end();
  });
}

test('LIENZO L3b: dos modelos concurrentes por MCP stdio editan pistas distintas en vivo, detectan conflicto y respetan undo por actor', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-lienzo-l3b-'));
  const ac = new AbortController();
  try {
    const dataRoot = join(root, 'data');
    mkdirSync(dataRoot, { recursive: true });
    const service = new LienzoService(dataRoot);
    const events: LienzoChangeEvent[] = [];
    const unsub = service.subscribe(e => events.push(e));

    const doc = await service.createDocument({ projectId: 'proj-video', name: 'Reel Lanzamiento' });
    const baseRev = doc.revision;

    const codexBroker = await openLienzoMcpBroker({ projectId: 'proj-video', actor: 'codex', service, signal: ac.signal });
    const claudeBroker = await openLienzoMcpBroker({ projectId: 'proj-video', actor: 'claude-code', service, signal: ac.signal });

    try {
      // Ambos modelos envían lotes en paralelo desde la misma baseRevision sobre pistas distintas
      const [codexReplies, claudeReplies] = await Promise.all([
        callStdioMcp(codexBroker.env, [
          { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
          { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
          {
            jsonrpc: '2.0',
            id: 3,
            method: 'tools/call',
            params: {
              name: 'lienzo_apply_ops',
              arguments: {
                documentId: doc.id,
                baseRevision: baseRev,
                operations: [
                  { type: 'add-clip', clip: { id: 'clip-vid-1', trackId: 'trk-video', label: 'Plano apertura', startSec: 0, durationSec: 5 } },
                ],
              },
            },
          },
        ]),
        callStdioMcp(claudeBroker.env, [
          { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
          {
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: {
              name: 'lienzo_apply_ops',
              arguments: {
                documentId: doc.id,
                baseRevision: baseRev,
                operations: [
                  { type: 'add-clip', clip: { id: 'clip-sub-1', trackId: 'trk-text', label: 'Subtítulo 1', startSec: 0.5, durationSec: 4, text: 'Nuevo LIENZO 1.0' } },
                ],
              },
            },
          },
        ]),
      ]);

      for (const reply of [codexReplies[2], claudeReplies[1]]) {
        const result = (reply as { result?: { isError?: boolean } }).result;
        assert.ok(result && !result.isError);
      }
      const tools = ((codexReplies[1] as { result?: { tools?: Array<{ name: string }> } }).result?.tools ?? []).map(t => t.name);
      assert.deepEqual(tools, ['lienzo_list_documents', 'lienzo_get_document', 'lienzo_apply_ops', 'lienzo_undo', 'lienzo_compile_preview']);

      const afterBoth = await service.getDocument('proj-video', doc.id);
      assert.equal(afterBoth.clips.length, 2);
      assert.ok(afterBoth.clips.some(c => c.id === 'clip-vid-1'));
      assert.ok(afterBoth.clips.some(c => c.id === 'clip-sub-1'));
      assert.ok(events.some(e => e.actor === 'codex' && e.kind === 'operations'));
      assert.ok(events.some(e => e.actor === 'claude-code' && e.kind === 'operations'));

      // Conflicto deliberado: claude-code intenta modificar el mismo clip-vid-1 desde una revisión antigua
      const staleRev = afterBoth.revision;
      await service.applyOperations({
        projectId: 'proj-video',
        documentId: doc.id,
        actor: 'codex',
        baseRevision: staleRev,
        operations: [{ type: 'update-clip', clipId: 'clip-vid-1', patch: { label: 'Plano apertura v2' } }],
      });
      const conflictReplies = await callStdioMcp(claudeBroker.env, [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
        {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'lienzo_apply_ops',
            arguments: {
              documentId: doc.id,
              baseRevision: staleRev,
              operations: [{ type: 'update-clip', clipId: 'clip-vid-1', patch: { label: 'Sobrescritura ajena' } }],
            },
          },
        },
      ]);
      const conflictResult = (conflictReplies[1] as { result?: { isError?: boolean; structuredContent?: { errorCode?: string } } }).result;
      assert.equal(conflictResult?.isError, true);
      assert.equal(conflictResult?.structuredContent?.errorCode, 'conflict');

      const intact = await service.getDocument('proj-video', doc.id);
      assert.equal(intact.clips.find(c => c.id === 'clip-vid-1')?.label, 'Plano apertura v2');

      // Undo de claude-code revierte solo su clip-sub-1 y deja intacto el trabajo de codex
      await callStdioMcp(claudeBroker.env, [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'lienzo_undo', arguments: { documentId: doc.id } } },
      ]);
      const afterUndo = await service.getDocument('proj-video', doc.id);
      assert.equal(afterUndo.clips.some(c => c.id === 'clip-sub-1'), false);
      assert.equal(afterUndo.clips.some(c => c.id === 'clip-vid-1'), true);
    } finally {
      unsub();
      await codexBroker.close();
      await claudeBroker.close();
    }
  } finally {
    ac.abort();
    rmSync(root, { recursive: true, force: true });
  }
});

test('LIENZO L3b: lienzo-video-motion valida solapamientos, muestrea clips en tiempo t y genera plan E4-4 determinista', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-lienzo-motion-'));
  try {
    const dataRoot = join(root, 'data');
    mkdirSync(dataRoot, { recursive: true });
    const service = new LienzoService(dataRoot);
    const doc = await service.createDocument({ projectId: 'proj-m', name: 'Demo Motion' });
    const populated = await service.applyOperations({
      projectId: 'proj-m',
      documentId: doc.id,
      actor: 'user',
      operations: [
        { type: 'add-clip', clip: { id: 'c1', trackId: 'trk-video', label: 'Intro', startSec: 0, durationSec: 3 } },
        { type: 'add-clip', clip: { id: 'c2', trackId: 'trk-text', label: 'Título', startSec: 1, durationSec: 2, text: 'ARCONTE LIENZO' } },
        { type: 'add-clip', clip: { id: 'c3', trackId: 'trk-audio', label: 'Voz', startSec: 0.5, durationSec: 2.5, assetRelativePath: 'assets/audio/voz.mp3' } },
      ],
    });

    const report = validateLienzoVideoTimeline(populated, 30);
    assert.equal(report.valid, true);
    assert.equal(report.durationSec, 3);
    assert.equal(report.totalFrames, 90);

    const activeAt15 = sampleLienzoVideoAtTime(populated, 1.5);
    assert.equal(activeAt15.length, 3);

    const planA = buildLienzoVideoRenderPlan(populated, { timeSec: 1.5, fps: 30 });
    const planB = buildLienzoVideoRenderPlan(populated, { timeSec: 1.5, fps: 30 });
    assert.equal(planA.previewSha256, planB.previewSha256);
    assert.equal(planA.audioTracks.length, 1);
    assert.equal(planA.audioTracks[0]?.assetRelativePath, 'assets/audio/voz.mp3');

    // Solapamiento en la misma pista -> reporte inválido con track-overlap
    const overlapped = await service.applyOperations({
      projectId: 'proj-m',
      documentId: doc.id,
      actor: 'user',
      operations: [{ type: 'add-clip', clip: { id: 'c4', trackId: 'trk-video', label: 'Choque', startSec: 2, durationSec: 2 } }],
    });
    const badReport = validateLienzoVideoTimeline(overlapped, 30);
    assert.equal(badReport.valid, false);
    assert.ok(badReport.issues.some(i => i.code === 'track-overlap'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
