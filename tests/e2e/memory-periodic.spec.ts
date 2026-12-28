import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test, type ElectronApplication } from '@playwright/test';

test('Memoria · se actualizan solo los archivos elegidos y el permiso caduca al salir', async () => {
  test.skip(!!process.env.ARCONTE_E2E_EXECUTABLE, 'Las rutas de prueba solo están disponibles en desarrollo.');
  test.setTimeout(120_000);
  const root = await mkdtemp(join(tmpdir(), 'arconte-periodic-'));
  const home = join(root, 'synthetic');
  const folder = join(home, 'projects', 'pruebas');
  const included = join(folder, 'elegido.jsonl'), excluded = join(folder, 'privado.jsonl');
  const line = (uuid: string, sessionId = 'elegido') => JSON.stringify({
    type:'user', uuid, sessionId, message:{role:'user', content:'Mensaje sintético ' + uuid},
  }) + '\n';
  let app: ElectronApplication | undefined;
  async function open() {
    app = await _electron.launch({args:['.'],env:{...process.env, ARCONTE_DATA_DIR:join(root,'state'),
      ARCONTE_CLAUDE_MEMORY_ROOT:home, ARCONTE_CODEX_MEMORY_ROOT:'none', ARCONTE_OPENCODE_MEMORY_ROOT:'none',
      ARCONTE_GEMINI_MEMORY_ROOT:'none', ARCONTE_ANTIGRAVITY_MEMORY_ROOT:'none'}});
    const page = await app.firstWindow();
    await page.getByRole('button',{name:'Organización',exact:true}).click();
    await expect(page.getByTestId('periodic-summary')).toContainText('Desactivada');
    return page;
  }
  try {
    await mkdir(folder,{recursive:true});
    await writeFile(included,line('uno')); await writeFile(excluded,line('otro','excluido'));
    const page = await open();
    const by = (id:string) => page.getByTestId('periodic-' + id);
    const snapshot = () => page.evaluate(() => window.arconte.contextMemory.getSnapshot());
    expect((await snapshot()).files).toHaveLength(0);
    await app!.evaluate(({ dialog }, path) => {
      let attempt = 0;
      dialog.showOpenDialog = async () => {
        if (++attempt === 1) return { canceled:true, filePaths:[] };
        return { canceled:false, filePaths:[path] };
      };
    }, included);
    await by('summary').click();
    await by('client').selectOption('claude-code');
    await by('choose').click();
    await expect(by('summary')).toContainText('Desactivada');
    await expect(page.getByText(/Selección cancelada\. No se cambió/)).toBeVisible();
    expect((await snapshot()).files).toHaveLength(0);
    await by('choose').click();
    await expect(by('state')).toContainText('1 mensaje nuevo');
    await by('refresh').click();
    await expect(page.getByTestId('memory-totals')).toContainText('1 mensajes');
    expect((await snapshot()).files.map(f=>f.filePath)).toEqual([included]);
    if (process.env.ARCONTE_TEST_PERIODIC_WAIT === '1') {
      await appendFile(included,line('dos'));
      await page.getByRole('button',{ name:'Inicio',exact:true }).click();
      await expect.poll(async () => (await snapshot()).totals.messages,
        {timeout:80_000,intervals:[1000,5000]}).toBe(2);
      await page.getByRole('button',{name:'Organización',exact:true}).click();
      await expect(page.getByTestId('memory-totals')).toContainText('2 mensajes');
      expect(await readFile(included, 'utf8')).toBe(line('uno') + line('dos'));
    }
    await by('stop').click();
    await expect(by('summary')).toContainText('Desactivada');
    await by('choose').click();
    await expect(by('state')).toContainText('0 mensajes nuevos');
    const saved = await snapshot();
    await app!.close();
    app = undefined;
    await appendFile(included,line('despues'));
    const reopened = await open();
    const again = await reopened.evaluate(() => window.arconte.contextMemory.getSnapshot());
    expect(again.totals).toEqual(saved.totals);
    expect(again.files.map(f=>f.filePath)).toEqual([included]);
    expect(await readFile(excluded,'utf8')).toBe(line('otro','excluido'));
  } finally {
    await app?.close();
    await rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:100});
  }
});
