import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { build, type PluginBuild } from 'esbuild';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { signUpdateManifest } from '../../packages/core/src/verified-updater-service.ts';

// Red, preferencias, respaldo, cierre y apertura del instalador reales. Solo cambian el servidor y la
// clave, incluidos en esta compilación de prueba. El instalador es un programa que deja una marca.
const csc = join(process.env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
test.skip(process.platform !== 'win32' || !existsSync(csc), 'Necesita Windows con .NET Framework');

const installerSource = `using System; using System.IO; class P { static void Main(string[] a) {
  File.WriteAllText(Path.Combine(Environment.GetEnvironmentVariable("ARCONTE_DATA_DIR"), "instalador.txt"), string.Join(" ", a)); } }`;

async function lab() {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'arconte-update-'));
  const exe = join(root, 'setup.exe');
  await writeFile(join(root, 'setup.cs'), installerSource);
  execFileSync(csc, ['/nologo', '/out:' + exe, join(root, 'setup.cs')], { windowsHide: true });
  const bytes = Buffer.concat([await readFile(exe), Buffer.alloc(3_000_000)]);
  const keys = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const asked: { path: string; headers: IncomingHttpHeaders }[] = [];
  const serve = { version: '1.1.0', mode: 'normal' as 'normal' | 'cut' | 'slow' | 'foreign' | 'altered' };
  const server = createServer((request, response) => {
    asked.push({ path: request.url!, headers: request.headers });
    if (request.url === '/latest.json') {
      response.setHeader('set-cookie', 'rastro=1');
      return void response.end(JSON.stringify(signUpdateManifest({
        version: serve.version, publishedAt: new Date(Date.now() - 60_000).toISOString(),
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(), artifactName: 'ARCONTE-Setup-x64.exe',
        artifactSha256: createHash('sha256').update(bytes).digest('hex'), artifactSizeBytes: bytes.length,
        channel: 'stable', releaseNotes: 'Prueba',
      }, keys.privateKey)));
    }
    if (request.url === '/setup') {
      response.writeHead(302, { location: serve.mode === 'foreign' ? 'http://localhost:' + port + '/archivo' : '/archivo' });
      return void response.end();
    }
    response.writeHead(200, { 'content-length': bytes.length });
    if (serve.mode === 'normal') return void response.end(bytes);
    if (serve.mode === 'altered') return void response.end(Buffer.alloc(bytes.length, 1));
    response.write(bytes.subarray(0, 1_000_000));
    if (serve.mode === 'cut') setTimeout(() => response.destroy(), 200);
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;

  const lib = (name: string) => import(pathToFileURL(resolve('build/i18n', name + '.mjs')).href);
  const { loadCatalog } = await lib('catalog');
  const { localizationPlugin } = await lib('plugin');
  await mkdir(join(root, 'app', 'out'), { recursive: true });
  for (const part of ['renderer', 'arconte.ico', 'preload.cjs', 'preload-toolbar.cjs']) {
    await cp(resolve('out', part), join(root, 'app', 'out', part), { recursive: true });
  }
  await build({
    entryPoints: ['apps/desktop/src/main/index.ts'], bundle: true, platform: 'node', target: 'node24', format: 'cjs',
    external: ['electron'], loader: { '.webp': 'dataurl' }, outfile: join(root, 'app', 'out', 'main.cjs'),
    plugins: [{ name: 'canal-de-prueba', setup(api: PluginBuild) {
      api.onLoad({ filter: /[/\\]update-channel\.ts$/ }, () => ({ loader: 'ts', contents: `
        export const UPDATE_NOTICE_KEYS = ${JSON.stringify([keys.publicKey])};
        export const UPDATE_NEEDS_INSTALLED_APP = false;
        export const UPDATE_ARTIFACT = 'ARCONTE-Setup-x64.exe';
        export const UPDATE_MANIFEST_URL = '${base}/latest.json';
        export const DOWNLOAD_PAGE_URL = '${base}/pagina';
        export const updateArtifactUrl = () => '${base}/setup';
        export const updateNotesUrl = () => '${base}/notas';
        export const isUpdateAddress = url => url.startsWith('${base}/');` }));
    } }, localizationPlugin({ catalog: await loadCatalog(process.cwd()), runtime: 'apps/desktop/src/i18n/runtime-main.ts' })],
  });

  const apps: ElectronApplication[] = [];
  const state = join(root, 'state');
  return {
    asked, serve, state,
    async open(version: string, language = 'es'): Promise<{ app: ElectronApplication; page: Page }> {
      await writeFile(join(root, 'app', 'package.json'), JSON.stringify({ name: 'arconte-update-e2e', version, main: 'out/main.cjs' }));
      const home = join(root, 'home');
      for (const folder of ['tmp', 'AppData/Roaming', 'AppData/Local']) await mkdir(join(home, folder), { recursive: true });
      const env: Record<string, string> = {
        HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local'),
        TEMP: join(home, 'tmp'), TMP: join(home, 'tmp'), PATH: dirname(process.execPath),
        CODEX_HOME: join(home, 'codex'), CLAUDE_CONFIG_DIR: join(home, 'claude'),
        ARCONTE_DATA_DIR: state, ARCONTE_LANGUAGE: language,
      };
      for (const name of ['CLAUDE', 'CODEX', 'ANTIGRAVITY', 'GEMINI', 'OPENCODE']) env[`ARCONTE_${name}_MEMORY_ROOT`] = 'none';
      for (const key of ['SystemRoot', 'WINDIR', 'SystemDrive']) if (process.env[key]) env[key] = process.env[key]!;
      const app = await _electron.launch({ args: [join(root, 'app')], env });
      apps.push(app);
      const page = await app.firstWindow();
      await expect(page.getByTestId('inbox-prompt')).toBeEditable();
      return { app, page };
    },
    async close() {
      for (const app of apps) await app.close().catch(() => {});
      server.closeAllConnections();
      await new Promise(done => server.close(done));
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    },
  };
}

test('Actualización · pregunta, aviso, descarga, respaldo, cierre, instalador y confirmación', async ({}, info) => {
  test.setTimeout(120_000);
  const h = await lab();
  try {
    const first = await h.open('1.0.1');
    const notice = first.page.getByTestId('update-notice');
    await expect(notice).toContainText('¿Quieres que ARCONTE busque versiones nuevas?');
    await first.page.screenshot({ path: info.outputPath('pregunta.png') });
    expect(h.asked).toEqual([]);

    await first.page.getByTestId('update-allow').focus();
    await first.page.keyboard.press('Enter');
    await expect(notice).toContainText('ARCONTE 1.1.0 está disponible');
    await expect.poll(() => first.page.evaluate(() => document.activeElement?.tagName)).toBe('H1');
    await first.page.screenshot({ path: info.outputPath('disponible.png') });
    expect(h.asked.map(item => item.path)).toEqual(['/latest.json']);
    expect(h.asked[0]!.headers['user-agent']).toBe('ARCONTE');
    info.annotations.push({ type: 'cabeceras', description: Object.keys(h.asked[0]!.headers).join(', ') });

    const closed = first.app.waitForEvent('close');
    await first.page.getByTestId('update-start').click();
    await closed;
    await expect.poll(() => existsSync(join(h.state, 'instalador.txt')), { timeout: 20_000 }).toBe(true);
    expect(await readFile(join(h.state, 'instalador.txt'), 'utf8')).toBe('--updated --arconte-language=es');
    expect(h.asked.map(item => item.path)).toEqual(['/latest.json', '/setup', '/archivo']);
    expect(h.asked.some(item => item.headers.cookie)).toBe(false);
    const [backup] = await readdir(join(h.state, 'backups'));
    expect(await readFile(join(h.state, 'backups', backup!, 'manifest.json'), 'utf8')).toContain('Antes de actualizar a 1.1.0');

    const same = await h.open('1.0.1');
    await expect(same.page.getByTestId('update-notice')).toContainText('La actualización a 1.1.0 no terminó');
    await same.page.screenshot({ path: info.outputPath('sin-terminar.png') });
    const again = same.app.waitForEvent('close');
    await same.page.getByTestId('update-start').click();
    await again;

    const next = await h.open('1.1.0');
    await expect(next.page.getByTestId('update-notice')).toContainText('ARCONTE se actualizó a 1.1.0');
    await next.page.getByTestId('update-dismiss').click();
    await expect(next.page.getByTestId('update-notice')).toHaveCount(0);
  } finally { await h.close(); }
});

test('Actualización · fallos de red, archivo ajeno, cancelar y Configuración', async ({}, info) => {
  test.setTimeout(120_000);
  const h = await lab();
  try {
    const { page } = await h.open('1.0.1', 'en');
    const notice = page.getByTestId('update-notice');
    await expect(notice).toContainText('Do you want ARCONTE to check for new versions?');
    await page.getByTestId('update-decline').click();
    await expect(notice).toHaveCount(0);
    expect(h.asked).toEqual([]);

    h.serve.version = '1.0.1';
    await page.getByTestId('nav-settings').click();
    await page.getByTestId('settings-nav-updates').click();
    await expect(page.getByTestId('update-current')).toHaveText('1.0.1');
    await page.getByTestId('update-daily').check();
    await expect(page.getByTestId('update-status')).toHaveText('You are up to date.');
    await expect(page.getByTestId('update-daily')).toBeChecked();
    await page.screenshot({ path: info.outputPath('configuracion.png') });
    h.serve.version = '1.1.0';
    await page.getByTestId('update-check').click();
    await page.getByTestId('nav-direct-chat').click();
    await expect(notice).toContainText('ARCONTE 1.1.0 is available');
    for (const [mode, text] of [['cut', 'could not be completed'], ['foreign', 'could not be completed'], ['altered', 'does not match']] as const) {
      h.serve.mode = mode;
      await page.getByTestId('update-start').click();
      await expect(notice.getByRole('alert')).toContainText(text);
      expect(await readdir(join(h.state, 'updates', 'download'))).toEqual([]);
    }
    h.serve.mode = 'slow';
    await page.getByTestId('update-start').click();
    await expect(notice.getByRole('progressbar')).toBeVisible();
    await page.screenshot({ path: info.outputPath('descarga.png') });
    await page.getByTestId('update-cancel').click();
    await expect(notice).toContainText('ARCONTE 1.1.0 is available');
    await expect(notice.getByRole('alert')).toHaveCount(0);
    await page.getByTestId('update-later').click();
    await expect(notice).toHaveCount(0);

    // Un aviso firmado anterior al último visto no cuenta como «al día».
    h.serve.version = '1.0.1';
    await page.getByTestId('nav-settings').click();
    await page.getByTestId('settings-nav-updates').click();
    await page.getByTestId('update-check').click();
    await expect(page.getByTestId('update-status')).toContainText('Could not check');
    expect(existsSync(join(h.state, 'instalador.txt'))).toBe(false);
  } finally { await h.close(); }
});
