import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { VisualStudioService } from '../../packages/core/src/visual-studio-service.ts';

// PNG válido de 1×1 píxel.
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

test('revisión 2026-12-08 · un sondeo de disponibilidad que falla no impide guardar el estado del Estudio Visual', async t => {
  const base = mkdtempSync(join(tmpdir(), 'arconte-rev-gov-visual-'));
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const dataRoot = join(base, 'data');
  const projectRoot = join(base, 'proyecto');
  mkdirSync(dataRoot);
  mkdirSync(join(projectRoot, 'assets'), { recursive: true });
  writeFileSync(join(projectRoot, 'assets', 'punto.png'), PNG_1X1);
  const getProjects = () => [{ id: 'p', name: 'Visual', root: projectRoot }];

  let probes = 0;
  const failing = new VisualStudioService(dataRoot, {
    getProjects,
    checkCodexAvailability: () => { probes++; throw new Error('sondeo roto'); },
  });
  await assert.rejects(failing.scanProjectImages({ projectId: 'p' }), /sondeo roto/);
  assert.ok(probes >= 1, 'el sondeo se consultó');

  // El estado quedó escrito antes de consultar el sondeo.
  const healthy = new VisualStudioService(dataRoot, { getProjects, checkCodexAvailability: () => false });
  const snapshot = await healthy.getSnapshot('p');
  assert.ok(snapshot.assets.some(asset => asset.relativePath === 'assets/punto.png'), 'el recurso escaneado quedó guardado');
  assert.equal(snapshot.delegatedImageGenerationStatus.status, 'unavailable');
  assert.match(snapshot.delegatedImageGenerationStatus.reason, /Codex/, 'la instantánea lleva el estado real del sondeo');

  // Con un sondeo sano, guardar devuelve su resultado real y no el valor provisional.
  writeFileSync(join(projectRoot, 'assets', 'otro.png'), PNG_1X1);
  const available = new VisualStudioService(dataRoot, { getProjects, checkCodexAvailability: () => true });
  await available.scanProjectImages({ projectId: 'p' });
  assert.equal((await available.getSnapshot('p')).delegatedImageGenerationStatus.status, 'available-via-codex-desktop');
});
