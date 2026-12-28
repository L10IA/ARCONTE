import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { encodePngFromRgba } from '../../packages/core/src/image-capability.ts';
import { LienzoConnectorVault } from '../../packages/core/src/lienzo-connectors-vault.ts';
import { hashUnmaskedPixels, validateRetouchMaskPng } from '../../packages/core/src/lienzo-retouch.ts';
import { LienzoService } from '../../packages/core/src/lienzo-service.ts';
import { createLienzoLiveMcpManager } from '../../apps/desktop/src/main/governance/lienzo-mcp-session.ts';
import { createLienzoOAuthManager } from '../../apps/desktop/src/main/governance/lienzo-oauth-session.ts';
import { createLienzoRetouchRunner } from '../../apps/desktop/src/main/governance/lienzo-retouch-ipc.ts';

function solidPng(width: number, height: number, r: number, g: number, b: number, a = 255): Buffer {
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = a;
  }
  return encodePngFromRgba(rgba, width, height, 85);
}

function halfMaskPng(width: number, height: number): Buffer {
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const active = x < width / 2 ? 255 : 0;
      rgba[i] = active; rgba[i + 1] = active; rgba[i + 2] = active; rgba[i + 3] = active;
    }
  }
  return encodePngFromRgba(rgba, width, height, 85);
}

