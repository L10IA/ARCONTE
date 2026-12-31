import { extensionFixture } from './helpers/extension-fixture.ts';
import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const paragraphs = ['Usa frases breves.', 'Explica los cambios en español.'];
const protectedText = 'Contacto de ejemplo ' + ['demo', 'example.invalid'].join('@');
const source = [...paragraphs, protectedText].join('\n\n');

type Probe = typeof globalThis & { chatToolAttempts: string[] };

// All product IPC handlers remain installed. Fail closed at the process boundary
// if navigation or help ever tries to dispatch a client or open a sign-in page.
function guard({ dialog, shell, ipcMain }: Pick<typeof import('electron'), 'dialog' | 'shell' | 'ipcMain'>) {
  const attempts: string[] = [];
  (globalThis as Probe).chatToolAttempts = attempts;
  const child = process.getBuiltinModule('node:child_process')!;
  for (const key of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
    const original = Reflect.get(child, key);
    Reflect.set(child, key, (...args: unknown[]) => {
      const program = String(args[0]);
      const argv = Array.isArray(args[1]) ? args[1].join(' ') : '';
      if (/(?:^|[\\/"'\s])(?:codex|claude(?:-code)?|agy|gemini|opencode)(?:\.(?:cmd|exe|bat|js|mjs|ps1))?(?:$|["'\s])/i.test(program + ' ' + argv)) {
        attempts.push(key);
        throw new Error('La prueba impide iniciar clientes.');
      }
      return Reflect.apply(original, child, args);
    });
  }
  process.getBuiltinModule('node:module')!.syncBuiltinESMExports();
  shell.openExternal = async () => {
    attempts.push('browser');
    throw new Error('La prueba impide abrir el navegador.');
  };
  // El chat pregunta a cada cliente si tiene cuenta. Aquí contesta la prueba: cualquier otro arranque cuenta como intento.
  const handle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, listener) => handle(channel, channel !== 'arconte:live-chat' ? listener
    : (event, method: string, ...args: unknown[]) => method === 'client' ? { models: [], problem: 'Sin comprobar en esta prueba.' } : listener(event, method, ...args));
  dialog.showMessageBox = async () => {
    attempts.push('dialog');
    throw new Error('La prueba no autoriza operaciones externas.');
  };
}

async function isolated(run: (page: Page, file: string, app: ElectronApplication, root:string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'arconte-chat-tools-'));
  const profile = join(root, 'user');
  const home = join(profile, '.codex');
  const file = join(home, 'AGENTS.md');
  const roaming = join(profile, 'AppData', 'Roaming');
  const local = join(profile, 'AppData', 'Local');
  let app: ElectronApplication | undefined;
  try {
    for (const path of [home, roaming, local]) await mkdir(path, { recursive: true });
    await writeFile(file, source, { flag: 'wx' });
    const fixture = await extensionFixture(root);
    const system = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      /^(systemroot|windir|systemdrive|programfiles|programfiles\(x86\)|programdata|path|pathext|temp|tmp|comspec|os|processor_architecture|number_of_processors)$/i.test(key)));
    app = await _electron.launch({ args:[fixture], env: {
      ...system, HOME: profile, USERPROFILE: profile, APPDATA: roaming, LOCALAPPDATA: local,
      CODEX_HOME: home, CLAUDE_CONFIG_DIR: join(profile, '.claude'), OPENCODE_CONFIG_DIR: join(profile, 'opencode'),
      ARCONTE_LANGUAGE: 'es', ARCONTE_DATA_DIR: join(root, 'state'), ARCONTE_CODEX_MEMORY_ROOT: 'none', ARCONTE_CLAUDE_MEMORY_ROOT: 'none',
      ARCONTE_GEMINI_MEMORY_ROOT: 'none', ARCONTE_ANTIGRAVITY_MEMORY_ROOT: 'none', ARCONTE_OPENCODE_MEMORY_ROOT: 'none',
    } });
    await app.evaluate(guard);
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1280, height: 900 });
    // Perfil vacío y equipo ocupado: el primer arranque puede pasar de los 5 s de espera normales.
    await expect(page.getByTestId('nav-direct-chat')).toHaveAttribute('aria-current', 'page', { timeout: 20_000 });
    await expect(page.getByTestId('inbox-prompt')).toBeEditable();
    await run(page, file, app, root);
    expect(await app.evaluate(() => (globalThis as Probe).chatToolAttempts)).toEqual([]);
  } finally {
    try { await app?.close(); } finally {
      if (dirname(resolve(root)) === resolve(tmpdir())) {
        await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      }
    }
  }
}

