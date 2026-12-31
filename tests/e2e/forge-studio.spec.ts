import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test, type ElectronApplication } from '@playwright/test';
import { extensionFixture } from './helpers/extension-fixture.ts';
import { openForge, openForgeAdvanced } from './helpers/routes.ts';

type State = { calls: string[]; stale: boolean; fail: boolean };
type Main = typeof globalThis & { forgeTest: State };

async function profile(dir: string, language: string) {
  const home = join(dir, 'home');
  const local = join(home, 'AppData', 'Local'), roaming = join(home, 'AppData', 'Roaming');
  for (const root of [local, roaming]) await mkdir(root, { recursive: true });
  const system = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(systemroot|windir|systemdrive|programfiles|programfiles\(x86\)|programdata|path|pathext|temp|tmp|comspec|os|processor_architecture|number_of_processors)$/i.test(key)));
  return { ...system, HOME: home, USERPROFILE: home, LOCALAPPDATA: local, APPDATA: roaming,
    CODEX_HOME: join(home, '.codex'), CLAUDE_CONFIG_DIR: join(home, '.claude'), OPENCODE_CONFIG_DIR: join(home, 'opencode'),
    ARCONTE_LANGUAGE: language, ARCONTE_DATA_DIR: join(dir, 'state'), ARCONTE_CLAUDE_MEMORY_ROOT: 'none',
    ARCONTE_CODEX_MEMORY_ROOT: 'none', ARCONTE_ANTIGRAVITY_MEMORY_ROOT: 'none', ARCONTE_OPENCODE_MEMORY_ROOT: 'none',
    ARCONTE_GEMINI_MEMORY_ROOT: 'none' };
}