test('Enchufe 1 (MCP en vivo): manager abre sesión loopback, oculta token al renderer y permite editar por spawnConfig', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'arconte-lienzo-live-mcp-'));
  try {
    const service = new LienzoService(dir);
    const doc = await service.createDocument({ projectId: 'proj-live', name: 'Sesión en vivo' });
    const manager = createLienzoLiveMcpManager(service, () => 'C:\\ARCONTE\\ArconteMcp.exe');
    try {
      const pub = await manager.startSession({ projectId: 'proj-live', actor: 'codex' });
      assert.equal(pub.active, true);
      assert.equal(pub.actor, 'codex');
      assert.equal('auth' in pub, false);
      assert.equal(manager.listActiveSessions('proj-live').length, 1);

      const spawn = manager.getSpawnConfig('proj-live', 'codex');
      assert.ok(spawn);
      assert.deepEqual([spawn.command, spawn.args], ['C:\\ARCONTE\\ArconteMcp.exe', []]);
      assert.equal(spawn.env.ARCONTE_MCP_PORT, String(pub.port));
      assert.ok(spawn.env.ARCONTE_MCP_TOKEN.length >= 32);
      assert.equal(JSON.stringify(manager.listActiveSessions()).includes(spawn.env.ARCONTE_MCP_TOKEN), false);

      // Verify live HTTP edit using the issued Bearer auth
      const res = await fetch(`http://127.0.0.1:${spawn.env.ARCONTE_MCP_PORT}/apply-ops`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${spawn.env.ARCONTE_MCP_TOKEN}`,
        },
        body: JSON.stringify({
          documentId: doc.id,
          operations: [{ type: 'add-track', track: { kind: 'text', name: 'Subtítulos Codex' } }],
        }),
      });
      assert.equal(res.status, 200);
      const updated = await service.getDocument('proj-live', doc.id);
      assert.equal(updated.tracks.some(t => t.name === 'Subtítulos Codex'), true);
      assert.equal(updated.lastActor, 'codex');
    } finally {
      await manager.closeAll();
    }
    assert.equal(manager.listActiveSessions().length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Enchufe 2 (Retoque por máscara IPC): compone PNG local sin alterar píxeles fuera de máscara y es reversible con undo', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'arconte-lienzo-retouch-ipc-'));
  const projectRoot = join(dir, 'project');
  const dataRoot = join(dir, 'data');
  mkdirSync(join(projectRoot, 'assets', 'lienzo'), { recursive: true });
  mkdirSync(dataRoot, { recursive: true });
  try {
    const sourcePng = solidPng(8, 8, 30, 60, 90, 255);
    const sourceSha = createHash('sha256').update(sourcePng).digest('hex');
    const sourceRel = `assets/lienzo/${sourceSha}.png`;
    writeFileSync(join(projectRoot, sourceRel), sourcePng);

    const service = new LienzoService(dataRoot);
    const created = await service.createDocument({ projectId: 'proj-ret', name: 'Retoque IPC' });
    const withImg = await service.applyOperations({
      projectId: 'proj-ret',
      documentId: created.id,
      actor: 'user',
      operations: [{
        type: 'add-node',
        node: {
          id: 'img-node-1',
          frameId: null,
          kind: 'image',
          name: 'Hero',
          x: 0,
          y: 0,
          width: 8,
          height: 8,
          imageRelativePath: sourceRel,
          imageSha256: sourceSha,
        },
      }],
    });
    assert.equal(withImg.nodes.length, 1);

    const maskPng = halfMaskPng(8, 8);
    const maskInfo = validateRetouchMaskPng(maskPng, 8, 8);
    const beforeUnmaskedHash = hashUnmaskedPixels(sourcePng, maskInfo.maskBytes);

    const runner = createLienzoRetouchRunner(service, id => (id === 'proj-ret' ? projectRoot : null));
    const retouched = await runner({
      projectId: 'proj-ret',
      documentId: created.id,
      nodeId: 'img-node-1',
      maskPngBase64: maskPng.toString('base64'),
      fillHex: '#e7ad58',
      instruction: 'Iluminar zona izquierda',
    });

    const outPng = readFileSync(join(projectRoot, retouched.resultRelativePath));
    assert.equal(hashUnmaskedPixels(outPng, maskInfo.maskBytes), beforeUnmaskedHash);
    const nodeAfter = retouched.document.nodes.find(n => n.id === 'img-node-1');
    assert.equal(nodeAfter?.originalImageSha256, sourceSha);
    assert.notEqual(nodeAfter?.imageSha256, sourceSha);

    const undone = await service.undo('proj-ret', created.id, 'user');
    assert.equal(undone.nodes.find(n => n.id === 'img-node-1')?.imageSha256, sourceSha);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Enchufe 3 (OAuth PKCE interactivo): abre navegador oficial, captura callback loopback y guarda token cifrado en DPAPI sin exponerlo', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'arconte-lienzo-oauth-mgr-'));
  try {
    const cipher = {
      isAvailable: () => true,
      encrypt: (plain: string) => Buffer.from(`ENC:${plain}`, 'utf8'),
      decrypt: (blob: Buffer) => blob.toString('utf8').replace(/^ENC:/, ''),
    };
    const vault = new LienzoConnectorVault(dir, cipher);
    const syntheticToken = ['figu', '9a8b7c6d', 'pkce', '777'].join('_');

    let openedUrl = '';
    const manager = createLienzoOAuthManager(
      vault,
      async url => {
        openedUrl = url;
        const parsed = new URL(url);
        const redirectUri = parsed.searchParams.get('redirect_uri')!;
        const state = parsed.searchParams.get('state')!;
        // Simular el redirect del navegador hacia el listener loopback de un solo uso
        queueMicrotask(() => {
          void fetch(`${redirectUri}?state=${encodeURIComponent(state)}&code=pkce-code-42`);
        });
      },
      async (url, init) => {
        assert.equal(String(url), 'https://api.figma.com/v1/oauth/token');
        assert.equal(init?.method, 'POST');
        return new Response(
          JSON.stringify({ access_token: syntheticToken, token_type: 'Bearer', expires_in: 3600, scope: 'file_content:read' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    );

    const meta = await manager.startOAuthPkceFlow({
      provider: 'figma',
      clientId: 'user-figma-app-client-id',
      timeoutMs: 10_000,
    });
    assert.equal(new URL(openedUrl).origin, 'https://www.figma.com');
    assert.equal(meta.provider, 'figma');
    assert.equal(meta.authMode, 'oauth-pkce');
    assert.equal(meta.hasSecret, true);
    assert.equal(JSON.stringify(meta).includes(syntheticToken), false);
    assert.equal(vault.getSecret('figma'), syntheticToken);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