async function command(page: Page, name: string) {
  const prompt = page.getByTestId('inbox-prompt');
  await expect(prompt).toBeEditable();
  await prompt.fill('/' + name);
  await expect(page.getByTestId('chat-command-' + name)).toHaveAttribute('aria-selected', 'true');
  await prompt.press('Enter');
}

const inbox = (page: Page) => page.evaluate(() => window.arconte.chatInbox.list());

test('Chat · /instrucciones guarda una, todas las permitidas o ninguna sin iniciar sesión', async ({}, info) => {
  await isolated(async (page, file) => {
    await command(page, 'instrucciones');
    const dialog = page.getByTestId('codex-pairing');
    const preview = dialog.getByTestId('codex-pairing-preview');
    const boxes = dialog.getByRole('checkbox');
    const button = (name: string) => dialog.getByRole('button', { name, exact: true });
    const inspect = () => page.evaluate(() => window.arconte.codexPairing.inspect());
    await expect(boxes).toHaveCount(3);
    await expect(boxes.nth(2)).toBeDisabled();
    await expect(dialog).not.toContainText(protectedText);
    const start = await inspect();
    expect(start).toMatchObject({ saved: false, connected: false, source: 'AGENTS.md', selected: [] });
    expect(start.sections[2]).toMatchObject({ blocked: true, text: '' });
    const save = async (indices: number[]) => {
      await button('Guardar selección').click();
      await expect(button('Conectar Codex')).toBeEnabled();
      const choice = await inspect();
      expect(choice).toMatchObject({ saved: true, connected: false, changed: false });
      expect(choice.selected).toEqual(indices.map(i => start.sections[i]!.id));
      expect(await readFile(file, 'utf8')).toBe(source);
    };
    await boxes.nth(1).check();
    await expect(preview).toHaveText(paragraphs[1]!);
    await save([1]);
    await button('Todas').click();
    await expect(boxes.nth(2)).not.toBeChecked();
    expect(await preview.textContent()).toBe(paragraphs.join('\n\n'));
    await page.screenshot({ path: info.outputPath('instrucciones.png'), animations: 'disabled' });
    await save([0, 1]);
    await button('Ninguna').click();
    await expect(preview).toContainText('Sin instrucciones globales');
    await save([]);
    await button('Cerrar').click();
    await expect(dialog).toBeHidden();
    await command(page, 'instrucciones');
    await expect(button('Conectar Codex')).toBeEnabled();
    await expect(preview).toContainText('Sin instrucciones globales');
    await button('Cerrar').click();
    await expect(dialog).toBeHidden();
    await writeFile(file, source + '\n\nUna regla nueva.');
    await command(page, 'instrucciones');
    await expect(boxes).toHaveCount(4);
    await expect(button('Guardar selección')).toBeEnabled();
    await expect(button('Conectar Codex')).toHaveCount(0);
    expect(await inspect()).toMatchObject({ changed: true, saved: false, connected: false, selected: [] });
    expect(await inbox(page)).toEqual([]);
  });
});

