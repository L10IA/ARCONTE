import { extensionFixture } from './helpers/extension-fixture.ts';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test, type ElectronApplication } from '@playwright/test';
import { openSettings } from './helpers/routes.ts';

test('bienvenida y Organización comparten la revisión y la biblioteca conserva copias y alcances', async ({}, info) => {
  test.setTimeout(100_000);
  const root = await mkdtemp(join(tmpdir(), 'arconte-extensiones-e2e-'));
  const codex = join(root, '.codex');
  const skill = join(codex, 'skills', 'resumir-brief');
  const plugin = join(codex, 'plugins', 'cache', 'local', 'agenda-editorial', '1.0.0');
  const pluginName = 'agenda-editorial';
  const skillName = 'resumir-brief';
  const skillFile = join(skill, 'SKILL.md');
  const manual = join(root, 'flujos', 'revisar-agenda');
  const skillBody = (version: string) => '---\nname: resumir-brief\ndescription: Resume una ficha editorial.\nversion: ' + version + '\n---\nResume los acuerdos de la ficha. ' + version;
  let desktop: ElectronApplication | undefined;
  try {
    await mkdir(skill, { recursive: true });
    await writeFile(skillFile, skillBody('1.0.0'));
    await mkdir(manual, { recursive: true });
    await writeFile(join(manual, 'SKILL.md'), '---\nname: revisar-agenda\ndescription: Revisa acuerdos.\n---\nAnota los acuerdos pendientes.');
    await mkdir(join(plugin, '.codex-plugin'), { recursive: true });
    await mkdir(join(plugin, 'commands'));
    await writeFile(join(plugin, '.codex-plugin', 'plugin.json'), JSON.stringify({ name: pluginName, description: 'Prepara la agenda.', version: '1.0.0' }));
    await writeFile(join(plugin, 'commands', 'agenda.md'), 'Agrupa los temas por semana.');
    const roaming = join(root, 'AppData', 'Roaming');
    const local = join(root, 'AppData', 'Local');
    await Promise.all([mkdir(roaming, { recursive: true }), mkdir(local, { recursive: true })]);
    const fixture = await extensionFixture(root);
    desktop = await _electron.launch({ args:[fixture], env: {
      ...process.env, ARCONTE_DATA_DIR: join(root, 'state'), USERPROFILE: root, HOME: root, CODEX_HOME: codex,
      APPDATA: roaming, LOCALAPPDATA: local,
      CLAUDE_CONFIG_DIR: join(root, '.claude'), OPENCODE_CONFIG_DIR: join(root, 'opencode'),
    } });
    const page = await desktop.firstWindow();
    await page.getByRole('button', { name: 'Inicio', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Cómo funciona ARCONTE' })).toBeVisible();
    const ids = await page.evaluate(async () => {
      const api = window.arconte.organization;
      await api.create({ kind: 'organization', name: 'Redacción' });
      await api.create({ kind: 'project', name: 'Revista' });
      const graph = await api.create({ kind: 'project', name: 'Archivo' });
      const org = graph.entities.find(e => e.name === 'Redacción')!;
      const revista = graph.entities.find(e => e.name === 'Revista')!;
      const archivo = graph.entities.find(e => e.name === 'Archivo')!;
      await api.relate({ parentId: org.id, parentRevision: org.revision, childId: revista.id, childRevision: revista.revision });
      return { org: org.id, revista: revista.id, archivo: archivo.id };
    });

    await page.getByRole('combobox', { name: 'Aspecto' }).selectOption('dark');
    await page.getByRole('button', { name: 'Siguiente paso' }).click();
    await page.getByRole('button', { name: 'Siguiente paso' }).click();
    const welcomeSkills = page.getByRole('button', { name: 'Migrar skills' });
    await welcomeSkills.click();
    const review = page.getByRole('dialog', { name: 'Importar skills', exact: true });
    await expect(review.getByRole('checkbox', { name: 'Importar ' + skillName })).toBeChecked();
    // Si Codex está instalado, al arrancar deja las suyas en esa carpeta. No se marcan solas.
    await expect(review.getByRole('checkbox', { name: /^Importar /, checked: true })).toHaveCount(1);
    await review.getByRole('button', { name: 'Ver instrucciones de ' + skillName }).click();
    const preview = page.getByRole('dialog', { name: 'Instrucciones', exact: true });
    await expect(preview.getByLabel('Contenido de las instrucciones')).toContainText('Resume los acuerdos');
    await page.keyboard.press('Escape');
    await expect(review.getByRole('button', { name: 'Ver instrucciones de ' + skillName })).toBeFocused();
    const choose = review.getByRole('button', { name: 'Cambiar alcance de ' + skillName });
    await choose.click();
    const scope = page.getByRole('dialog', { name: 'Alcance de uso' });
    await scope.getByRole('radio', { name: /Solo en organizaciones/ }).check();
    await scope.getByRole('checkbox', { name: 'Redacción', exact: true }).check();
    await expect(scope.getByRole('checkbox', { name: /Revista/ })).toBeDisabled();
    await scope.getByRole('checkbox', { name: 'Archivo', exact: true }).check();
    await expect(scope.getByText('2 proyectos incluidos')).toBeVisible();
    await info.attach('alcance-oscuro', { body: await scope.screenshot(), contentType: 'image/png' });
    await scope.getByRole('button', { name: 'Guardar alcance' }).click();
    await expect(choose).toBeFocused();
    await desktop.evaluate(({ dialog }, folder) => {
      let canceled = true;
      dialog.showOpenDialog = async () => {
        if (canceled) { canceled = false; return { canceled: true, filePaths: [] }; }
        return { canceled: false, filePaths: [folder] };
      };
    }, manual);
    const mainChoice = review.getByRole('checkbox', { name: 'Importar ' + skillName });
    await mainChoice.uncheck();
    await review.getByRole('button', { name: 'Añadir carpeta' }).click();
    await expect(mainChoice).not.toBeChecked();
    await review.getByRole('button', { name: 'Añadir carpeta' }).click();
    const manualChoice = review.getByRole('checkbox', { name: 'Importar revisar-agenda' });
    await expect(manualChoice).toBeChecked();
    await expect(mainChoice).not.toBeChecked();
    await manualChoice.uncheck();
    await mainChoice.check();
    await review.getByRole('button', { name: 'Importar selección' }).click();
    await expect(review.getByRole('heading', { name: 'Importación completada' })).toBeVisible();
    await review.getByRole('button', { name: 'Listo' }).click();
    await expect(welcomeSkills).toBeFocused();
    const welcomePlugins = page.getByRole('button', { name: 'Migrar plugins' });
    await welcomePlugins.click();
    const plugins = page.getByRole('dialog', { name: 'Importar plugins', exact: true });
    await expect(plugins.getByRole('checkbox', { name: 'Importar ' + pluginName })).toBeChecked();
    await page.keyboard.press('Escape');
    await expect(welcomePlugins).toBeFocused();
    await page.getByRole('combobox', { name: 'Aspecto' }).selectOption('light');

    await page.getByRole('button', { name: 'Organización', exact: true }).click();
    await page.getByRole('button', { name: 'Importar plugins', exact: true }).click();
    await plugins.getByRole('button', { name: 'Importar selección' }).click();
    await plugins.getByRole('button', { name: 'Abrir biblioteca' }).click();
    const library = page.getByRole('region', { name: 'Skills y plugins' });
    await expect(library.getByRole('button', { name: pluginName, exact: true })).toBeFocused();
    await library.getByRole('button', { name: 'Activar plugin', exact: true }).click();
    await scope.getByRole('radio', { name: /En todo ARCONTE/ }).check();
    await scope.getByRole('button', { name: 'Guardar y activar' }).click();
    await expect(library.getByRole('list').getByText('Activo', { exact: true })).toBeVisible();
    await library.getByRole('button', { name: /^Skills / }).click();
    await library.getByRole('combobox', { name: 'Alcance', exact: true }).selectOption(ids.revista);
    await library.getByRole('button', { name: skillName, exact: true }).click();
    await library.getByRole('button', { name: 'Activar skill' }).click();
    await library.getByRole('button', { name: 'Editar copia' }).click();
    const editor = page.getByRole('dialog', { name: 'Editar copia de la skill' });
    await editor.getByRole('textbox').fill('Instrucciones editadas en ARCONTE.');
    await editor.getByRole('button', { name: 'Guardar versión' }).click();
    await expect(library.getByRole('status')).toContainText('Versión editada');
    expect(await readFile(skillFile, 'utf8')).toEqual(skillBody('1.0.0'));
    await library.getByRole('button', { name: 'Revisar actualizaciones' }).click();
    const updateReview = page.getByRole('dialog', { name: 'Revisar actualización' });
    await expect(updateReview.getByRole('checkbox', { name: 'Importar ' + skillName })).toBeDisabled();
    await expect(updateReview.getByRole('checkbox', { name: 'Importar revisar-agenda' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await writeFile(skillFile, skillBody('2.0.0'));
    await library.getByRole('button', { name: 'Revisar actualizaciones' }).click();
    await expect(updateReview.getByRole('checkbox', { name: 'Importar ' + skillName })).toBeChecked();
    await updateReview.getByRole('button', { name: 'Importar selección' }).click();
    await updateReview.getByRole('button', { name: 'Listo' }).click();
    await expect(library.getByText(/2.0.0/).first()).toBeVisible();
    await library.getByText('Versiones guardadas', { exact: true }).click();
    const editedVersion = library.locator('.extension-versions li').filter({ hasText: 'Copia' });
    await editedVersion.getByRole('button', { name: 'Restaurar versión' }).click();
    await page.getByRole('dialog', { name: 'Restaurar versión' }).getByRole('button', { name: 'Restaurar', exact: true }).click();
    await expect(library.getByRole('status')).toContainText('restaurada');
    await library.getByRole('button',{name:'Activar skill',exact:true}).click();
    await expect(library.getByRole('button',{name:'Desactivar skill',exact:true})).toBeVisible();
    const [storedSkill, storedPlugin] = await page.evaluate(async () => {
      const items = await window.arconte.localExtensions.list();
      return [items.find(i => i.kind === 'skill')!, items.find(i => i.kind === 'plugin')!];
    });
    expect(storedSkill!.scope).toEqual({ mode: 'selected', organizationIds: [ids.org], projectIds: [ids.archivo] });
    expect(storedSkill!.enabled).toBe(true);
    expect(storedSkill!.version).toMatch(/Copia/);
    expect(storedPlugin!.scope).toEqual({ mode: 'global' });
    await library.getByRole('checkbox', { name: 'Seleccionar ' + skillName }).check();
    await library.getByRole('group', { name: 'Acciones de la selección' }).getByRole('button', { name: 'Desactivar', exact: true }).click();
    await expect(library.getByRole('list', { name: 'Biblioteca de skills' }).getByText('Inactivo', { exact: true })).toBeVisible();
    await page.reload();
    await openSettings(page, 'local-extensions');
    await expect(library.getByRole('list', { name: 'Biblioteca de skills' }).getByText('Inactivo', { exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath('biblioteca-skills.png'), fullPage: true });
    await page.setViewportSize({ width: 640, height: 820 });
    await library.getByRole('button', { name: skillName, exact: true }).click();
    await library.getByRole('button', { name: 'Quitar de la biblioteca' }).click();
    await page.getByRole('dialog', { name: 'Quitar de la biblioteca' }).getByRole('button', { name: 'Confirmar y quitar' }).click();
    await expect(library.getByRole('heading', { name: 'Aún no has importado skills' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await readFile(skillFile, 'utf8')).toEqual(skillBody('2.0.0'));
  } finally {
    await desktop?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});