for (const language of ['es', 'en']) test('FORJA · biblioteca, ámbito y consola · ' + language, async ({}, info) => {
  test.setTimeout(60_000);
  const dir = await mkdtemp(join(tmpdir(), 'arconte-studio-forge-'));
  let desktop: ElectronApplication | undefined;
  try {
    const project = join(dir, 'Atlas');
    await mkdir(project);
    desktop = await _electron.launch({ args: ['.'], env: await profile(dir, language) });
    const page = await desktop.firstWindow();
    const by = (id: string) => page.getByTestId(id);
    await by('nav-forge').waitFor();
    await desktop.evaluate(({ ipcMain }) => {
      const state: State = { calls: [], stale: false, fail: false };
      (globalThis as Main).forgeTest = state;
      const template = { id: 'plugin:demo', kind: 'plugin', name: 'Álbum', description: 'Clasifica notas', command: 'album', revision: 'r1' };
      const remote = { id: 'remote:demo', kind: 'remote', name: 'Clima', command: 'clima', description: 'Pronóstico',
        endpoint: 'https://public.example.org/mcp', inputSchema: { properties: { city: { type: 'string' } } }, revision: 'r2' };
      for (const channel of ['arconte:extensions', 'arconte:local-extensions', 'arconte:cli-agent', 'arconte:codex']) {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, (_event, method, scope, id, revision, input) => {
          if (channel === 'arconte:local-extensions' && method === 'list')
            return [{ ...template, id:'demo', enabled:true, capability:'instructions', scope:{mode:'selected'} }];
          if (channel === 'arconte:extensions') {
            if (method === 'commands') {
              if (state.fail) throw new Error('synthetic');
              return [scope ? template : null, state.stale ? null : remote].filter(Boolean);
            }
            if (method === 'remote') return [remote];
            if (method === 'invoke') {
              state.calls.push([scope, id, revision, input].join('|'));
              return '<em>Texto de prueba</em>';
            }
          }
          state.calls.push(channel + ':' + method);
          throw new Error('No external calls allowed');
        });
      }
    });
    const pid = await page.evaluate(async path => (await window.arconte.acp.createProject('Atlas',path)).id, project);
    const state = () => desktop!.evaluate(() => (globalThis as Main).forgeTest);
    await page.setViewportSize({ width: 1280, height: 900 });
    await openForge(page);
    await expect(by('forge-area-home')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#forge-isolated-project option').filter({ hasText: 'Atlas' })).toHaveCount(1);
    await expect(by('forge-area-library').locator('span')).toHaveText('7');
    await expect(page.locator('.forge-suggestions-scope').first()).toContainText('Atlas');
    await page.screenshot({path:info.outputPath(language + '-home.png')});
    await page.locator('.fs-ask input').fill('CSV');
    await page.locator('.fs-ask input').press('Enter');
    await expect(page.locator('.fs-step [data-kind=included]')).toContainText('CRC-32');
    await page.locator('.fs-ask input').fill('https://public.example.org/mcp');
    await page.locator('.fs-ask input').press('Enter');
    await expect(page.locator('.fs-step > code')).toHaveText('https://public.example.org/mcp');
    await page.locator('.fs-step').first().locator('.button').click();
    await expect(by('remote-mcp-url')).toHaveValue('https://public.example.org/mcp');
    await page.keyboard.press('Escape');
    await by('forge-area-capture').click();
    await by('forge-area-capture').press('ArrowRight');
    await expect(by('forge-area-library')).toBeFocused();
    const plugin = page.locator('.fs-tool[data-kind=plugin]');
    await expect(plugin).toBeVisible();
    await expect(plugin.locator('code')).toHaveCount(0);
    await page.locator('#forge-isolated-project').selectOption(pid);
    await expect(plugin.locator('code')).toHaveText('/album');
    await page.locator('.fs-line input').fill('album');
    await expect(plugin).toBeVisible();
    await page.locator('.fs-line input').fill('');
    await page.screenshot({path:info.outputPath(language + '-library.png')});
    await page.locator('#forge-area').getByRole('button', { name: language === 'es' ? 'Reducir el peso de una foto' : 'Reduce a photo’s file size' }).click();
    // "Foto" también coincide con el estudio visual. La acción pedida debe ir primero.
    const matches = page.locator('.fs-list .fs-tool[data-kind=included] h4');
    await expect(matches.first()).toHaveText(language === 'es' ? 'Optimizador de imágenes' : 'Image optimizer');
    await expect(matches.filter({ hasText: /Adaptar una herramienta|Adapt a tool/i })).toHaveCount(0);
    await page.locator('.fs-line input').fill('');
    await expect(by('forge-area-consoles')).toHaveCSS('pointer-events', 'auto');
    await by('forge-area-consoles').click();
    const connect = page.locator('.fs-tool[data-kind=remote] .primary');
    await expect(connect).toBeVisible();
    await page.screenshot({path:info.outputPath(language + '-consoles.png')});
    await connect.click();
    await by('invocation-input').fill('Puebla');
    expect((await state()).calls).toEqual([]);
    await by('invocation-review').click();
    await expect(by('invocation-preview')).toHaveText('<em>Texto de prueba</em>');
    await expect(by('invocation-preview').locator('em')).toHaveCount(0);
    await expect(by('invocation-insert')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(connect).toBeVisible();
    await connect.click();
    await by('invocation-input').fill('Otro');
    await desktop.evaluate(() => { (globalThis as Main).forgeTest.stale = true; });
    await by('invocation-review').click();
    await expect(by('chat-invocation').getByRole('alert')).toBeVisible();
    await page.keyboard.press('Escape');
    expect((await state()).calls).toEqual([pid + '|remote:demo|r2|{"city":"Puebla"}']);
    await desktop.evaluate(() => { (globalThis as Main).forgeTest.fail = true; });
    await page.locator('.fs-line .button:visible').click();
    await expect(page.locator('.fs-warning')).toBeVisible();
    await page.setViewportSize({ width: 390, height: 780 });
    for (const area of ['home', 'capture', 'library', 'consoles']) {
      await by('forge-area-' + area).click();
      for (const part of ['forge-studio', 'forge-advanced']) {
        expect(await by(part).evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      }
    }
  } finally {
    await desktop?.close();
    await rm(dir, {recursive:true,force:true,maxRetries:4,retryDelay:200});
  }
});

test('FORJA · programa de texto y conexión MCP con revisión y transporte sintéticos', async ({}, info) => {
  test.setTimeout(45_000);
  const root = await mkdtemp(join(tmpdir(), 'arconte-forja-commands-'));
  let desktop: ElectronApplication | undefined;
  try {
    // Only the reviewer, native confirmation and HTTPS transport are test doubles.
    desktop = await _electron.launch({ args: [await extensionFixture(root)], env: await profile(root, 'es') });
    const page = await desktop.firstWindow();
    const by = (id: string) => page.getByTestId(id);
    await by('nav-forge').waitFor();
    await page.evaluate(async () => {
      const api = window.arconte.localExtensions;
      const { id, items } = await api.create({
        kind:'plugin', capability:'text-v1', name:'Ordenar', description:'Ordena una lista.',
        instructions:'["unique-lines","sort-lines"]', scope:{mode:'global'},
      });
      const revision = items.find(row => row.id === id)!.revision;
      await api.manage({ action:'enable', items:[{id, revision}] });
    });
    // Keep the shell's deferred initialization paused. A quick keyboard user
    // can already use the form during the first 150 ms of a workspace change.
    const now = Date.now();
    await page.clock.install({ time: now });
    await page.clock.pauseAt(now + 1000);
    await by('nav-forge').click();
    await page.locator('.fs-ask input').fill('https://tools.example.org/mcp');
    await page.locator('.fs-ask input').press('Enter');
    await page.getByRole('button', {name:'Preparar conexión MCP'}).click();
    await expect(by('remote-mcp-url')).toHaveCount(0);
    await page.clock.resume();
    await expect(by('remote-mcp-url')).toHaveValue('https://tools.example.org/mcp');
    await by('remote-mcp-discover').click();
    await page.getByRole('checkbox', {name:/diccionario/i}).check();
    await by('remote-mcp-install').click();
    await expect(page.getByRole('button', {name:'Quitar diccionario'})).toBeVisible();
    await page.keyboard.press('Escape');
    await openForgeAdvanced(page);
    await by('forge-area-consoles').click();
    const row = (kind: string) => page.locator('.fs-consoles [data-kind=' + kind + ']');
    await expect(row('plugin')).toContainText('Código de texto v1');
    await row('plugin').getByRole('button',{ name:'Abrir consola' }).click();
    await by('invocation-input').fill('z\na\nz');
    await expect(by('invocation-preview')).toHaveCount(0);
    await by('invocation-review').click();
    await expect(by('invocation-preview')).toHaveText('a\nz');
    await expect(by('invocation-insert')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await row('remote').getByRole('button',{ name:'Abrir consola' }).click();
    await by('invocation-input').fill('fuente');
    await by('invocation-review').press('Enter');
    await expect(by('invocation-preview')).toHaveText('Definición local de fuente');
    await page.keyboard.press('Escape');
    await expect(row('remote')).toContainText('Permitir siempre');
    await page.setViewportSize({width:390,height:810});
    await page.screenshot({path:info.outputPath('consolas-390.png')});
    expect(await page.evaluate(async () => {
      const api = window.arconte.extensions;
      const entry = (await api.remote())[0]!;
      return api.invoke(null, entry.id, entry.revision, '{"palabra":"otro"}').then(() => false, () => true);
    })).toBe(true);
    await row('remote').getByRole('button',{ name:'Gestionar servidor' }).click();
    await page.getByRole('button',{name:'Revocar permiso de diccionario'}).click();
    await expect(page.getByText('Preguntar en cada consulta',{exact:true})).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(row('remote')).toContainText('Preguntar en cada consulta');
  } finally {
    await desktop?.close();
    await rm(root, {recursive:true,force:true,maxRetries:4,retryDelay:200});
  }
});
