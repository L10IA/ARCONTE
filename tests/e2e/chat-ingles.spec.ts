import { extensionFixture } from './helpers/extension-fixture.ts';
import { _electron, expect, test, type Page } from '@playwright/test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SPANISH = /[¿¡áéíóúñ«»]|(?<![\p{L}/\\.])(?:el|los|las|una|del|que|para|con|sin|por|según|este|esta|cada|todo|todas|abrir|cerrar|guardar|nuevo|buscar|proyecto|tarea|carpeta|archivo|agente|permiso|cuenta|modelo|revisar|elegir|añadir|quitar|crear|enviar|cancelar|ninguna)(?![\p{L}/\\])/iu;

/** Every text, label and hint on screen, including collapsed options. Soft, so one run lists everything still untranslated. */
async function expectEnglish(page: Page, where: string) {
  const texts = await page.evaluate(() => {
    const found = document.body.innerText.split('\n');
    for (const element of document.querySelectorAll('*')) {
      for (const name of ['aria-label', 'title', 'placeholder']) found.push(element.getAttribute(name) ?? '');
      if (element instanceof HTMLOptionElement) found.push(element.text);
    }
    return found;
  });
  expect.soft(texts.filter(text => SPANISH.test(text) && text.trim() !== 'Español'), where).toEqual([]);
}