test('Chat · /mcp instala, desactiva, activa, prueba e inserta solo en el borrador', async ({}, info) => {
  await isolated(async (page,_file,app,root) => {
    await command(page, 'mcp');
    const dialog = page.getByTestId('local-mcp');
    const field = (name: string) => dialog.getByTestId('mcp-' + name);
    await field('name').fill('resumen');
    await field('description').fill('Prepara un título de informe.');
    await field('template').fill('Informe de {{texto}}.');
    await field('install').click();
    await expect(field('enable')).toHaveText('Desactivar');
    await field('enable').click();
    await expect(field('enable')).toHaveText('Activar');
    await expect(field('call')).toHaveCount(0);
    await expect(field('export')).toHaveCount(0);
    const disabled = await page.evaluate(async () => {
      const [server] = await window.arconte.localMcp.list();
      if (!server || server.enabled) return false;
      return window.arconte.localMcp.call(server.id, server.revision, 'Atlas').then(() => false, () => true);
    });
    expect(disabled).toBe(true);
    await field('enable').click();
    await expect(field('enable')).toHaveText('Desactivar');
    await field('input').fill('Atlas');
    await field('call').click();
    await expect(field('result')).toHaveText('Informe de Atlas.');
    await field('input').fill('Norte');
    await expect(field('insert')).toHaveCount(0);
    await field('call').click();
    await expect(field('result')).toHaveText('Informe de Norte.');
    await page.screenshot({ path: info.outputPath('mcp-local.png'), animations: 'disabled' });
    // La exportación rechaza alias; el TEMP de la CI es un nombre corto (RUNNER~1).
    const target=join(await realpath(root),'resumen.mjs');
    await app.evaluate(({dialog},filePath)=>{
      dialog.showSaveDialog=async()=>({canceled:false,filePath});
      dialog.showMessageBox=async(...args:unknown[])=>{
        const options=args.at(-1) as {title?:string};
        if(options.title!=='Exportar servidor MCP') throw new Error('Diálogo inesperado');
        return {response:1,checkboxChecked:false};
      };
    },target);
    await field('export').click();
    await expect.poll(()=>readFile(target,'utf8').then(s=>s.length>100,()=>false)).toBe(true);
    const frames=[
      {id:1,method:'initialize',params:{protocolVersion:'2025-06-18',clientInfo:{name:'ARCONTE',version:'1'},capabilities:{}}},
      {method:'notifications/initialized'},
      {id:2,method:'tools/list'},
      {id:3,method:'tools/call',params:{name:'resumen',arguments:{texto:'Sur'}}},
    ].map(msg=>JSON.stringify({jsonrpc:'2.0',...msg})).join('\n')+'\n';
    const result=execFileSync(process.execPath,['--max-old-space-size=64',target],{
      cwd:root,input:frames,encoding:'utf8',windowsHide:true,timeout:6000,maxBuffer:65536,
      env:{SYSTEMROOT:process.env.SYSTEMROOT,TEMP:root,TMP:root},
    });
    const replies=result.trim().split('\n').map(line=>JSON.parse(line));
    expect(replies[1].result.tools[0].name).toBe('resumen');
    expect(replies[2].result.content[0].text).toBe('Informe de Sur.');
    await field('insert').click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('inbox-prompt')).toHaveValue('Informe de Norte.');
    expect(await inbox(page)).toEqual([]);
  });
});

test('Chat · la ayuda local con Claude muestra cero tokens sin iniciar el cliente', async ({}, info) => {
  await isolated(async page => {
    await page.getByLabel('Agente del chat', { exact: true }).selectOption('claude');
    const prompt = page.getByTestId('inbox-prompt');
    await command(page, 'ayuda');
    await expect(prompt).toHaveValue('');
    await expect(page.getByTestId('command-help')).toContainText('Ayuda local · 0 tokens · Sin envío');
    await page.getByRole('button',{name:'Cerrar ayuda'}).click();
    await expect(prompt).toBeFocused();
    expect(await inbox(page)).toEqual([]);
    const question = '¿Qué puedes hacer aquí?';
    await prompt.fill(question);
    await prompt.press('Enter');
    await expect(page.getByTestId('local-help')).toContainText('Ayuda local · 0 tokens · Sin envío');
    await expect(page.getByRole('log', { name: 'Conversación' })).toContainText('Puedes hacer preguntas');
    const threads = await inbox(page);
    expect(threads).toHaveLength(1);
    expect(threads[0]!.turns).toHaveLength(1);
    const turn = threads[0]!.turns[0]!;
    expect(turn).toMatchObject({ localHelp: true, status: 'completed', text: question });
    expect(turn.efficiency).toBeUndefined();
    await page.screenshot({ path: info.outputPath('ayuda-local.png'), animations: 'disabled' });
  });
});

test('Chat · /skills, /plugins, /lienzo y /forja llevan al destino correcto sin crear conversaciones', async () => {
  await isolated(async page => {
    for (const name of ['skills', 'plugins', 'lienzo', 'forja']) {
      await command(page, name);
      if (name === 'skills' || name === 'plugins') {
        await expect(page.getByRole('heading', { name: 'Skills y plugins', exact: true })).toBeVisible();
        const group = page.getByRole('group', { name: 'Tipo de extensión' });
        await expect(group.getByRole('button', { name: name === 'skills' ? /^Skills\b/ : /^Plugins\b/ }))
          .toHaveAttribute('aria-pressed', 'true');
      } else {
        const studio = name === 'lienzo' ? 'lienzo' : 'forge';
        await expect(page.getByTestId('nav-' + studio)).toHaveAttribute('aria-current', 'page');
        if (studio === 'lienzo') await expect(page.getByRole('heading',{name:'Elige dónde guardar tus diseños'})).toBeVisible();
        else await expect(page.getByLabel('¿Qué herramienta necesitas?')).toBeFocused();
      }
      await page.getByTestId('nav-direct-chat').click();
      await expect(page.getByTestId('inbox-prompt')).toHaveValue('');
    }
    expect(await inbox(page)).toEqual([]);
  });
});

