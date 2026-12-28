import { existsSync, readFileSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { _electron, expect as within5s, type ElectronApplication, type Page } from '@playwright/test';
import type { LiveProvider } from '../../../packages/contracts/src/live-chat.ts';
import type { Play, Stage } from '../../fixtures/live-clients.ts';
import { reviewer, testApp } from './extension-fixture.ts';

/** Abrir a un agente y unir lo suyo son muchas órdenes de Git: en un equipo saturado, cada una tarda seis veces más. */
export const expect = within5s.configure({ timeout: 60_000 });

const relay = join('packages', 'arconte-mcp', 'bin');
/** El relevo no está en el repositorio: lo compila `npm run build:mcp:win`. Sin él, los agentes no llegan a LIENZO. */
export const hasRelay = existsSync(join(relay, 'ArconteMcp.exe'));

/** La aplicación con agentes simulados. Todo lo demás es real: permisos, sesión, copias, Git, unión y pantalla. */
async function liveApp(root: string, bilingual: boolean) {
  let patched = 0;
  const copy = await testApp(root, {
    name: 'agentes-simulados',
    setup(api) {
      api.onLoad({ filter: /[\\/]extension-agent\.ts$/ }, () => ({ loader: 'ts', contents: reviewer }));
      api.onLoad({ filter: /[\\/]governance[\\/]live-chat\.ts$/ }, async ({ path }) => {
        const source = await readFile(path, 'utf8'), real = 'clients: clients(host)';
        patched += source.split(real).length - 1;
        return { loader: 'ts', contents: `import { scriptedClients, stage } from ${JSON.stringify(resolve('tests/fixtures/live-clients.ts'))};\nstage();\n${source.replace(real, 'clients: scriptedClients()')}` };
      });
    },
  }, bilingual);
  expect(patched, 'los clientes del chat en vivo se sustituyen en un solo sitio').toBe(1);
  if (hasRelay) await cp(relay, join(copy, relay), { recursive: true });
  return copy;
}

export interface LiveWorld {
  page: Page;
  app: ElectronApplication;
  errors: string[];
  project: { id: string; folder: string };
  read(path: string): string;
  exists(path: string): boolean;
  /** Lo que hará un agente en sus turnos. La función corre en el proceso principal: no puede usar nada de fuera. */
  play(provider: LiveProvider, act: Play): Promise<void>;
  signal(name: string): Promise<void>;
  /** Mensajes que ha recibido un agente. */
  sent(provider: LiveProvider): Promise<string[]>;
  /** Pulsa «Empezar» y aprueba en la ventana de ARCONTE. */
  start(message: string): Promise<string>;
  restart(): Promise<void>;
}

export async function withLive(files: Record<string, string>, use: (world: LiveWorld) => Promise<void>, { language = 'es' as 'es' | 'en' } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'arconte-vivo-')), folder = join(root, 'agenda'), errors: string[] = [];
  let app: ElectronApplication | undefined;
  try {
    for (const [path, text] of Object.entries(files)) { await mkdir(dirname(join(folder, path)), { recursive: true }); await writeFile(join(folder, path), text); }
    const copy = await liveApp(root, language === 'en');
    const open = async () => {
      app = await _electron.launch({
        args: [copy],
        env: {
          ...process.env, ARCONTE_DATA_DIR: join(root, 'data'), ARCONTE_LANGUAGE: language,
          ...Object.fromEntries(['CLAUDE', 'CODEX', 'ANTIGRAVITY', 'GEMINI', 'OPENCODE'].map(name => [`ARCONTE_${name}_MEMORY_ROOT`, 'none'])),
        } as Record<string, string>,
      });
      world.app = app;
      world.page = await app.firstWindow();
      world.page.on('pageerror', error => errors.push(error.message));
      world.page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
      await world.page.setViewportSize({ width: 1440, height: 940 });
      await world.page.getByTestId('nav-direct-chat').waitFor();
    };
    const world = {
      errors, project: { id: '', folder },
      read: path => readFileSync(join(folder, path), 'utf8'),
      exists: path => existsSync(join(folder, path)),
      play: (provider, act) => world.app.evaluate((_, [who, source]) => { (globalThis as unknown as { liveStage: Stage }).liveStage.plays[who as LiveProvider] = (0, eval)(`(${source})`); }, [provider, act.toString()]),
      signal: name => world.app.evaluate((_, signal) => { (globalThis as unknown as { liveStage: Stage }).liveStage.signals.add(signal); }, name),
      sent: provider => world.app.evaluate((_, who) => (globalThis as unknown as { liveStage: Stage }).liveStage.sent.filter(([from]) => from === who).map(([, text]) => text), provider),
      async start(message) {
        const { page } = world, form = page.locator('.lc-start');
        await form.locator('textarea').fill(message);
        const asked = world.app.waitForEvent('window');
        await form.locator('button[type=submit]').click();
        const review = await asked, text = await review.locator('body').innerText();
        await expect(review.locator('#confirm')).toBeEnabled();
        await review.locator('#confirm').click();
        await expect(page.locator('.lc-roster')).toBeVisible();
        return text;
      },
      async restart() { await world.app.close(); await open(); },
    } as LiveWorld;
    await open();
    world.project.id = await world.page.evaluate(async path => (await window.arconte.acp.createProject('Agenda', path)).id, folder);
    await use(world);
  } finally {
    await app?.close().catch(() => {});
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

/** Abre el chat en equipo del proyecto, con estos clientes y sin comprobación. */
export async function openTeam({ page, project }: LiveWorld, clients: readonly string[]) {
  await page.reload();
  await page.getByTestId('nav-direct-chat').click();
  await page.getByTestId('chat-project').selectOption(project.id);
  await page.getByTestId('chat-mode-live').click();
  await chooseTeam(page, clients);
}

/** Deja en la lista de inicio solo estos clientes, en este orden. */
export async function chooseTeam(page: Page, clients: readonly string[]) {
  const team = page.locator('.lc-team > li');
  await expect(team.first()).toBeVisible();
  for (const name of clients) {
    await page.locator('.lc-start .lc-add').click();
    const menu = page.locator('.lc-start :popover-open');
    await menu.locator('.lc-option', { hasText: name }).click();
    await menu.locator('.button.primary').click();
  }
  while (await team.count() > clients.length) await team.first().locator('.lc-quiet').click();
}
