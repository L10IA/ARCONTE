import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test } from '@playwright/test';
import { openProjectProduction, openSettings } from './helpers/routes.ts';

test.describe.configure({ timeout: 120_000 });

const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;

function electronEnv(dataDir: string) {
  return {
    ...process.env,
    ARCONTE_DATA_DIR: dataDir,
    ARCONTE_CLAUDE_MEMORY_ROOT: 'none',
    ARCONTE_CODEX_MEMORY_ROOT: 'none',
  };
}

function sha256Hex(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

test('Ola 5 E2E: E4-2 ProjectEditor, E10-6 ResearchExperiment y X-13 Support Bundle en Electron real', async () => {
  const root = await mkdtemp(join(tmpdir(), 'arconte-ola5-e4-e10-x13-'));
  const dataDir = join(root, 'state');
  const workDir = join(root, 'project-repo');
  const exportDir = join(root, 'exports');

  await mkdir(dataDir, { recursive: true });
  await mkdir(join(workDir, 'config'), { recursive: true });
  await mkdir(join(workDir, 'datasets'), { recursive: true });
  await mkdir(exportDir, { recursive: true });

  const initialYaml = [
    'name: arconte-pipeline',
    'workers: 2',
    'steps:',
    '  - build',
    '  - verify',
    '',
  ].join('\n');
  const updatedYaml = [
    'name: arconte-pipeline',
    'workers: 4',
    'steps:',
    '  - build',
    '  - verify',
    '  - report',
    '',
  ].join('\n');

  const initialJson = '{\n  "service": "arconte-demo",\n  "retries": 2\n}\n';
  const updatedJson = '{\n  "service": "arconte-demo",\n  "retries": 5\n}\n';

  await writeFile(join(workDir, 'config', 'pipeline.yaml'), initialYaml, 'utf8');
  await writeFile(join(workDir, 'config', 'app.json'), initialJson, 'utf8');

  const datasetAContent = 'id,score\n1,0.75\n2,0.85\n';
  const datasetBContent = 'id,score\n1,0.82\n2,0.91\n';
  await writeFile(join(workDir, 'datasets', 'cohort-a.csv'), datasetAContent, 'utf8');
  await writeFile(join(workDir, 'datasets', 'cohort-b.csv'), datasetBContent, 'utf8');
  const datasetASha = sha256Hex(datasetAContent);
  const datasetBSha = sha256Hex(datasetBContent);

  const launchDesktop = () =>
    _electron.launch({
      executablePath,
      args: executablePath ? [] : ['.'],
      env: electronEnv(dataDir),
    });

  let desktop: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    desktop = await launchDesktop();
    const page = await desktop.firstWindow();

    const project = await page.evaluate(
      async ({ dir }) => window.arconte.acp.createProject('Proyecto-Ola5-Editor', dir),
      { dir: workDir },
    );

    // -------------------------------------------------------------------------
    // 1. E4-2 ProjectEditor: buscar, abrir YAML/JSON, validar errores, diff, guardar e historial
    // -------------------------------------------------------------------------
    await openProjectProduction(page, project.id, 'editor');
    await expect(page.getByTestId('project-editor-panel')).toBeVisible();
    await page.getByRole('button', { name: /Encontrar por contenido/ }).click();
    await expect(page.getByTestId('project-editor-search-input')).toBeFocused();

    // Buscar contenido en el proyecto y abrir desde resultados
    await page.getByTestId('project-editor-search-input').fill('arconte-pipeline');
    await page.getByRole('region', { name: 'Buscar en el proyecto' }).getByRole('button', { name: 'Buscar' }).click();
    const yamlMatchBtn = page
      .locator('.project-editor-results button')
      .filter({ hasText: 'config/pipeline.yaml:1:7' });
    await expect(yamlMatchBtn).toBeVisible();
    await yamlMatchBtn.click();

    const editorTextarea = page.getByTestId('project-editor-textarea');
    const validationBox = page.locator('.project-editor-validation');
    const saveBtn = page.getByTestId('project-editor-save');

    await expect(editorTextarea).toHaveValue(initialYaml);
    await expect(validationBox).toContainText('Validación correcta');

    // Validar YAML inválido bloquea guardado
    await editorTextarea.fill('name: arconte-pipeline\nname: duplicate-key\n');
    await expect(validationBox).toContainText('El contenido tiene errores de validación');
    await expect(saveBtn).toBeDisabled();

    // Editar YAML válido, previsualizar diff y guardar con historial
    await editorTextarea.fill(updatedYaml);
    await expect(validationBox).toContainText('Validación correcta');
    await expect(saveBtn).toBeEnabled();

    await page.getByRole('button', { name: 'Vista previa de cambios' }).click();
    const diffSection = page.getByTestId('project-editor-diff');
    await expect(diffSection).toBeVisible();
    await expect(diffSection).toContainText('+2 / −1');
    await expect(diffSection).toContainText('+workers: 4');
    await expect(diffSection).toContainText('+  - report');

    await page.getByLabel('Resumen del cambio').fill('Aumentar workers y paso report');
    await saveBtn.click();
    await expect(page.getByTestId('project-editor-panel').getByRole('status')).toContainText('Documento guardado.');
    await expect(page.getByTestId('project-editor-history')).toContainText('Aumentar workers y paso report');

    // Abrir config/app.json, validar JSON inválido, corregir, diff y guardar
    await page.getByTestId('project-editor-path').fill('config/app.json');
    await expect(page.getByTestId('project-editor-target')).toContainText('config/pipeline.yaml');
    await expect(page.getByTestId('project-editor-target')).toContainText('Guardar modifica el archivo abierto.');
    await page.getByTestId('project-editor-open').click();
    await expect(editorTextarea).toHaveValue(initialJson);
    await expect(validationBox).toContainText('Validación correcta');

    await editorTextarea.fill('{"service": "arconte-demo",}');
    await expect(validationBox).toContainText('El contenido tiene errores de validación');
    await expect(saveBtn).toBeDisabled();

    await editorTextarea.fill(updatedJson);
    await expect(validationBox).toContainText('Validación correcta');
    await page.getByRole('button', { name: 'Vista previa de cambios' }).click();
    await expect(diffSection).toContainText('+1 / −1');
    await expect(diffSection).toContainText('+  "retries": 5');

    await page.getByLabel('Resumen del cambio').fill('Subir retries a 5');
    await saveBtn.click();
    await expect(page.getByTestId('project-editor-panel').getByRole('status')).toContainText('Documento guardado.');
    await expect(page.getByTestId('project-editor-history')).toContainText('Subir retries a 5');

    // -------------------------------------------------------------------------
    // 2. E10-6 ResearchExperiment: crear corridas con dataset SHA-256 real, resultados y comparación
    // -------------------------------------------------------------------------
    await openSettings(page, 'models');
    const researchSection = page.getByTestId('research-experiment-section');
    await researchSection.locator('summary').click();
    await expect(researchSection).toHaveAttribute('open', '');

    await expect(researchSection.locator('#research-project option', { hasText: project.name })).toHaveCount(1);
    await researchSection.locator('#research-project').selectOption(project.id);

    const guide = researchSection.getByRole('group', { name: 'Atajos del cuaderno' });
    await expect(guide).toContainText('1 / 5 campos obligatorios');
    await guide.getByRole('button', { name: /Ir al primer campo pendiente/ }).click();
    await expect(researchSection.locator('#research-title')).toBeFocused();

    // Experimento A
    await researchSection.locator('#research-title').fill('Experimento Base A');
    await researchSection.locator('#research-hypothesis').fill('Umbral base mantiene estabilidad');
    await researchSection.locator('#research-method').fill('Validación cruzada k=5');
    await researchSection.locator('#research-seed').fill('42');
    await researchSection.locator('#research-runtime').fill('node-22');
    await researchSection.locator('#research-params').fill('{"lr": 0.05, "epochs": 10}');
    await page.getByTestId('research-exp-create-btn').click();
    await expect(researchSection).toContainText('Experimento creado.');
    await expect(researchSection).toContainText('Seed: 42');

    // Vincular dataset real con SHA-256 verificado en disco
    await researchSection.locator('#research-dataset-label').fill('cohort');
    await researchSection.locator('#research-dataset-version').fill('v1');
    await researchSection.locator('#research-dataset-path').fill('datasets/cohort-a.csv');
    await researchSection.locator('#research-dataset-hash').fill(datasetASha);
    await researchSection.getByRole('button', { name: 'Registrar dataset' }).click();
    await expect(researchSection).toContainText(`cohort · v1 · ${datasetASha} · datasets/cohort-a.csv`);

    await researchSection.locator('#research-add-source').selectOption(datasetASha);
    await expect(researchSection.locator('#research-step-inputs')).toHaveValue(datasetASha);
    await expect(researchSection.locator('#research-add-source option').last()).toBeDisabled();
    await researchSection.locator('#research-step-inputs').fill('');

    await researchSection.getByRole('button', { name: 'Verificar integridad' }).click();
    await expect(researchSection).toContainText('Todos intactos');
    await expect(researchSection).toContainText(`intact · esperado ${datasetASha} · actual ${datasetASha}`);

    await researchSection.locator('#research-verdict').selectOption('inconclusive');
    await researchSection.locator('#research-metrics').fill('{"f1": 0.75, "loss": 0.5}');
    await researchSection.locator('#research-notes').fill('Corrida base A');
    await researchSection.getByRole('button', { name: 'Registrar resultado' }).click();
    await expect(researchSection).toContainText('inconclusive · {"f1":0.75,"loss":0.5}');

    // Experimento B
    await researchSection.locator('#research-title').fill('Experimento Variante B');
    await researchSection.locator('#research-hypothesis').fill('Ajuste de lr mejora F1');
    await researchSection.locator('#research-method').fill('Validación cruzada k=5 ajustada');
    await researchSection.locator('#research-seed').fill('101');
    await researchSection.locator('#research-runtime').fill('node-22');
    await researchSection.locator('#research-params').fill('{"lr": 0.01, "epochs": 10}');
    await page.getByTestId('research-exp-create-btn').click();
    await expect(researchSection).toContainText('Seed: 101');
    await expect(researchSection.getByTestId('research-active-target')).toContainText(project.name);
    await expect(researchSection.locator('#research-dataset-path')).toHaveValue('');
    await expect(researchSection.locator('#research-metrics')).toHaveValue('{}');
    await expect(researchSection.locator('#research-notes')).toHaveValue('');
    await expect(researchSection.getByRole('button', { name: 'Registrar resultado' })).toBeDisabled();

    await researchSection.locator('#research-dataset-label').fill('cohort');
    await researchSection.locator('#research-dataset-version').fill('v2');
    await researchSection.locator('#research-dataset-path').fill('datasets/cohort-b.csv');
    await researchSection.locator('#research-dataset-hash').fill(datasetBSha);
    await researchSection.getByRole('button', { name: 'Registrar dataset' }).click();
    await expect(researchSection).toContainText(`cohort · v2 · ${datasetBSha} · datasets/cohort-b.csv`);

    await researchSection.locator('#research-verdict').selectOption('supported');
    await researchSection.locator('#research-metrics').fill('{"f1": 0.875, "loss": 0.25}');
    await researchSection.locator('#research-notes').fill('Mejora confirmada B');
    await researchSection.getByRole('button', { name: 'Registrar resultado' }).click();
    await expect(researchSection).toContainText('supported · {"f1":0.875,"loss":0.25}');

    // Comparar Experimento A vs B
    const expAOption = await researchSection
      .locator('#research-compare-a option', { hasText: 'Experimento Base A' })
      .getAttribute('value');
    const expBOption = await researchSection
      .locator('#research-compare-b option', { hasText: 'Experimento Variante B' })
      .getAttribute('value');
    expect(expAOption).toBeTruthy();
    expect(expBOption).toBeTruthy();

    await researchSection.locator('#research-compare-a').selectOption(expAOption!);
    await researchSection.locator('#research-compare-b').selectOption(expBOption!);
    await page.getByTestId('research-exp-compare-btn').click();
    await expect(researchSection).toContainText('Seed: diferente (A: 42, B: 101)');
    await expect(researchSection).toContainText('"key": "lr"');
    await expect(researchSection).toContainText('"delta": 0.125');
    await expect(researchSection).toContainText('"delta": -0.25');

    // -------------------------------------------------------------------------
    // 3. Cerrar y reabrir Electron para verificar persistencia de E4-2 y E10-6
    // -------------------------------------------------------------------------
    await desktop.close();
    desktop = await launchDesktop();
    const page2 = await desktop.firstWindow();

    // Persistencia E4-2
    await openProjectProduction(page2, project.id, 'editor');
    await page2.getByTestId('project-editor-path').fill('config/pipeline.yaml');
    await page2.getByTestId('project-editor-open').click();
    await expect(page2.getByTestId('project-editor-textarea')).toHaveValue(updatedYaml);
    await expect(page2.getByTestId('project-editor-history')).toContainText('Aumentar workers y paso report');

    await page2.getByTestId('project-editor-path').fill('config/app.json');
    await page2.getByTestId('project-editor-open').click();
    await expect(page2.getByTestId('project-editor-textarea')).toHaveValue(updatedJson);
    await expect(page2.getByTestId('project-editor-history')).toContainText('Subir retries a 5');

    expect(await readFile(join(workDir, 'config', 'pipeline.yaml'), 'utf8')).toBe(updatedYaml);
    expect(await readFile(join(workDir, 'config', 'app.json'), 'utf8')).toBe(updatedJson);

    // Persistencia E10-6
    await openSettings(page2, 'models');
    const researchSection2 = page2.getByTestId('research-experiment-section');
    await researchSection2.locator('summary').click();
    await expect(researchSection2).toHaveAttribute('open', '');

    await researchSection2.locator('#research-active').selectOption(expAOption!);
    await expect(researchSection2).toContainText('Seed: 42');
    await expect(researchSection2).toContainText(`cohort · v1 · ${datasetASha}`);
    await expect(researchSection2).toContainText('inconclusive · {"f1":0.75,"loss":0.5}');

    await researchSection2.locator('#research-active').selectOption(expBOption!);
    await expect(researchSection2).toContainText('Seed: 101');
    await expect(researchSection2).toContainText(`cohort · v2 · ${datasetBSha}`);
    await expect(researchSection2).toContainText('supported · {"f1":0.875,"loss":0.25}');

    await researchSection2.locator('#research-compare-a').selectOption(expAOption!);
    await researchSection2.locator('#research-compare-b').selectOption(expBOption!);
    await page2.getByTestId('research-exp-compare-btn').click();
    await expect(researchSection2).toContainText('"delta": 0.125');

    // -------------------------------------------------------------------------
    // 4. X-13 Support Bundle: vista previa acotada, redacción sintética y compuerta de aprobación
    // -------------------------------------------------------------------------
    const syntheticApiKey = ['nv', 'api-', 'test', '0123456789abcdef', '0123456789abcdef'].join('');
    const syntheticBearer = ['Bea', 'rer ', 'sintetico_token_abcdef1234'].join('');
    const syntheticPrivatePath = ['C:', 'Users', 'persona_sintetica', 'secretos', 'archivo.txt'].join('\\');
    const syntheticMarker = 'sintetico_token_abcdef1234';

    // Sembrar 215 líneas de log (> límite de 200 en vista previa) y un diagnóstico > 16 KiB
    const supportLogsDir = join(dataDir, 'support', 'logs');
    const supportDiagDir = join(dataDir, 'support', 'diagnostics');
    await mkdir(supportLogsDir, { recursive: true });
    await mkdir(supportDiagDir, { recursive: true });

    const logLines: string[] = [];
    for (let i = 0; i < 214; i++) {
      logLines.push(
        JSON.stringify({
          timestamp: `2026-12-08T10:00:${String(i % 60).padStart(2, '0')}.000Z`,
          level: 'info',
          source: 'e2e-synthetic',
          message: `evento-${i}`,
        }),
      );
    }
    logLines.push(
      JSON.stringify({
        timestamp: '2026-12-08T10:05:00.000Z',
        level: 'warn',
        source: 'e2e-redaction',
        message: `Fallo en ${syntheticPrivatePath} con ${syntheticApiKey} y ${syntheticBearer}`,
      }),
    );
    await writeFile(join(supportLogsDir, 'arconte-support.jsonl'), `${logLines.join('\n')}\n`, 'utf8');

    const oversizedDiagPayload = JSON.stringify({
      status: 'ok',
      path: syntheticPrivatePath,
      padding: 'D'.repeat(22_000),
    });
    await writeFile(join(supportDiagDir, 'diag-bounded.json'), oversizedDiagPayload, 'utf8');

    const supportOutPath = join(exportDir, 'soporte-x13-e2e.json');
    await openSettings(page2, 'backups-data');
    const supportSection = page2.getByTestId('support-bundle-section');
    await expect(supportSection).toBeVisible();

    await page2.getByTestId('support-output-path').fill(supportOutPath);
    await page2
      .locator('#support-notes')
      .fill(`Notas de prueba ${syntheticApiKey} ${syntheticPrivatePath}`);
    await page2.getByTestId('support-preview-btn').click();

    const previewBox = page2.getByTestId('support-preview-result');
    await expect(previewBox).toBeVisible();

    // Vista previa acotada: máximo 200 entradas de log y extractos de archivo truncados (<= 16 KiB)
    await expect(page2.getByTestId('support-preview-logs')).toContainText('Logs redactados (200)');
    const previewText = await previewBox.innerText();
    expect(previewText).not.toContain('test0123456789abcdef');
    expect(previewText).not.toContain(syntheticMarker);
    expect(previewText).not.toContain('persona_sintetica');
    expect(previewText).toContain('[REDACTED:');
    const diagExcerptPre = previewBox.locator('.forge-audit-item', { hasText: 'diagnostics/diag-bounded.json' }).locator('pre');
    await expect(diagExcerptPre).toBeVisible();
    expect((await diagExcerptPre.innerText()).length).toBeLessThanOrEqual(16_384);

    // Compuerta de aprobación obligatoria antes de exportar + comportamiento cancelar/desmarcar
    const approveCheckbox = page2.getByTestId('support-approve-checkbox');
    const exportBtn = page2.getByTestId('support-export-btn');
    await expect(approveCheckbox).not.toBeChecked();
    await expect(exportBtn).toBeDisabled();
    expect(existsSync(supportOutPath)).toBe(false);

    // Verificar rechazo directo por IPC si userReviewedAndApproved !== true
    const previewHeading = await previewBox.locator('strong').first().innerText();
    const previewIdMatch = previewHeading.match(/Vista previa\s+(sb_[a-zA-Z0-9_-]+)/);
    expect(previewIdMatch?.[1]).toBeTruthy();
    const rejectedWithoutApproval = await page2.evaluate(async id => {
      try {
        await window.arconte.supportBundle.exportSupportBundle({
          previewId: id,
          previewSha256: '0'.repeat(64),
          userReviewedAndApproved: false,
        });
        return false;
      } catch {
        return true;
      }
    }, previewIdMatch![1]!);
    expect(rejectedWithoutApproval).toBe(true);
    expect(existsSync(supportOutPath)).toBe(false);

    // Simular marcar y luego cancelar (desmarcar) y regenerar vista previa
    await approveCheckbox.check();
    await expect(exportBtn).toBeEnabled();
    await approveCheckbox.uncheck();
    await expect(exportBtn).toBeDisabled();
    expect(existsSync(supportOutPath)).toBe(false);

    // Regenerar vista previa debe reiniciar la aprobación a desmarcada
    await approveCheckbox.check();
    await expect(exportBtn).toBeEnabled();
    await page2.getByTestId('support-preview-btn').click();
    await expect(approveCheckbox).not.toBeChecked();
    await expect(exportBtn).toBeDisabled();

    // Aprobación explícita y exportación final
    await approveCheckbox.check();
    await expect(exportBtn).toBeEnabled();
    await exportBtn.click();

    await expect(page2.getByTestId('support-export-result')).toBeVisible();
    expect(existsSync(supportOutPath)).toBe(true);

    const exportedRaw = await readFile(supportOutPath, 'utf8');
    expect(exportedRaw).not.toContain('test0123456789abcdef');
    expect(exportedRaw).not.toContain(syntheticMarker);
    expect(exportedRaw).not.toContain('persona_sintetica');
    const exportedJson = JSON.parse(exportedRaw) as {
      approvedByUser: boolean;
      logExcerpt: unknown[];
      fileExcerpts: Array<{ relativePath: string; previewText: string; truncated: boolean }>;
      redactions: { totalRedactions: number };
    };
    expect(exportedJson.approvedByUser).toBe(true);
    expect(exportedJson.logExcerpt.length).toBeLessThanOrEqual(200);
    expect(exportedJson.redactions.totalRedactions).toBeGreaterThanOrEqual(3);
    const diagExported = exportedJson.fileExcerpts.find(f => f.relativePath === 'diagnostics/diag-bounded.json');
    expect(diagExported?.truncated).toBe(true);
    expect(diagExported!.previewText.length).toBeLessThanOrEqual(16_384);
  } finally {
    if (desktop) {
      await desktop.close();
    }
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});
