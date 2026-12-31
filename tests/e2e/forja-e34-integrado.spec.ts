import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { _electron, expect, test } from '@playwright/test';
import { createSimplePdfBuffer } from '../../packages/core/src/pdf-capability.ts';
import { buildForgePackage } from '../../packages/core/src/forge-package-builder.ts';
import { externalRelease } from '../../packages/core/src/forge-external-catalog.ts';
import { localPackageEvidence } from '../../packages/core/src/forge-local-evidence.ts';
import { forgeTestApp } from '../fixtures/forge-local-app.ts';
import { readLiveAttestation } from '../forge/live-attestation.ts';
import { openForge } from './helpers/routes.ts';

interface DialogEvidence {
  title: string;
  detail: string;
  buttons: string[];
  defaultId: number | undefined;
}

interface ElectronProbe {
  dialogs: DialogEvidence[];
  forgeChoice: number;
  openCodeServes: number;
}

type ProbeGlobal = typeof globalThis & { forjaE34Probe: ElectronProbe };

test('FORJA local y E3-4 ejercen permisos, rechazo y ejecución en una sola ventana de Desktop', async ({}, testInfo) => {
  const attestationPath = process.env.ARCONTE_FORJA_E34_ATTESTATION;
  const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
  test.skip(!!executablePath && !attestationPath, 'Un instalador real requiere la atestación pública del adaptador CSV.');
  test.setTimeout(120_000);
  const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
  const packageText = buildForgePackage('csv-json','1.0.0',null);
  const expected = localPackageEvidence('isolated-json', {
    packageId: 'csv-json', version: '1.0.0', packageSha256: sha256(packageText), sources: [],
  });
  const real = attestationPath ? await readLiveAttestation(attestationPath, expected) : null;
  const root = await mkdtemp(join(tmpdir(), 'arconte-local-e34-'));
  const inputPath = join(root, 'Proyecto sintético', 'datos.csv');
  const input = 'nombre,cantidad\nCafé,20\nMango,50';
  const state = join(root, 'state');
  const project = join(root, 'Proyecto sintético');
  const packagePath = join(project, 'forja.json');
  const pdfPath = join(project, 'original.pdf');
  const outsidePdfPath = join(root, 'fuera.pdf');
  const pdfOut = join(project, 'resultado.pdf');
  const original = createSimplePdfBuffer([{ text: 'Archivo de prueba FORJA' }]);
  await mkdir(join(state, 'forge'), { recursive: true });
  await mkdir(project);
  await writeFile(inputPath,input);
  await writeFile(packagePath, packageText, 'utf8');
  await writeFile(pdfPath, original);
  await writeFile(outsidePdfPath, original);
  let desktop: Awaited<ReturnType<typeof _electron.launch>> | undefined;
  try {
    const simulation = real ? null : await forgeTestApp(root);
    const signed = real ?? await simulation!.fixture.sign(expected,'local-ui-test',240000);
    desktop = await _electron.launch({ executablePath, args: executablePath ? [] : [simulation?.app ?? '.'], env: {
      ...process.env, ARCONTE_DATA_DIR: state, ARCONTE_CLAUDE_MEMORY_ROOT: 'none', ARCONTE_CODEX_MEMORY_ROOT: 'none',
      ARCONTE_FORGE_NODE_CODEC: '1',
    } });
    await desktop.evaluate(({ dialog }, { selectedPackage, selectedInput }) => {
      const probe: ElectronProbe = { dialogs: [], forgeChoice: 0, openCodeServes: 0 };
      (globalThis as ProbeGlobal).forjaE34Probe = probe;
      const child = process.getBuiltinModule('node:child_process')!;
      const spawn = child.spawn;
      child.spawn = ((...args: Parameters<typeof spawn>) => {
        if (/opencode\.exe$/i.test(args[0]) && Array.isArray(args[1]) && args[1][0] === 'serve') {
          probe.openCodeServes += 1;
          throw new Error('La prueba bloqueó un inicio de OpenCode anterior al consentimiento.');
        }
        return Reflect.apply(spawn, child, args);
      }) as typeof spawn;
      const showOpen = dialog.showOpenDialog;
      dialog.showOpenDialog = async (parent: Electron.BaseWindow | Electron.OpenDialogOptions, modal?: Electron.OpenDialogOptions) => {
        const options = modal ?? parent as Electron.OpenDialogOptions;
        if (options.title === 'Elige la única entrada del paquete') return { canceled: false, filePaths: [selectedInput] };
        if (options.title === 'Revisar paquete FORJA sin ejecutar') return { canceled: false, filePaths: [selectedPackage] };
        return modal ? showOpen(parent as Electron.BaseWindow, modal) : showOpen(options);
      };
      const showMessage = dialog.showMessageBox;
      dialog.showMessageBox = async (parent: Electron.BaseWindow | Electron.MessageBoxOptions, modal?: Electron.MessageBoxOptions) => {
        const options = modal ?? parent as Electron.MessageBoxOptions;
        if (['Probar capacidad externa', 'Aprobar capacidad externa', 'Revertir activación'].includes(options.title ?? '')) {
          probe.dialogs.push({title:options.title!,detail:options.detail ?? '',buttons:options.buttons ?? [],defaultId:options.defaultId});
          return { response:probe.forgeChoice, checkboxChecked:false };
        }
        if (options.title === 'Permisos de delegación' || options.title === 'Aprobar una prueba aislada') {
          probe.dialogs.push({ title: options.title, detail: options.detail ?? '', buttons: options.buttons ?? [], defaultId: options.defaultId });
          return { response: options.title === 'Aprobar una prueba aislada' ? probe.forgeChoice : 0, checkboxChecked: false };
        }
        return modal ? showMessage(parent as Electron.BaseWindow, modal) : showMessage(options);
      };
    }, { selectedPackage: packagePath, selectedInput: inputPath });

    const page = await desktop.firstWindow();
    await page.getByRole('button', { name: 'Proyectos', exact: true }).click();
    await page.getByLabel('Nombre del proyecto').fill('Proyecto sintético');
    await page.getByLabel('Carpeta del proyecto', { exact: true }).fill(project);
    await page.getByRole('button', { name: 'Guardar proyecto' }).click();
    await page.getByLabel('Agente', { exact: true }).selectOption('opencode');
    await page.getByLabel('Instrucción para OpenCode').fill('Consulta sintética para comprobar una denegación.');
    const delegation = page.getByRole('button', { name: 'Ejecutar con OpenCode' });
    const canDelegate = await delegation.isEnabled();
    if (canDelegate) {
      await delegation.click();
      await expect(page.getByRole('region', { name: 'Historial con OpenCode' }).getByRole('status')).toHaveText('Cancelada');
    } else {
      testInfo.annotations.push({type:'OpenCode', description:'Proveedor deshabilitado. Sin delegación ni llamada al proveedor.'});
    }
    const e34 = await desktop.evaluate(() => (globalThis as ProbeGlobal).forjaE34Probe);
    const initialDialogs = canDelegate ? 1 : 0;
    expect(e34.dialogs).toHaveLength(initialDialogs);
    if (canDelegate) {
      expect(e34.dialogs[0]).toMatchObject({ title: 'Permisos de delegación', buttons: ['Denegar', 'Permitir una vez'], defaultId: 0 });
      expect(e34.dialogs[0]?.detail).toContain(project);
      expect(e34.dialogs[0]?.detail).toContain('puede cargar extensiones de su perfil');
    }
    expect(e34.openCodeServes).toBe(0);
    await testInfo.attach('e34-denegacion.png', { body: await page.screenshot(), contentType: 'image/png' });

    await openForge(page);
    await page.getByTestId('tab-forge-external').click();
    await page.getByLabel('Proyecto de FORJA').selectOption({ label: 'Proyecto sintético' });
    const forge = page.getByRole('region', { name: 'Prueba local de paquete' });
    const panel = page.getByTestId('forge-review-isolated-json');
    const run = forge.getByRole('button', { name: 'Probar paquete revisado' });
    await expect(forge).toBeVisible();
    await expect(run).toHaveCount(0);
    await page.evaluate(async rootPath => {
      const snapshot = await window.arconte.acp.snapshot();
      const found = snapshot.projects.find(item => item.root === rootPath);
      if (!found) throw new Error('No se guardó el proyecto sintético.');
      await window.arconte.policy.grantPermission({ projectId: found.id, agentId: 'forja', capability: 'file-read', pathScope: rootPath });
      await window.arconte.policy.grantPermission({ projectId: found.id, agentId: 'forja', capability: 'child-process' });
    }, project);

    await panel.getByRole('button', { name: 'Revisar paquete existente' }).click();
    await expect(panel.getByTestId('forge-runtime-isolated-json')).toContainText('WebAssembly');
    await forge.getByLabel('Usar un archivo de entrada', { exact: true }).check();
    await expect(run).toBeDisabled();
    expect(await desktop.evaluate(() => (globalThis as ProbeGlobal).forjaE34Probe.dialogs.length)).toBe(initialDialogs);
    await testInfo.attach('forja-sin-atestacion.png', { body: await page.screenshot(), contentType: 'image/png' });

    const section = page.getByTestId('forge-verifier-section');
    await section.locator('summary').click();
    await section.getByLabel('Archivo de atestación').setInputFiles({
      name: 'atestacion.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(signed)),
    });
    await expect(section).toContainText('Vista previa local');
    await expect(section).toContainText(sha256(packageText));
    await section.getByRole('button', { name: 'Verificar e importar firma' }).click();
    await expect(section).toContainText('Firma verificada y registrada');
    const verified = await page.evaluate(() => window.arconte.forgeVerifier.getSnapshot());
    expect(verified.attestations.map(item => item.payloadSha256)).toEqual([signed.payloadSha256]);
    expect(verified.approvals).toHaveLength(0);
    expect(verified.activations).toHaveLength(0);
    expect(await desktop.evaluate(() => (globalThis as ProbeGlobal).forjaE34Probe.dialogs.length)).toBe(initialDialogs);

    const expectedOutput = forge.getByLabel('Salida exacta esperada (opcional)');
    const atLimit = 'é'.repeat(32768);
    await expectedOutput.fill(atLimit);
    await expect(expectedOutput).toHaveValue(atLimit);
    await expect(run).toBeEnabled();
    await expectedOutput.fill(atLimit + 'a');
    await expect(expectedOutput).toHaveValue(atLimit + 'a');
    await expect(run).toBeDisabled();
    await expect(forge.getByText(/supera los 64 KiB en UTF-8/)).toBeVisible();
    await expectedOutput.fill('');
    await expect(run).toBeEnabled();
    await run.click();
    await expect(page.getByTestId('forge-error')).toContainText('no aprobó la ejecución');
    const refusal = await desktop.evaluate(() => (globalThis as ProbeGlobal).forjaE34Probe.dialogs.at(-1));
    expect(refusal).toMatchObject({ title: 'Aprobar una prueba aislada', buttons: ['Cancelar', 'Aprobar ejecución'], defaultId: 0 });
    expect(refusal?.detail).toContain(sha256(packageText));
    expect(refusal?.detail).toContain(sha256(input));
    expect(refusal?.detail).toContain(expected.fileSha256s['adapter.wasm']);
    await desktop.evaluate(() => { (globalThis as ProbeGlobal).forjaE34Probe.forgeChoice = 1; });
    await run.click();
    await expect(page.getByLabel('Salida de la prueba aislada')).toHaveText('[{"nombre":"Café","cantidad":"20"},{"nombre":"Mango","cantidad":"50"}]');
    await expect(run).toBeEnabled();
    expect(existsSync(join(state,'forge','virtualbox.json'))).toBe(false);
    await page.getByLabel('Salida de la prueba aislada').scrollIntoViewIfNeeded();
    await testInfo.attach('forja-ejecucion-local.png', { body: await page.screenshot({path:testInfo.outputPath('csv-local.png')}), contentType: 'image/png' });
    if (simulation) {
      const evidence = localPackageEvidence('catalog', {
        packageId: externalRelease.id, version: externalRelease.version,
        packageSha256: externalRelease.packageSha256, sources: [],
      });
      const signedCatalog = await simulation.fixture.sign(evidence, 'cat-local-ui', 240000);
      await section.getByLabel('Archivo de atestación').setInputFiles({
        name: 'catalogo.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(signedCatalog)),
      });
      await expect(section).toContainText(externalRelease.packageSha256);
      await section.getByRole('button', { name: 'Verificar e importar firma' }).click();
      const catalog = page.getByRole('region', { name: 'Capacidad externa', exact: true });
      const execute = catalog.getByRole('button', { name: 'Ejecutar capacidad' });
      await catalog.getByRole('button', { name: 'Probar en aislamiento' }).click();
      await expect(catalog).toContainText('Prueba aislada superada');
      await catalog.getByRole('button', { name: 'Revisar y activar' }).click();
      await catalog.getByLabel('Texto de entrada').fill('123456789');
      await execute.click();
      await expect(catalog.getByLabel('Resultado de la capacidad externa')).toHaveText('CBF43926');
      await catalog.getByLabel('Resultado de la capacidad externa').scrollIntoViewIfNeeded();
      await testInfo.attach('forja-crc-local.png', { body: await page.screenshot({path:testInfo.outputPath('crc-local.png')}), contentType: 'image/png' });
      await catalog.getByRole('button', { name: 'Revertir incorporación' }).click();
      await expect(execute).toHaveCount(0);
      await expect(catalog.getByLabel('Resultado de la capacidad externa')).toHaveCount(0);
    }
    // Existing trusted capabilities remain usable in the same Electron launch.
    await page.getByTestId('forge-tab-pdf').click();
    await page.getByTestId('forge-btn-sandbox-pdf-composer').click();
    await expect(page.getByTestId('forge-status-pdf-composer')).toHaveText(/Pruebas locales superadas/);
    await page.getByTestId('forge-btn-approve-pdf-composer').click();
    await page.locator('#forge-pdf-output').fill(pdfOut);
    await page.locator('#forge-pdf-inputs').fill(outsidePdfPath);
    await page.getByTestId('forge-pdf-compose-btn').click();
    await expect(page.getByTestId('forge-error')).toContainText('dentro del proyecto seleccionado');
    await page.locator('#forge-pdf-inputs').fill(pdfPath);
    await page.getByTestId('forge-pdf-compose-btn').click();
    await expect(page.getByTestId('forge-pdf-compose-result')).toContainText('Sí (100%)');
    expect(sha256(readFileSync(pdfPath))).toBe(sha256(original));
    const receipt = await desktop.evaluate(() => (globalThis as ProbeGlobal).forjaE34Probe);
    const evidencePath = testInfo.outputPath('evidencia-ui.json');
    await writeFile(evidencePath, JSON.stringify({
      ...receipt, ephemeralKey: !!simulation, attestationPayloadSha256: signed.payloadSha256, packageSha256: sha256(packageText),
      blockedBeforeImport: true, originalPdfUnchanged: true, csvResultChecked: true,
      crcResultChecked: !!simulation, delegationDenialChecked: canDelegate, dialogsSimulated: true,
    }, null, 2));
    await testInfo.attach('evidencia-ui.json', { path: evidencePath, contentType: 'application/json' });
  } finally {
    try { await desktop?.close(); }
    finally { await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }); }
  }
});