test('Chat en inglés · comandos, ayuda, emparejamiento, grupo, extensiones y MCP', async ({}, info) => {
  const root = await mkdtemp(join(tmpdir(), 'arconte-chat-ingles-'));
  const home = join(root, 'codex');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'AGENTS.md'), ['# Style', 'Use short sentences.', '- Explain the changes.', 'Contact ' + ['demo', 'example.invalid'].join('@')].join('\n\n'));
  const fixture = await extensionFixture(root, true);
  const system = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(systemroot|windir|systemdrive|programfiles|programfiles\(x86\)|programdata|path|pathext|temp|tmp|comspec|os|processor_architecture|number_of_processors)$/i.test(key)));
  const app = await _electron.launch({ args: [fixture], env: {
    ...system, HOME: root, USERPROFILE: root, APPDATA: join(root,'roaming'), LOCALAPPDATA: join(root,'local'),
    ARCONTE_GEMINI_MEMORY_ROOT: 'none', ARCONTE_ANTIGRAVITY_MEMORY_ROOT: 'none', ARCONTE_OPENCODE_MEMORY_ROOT: 'none',
    ARCONTE_LANGUAGE: 'en', ARCONTE_DATA_DIR: join(root, 'state'), CODEX_HOME: home,
    ARCONTE_CODEX_MEMORY_ROOT: 'none', ARCONTE_CLAUDE_MEMORY_ROOT: 'none',
  } as Record<string, string> });
  try {
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1280, height: 900 });
    const prompt = page.getByTestId('inbox-prompt');
    const shot = (name: string) => page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' });
    await expect(prompt).toBeEditable();
    const run = async (name: string) => { await prompt.fill('/' + name); await prompt.press('Enter'); };

    await prompt.fill('/');
    const menu = page.getByTestId('chat-commands');
    await expect(menu.getByRole('option').locator('strong')).toHaveText(['/instructions', '/skills', '/plugins', '/mcp',
      '/lienzo', '/forja', '/project', '/history', '/memory', '/group', '/delegate', '/help']);
    await expectEnglish(page, 'comandos');
    await shot('comandos');
    await prompt.fill('/ayuda');
    await expect(menu.getByRole('option')).toHaveCount(0);
    await expect(menu.getByRole('status')).toContainText('Command unavailable');
    await prompt.press('Enter');
    await expect(prompt).toHaveValue('/ayuda');
    await expect(page.getByTestId('command-help')).toHaveCount(0);

    await run('help');
    await expect(page.getByTestId('command-help')).toContainText('choose a project at the top');
    await expectEnglish(page, 'ayuda');
    await page.getByRole('button', { name: 'Close help' }).click();
    // La ayuda nombra el botón igual que se ve en el selector.
    await page.getByTestId('chat-project').click();
    const add = (await page.getByTestId('chat-create-project').innerText()).trim();
    await expectEnglish(page, 'selector de proyecto');
    await page.keyboard.press('Escape');
    for (const [index, question] of ['How do I create a project?', '¿Cómo creo un proyecto?'].entries()) {
      await prompt.fill(question);
      await prompt.press('Enter');
      await expect.soft(page.getByRole('log').getByText(`“${add}”`), question).toHaveCount(index + 1);
    }
    await page.getByTestId('new-free-chat').click();

    await run('instructions');
    const pairing = page.getByTestId('codex-pairing');
    await expect(pairing.getByRole('checkbox')).toHaveCount(4);
    for (const title of ['Heading 1 · Style', 'Paragraph 2 · Style', 'Rule 3 · Style', 'Private content']) {
      await expect(pairing.getByText(title, { exact: true })).toBeVisible();
    }
    await pairing.getByRole('button', { name: 'All', exact: true }).click();
    await expectEnglish(page, 'emparejar');
    await shot('emparejar');
    await pairing.getByRole('button', { name: 'Save selection' }).click();
    await expect(pairing.getByRole('button', { name: 'Connect Codex' })).toBeEnabled();
    await expectEnglish(page, 'emparejar guardado');
    await pairing.getByRole('button', { name: 'Close' }).click();

    // People see {{text}}. The stored template keeps the marker that every version understands.
    await run('mcp');
    const mcp = page.getByTestId('local-mcp');
    await mcp.getByRole('button', {name:'Connect an HTTPS server'}).click();
    await expect(mcp.getByRole('button',{name:'List tools'})).toBeVisible();
    await expectEnglish(page, 'external MCP');
    await shot('remote-tools');
    await mcp.getByRole('button', { name:'Back to local servers' }).click();
    await mcp.getByRole('button', { name: 'Use example' }).click();
    await expect(mcp.getByTestId('mcp-name')).toHaveValue('notes_summary');
    await expect(mcp.getByTestId('mcp-template')).toHaveValue(/\{\{text\}\}$/);
    await expectEnglish(page, 'mcp nuevo');
    await shot('mcp-nuevo');
    const template = mcp.getByTestId('mcp-template');
    const example = await template.inputValue();
    await template.fill('a'.repeat(3992)+'{{text}}');
    await expect(template).toHaveAttribute('aria-invalid','true');
    await expect(mcp.getByTestId('mcp-install')).toBeDisabled();
    await template.fill('a'.repeat(3991)+'{{text}}');
    await expect(mcp.getByText('4000/4000',{exact:true})).toBeVisible();
    await expect(mcp.getByTestId('mcp-install')).toBeEnabled();
    await template.fill(example);
    await mcp.getByTestId('mcp-install').click();
    await expect(mcp.getByTestId('mcp-enable')).toHaveText('Turn off');
    const [server] = await page.evaluate(() => window.arconte.localMcp.list());
    expect(server!.template).toMatch(/\{\{texto\}\}$/);
    await mcp.getByTestId('mcp-input').fill('Agreed to ship on Friday.');
    await mcp.getByTestId('mcp-call').click();
    await expect(mcp.getByTestId('mcp-result')).toContainText('Agreed to ship on Friday.');
    await expectEnglish(page, 'mcp probado');
    await shot('mcp-probado');
    await mcp.getByTestId('mcp-edit').click();
    await expect(mcp.getByTestId('mcp-template')).toHaveValue(/\{\{text\}\}$/);
    await mcp.getByRole('button', { name: 'Cancel' }).click();
    await mcp.getByTestId('mcp-remove').click();
    await expectEnglish(page, 'mcp quitar');
    await mcp.getByRole('button', { name: 'Cancel' }).click();
    await mcp.getByRole('button', { name: 'Close' }).click();

    await page.getByTestId('group-toggle').click();
    await expectEnglish(page, 'grupo');
    await shot('grupo');
    await page.getByTestId('group-toggle').click();
    await expect(page.getByTestId('inbox-effort').locator('option')).toContainText(['Set by the client', 'Low', 'Medium', 'High', 'Extra high']);
    await run('memory');
    await page.getByTestId('chat-text-consents').locator('summary').click();
    await expect(page.getByText('There are no saved sending permissions in this scope.')).toBeVisible();
    await expectEnglish(page, 'memoria');
    await shot('memoria');
    await page.keyboard.press('Escape');

    for (const kind of ['skill', 'plugin']) {
      await page.getByTestId('nav-direct-chat').click();
      await run(kind + 's');
      await page.getByTestId('extension-create').click();
      const dialog = page.getByRole('dialog', { name: 'Create ' + kind });
      await dialog.getByLabel('Name', { exact: true }).fill('Example review ' + kind);
      await dialog.getByLabel('Description', { exact: true }).fill('Review notes.');
      await dialog.getByLabel('Instructions', { exact: true }).fill('List the agreements.');
      await expectEnglish(page, 'crear ' + kind);
      await shot('crear-' + kind);
      await page.getByTestId('extension-install').click();
      await expect(page.getByRole('button', { name: 'Turn on ' + kind, exact: true })).toBeVisible();
      await expectEnglish(page, 'detalle ' + kind);
      await page.keyboard.press('Escape');
    }
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});