test('Chat · instalar y configurar una skill y un plugin sin ejecutarlos',async({},info)=>{
  await isolated(async page=>{
    for(const kind of ['skill','plugin']) {
      await command(page,kind+'s');
      await page.getByTestId('extension-create').click();
      const dialog=page.getByRole('dialog',{name:'Crear '+kind});
      await dialog.getByLabel('Nombre',{exact:true}).fill('Revisión de ejemplo');
      await dialog.getByLabel('Descripción',{exact:true}).fill('Revisión de notas.');
      await dialog.getByLabel('Instrucciones',{exact:true}).fill('Enumera los acuerdos.');
      await dialog.getByRole('button',{name:'Configurar alcance'}).click();
      await page.getByText('En todo ARCONTE',{exact:true}).first().click();
      await page.getByRole('button',{name:'Guardar alcance'}).click();
      await page.screenshot({path:info.outputPath(kind+'.png')});
      await page.getByTestId('extension-install').click();
      await expect(page.getByRole('button',{name:'Activar '+kind,exact:true})).toBeVisible();
      await page.keyboard.press('Escape');
      await page.getByTestId('nav-direct-chat').click();
    }
    expect(await inbox(page)).toEqual([]);
  });
});

test('Chat · / ofrece comandos de teclado sin enviar prefijos, también a 390 px',async({},info)=>{
  await isolated(async page=>{
    const field=page.getByTestId('inbox-prompt');
    for(const width of [1280,390]) {
      await page.setViewportSize({width,height:812});
      await field.fill('/');
      const list=page.getByTestId('chat-commands');
      await expect(list).toBeInViewport();
      await expect(list.getByRole('option')).toHaveCount(12);
      await page.screenshot({path:info.outputPath('comandos-'+width+'.png'),animations:'disabled'});
      await field.press('ArrowUp');
      await expect(page.getByTestId('chat-command-ayuda')).toHaveAttribute('aria-selected','true');
      await field.press('Escape');
      await expect(list).toHaveCount(0);
      await expect(page.getByTestId('inbox-send')).toBeDisabled();
      await field.fill('  /gr\n');
      await expect(list).toBeInViewport();
      await field.press('Enter');
      await expect(field).toHaveValue('@all ');
      await expect(page.getByTestId('inbox-send')).toBeDisabled();
      await field.fill('/me');
      await field.press('Control+Enter');
      await expect(field).toHaveValue('/me\n');
      await field.clear();
    }
    expect(await inbox(page)).toEqual([]);
  });
});

