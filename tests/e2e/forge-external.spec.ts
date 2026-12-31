import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test } from '@playwright/test';
import { signedForgeFixture } from '../fixtures/forge-signature.ts';
import { isolatedPackageEvidence } from '../../packages/core/src/forge-independent-verifier.ts';
import { openForge } from './helpers/routes.ts';

test('el proyecto permite revisar el origen de la capacidad externa y bloquea la activación sin QA', async () => {
  const root = await mkdtemp(join(tmpdir(), 'arconte-forja-externa-'));
  const project = join(root, 'proyecto');
  const data = join(root, 'perfil');
  await Promise.all([mkdir(project), mkdir(data)]);
  const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
  let desktop: Awaited<ReturnType<typeof _electron.launch>> | undefined;
  try {
    desktop = await _electron.launch({
      executablePath, args: executablePath ? [] : ['.'],
      env: { ...process.env, ARCONTE_DATA_DIR: data, ARCONTE_CLAUDE_MEMORY_ROOT: 'none', ARCONTE_CODEX_MEMORY_ROOT: 'none' },
    });
    const page = await desktop.firstWindow();
    await page.getByRole('button', { name: 'Proyectos', exact: true }).click();
    await page.getByLabel('Nombre del proyecto').fill('Proyecto de capacidad externa');
    await page.getByLabel('Carpeta del proyecto', { exact: true }).fill(project);
    await page.getByRole('button', { name: 'Guardar proyecto' }).click();
    await openForge(page);
    await page.getByLabel('Proyecto de FORJA').selectOption({ label: 'Proyecto de capacidad externa' });
    // Ola UI-4: la capacidad externa es una herramienta propia de FORJA.
    await page.getByTestId('tab-forge-external').click();
    const panel = page.getByRole('region', { name: 'Capacidad externa', exact: true });
    await expect(panel).toContainText('https://github.com/SheetJS/js-crc32');
    await expect(panel).toContainText('Apache-2.0');
    await expect(panel).toContainText('Pendiente de prueba aislada');
    await expect(panel.getByRole('button', { name: 'Revisar y activar' })).toBeDisabled();
    await expect(panel.getByRole('button', { name: 'Revertir incorporación' })).toBeDisabled();
    await panel.getByText('Leer el aviso y los términos de la licencia').click();
    // E6-4 y E6-6 añadieron otros dos <details> al panel (adquisición y verificador).
    await expect(panel.locator('details.forge-external-license')).toContainText('TERMS AND CONDITIONS');
    await expect(panel.getByRole('button', { name: 'Ejecutar capacidad' })).toHaveCount(0);
    const failures = await page.evaluate(async () => {
      const { forge, acp } = window.arconte;
      const id = (await acp.snapshot()).projects[0]!.id;
      const review = await forge.reviewExternal(id);
      return Promise.all([
        forge.activateExternal(id, review.packageSha256),
        forge.invokeExternal(id, 'obsoleta', 'codex', '123456789'),
      ].map(attempt => attempt.then(() => false, () => true)));
    });
    expect(failures).toEqual([true, true]);
    // The test signer belongs to a separate temporary verifier and must
    // never acquire authority over Desktop, even after importing a file.
    const separate = join(root, 'verificador-sintetico');
    await mkdir(separate);
    const signed = await signedForgeFixture(separate).sign(isolatedPackageEvidence('isolated-json', {
      packageId: 'prueba-local', version: '1.0.0', packageSha256: 'a'.repeat(64), sources: [],
    }));
    const section = page.getByTestId('forge-verifier-section');
    await section.locator('summary').click();
    const file = section.getByLabel('Archivo de atestación');
    await file.setInputFiles({ name: 'prueba.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(signed)) });
    await expect(section).toContainText('Vista previa local');
    await expect(section).toContainText('prueba-local');
    await expect(section).toContainText('powershell.exe');
    const before = await page.evaluate(() => window.arconte.forgeVerifier.getSnapshot());
    const verify = section.getByRole('button', { name: 'Verificar e importar firma' });
    if (before.trustedKeyIds.length) {
      await verify.click();
      await expect(section.getByRole('alert')).toBeVisible();
    } else {
      await expect(verify).toBeDisabled();
      await expect(section).toContainText('Faltan claves públicas de confianza');
    }
    await file.setInputFiles({ name: 'otro.json', mimeType: 'application/json', buffer: Buffer.from('{"privateKey":"dato-sintetico"}') });
    await expect(section).not.toContainText('prueba-local');
    await expect(section).toContainText('sin claves ni campos adicionales');
    const after = await page.evaluate(() => window.arconte.forgeVerifier.getSnapshot());
    expect(after.attestations).toEqual(before.attestations);
    expect(after.approvals).toEqual(before.approvals);
    expect(after.activations).toEqual(before.activations);
  } finally {
    try { await desktop?.close(); }
    finally { await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }); }
  }
});
