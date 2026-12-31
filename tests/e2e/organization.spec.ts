import { expectProject } from './helpers/chat-shell.ts';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { _electron, expect, test, type Page } from '@playwright/test';
import { TaskService } from '../../packages/core/src/task-service.ts';
import type { OrganizationKind } from '../../packages/contracts/src/organization.ts';

test.describe.configure({ timeout: 120_000 });

const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
const launch = (data: string) => _electron.launch({ executablePath, args: executablePath ? [] : ['.'], env: { ...process.env, ARCONTE_DATA_DIR: data } });
async function cleanup(root: string) {
  expect(dirname(resolve(root))).toBe(resolve(tmpdir()));
  expect(root).toContain('arconte-organization-e2e-');
  await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
}
async function create(page: Page, kind: OrganizationKind, name: string) {
  await page.getByRole('button', { name: 'Nuevo elemento', exact: true }).click();
  await page.getByLabel('Tipo', { exact: true }).selectOption(kind);
  await page.getByLabel('Nombre del elemento', { exact: true }).fill(name);
  await page.getByRole('button', { name: 'Guardar elemento', exact: true }).click();
  await expect(page.locator('#org-detail-title')).toHaveText(name);
  const state = await page.evaluate(() => window.arconte.organization.snapshot());
  return state.entities.find(entity => entity.name === name)!;
}
async function select(page: Page, name: string) {
  await page.locator('.org-item').filter({ has: page.getByText(name, { exact: true }) }).click();
  await expect(page.locator('#org-detail-title')).toHaveText(name);
}
async function relate(page: Page, childId: string) {
  await page.getByLabel('Añadir elemento relacionado', { exact: true }).selectOption(childId);
  await page.getByRole('button', { name: 'Relacionar elemento', exact: true }).click();
  await expect(page.locator('.organization-workspace > [role=status]')).toContainText('Relación guardada.');
}

