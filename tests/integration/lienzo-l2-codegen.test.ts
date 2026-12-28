import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileLienzoDocument } from '../../packages/core/src/lienzo-codegen.ts';
import { LienzoService } from '../../packages/core/src/lienzo-service.ts';
import { createLienzoHandler } from '../../apps/desktop/src/main/governance/lienzo-handler.ts';
import { ISOLATED_PREVIEW_CSP } from '../../packages/core/src/isolated-preview-policy.ts';

test('LIENZO L2b: compilación determinista a HTML/CSS y React/Tailwind con semántica, tokens y vista previa E4-4', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-lienzo-l2-'));
  try {
    const dataRoot = join(root, 'data');
    mkdirSync(dataRoot, { recursive: true });
    const service = new LienzoService(dataRoot);
    const doc = await service.createDocument({
      projectId: 'proj-web',
      name: 'Landing Producto',
      initialFrame: { name: 'Desktop 1440', width: 1440, height: 900 },
    });
    const frameId = doc.frames[0]!.id;

    const populated = await service.applyOperations({
      projectId: 'proj-web',
      documentId: doc.id,
      actor: 'user',
      operations: [
        {
          type: 'add-node',
          node: {
            id: 'node-h1',
            frameId,
            kind: 'text',
            name: 'Titular',
            x: 120,
            y: 120,
            width: 600,
            height: 60,
            text: 'Lanza tu estudio creativo',
            style: { fontSize: 32, fontWeight: 700 },
          },
        },
        {
          type: 'add-node',
          node: {
            id: 'node-cta',
            frameId,
            kind: 'button',
            name: 'CTA',
            x: 120,
            y: 200,
            width: 180,
            height: 44,
            text: 'Empezar ahora',
            buttonVariant: 'primary',
            buttonHref: '#registro',
            accessibleName: 'Ir al registro',
          },
        },
        {
          type: 'add-node',
          node: {
            id: 'node-icon-btn',
            frameId,
            kind: 'button',
            name: 'Cerrar',
            x: 320,
            y: 200,
            width: 40,
            height: 40,
            buttonVariant: 'icon-only',
            accessibleName: 'Cerrar anuncio',
          },
        },
        {
          type: 'add-node',
          node: {
            id: 'node-img',
            frameId,
            kind: 'image',
            name: 'Hero visual',
            x: 120,
            y: 270,
            width: 640,
            height: 360,
            imageRelativePath: 'assets/generated/hero.png',
          },
        },
      ],
    });

    // Determinismo exacto: dos compilaciones producen hashes idénticos
    const htmlA = compileLienzoDocument(populated, { target: 'html-css' });
    const htmlB = compileLienzoDocument(populated, { target: 'html-css' });
    assert.equal(htmlA.bundleSha256, htmlB.bundleSha256);
    assert.equal(htmlA.previewSha256, htmlB.previewSha256);
    assert.ok(htmlA.previewHtml.includes(ISOLATED_PREVIEW_CSP));

    const indexHtml = htmlA.files.find(f => f.path === 'index.html')?.content ?? '';
    assert.ok(indexHtml.includes('<h1 '));
    assert.ok(indexHtml.includes('href="#registro"'));
    assert.ok(indexHtml.includes('aria-label="Cerrar anuncio"'));
    assert.ok(indexHtml.includes('src="assets/generated/hero.png"'));
    assert.ok(htmlA.files.some(f => f.path === 'tokens.css'));
    assert.ok(htmlA.files.some(f => f.path === 'styles.css'));

    // Destino React + Tailwind
    const reactOut = compileLienzoDocument(populated, { target: 'react-tailwind', componentName: 'LandingHero' });
    const tsx = reactOut.files.find(f => f.path === 'LandingHero.tsx')?.content ?? '';
    assert.ok(tsx.includes('export function LandingHero('));
    assert.ok(tsx.includes('href="#registro"'));
    assert.ok(tsx.includes('aria-label="Cerrar anuncio"'));
    assert.ok(tsx.includes('src="assets/generated/hero.png"'));
    assert.equal(reactOut.warnings.length, 0);

    // Frontera IPC `compileDocument`
    const handle = createLienzoHandler(service, () => ['proj-web']);
    const ipcCompiled = (await handle('compileDocument', {
      projectId: 'proj-web',
      documentId: doc.id,
      target: 'react-tailwind',
      frameId,
    })) as { bundleSha256: string; files: Array<{ path: string }> };
    assert.ok(ipcCompiled.bundleSha256.length === 64);
    assert.ok(ipcCompiled.files.some(f => f.path.endsWith('.tsx')));

    await assert.rejects(
      () => handle('compileDocument', { projectId: 'proj-web', documentId: doc.id, target: 'invalid-target' }),
      /Destino de compilación inválido/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