test('Chat · revisión de terceros, permiso y uso de una herramienta HTTPS desde / sin enviar al chat',async({},info)=>{
  await isolated(async page=>{
    await command(page,'mcp');
    await page.getByTestId('mcp-source').click();
    await page.getByTestId('remote-mcp-url').fill('https://tools.example.org/mcp');
    await page.getByTestId('remote-mcp-discover').click();
    const option=page.getByRole('checkbox',{name:/diccionario/i});
    await expect(option).not.toBeChecked();
    const install=page.getByTestId('remote-mcp-install');
    await expect(install).toBeDisabled();
    await option.check();
    await page.screenshot({path:info.outputPath('seleccion.png'),animations:'disabled'});
    await install.click();
    await expect(page.getByRole('button',{name:'Quitar diccionario'})).toBeVisible();
    await expect(page.getByText('Preguntar en cada consulta',{exact:true})).toBeVisible();
    await page.getByTestId('local-mcp').getByRole('button',{name:'Cerrar',exact:true}).click();
    const prompt=page.getByTestId('inbox-prompt');
    await prompt.fill('/diccionario fuente');
    await page.getByTestId('chat-command-diccionario').click();
    await expect(page.getByTestId('invocation-input')).toHaveValue('fuente');
    await expect(page.getByTestId('invocation-preview')).toHaveCount(0);
    await page.getByTestId('invocation-review').click();
    await expect(page.getByTestId('invocation-preview')).toContainText('Definición local de fuente');
    await page.screenshot({path:info.outputPath('respuesta.png'),animations:'disabled'});
    await page.getByTestId('invocation-insert').click();
    await expect(prompt).toHaveValue(/Definición local de fuente/);
    expect(await inbox(page)).toHaveLength(0);
    // The test fixture chooses "always" at the first explicit consultation.
    // Even that permission cannot dispatch via the public API without a manual click.
    expect(await page.evaluate(async()=>{
      const api=window.arconte.extensions;
      const row=(await api.remote())[0]!;
      return {saved:row.alwaysAllowed,blocked:await api.invoke(null,row.id,row.revision,'{"palabra":"prueba"}').then(()=>false,()=>true)};
    })).toEqual({saved:true,blocked:true});
    await prompt.fill('/diccionario segunda');
    await page.getByTestId('chat-command-diccionario').click();
    await expect(page.getByTestId('invocation-review')).toHaveText('Enviar consulta');
    await expect(page.getByTestId('invocation-preview')).toHaveCount(0);
    await page.getByTestId('invocation-review').press('Enter');
    await expect(page.getByTestId('invocation-preview')).toContainText('Definición local de segunda');
    await page.getByTestId('invocation-insert').click();
    await command(page,'mcp');
    await page.getByTestId('mcp-source').click();
    await page.getByRole('button',{name:'Revocar permiso de diccionario'}).click();
    await expect(page.getByText('Preguntar en cada consulta',{exact:true})).toBeVisible();
    expect(await page.evaluate(async()=> (await window.arconte.extensions.remote())[0]?.alwaysAllowed)).toBe(false);
    await page.getByRole('button',{name:'Quitar diccionario'}).click();
    await page.getByRole('button',{name:'Confirmar retirada'}).click();
    await expect(page.getByText(/Herramienta retirada/)).toBeVisible();
    expect(await page.evaluate(()=>window.arconte.extensions.commands(null))).toEqual([]);
  });
});

test('Chat · código de texto local solo tras activación, ejecución explícita y vista previa sin envío', async ({},info) => {
  await isolated(async page => {
    await command(page,'plugins');
    await page.getByTestId('extension-create').click();
    const editor = page.getByRole('dialog',{name:'Crear plugin'});
    await page.getByTestId('extension-type').selectOption('text-v1');
    await editor.getByLabel('Nombre',{exact:true}).fill('Ordenar');
    await editor.getByLabel('Descripción',{exact:true}).fill('Ordena las líneas.');
    await editor.getByRole('button',{name:'Usar ejemplo de lista sin duplicados'}).click();
    const source = await page.getByTestId('extension-program').inputValue();
    expect(source).toContain('unique-lines');
    await editor.getByRole('button',{name:'Configurar alcance'}).click();
    await page.getByText('En todo ARCONTE',{exact:true}).first().click();
    await page.getByRole('button',{name:'Guardar alcance'}).click();
    await page.getByTestId('extension-install').click();
    const enable = page.getByRole('button',{name:'Activar plugin',exact:true});
    await expect(enable).toBeVisible();
    expect(await page.evaluate(()=>window.arconte.extensions.commands(null))).toEqual([]);
    await page.getByRole('button',{name:'Ver código',exact:true}).click();
    await expect(page.getByRole('dialog',{name:'Código del plugin'}).getByLabel('Código JSON')).toHaveText(source);
    await page.keyboard.press('Escape');
    await enable.click();
    await expect(page.getByRole('button',{name:'Desactivar plugin',exact:true})).toBeVisible();
    await page.getByTestId('nav-direct-chat').click();
    await page.setViewportSize({width:390,height:812});
    const prompt = page.getByTestId('inbox-prompt');
    const initial = '/ordenar z\na\nz';
    await prompt.fill(initial);
    await page.getByTestId('chat-command-ordenar').click();
    const preview = page.getByTestId('invocation-preview');
    await expect(page.getByTestId('invocation-input')).toHaveValue('z\na\nz');
    await expect(preview).toHaveCount(0);
    await page.getByText('Ver código del plugin',{exact:true}).click();
    await expect(page.getByTestId('chat-invocation').locator('details pre')).toHaveText(source);
    await page.getByTestId('invocation-review').click();
    await expect(preview).toContainText('a\nz');
    await expect(prompt).toHaveValue(initial);
    await page.screenshot({path: info.outputPath('plugin-local.png'),animations:'disabled'});
    await page.getByTestId('invocation-insert').click();
    await expect(prompt).toHaveValue('Plugin /ordenar\na\nz\n\n');
    expect(await inbox(page)).toEqual([]);
  });
});