test('organization CRUD, shared relations, archive/restore, context and reopening', async ({}, info) => {
  const root = await mkdtemp(join(tmpdir(), 'arconte-organization-e2e-'));
  const data = join(root, 'state'); await mkdir(data);
  const tasks = new TaskService(join(data, 'arconte.sqlite'));
  tasks.createTask({ title: 'Tarea conservada del equipo', workspaceId: 'local' }); tasks.close();
  let desktop = await launch(data);
  try {
    let page = await desktop.firstWindow();
    await page.getByRole('button', { name: 'Organización', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Organización', exact: true })).toBeFocused();
    const product = await create(page, 'product', 'Catálogo de prueba');
    const organization = await create(page, 'organization', 'Equipo editorial');
    const projects = [];
    for (const name of ['Proyecto Norte', 'Proyecto Centro', 'Proyecto Sur']) projects.push(await create(page, 'project', name));
    const repository = await create(page, 'repository', 'Repositorio compartido');
    const repositoryUrl = 'https://example.org/equipo/compartido.git';
    await page.getByRole('button', { name: 'Editar elemento', exact: true }).click();
    await page.getByLabel('Ubicación', { exact: true }).selectOption('remote-url');
    await page.getByLabel('Dirección del repositorio', { exact: true }).fill(repositoryUrl);
    await page.getByRole('button', { name: 'Guardar elemento', exact: true }).click();
    await expect(page.locator('.org-path')).toHaveText(repositoryUrl);
    const independent = await create(page, 'workspace', 'Espacio independiente');
    await page.getByRole('button', { name: 'Archivar elemento', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Restaurar elemento', exact: true })).toBeVisible();
    const snapshot = await page.evaluate(() => window.arconte.organization.snapshot());
    const local = snapshot.entities.find(entity => entity.source?.provider === 'tasks-v1' && entity.source.nativeId === 'local')!;
    await select(page, organization.name);
    await relate(page, projects[0]!.id);
    await expect(page.locator('.org-relations')).toContainText(projects[0]!.name);
    await select(page, product.name);
    for (const project of projects) await relate(page, project.id);
    await select(page, projects[0]!.name); await relate(page, repository.id);
    await select(page, projects[1]!.name); await relate(page, repository.id);
    await select(page, repository.name); await relate(page, local.id);
    await select(page, product.name);
    await expect(page.locator('.org-tasks')).toContainText('Tarea conservada del equipo');
    await select(page, projects[0]!.name);
    await page.getByRole('button', { name: 'Archivar elemento', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Restaurar elemento', exact: true })).toBeVisible();
    await select(page, projects[1]!.name);
    await expect(page.locator('.org-relations')).toContainText(repository.name);
    await expect(page.locator('.org-tasks')).toContainText('Tarea conservada del equipo');
    await page.getByLabel('Mostrar archivados', { exact: true }).check();
    await select(page, projects[0]!.name);
    await page.getByRole('button', { name: 'Restaurar elemento', exact: true }).click();
    await page.getByRole('button', { name: 'Editar elemento', exact: true }).click();
    await expect(page.getByLabel('Nombre del elemento', { exact: true })).toBeFocused();
    await page.getByLabel('Nombre del elemento', { exact: true }).fill('Proyecto Norte corregido');
    await page.getByRole('button', { name: 'Inicio', exact: true }).click();
    await page.getByRole('button', { name: 'Organización', exact: true }).click();
    await expect(page.getByLabel('Nombre del elemento', { exact: true })).toHaveValue('Proyecto Norte corregido');
    await page.getByRole('button', { name: 'Guardar elemento', exact: true }).click();
    await expect(page.locator('#org-detail-title')).toHaveText('Proyecto Norte corregido');
    await page.getByRole('button', { name: `Quitar relación con ${repository.name}`, exact: true }).click();
    await expect(page.locator('.org-tasks')).toHaveCount(0);
    await select(page, projects[1]!.name);
    await expect(page.locator('.org-tasks')).toContainText('Tarea conservada del equipo');
    await page.getByLabel('Título de la tarea', { exact: true }).fill('Revisar entrega de Centro');
    await page.getByRole('button', { name: 'Crear tarea', exact: true }).click();
    await expect(page.locator('.org-tasks')).toContainText('Revisar entrega de Centro');
    await expect(page.locator('.organization-workspace > [role=status]')).toContainText('Proyecto Centro');
    await select(page, 'Proyecto Norte corregido');
    await expect(page.locator('.org-tasks')).toHaveCount(0);
    await select(page, projects[1]!.name);
    for (const theme of ['light', 'dark']) {
      await page.getByRole('combobox', { name: 'Aspecto', exact: true }).selectOption(theme);
      for (const width of [1080, 640]) {
        await page.setViewportSize({ width, height: 720 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.screenshot({ path: info.outputPath(`organization-${theme}-${width}.png`), fullPage: true });
      }
    }
    const expected = await page.evaluate(() => window.arconte.organization.snapshot());
    await desktop.close(); desktop = await launch(data); page = await desktop.firstWindow();
    await page.getByRole('button', { name: 'Organización', exact: true }).click();
    await expect(page.locator('.org-item').filter({ hasText: 'Proyecto Norte corregido' })).toBeVisible();
    expect(await page.evaluate(() => window.arconte.organization.snapshot())).toEqual(expected);
    await select(page, repository.name);
    await expect(page.locator('.org-path')).toHaveText(repositoryUrl);
    await expect(page.locator('.org-item').filter({ hasText: independent.name })).toHaveCount(0);
    await page.getByLabel('Mostrar archivados', { exact: true }).check();
    await select(page, independent.name);
    await expect(page.getByRole('button', { name: 'Restaurar elemento', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Tareas locales', exact: true }).click();
    await expect(page.getByRole('button', { name: /Tarea conservada del equipo/ }).last()).toBeVisible();
  } finally { await desktop.close(); await cleanup(root); }
});

test('legacy workspace IDs and ACP labels with unpaired surrogates survive catalog edits and reopening', async () => {
  const root = await mkdtemp(join(tmpdir(), 'arconte-organization-e2e-'));
  const data = join(root, 'state'); await mkdir(join(data, 'acp'), { recursive: true });
  const at = '2026-11-17T12:00:00.000Z';
  const taskDatabase = join(data, 'arconte.sqlite');
  const tasks = new TaskService(taskDatabase);
  tasks.createTask({ title: 'Histórica con identificador opaco', workspaceId: 'legado\t\ninalterado' }); tasks.close();
  const acpPath = join(data, 'acp', 'workspace-v1.json');
  const displayName = 'Proyecto \ufffd de origen';
  const displayTitle = 'Conversación \ufffd conservada';
  const original = JSON.stringify({ format: 'arconte-acp-workspace', version: 1,
    projects: [{ id: 'acp-project', name: 'Proyecto \ud800 de origen', root, createdAt: at, requestedModel: null, confirmedModel: null, preferences: {}, agentVersion: null, executablePath: null }],
    tasks: [{ id: 'acp-task', projectId: 'acp-project', title: 'Conversación \udc00 conservada', createdAt: at, sessionId: null, state: 'running', stopReason: null, requestedModel: null, confirmedModel: null,
      history: [{ id: 'message-1', at, kind: 'assistant', text: 'Mensaje de origen conservado', turnId: 'turn-1' }] }],
  });
  const acpBefore = Buffer.from(original, 'utf8');
  await writeFile(acpPath, acpBefore); const databaseBefore = await readFile(taskDatabase);
  let desktop = await launch(data);
  try {
    let page = await desktop.firstWindow();
    await expect(page.getByTestId('inbox-prompt')).toBeEditable();
    await expectProject(page, '');
    const directory = await page.evaluate(()=>window.arconte.acp.directory());
    expect(Object.keys(directory.projects[0]!).sort()).toEqual(['id','name','root']);
    expect(Object.keys(directory.tasks[0]!).sort()).toEqual(['createdAt','id','projectId','title']);
    expect(await readFile(acpPath)).toEqual(acpBefore);
    await page.getByRole('button', { name: 'Organización', exact: true }).click();
    await expect(page.locator('.org-item').filter({ has: page.getByText(displayName, { exact: true }) })).toBeVisible();
    const snapshot = await page.evaluate(() => window.arconte.organization.snapshot());
    const historical = snapshot.entities.find(entity => entity.source?.nativeId === 'legado\t\ninalterado')!;
    const projectLocation = snapshot.entities.find(entity => entity.source?.provider === 'acp-v1' && entity.source.kind === 'project')!.location;
    expect(historical).toBeTruthy();
    await select(page, historical.name);
    await expect(page.locator('.org-tasks')).toContainText('Histórica con identificador opaco');
    await select(page, displayName);
    await expect(page.locator('.org-tasks strong')).toHaveText(displayTitle);
    await page.getByRole('button', { name: 'Editar elemento', exact: true }).click();
    await page.getByLabel('Nombre del elemento', { exact: true }).fill('Nombre corregido en Organización');
    await page.getByRole('button', { name: 'Guardar elemento', exact: true }).click();
    await page.getByRole('button', { name: 'Actualizar lista', exact: true }).click();
    await expect(page.locator('#org-detail-title')).toHaveText('Nombre corregido en Organización');
    const after = await page.evaluate(() => window.arconte.organization.snapshot());
    expect(after.entities.find(entity => entity.source?.provider === 'acp-v1' && entity.source.kind === 'project')!.location).toEqual(projectLocation);
    await desktop.close();
    desktop = await launch(data); page = await desktop.firstWindow();
    await page.getByRole('button', { name: 'Organización', exact: true }).click();
    await select(page, 'Nombre corregido en Organización');
    await expect(page.locator('.org-tasks strong')).toHaveText(displayTitle);
    expect(await page.evaluate(() => window.arconte.organization.snapshot())).toEqual(after);
    expect(await readFile(acpPath)).toEqual(acpBefore);
    expect(await readFile(taskDatabase)).toEqual(databaseBefore);
    // No ACP service was opened: even a saved running state remains byte-exact.
  } finally { await desktop.close(); await cleanup(root); }
});

test('unreadable source blocks changes without touching catalog; stale draft remains recoverable', async () => {
  const root = await mkdtemp(join(tmpdir(), 'arconte-organization-e2e-'));
  const data = join(root, 'state'); await mkdir(join(data, 'acp'), { recursive: true });
  const acpPath = join(data, 'acp', 'workspace-v1.json');
  const original = JSON.stringify({ format: 'arconte-acp-workspace', version: 1, projects: [], tasks: [] });
  await writeFile(acpPath, original);
  const desktop = await launch(data);
  try {
    const page = await desktop.firstWindow();
    await page.getByRole('button', { name: 'Organización', exact: true }).click();
    const entity = await create(page, 'project', 'Proyecto protegido');
    await page.getByRole('button', { name: 'Editar elemento', exact: true }).click();
    await page.getByLabel('Nombre del elemento', { exact: true }).fill('Mi borrador');
    await page.evaluate(input => window.arconte.organization.update(input), { id: entity.id, expectedRevision: entity.revision, name: 'Cambio concurrente' });
    await page.getByRole('button', { name: 'Guardar elemento', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('El elemento cambió');
    await expect(page.getByLabel('Nombre del elemento', { exact: true })).toHaveValue('Mi borrador');
    await page.getByRole('button', { name: 'Consultar versión actual', exact: true }).click();
    await expect(page.locator('.org-conflict')).toContainText('Cambio concurrente');
    await expect(page.locator('.org-conflict')).toContainText('Mi borrador');
    await expect(page.getByRole('button', { name: 'Guardar elemento', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'Conservar borrador sobre versión actual', exact: true }).click();
    await expect(page.getByLabel('Nombre del elemento', { exact: true })).toHaveValue('Mi borrador');
    await page.getByRole('button', { name: 'Guardar elemento', exact: true }).click();
    await expect(page.locator('#org-detail-title')).toHaveText('Mi borrador');
    const rows = () => {
      const database = new DatabaseSync(join(data, 'organization.sqlite'), { readOnly: true });
      try { return ['entities', 'relations', 'changes'].map(table => database.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()); }
      finally { database.close(); }
    };
    const before = rows();
    await page.getByRole('button', { name: 'Editar elemento', exact: true }).click();
    await page.getByLabel('Nombre del elemento', { exact: true }).fill('Borrador protegido del fallo de origen');
    await writeFile(acpPath, '{ invalid source');
    await page.getByRole('button', { name: 'Actualizar lista', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('proyectos de origen');
    await expect(page.getByRole('button', { name: 'Nuevo elemento', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Guardar elemento', exact: true })).toBeDisabled();
    await expect(page.getByLabel('Nombre del elemento', { exact: true })).toHaveValue('Borrador protegido del fallo de origen');
    expect(rows()).toEqual(before);
    const rejected = await page.evaluate(async input => {
      try { await window.arconte.organization.update(input); return false; }
      catch (error) { return String(error).includes('organization:source-unavailable'); }
    }, { id: entity.id, expectedRevision: entity.revision + 2, name: 'No debe guardarse' });
    expect(rejected).toBe(true); expect(rows()).toEqual(before);
    await writeFile(acpPath, original);
    await page.getByRole('button', { name: 'Actualizar lista', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Guardar elemento', exact: true })).toBeEnabled();
    await expect(page.getByLabel('Nombre del elemento', { exact: true })).toHaveValue('Borrador protegido del fallo de origen');
    expect(rows()).toEqual(before);
    // Valid ACP JSON can still contain a native identifier that SQLite would encode lossily.
    // The sync validation error belongs to the source, not the user's edit form.
    await writeFile(acpPath, JSON.stringify({ format: 'arconte-acp-workspace', version: 1, tasks: [], projects: [{
      id: '\ud800', name: 'Origen Unicode inválido', root, createdAt: '2026-11-17T12:00:00.000Z',
      requestedModel: null, confirmedModel: null, preferences: {}, agentVersion: null, executablePath: null,
    }] }));
    await page.getByRole('button', { name: 'Actualizar lista', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('proyectos de origen');
    await expect(page.getByRole('button', { name: 'Nuevo elemento', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Guardar elemento', exact: true })).toBeDisabled();
    await expect(page.getByLabel('Nombre del elemento', { exact: true })).toHaveValue('Borrador protegido del fallo de origen');
    expect(rows()).toEqual(before);
    const invalidSourceRejected = await page.evaluate(async () => {
      try { await window.arconte.organization.snapshot(); return false; }
      catch (error) { return String(error).includes('organization:source-unavailable'); }
    });
    expect(invalidSourceRejected).toBe(true); expect(rows()).toEqual(before);
    await writeFile(acpPath, original);
    await page.getByRole('button', { name: 'Actualizar lista', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Guardar elemento', exact: true })).toBeEnabled();
    await expect(page.getByLabel('Nombre del elemento', { exact: true })).toHaveValue('Borrador protegido del fallo de origen');
    expect(rows()).toEqual(before);
  } finally { await desktop.close(); await cleanup(root); }
});
