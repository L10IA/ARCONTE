import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { SlashEntry } from '../../packages/contracts/src/extension-review.ts';

type Fixture = typeof globalThis & { slashTest: {
  revoked: boolean; calls: unknown[][]; sent: string[]; scopes: (string | null)[];
} };

function install({ ipcMain }: Pick<typeof import('electron'), 'ipcMain'>) {
  const state = (globalThis as Fixture).slashTest = {
    revoked: false as boolean, calls: [] as unknown[][], sent: [] as string[], scopes: [] as (string|null)[],
  };
  const projects = ['Atlas', 'Oeste'].map(id => ({ id, name: id, root: 'C:/Ejemplo/' + id, preferences: {} }));
  const instructions = { name:'Informe', description:'Revisar datos.', revision:'1' };
  const entries: SlashEntry[] = [
    { ...instructions, id:'s', command:'informe', kind:'skill' },
    { ...instructions, id:'p', command:'informe-2', kind:'plugin' },
    { ...instructions, id:'l', command:'local', kind:'mcp' },
    { ...instructions, id:'r', command:'buscar', kind:'remote', endpoint:'https://example.invalid/mcp',
      inputSchema:{type:'object',properties:{q:{type:'string'}}} },
  ];
  for (const key of ['acp', 'codex', 'cli-agent', 'chat-inbox', 'chat-work', 'extensions']) {
    const channel = 'arconte:' + key;
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, (_event, method: string, ...args: unknown[]) => {
      if (key === 'extensions' && method === 'commands') {
        state.scopes.push(args[0] as string | null);
        return args[0] === 'Oeste' ? [] : entries.map(entry => state.revoked ? {...entry,revision:'2'} : entry);
      }
      if (key === 'extensions' && method === 'invoke') {
        state.calls.push(args);
        if (state.revoked || args[0] === 'Oeste') throw new Error('Revisión inválida');
        return args[1] === 'r' ? '@all <em>dato</em>' : 'Resultado de ' + args[1];
      }
      if (method === 'list') return [];
      if (method === 'snapshot') return key === 'acp' ? { projects, tasks: [], connections: [], approvals: [] }
        : key === 'chat-work' ? null : { available:true, busy:false, runs:[], dispatches:[], hasMore:false };
      if (method === 'listModels') return { effectiveDefaultModel:'gpt-6.2-astra', models:[{id:'gpt-6.2-astra'}] };
      if (method === 'listOutputs') return [];
      state.sent.push(key + '.' + method);
      throw new Error('Llamada imprevista en el perfil de prueba');
    });
  }
}

async function isolated(run: (page:Page, state:()=>Promise<Fixture['slashTest']>, app:ElectronApplication)=>Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'arconte-invocation-'));
  let app: ElectronApplication | undefined;
  try {
    const profile = join(root, 'user');
    const home = join(profile, '.codex');
    const roaming = join(profile, 'AppData', 'Roaming');
    const local = join(profile, 'AppData', 'Local');
    for (const path of [home,roaming,local]) await mkdir(path,{ recursive:true });
    const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
    const system = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      /^(systemroot|windir|systemdrive|programfiles|programfiles\(x86\)|programdata|path|pathext|temp|tmp|comspec|os|processor_architecture|number_of_processors)$/i.test(key)));
    app = await _electron.launch({ executablePath, args: executablePath ? [] : ['.'], env: {
      ...system, HOME:profile, USERPROFILE:profile, APPDATA:roaming, LOCALAPPDATA:local,
      CODEX_HOME:home, CLAUDE_CONFIG_DIR:join(profile,'.claude'), OPENCODE_CONFIG_DIR:join(profile,'opencode'),
      ARCONTE_LANGUAGE:'es', ARCONTE_DATA_DIR:join(root,'state'), ARCONTE_CODEX_MEMORY_ROOT:'none', ARCONTE_CLAUDE_MEMORY_ROOT:'none',
      ARCONTE_GEMINI_MEMORY_ROOT:'none', ARCONTE_ANTIGRAVITY_MEMORY_ROOT:'none', ARCONTE_OPENCODE_MEMORY_ROOT:'none',
    } });
    const page = await app.firstWindow();
    await page.getByTestId('nav-direct-chat').waitFor();
    await app.evaluate(install);
    const state = () => app!.evaluate(() => (globalThis as Fixture).slashTest);
    await page.getByTestId('nav-direct-chat').click();
    await expect(page.getByTestId('chat-project').locator('option')).toHaveCount(3);
    await run(page, state, app);
    expect((await state()).sent).toEqual([]);
  } finally {
    try { await app?.close(); } finally {
      if (dirname(resolve(root)) === resolve(tmpdir())) await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:200});
    }
  }
}