test('Las extensiones conservan su identidad y sus permisos al cambiar el idioma', async ({}, info) => {
  const root = await mkdtemp(join(tmpdir(), 'arconte-locale-'));
  const home = join(root, 'codex');
  await mkdir(home, { recursive: true });
  const fixture = await extensionFixture(root, true);
  const system = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(systemroot|windir|systemdrive|programfiles|programfiles\(x86\)|programdata|path|pathext|temp|tmp|comspec|os|processor_architecture|number_of_processors)$/i.test(key)));
  const env = {
    ...system, HOME: root, USERPROFILE: root, APPDATA: join(root,'roaming'), LOCALAPPDATA: join(root,'local'),
    ARCONTE_GEMINI_MEMORY_ROOT: 'none', ARCONTE_ANTIGRAVITY_MEMORY_ROOT: 'none', ARCONTE_OPENCODE_MEMORY_ROOT: 'none',
    ARCONTE_DATA_DIR: join(root, 'state'), CODEX_HOME: home,
    ARCONTE_CODEX_MEMORY_ROOT: 'none', ARCONTE_CLAUDE_MEMORY_ROOT: 'none',
  } as Record<string, string>;
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
  try {
    app = await _electron.launch({args:[fixture],env:{...env,ARCONTE_LANGUAGE:'en'}});
    const page=await app.firstWindow();
    await page.setViewportSize({width:1200,height:870});
    const prompt=page.getByTestId('inbox-prompt');
    const command=async (text:string) => { await prompt.fill('/'+text); await prompt.press('Enter'); };
    await command('plugins');
    await page.getByTestId('extension-create').click();
    const edit=page.getByRole('dialog',{name:'Create plugin'});
    await page.getByTestId('extension-type').selectOption('text-v1');
    await edit.getByLabel('Name',{exact:true}).fill('Help');
    await edit.getByLabel('Description',{exact:true}).fill('Sort a list');
    const program='["trim-lines","unique-lines","sort-lines"]';
    await page.getByTestId('extension-program').fill(program);
    await edit.getByRole('button',{name:'Set scope'}).click();
    await page.getByText('All of ARCONTE',{exact:true}).first().click();
    await page.getByRole('button',{name:'Save scope'}).click();
    await expectEnglish(page,'program editor');
    await page.getByTestId('extension-install').click();
    await page.getByRole('button',{name:'Turn on plugin',exact:true}).click();
    await expect(page.getByRole('button',{name:'Turn off plugin',exact:true})).toBeVisible();
    await page.getByTestId('nav-direct-chat').click();
    await prompt.fill('/help');
    await expect(page.getByTestId('chat-command-ayuda')).toBeVisible();
    await expect(page.getByTestId('chat-command-help-2')).toBeVisible();
    await prompt.fill('/help-2 pear\nmango\npear');
    await page.getByTestId('chat-command-help-2').click();
    await page.getByRole('button',{name:'Run on this device'}).click();
    await expect(page.getByTestId('invocation-preview')).toContainText('mango\npear');
    await expectEnglish(page,'local program');
    await page.screenshot({path: info.outputPath('program.png'),animations:'disabled'});
    await page.keyboard.press('Escape');
    await command('mcp');
    await page.getByTestId('mcp-source').click();
    await page.getByTestId('remote-mcp-url').fill('https://tools.example.org/mcp');
    await page.getByTestId('remote-mcp-discover').click();
    await page.getByRole('checkbox',{name:'glossary'}).check();
    await expectEnglish(page,'remote tool review');
    await page.getByTestId('remote-mcp-install').click();
    await expect(page.getByText('Ask every time',{exact:true})).toBeVisible();
    await page.getByTestId('local-mcp').getByRole('button',{name:'Close',exact:true}).click();
    await prompt.fill('/glossary apple');
    await page.getByTestId('chat-command-glossary').click();
    await expect(page.getByTestId('invocation-review')).toHaveText('Review request');
    await page.getByTestId('invocation-review').click();
    await expect(page.getByTestId('invocation-preview')).toContainText('Definition of apple');
    await page.keyboard.press('Escape');
    await command('mcp');
    await page.getByTestId('mcp-source').click();
    await expect(page.getByText('Always allow · This profile')).toBeVisible();
    await expectEnglish(page,'saved permission');
    await page.screenshot({path:info.outputPath('permission.png'),animations:'disabled'});
    const catalog=await page.evaluate(()=>window.arconte.extensions.commands(null));
    expect(catalog.find(x=>x.command==='help-2')?.program).toBe(program);
    expect(catalog.find(x=>x.command==='glossary')?.alwaysAllowed).toBe(true);
    await page.evaluate(()=>window.arconte.preferences.update({language:'es'}));
    await app.close();
    app=undefined;
    app=await _electron.launch({args:[fixture],env});
    const next=await app.firstWindow();
    await expect(next.locator('html')).toHaveAttribute('lang','es');
    expect(await next.evaluate(()=>window.arconte.extensions.commands(null))).toEqual(catalog);
    const input=next.getByTestId('inbox-prompt');
    await input.fill('/glossary orange');
    await next.getByTestId('chat-command-glossary').click();
    await expect(next.getByTestId('invocation-review')).toHaveText('Enviar consulta');
    await expect(next.getByTestId('invocation-preview')).toHaveCount(0);
    await next.getByTestId('invocation-review').click();
    await expect(next.getByTestId('invocation-preview')).toContainText('Definition of orange');
  } finally {
    try { await app?.close(); } finally { await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:200}); }
  }
});