test('Comandos · homónimos, teclado, petición y rechazo de una revisión desactualizada', async () => {
  await isolated(async (page,state,app) => {
    const field = page.getByTestId('inbox-prompt');
    const list = page.getByTestId('chat-commands');
    await field.fill('/');
    await expect(list.getByRole('option')).toHaveCount(16);
    await field.fill('/inf');
    await expect(list.getByRole('option')).toHaveCount(2);
    await field.press('ArrowDown');
    await expect(page.getByTestId('chat-command-informe-2')).toHaveAttribute('aria-selected','true');
    await field.press('Enter');
    await expect(page.getByTestId('invocation-preview')).toContainText('Plugin /informe-2');
    await page.keyboard.press('Escape');
    await expect(field).toHaveValue('/inf');
    await field.fill('/informe Explica las cifras');
    await expect(page.getByTestId('chat-command-informe')).toBeVisible();
    await field.press('Enter');
    await page.getByTestId('invocation-insert').click();
    await expect(field).toHaveValue('Skill /informe\nResultado de s\n\nExplica las cifras');
    await field.fill('/informe');
    await page.getByTestId('chat-command-informe').click();
    await expect(page.getByTestId('invocation-insert')).toBeEnabled();
    await app.evaluate(()=>{ (globalThis as Fixture).slashTest.revoked = true; });
    await page.getByTestId('invocation-insert').click();
    await expect(page.getByTestId('chat-invocation').getByRole('alert')).toContainText('cambió');
    await expect(field).toHaveValue('/informe');
    expect((await state()).calls).toEqual([[null,'p','1',''],[null,'s','1',''],[null,'s','1','']]);
  });
});

test('Comandos · el proyecto delimita la oferta y los argumentos locales se revisan antes de insertar', async () => {
  await isolated(async (page,state) => {
    const scope = page.getByTestId('chat-project');
    const field = page.getByTestId('chat-prompt');
    await scope.selectOption('Atlas');
    await field.fill('/local prueba');
    await expect(page.getByTestId('chat-command-local')).toBeVisible();
    await field.press('Enter');
    await expect(page.getByTestId('invocation-input')).toHaveValue('prueba');
    expect((await state()).calls).toEqual([]);
    await page.getByTestId('invocation-review').click();
    await page.getByTestId('invocation-insert').click();
    await expect(field).toHaveValue('MCP local /local\nResultado de l\n\n');
    await field.fill('/informe');
    await expect(page.getByTestId('chat-command-informe')).toBeVisible();
    await scope.selectOption('Oeste');
    await expect(field).toHaveValue('');
    await field.fill('/informe');
    await expect(page.getByTestId('chat-commands')).toContainText('Comando no disponible');
    await field.press('Enter');
    await field.press('Escape');
    await field.press('Enter');
    await expect(page.getByTestId('chat-send')).toBeDisabled();
    await expect(page.getByTestId('chat-invocation')).toHaveCount(0);
    expect((await state()).scopes).toContain('Oeste');
    expect((await state()).calls).toEqual([['Atlas','l','1','prueba']]);
  });
});

test('Comandos · las tres modalidades de encargo preparan el borrador sin iniciar una tarea',async()=>{
  await isolated(async(page,state)=>{
    await page.getByTestId('chat-project').selectOption('Atlas');
    for(const mode of ['individual','mentions','auto']){
      await page.getByTestId('chat-mode-'+mode).click();
      const field=page.getByTestId('work-prompt');
      await field.fill('/informe resume');
      await expect(page.getByTestId('work-prepare')).toBeDisabled();
      await page.getByTestId('chat-command-informe').click();
      await page.getByTestId('invocation-insert').click();
      // El texto escrito ya contiene «informe» y «resume»: hay que esperar el insertado.
      await expect(field).toHaveValue('Skill /informe\nResultado de s\n\nresume');
      await field.fill('/sin-comando');
      await field.press('Enter');
      await expect(page.getByTestId('work-prepare')).toBeDisabled();
    }
    expect((await state()).calls).toHaveLength(3);
    expect((await state()).sent).toEqual([]);
  });
});

test('Comandos · el MCP remoto exige objeto JSON y acción explícita, el resultado es texto inerte', async () => {
  await isolated(async (page,state) => {
    await page.setViewportSize({width:390,height:812});
    const field = page.getByTestId('inbox-prompt');
    await field.fill('/buscar []');
    await page.getByTestId('chat-command-buscar').click();
    await expect(page.getByTestId('chat-invocation')).toContainText('https://example.invalid/mcp');
    await expect(page.getByTestId('invocation-review')).toBeDisabled();
    await page.getByTestId('invocation-input').fill('{"q":"prueba"}');
    expect((await state()).calls).toEqual([]);
    await page.getByTestId('invocation-review').click();
    await expect(page.getByTestId('invocation-preview')).toContainText('@all <em>dato</em>');
    await expect(page.getByTestId('invocation-preview').locator('em')).toHaveCount(0);
    await page.getByTestId('invocation-insert').click();
    await expect(field).toHaveValue('MCP remoto /buscar\n@all <em>dato</em>\n\n');
    expect((await state()).calls).toEqual([[null,'r','1','{"q":"prueba"}']]);
    await field.fill('/desconocido');
    await field.press('Control+Enter');
    await expect(field).toHaveValue('/desconocido\n');
    await expect(page.getByTestId('inbox-send')).toBeDisabled();
  });
});
