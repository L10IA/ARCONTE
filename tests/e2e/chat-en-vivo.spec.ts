import { pickMode } from './helpers/chat-shell.ts';
import { test, type Page } from '@playwright/test';
import { chooseTeam, expect, hasRelay, openTeam, withLive } from './helpers/live-fixture.ts';
import { openLienzo, useTool } from './helpers/lienzo.ts';

const lines = (count: number) => Array.from({ length: count }, (_, i) => `línea ${i + 1}`).join('\n') + '\n';
const chip = (page: Page, name: string) => page.locator('.lc-chip', { hasText: name });
const lane = (page: Page, name: string) => page.locator('.lc-lane').filter({ has: page.locator('header b', { hasText: name }) }).last();
const ask = (page: Page, name: string) => page.getByRole('region', { name: `Permiso para ${name}`, exact: true });
/** Lo que hay en la carpeta de la persona, no en las copias. */
const eventually = (read: () => string) => expect.poll(read);

test.describe.configure({ timeout: 300_000 });

test('Tres agentes trabajan a la vez, lo suyo se une solo, y detener a uno o quitar su trabajo no toca a los demás', async ({}, info) => {
  await withLive({ 'lista.txt': lines(12) }, async world => {
    await openTeam(world, ['Claude', 'Codex', 'OpenCode']);
    await world.play('claude-code', async (agent, text) => {
      if (text.includes('Antes de que nadie empiece')) return agent.say('{"mode":"split","parts":[{"agent":"claude","task":"Cambia la línea 1"},{"agent":"codex","task":"Cambia la línea 6"},{"agent":"opencode","task":"Cambia la línea 12"}]}');
      agent.swap('lista.txt', 'línea 1\n', 'línea 1 de Claude\n');
      await agent.until('claude');
      agent.say('Cambié la línea 1.');
    });
    await world.play('codex', async agent => {
      agent.swap('lista.txt', 'línea 6\n', 'línea 6 de Codex\n');
      await agent.until('codex');
      agent.say(`Cambié la línea 6. Me dijiste: ${agent.heard.join(' ')}`);
    });
    await world.play('opencode', async agent => {
      agent.swap('lista.txt', 'línea 12\n', 'línea 12 de OpenCode\n');
      await agent.until('opencode');
      agent.say('Cambié la línea 12.');
    });

    const consent = await world.start('Cambiad una línea cada uno');
    for (const part of ['Agenda', world.project.folder, 'Claude Code', 'Codex', 'OpenCode', 'se puede deshacer']) expect(consent).toContain(part);
    const { page } = world, working = page.locator('.lc-lane[data-live]');
    await expect(working).toHaveCount(3);
    for (const [name, task] of [['Claude', 'línea 1'], ['Codex', 'línea 6'], ['OpenCode', 'línea 12']] as const) {
      await expect(lane(page, name)).toContainText('Cambia la ' + task);
      await expect(lane(page, name)).toContainText('Cambió lista.txt');
    }
    expect(world.read('lista.txt'), 'nada llega a la carpeta antes de terminar').toBe(lines(12));
    const signal = page.getByTestId('work-signal');
    await expect(signal).toHaveAttribute('data-state', 'working');
    await expect(signal).toContainText('Trabajando');
    await expect(page.locator('.lc-chip .signal[data-state=working]')).toHaveCount(3);
    await page.screenshot({ path: info.outputPath('tres-a-la-vez.png') });

    // Escribir a uno y detener a otro no toca a los demás.
    const tell = lane(page, 'Codex').getByLabel('Decirle algo a Codex');
    await tell.fill('Solo la seis');
    await page.getByTestId('nav-lienzo').click();
    await page.getByTestId('nav-direct-chat').click();
    // El chat se muestra cuando ha leído los proyectos.
    await expect(tell).toBeVisible();
    await expect(tell, 'lo que estaba escribiendo sigue ahí al volver').toHaveValue('Solo la seis');
    await tell.press('Enter');
    await expect(lane(page, 'Codex')).toContainText('Solo la seis');
    await expect(tell).toHaveValue('');
    await page.getByRole('button', { name: 'Detener a Claude' }).click();
    await expect(lane(page, 'Claude')).toContainText('Lo detuviste. Lo que haya cambiado sigue en su copia, sin unir.');
    await expect(working).toHaveCount(2);
    await world.signal('codex');
    await world.signal('opencode');
    for (const name of ['Codex', 'OpenCode']) await expect(lane(page, name)).toContainText('Unido a tu carpeta');
    await expect(lane(page, 'Codex')).toContainText('Me dijiste: Solo la seis');
    const both = lines(12).replace('línea 6\n', 'línea 6 de Codex\n').replace('línea 12\n', 'línea 12 de OpenCode\n');
    expect(world.read('lista.txt')).toBe(both);

    // Lo que dejó quien se detuvo se une cuando la persona quiere.
    await chip(page, 'Claude').locator('.lc-who').click();
    await page.getByRole('button', { name: 'Unir ahora un archivo' }).click();
    const all = both.replace('línea 1\n', 'línea 1 de Claude\n');
    await eventually(() => world.read('lista.txt')).toBe(all);

    // Quitar lo de uno conserva lo de los demás, también después de reiniciar.
    await lane(page, 'Codex').getByRole('button', { name: 'Deshacer' }).click();
    await expect(lane(page, 'Codex')).toContainText('Retirado de tu carpeta');
    expect(world.read('lista.txt')).toBe(all.replace('línea 6 de Codex', 'línea 6'));
    await world.restart();
    await world.page.getByTestId('nav-direct-chat').click();
    await expect(lane(world.page, 'Codex')).toContainText('Retirado de tu carpeta');
    await lane(world.page, 'Codex').getByRole('button', { name: 'Volver a poner' }).click();
    await eventually(() => world.read('lista.txt')).toBe(all);

    // Desde otro modo se vuelve a ella por el historial.
    await pickMode(world.page, 'direct');
    await expect(world.page.locator('.lc-lane')).toHaveCount(0);
    await world.page.getByTestId('chat-library').click();
    const entry = world.page.getByRole('dialog', { name: 'Historial de conversaciones' }).getByRole('button', { name: 'Cambiad una línea cada uno' });
    await expect(entry).toContainText('En equipo · Claude, Codex, OpenCode');
    await entry.click();
    await expect(lane(world.page, 'Codex')).toContainText('Me dijiste: Solo la seis');
    expect(world.errors).toEqual([]);
  });
});

test('Un permiso para la conversación vale para todo el equipo, con esa herramienta y ninguna más', async ({}, info) => {
  await withLive({ 'a.txt': 'a\n' }, async world => {
    await openTeam(world, ['Claude', 'Codex', 'OpenCode']);
    await world.play('claude-code', async (agent, text) => {
      if (text.includes('Antes de que nadie empiece')) return agent.say('{"mode":"each"}');
      agent.say(await agent.run('npm run lint') ? 'Claude pudo' : 'Claude no pudo');
    });
    await world.play('codex', async agent => {
      await agent.until('codex');
      agent.say(await agent.run('npm run lint -- --fix') ? 'Codex pudo' : 'Codex no pudo');
    });
    await world.play('opencode', async agent => {
      const program = Array.from({ length: 40 }, (_, i) => `const paso${i} = await tools.ajeno.leer({ numero: ${i} });`).join('\n');
      agent.say(await agent.run('npm run deploy') ? 'OpenCode pudo' : 'OpenCode sigue sin hacerlo');
      agent.say(await agent.run(program, 'tool') ? 'OpenCode leyó lo que necesitaba' : 'OpenCode no leyó nada');
    });
    await world.start('Revisad el estilo');
    const { page } = world;
    await expect(ask(page, 'Claude')).toContainText('npm run lint');
    await expect(ask(page, 'OpenCode')).toContainText('npm run deploy');
    await expect(page.getByTestId('work-signal')).toHaveAttribute('data-state', 'needs');
    await expect(page.getByTestId('work-signal')).toContainText('Te necesita');
    await page.screenshot({ path: info.outputPath('permisos.png') });

    // La página no puede responder por la persona: hace falta un clic de verdad.
    await ask(page, 'OpenCode').getByRole('button', { name: 'Permitir una vez' }).evaluate((button: HTMLElement) => button.click());
    await expect(ask(page, 'OpenCode')).toBeVisible();
    await expect(lane(page, 'OpenCode')).not.toContainText('OpenCode pudo');

    await ask(page, 'Claude').getByRole('button', { name: 'Permitir npm run lint en esta conversación' }).click();
    await expect(lane(page, 'Claude')).toContainText('Claude pudo');
    await world.signal('codex');
    await expect(lane(page, 'Codex')).toContainText('Codex pudo');
    await expect(ask(page, 'OpenCode'), 'lo permitido no cubre otra orden').toBeVisible();
    // Con los cambios abiertos en una ventana estrecha, lo que espera respuesta y el cuadro para escribir siguen a mano.
    await page.setViewportSize({ width: 900, height: 900 });
    await page.getByRole('button', { name: 'Cambios', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Cambios' })).toBeVisible();
    await expect(page.locator('.lc-composer textarea')).toBeInViewport();
    await expect(ask(page, 'OpenCode').getByRole('button', { name: 'No permitir' })).toBeInViewport();
    await page.screenshot({ path: info.outputPath('estrecho-con-cambios.png') });
    await ask(page, 'OpenCode').getByRole('button', { name: 'No permitir' }).click();
    // Una petición larga se puede leer entera sin perder de vista los botones, y después ocupa poco.
    await expect(ask(page, 'OpenCode')).toContainText('OpenCode quiere usar');
    await expect(ask(page, 'OpenCode').locator('code')).toContainText(/paso0 =[^]*\n[^]*paso39 =/);
    for (const name of ['Permitir una vez', 'No permitir']) await expect(ask(page, 'OpenCode').getByRole('button', { name })).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath('peticion-larga.png') });
    await ask(page, 'OpenCode').getByRole('button', { name: 'Permitir una vez' }).click();
    await page.getByRole('button', { name: 'Cambios', exact: true }).click();
    await page.setViewportSize({ width: 1440, height: 940 });
    const note = lane(page, 'OpenCode').locator('.lc-asked', { hasText: 'paso0' });
    await expect(note).toContainText('Lo permitiste una vez');
    expect((await note.boundingBox())!.height).toBeLessThan(90);
    await expect(lane(page, 'OpenCode')).toContainText('OpenCode sigue sin hacerlo');
    await expect(lane(page, 'OpenCode')).toContainText('OpenCode leyó lo que necesitaba');
    await expect(page.locator('.lc-ask')).toHaveCount(0);

    // Borrar otra conversación no saca de la que está abierta. Borrar esta, que aún trabaja, avisa de que se detiene.
    const conversations = page.locator('.lc-title'), erase = page.getByRole('dialog', { name: '¿Borrar esta conversación?' });
    await conversations.click();
    await page.getByRole('button', { name: 'Nueva conversación' }).click();
    await chooseTeam(page, ['Claude']);
    await world.play('claude-code', async agent => { await agent.until('nunca'); });
    await world.start('Otra cosa');
    await conversations.click();
    await page.getByRole('button', { name: 'Borrar «Revisad el estilo»' }).click();
    await expect(erase).not.toContainText('Sus agentes se detienen');
    await erase.getByRole('button', { name: 'Borrar' }).click();
    await expect(erase).toHaveCount(0);
    await expect(page.locator('.lc-thread')).toContainText('Otra cosa');
    await conversations.click();
    await expect(page.getByRole('button', { name: 'Borrar «Revisad el estilo»' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Borrar «Otra cosa»' }).click();
    await expect(erase).toContainText('Sus agentes se detienen');
    await erase.getByRole('button', { name: 'Borrar' }).click();
    await expect(page.locator('.lc-team')).toBeVisible();
    await expect(page.locator('.lc-list')).toHaveCount(0);
    expect(world.errors).toEqual([]);
  });
});

test('Si un agente no logra integrar un choque, la persona elige viendo las dos versiones', async ({}, info) => {
  await withLive({ 'lista.txt': lines(3) }, async world => {
    await openTeam(world, ['Claude', 'Codex']);
    await world.play('claude-code', async (agent, text) => {
      if (text.includes('Antes de que nadie empiece')) return agent.say('{"mode":"split","parts":[{"agent":"claude","task":"La 2"},{"agent":"codex","task":"También la 2"}]}');
      agent.swap('lista.txt', 'línea 2\n', 'línea 2 de Claude\n');
      agent.say('Hecho.');
    });
    await world.play('codex', async (agent, text) => {
      if (text.includes('Integra las dos intenciones')) return agent.say('No sé cómo integrarlo.');
      agent.swap('lista.txt', 'línea 2\n', 'línea 2 de Codex\n');
      await agent.until('codex');
      agent.say('Hecho.');
    });
    await world.start('Cambiad la línea 2');
    const { page } = world, claude = lines(3).replace('línea 2', 'línea 2 de Claude');
    await eventually(() => world.read('lista.txt')).toBe(claude);
    await expect(chip(page, 'Claude'), 'después no hay más novedades hasta que siga Codex').toContainText('Libre');

    // Si al volver a una conversación no se puede leer, se pide otra vez con la siguiente novedad.
    await page.locator('.lc-title').click();
    await page.getByRole('button', { name: 'Nueva conversación' }).click();
    await world.app.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers;
      const real = handlers.get('arconte:live-chat')!;
      handlers.set('arconte:live-chat', (...args) => {
        if (args[1] !== 'open') return real(...args);
        handlers.set('arconte:live-chat', real);
        return Promise.reject(new Error('No se pudo leer la conversación.'));
      });
    });
    await page.locator('.lc-start .lc-list').getByRole('button', { name: /^Cambiad la línea 2/ }).click();
    const unread = page.getByRole('alert').filter({ hasText: 'No se pudo leer la conversación.' });
    await expect(unread).toBeVisible();
    await world.signal('codex');
    const paused = page.getByRole('region', { name: 'Codex está en pausa' });
    await expect(paused).toBeVisible();
    await expect(unread).toHaveCount(0);
    expect(world.read('lista.txt'), 'mientras tanto la carpeta no cambia').toBe(claude);
    expect((await world.sent('codex')).filter(text => text.includes('Integra las dos intenciones'))).toHaveLength(2);
    await paused.getByRole('button', { name: 'Elegir versión' }).click();
    const dialog = page.getByRole('dialog', { name: 'Elige qué versión se queda' });
    await expect(dialog).toContainText('− línea 2 de Claude');
    await expect(dialog).toContainText('+ línea 2 de Codex');
    await page.screenshot({ path: info.outputPath('elegir.png') });
    await dialog.getByRole('button', { name: 'Usar la de Codex' }).click();
    await eventually(() => world.read('lista.txt')).toBe(lines(3).replace('línea 2', 'línea 2 de Codex'));
    await expect(paused).toHaveCount(0);
    expect(world.errors).toEqual([]);
  });
});

test('Sin cuota se pausa solo ese agente: los demás siguen, se ve cuándo vuelve y al reintentar no pierde lo que llevaba, ni al cerrar ARCONTE', async ({}, info) => {
  await withLive({ 'lista.txt': lines(12) }, async world => {
    await openTeam(world, ['Claude', 'Codex']);
    await world.play('claude-code', (agent, text) => {
      if (text.includes('Antes de que nadie empiece')) return agent.say('{"mode":"split","parts":[{"agent":"claude","task":"La 2"},{"agent":"codex","task":"La 8"}]}');
      agent.swap('lista.txt', 'línea 2\n', 'línea 2 de Claude\n');
      agent.say('Hecho.');
    });
    await world.play('codex', agent => {
      agent.swap('lista.txt', 'línea 8\n', 'línea 8 de Codex\n');
      agent.spent('Llegaste al límite de uso de tu plan.', 90);
    });
    await world.start('Cambiad las líneas 2 y 8');
    const { page } = world, claude = lines(12).replace('línea 2\n', 'línea 2 de Claude\n'), paused = page.getByRole('region', { name: 'Codex está en pausa' });
    await expect(paused).toContainText('Sin cuota por ahora');
    await expect(paused).toContainText('Llegaste al límite de uso de tu plan.');
    await expect(paused).toContainText(/Se renueva: .*\d{1,2}:\d{2}/);
    await expect(chip(page, 'Codex')).toContainText('Sin cuota por ahora');
    await eventually(() => world.read('lista.txt')).toBe(claude);
    await page.screenshot({ path: info.outputPath('sin-cuota.png') });

    // La cuota puede tardar más en volver que la persona en cerrar ARCONTE.
    await world.restart();
    await world.page.getByTestId('nav-direct-chat').click();
    const still = world.page.getByRole('region', { name: 'Codex está en pausa' });
    await expect(still).toContainText('Llegaste al límite de uso de tu plan.');
    await expect(still).toContainText('Se renueva: ');
    await world.play('codex', agent => agent.say('Sigo donde estaba.'));
    await still.getByRole('button', { name: 'Reintentar' }).click();
    await eventually(() => world.read('lista.txt')).toBe(claude.replace('línea 8\n', 'línea 8 de Codex\n'));
    await expect(still).toHaveCount(0);
    expect((await world.sent('codex')).join()).toContain('La 8');
    expect(world.errors).toEqual([]);
  });
});

test('La parte que uno no puede empezar la hace otro, y quien la necesita espera sin que la comprobación lo devuelva como error', async ({}, info) => {
  await withLive({
    'package.json': '{"scripts":{"test":"node comprueba.mjs"}}\n',
    'comprueba.mjs': `import { existsSync } from 'node:fs';\nif (existsSync('factura.txt') && !existsSync('suma.txt')) { console.error('falta suma.txt'); process.exit(1); }\n`,
  }, async world => {
    await openTeam(world, ['Claude', 'Codex', 'OpenCode']);
    await world.play('claude-code', (agent, text) => {
      if (text.includes('Antes de que nadie empiece')) return agent.say('{"mode":"split","parts":[{"agent":"claude","task":"La factura"},{"agent":"codex","task":"La suma"}]}');
      if (text.includes('Completa ahora')) return agent.say('Probada con la suma.');
      agent.write('factura.txt', 'usa la suma\n');
      agent.say('Factura lista. <pendiente>probarla con la suma</pendiente>');
    });
    await world.play('codex', agent => agent.spent('Llegaste al límite de uso de tu plan.', 90));
    await world.play('opencode', async agent => {
      await agent.until('opencode');
      agent.write('suma.txt', 'suma\n');
      agent.say('Hice la suma.');
    });
    expect(await world.start('Haced la factura y la suma')).toContain('npm test');
    const { page } = world;
    await expect(lane(page, 'Codex')).toContainText('OpenCode hace lo que Codex no había empezado: «La suma».');
    await expect(lane(page, 'OpenCode')).toContainText('La suma');
    await expect(lane(page, 'Claude')).toContainText('La comprobación falla sin la parte de OpenCode. El trabajo de Claude se unirá cuando esté.');
    await expect(chip(page, 'Claude')).toContainText('Espera a OpenCode');
    expect(world.exists('factura.txt'), 'nada que no pase la comprobación llega a la carpeta').toBe(false);
    await chip(page, 'Claude').locator('.lc-who').click();
    await expect(page.getByRole('button', { name: 'Unir de todos modos un archivo' })).toBeVisible();
    await page.screenshot({ path: info.outputPath('espera.png') });
    await page.keyboard.press('Escape');

    await world.signal('opencode');
    for (const name of ['Claude', 'OpenCode']) await expect(lane(page, name)).toContainText('Unido a tu carpeta');
    await expect(lane(page, 'Claude')).toContainText('Probada con la suma.');
    await expect(chip(page, 'Claude')).toContainText('Libre');
    expect([world.read('factura.txt'), world.read('suma.txt')]).toEqual(['usa la suma\n', 'suma\n']);
    expect((await world.sent('claude-code')).join(), 'no se le pide corregir lo que no es suyo').not.toContain('Corrígelo');
    await expect(page.getByRole('region', { name: 'Claude está en pausa' })).toHaveCount(0);

    // Codex vuelve sin nada que repetir.
    await page.getByRole('region', { name: 'Codex está en pausa' }).getByRole('button', { name: 'Reintentar' }).click();
    await expect(chip(page, 'Codex')).toContainText('Libre');
    expect((await world.sent('codex')).length).toBe(1);
    expect(world.errors).toEqual([]);
  });
});

test('Con ARCONTE minimizado los agentes siguen: dibujan, se une su trabajo y está todo al volver', async ({}, info) => {
  test.skip(!hasRelay, 'Falta ArconteMcp.exe: npm run build:mcp:win');
  await withLive({ 'lista.txt': lines(12) }, async world => {
    const { page, app } = world;
    await openTeam(world, ['Claude', 'Codex']);
    await world.play('claude-code', async (agent, text) => {
      if (text.includes('Antes de que nadie empiece')) return agent.say('{"mode":"split","parts":[{"agent":"claude","task":"El diseño"},{"agent":"codex","task":"La lista"}]}');
      await agent.until('minimizada');
      const began = Date.now();
      await agent.tool('lienzo_new', { name: 'Agenda', w: 390, h: 780, page: 'Hoy' });
      for (let y = 0; y < 5; y++) await agent.tool('lienzo_edit', { changes: [{ do: 'add', page: 'Hoy', kind: 'button', text: 'Cita ' + y, x: 24, y: 40 + y * 80, w: 342, h: 52 }] });
      const seen = await agent.tool('lienzo_look', { page: 'Hoy' });
      agent.say('Dibujé en ' + (Date.now() - began) + ' ms. ' + seen.slice(0, 60));
    });
    await world.play('codex', async agent => {
      await agent.until('minimizada');
      agent.swap('lista.txt', 'línea 8\n', 'línea 8 de Codex\n');
      agent.say('Hecho.');
    });
    // Mientras alguien avanza, Windows no suspende el equipo por inactividad. Al terminar, vuelve a poder.
    const awake = () => app.evaluate(({ powerSaveBlocker }) => Array.from({ length: 50 }, (_, id) => id).some(id => powerSaveBlocker.isStarted(id)));
    expect(await awake()).toBe(false);
    const minimized = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(window => window.isMinimized()));
    await world.start('Diseña la pantalla «Hoy» y cambia la línea 8');
    await expect(lane(page, 'Codex')).toBeVisible();
    await app.evaluate(({ BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) if (window.isVisible()) window.minimize(); });
    await expect.poll(minimized).toBe(true);
    expect(await awake()).toBe(true);
    await world.signal('minimizada');
    await eventually(() => world.read('lista.txt')).toBe(lines(12).replace('línea 8\n', 'línea 8 de Codex\n'));
    await expect(lane(page, 'Claude')).toContainText('Dibujé en');
    expect(await minimized(), 'nadie la abrió').toBe(true);
    await expect.poll(awake).toBe(false);
    const time = Number(/Dibujé en (\d+) ms/.exec(await lane(page, 'Claude').innerText())?.[1]);
    info.annotations.push({ type: 'milisegundos', description: String(time) });
    expect(time, 'siete herramientas con la ventana minimizada').toBeLessThan(8000);

    await app.evaluate(({ BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) if (window.isMinimized()) window.restore(); });
    await lane(page, 'Claude').locator('.lc-joined').first().getByRole('button', { name: 'Ver', exact: true }).click();
    await expect(page.locator('.is-studio-11 .fs-app').first().locator('.fs-piece')).toHaveCount(5);
    await page.screenshot({ path: info.outputPath('al-volver.png') });
    expect(world.errors).toEqual([]);
  });
});

test('Las skills activas se eligen con /, los agentes las leen, y se ve lo que gasta cada uno, también al volver', async ({}, info) => {
  test.skip(!hasRelay, 'Falta ArconteMcp.exe: npm run build:mcp:win');
  await withLive({ 'a.txt': 'a\n' }, async world => {
    await openTeam(world, ['Claude', 'Codex']);
    const { page } = world, first = page.locator('.lc-start textarea'), skills = page.getByRole('listbox', { name: 'Herramientas y skills' });
    await first.press('/');
    await expect(page.locator('.lc-prompt')).toContainText('No tienes skills activas para este proyecto.');
    await first.fill('');
    await page.evaluate(async () => {
      const api = window.arconte.localExtensions;
      for (const [name, description, active] of [
        ['avisos', 'Escribe avisos cortos.', true], ['Revisión de textos', 'Revisa la ortografía, el tono y la claridad de cualquier texto antes de publicarlo, y explica cada cambio que propone.', true],
        ['apagada', 'No debe verse.', false],
      ] as const) {
        const { id, items } = await api.create({ kind: 'skill', name, description, instructions: `Primero, saluda. Luego, sigue los pasos de ${name}.`, scope: { mode: 'global' } });
        if (active) await api.manage({ action: 'enable', items: [{ id, revision: items.find(row => row.id === id)!.revision }] });
      }
    });
    await first.press('/');
    await expect(skills.getByRole('option')).toHaveText([/^\/lienzo/, /^\/forja/, /^\/avisosEscribe avisos cortos\.$/, /^\/revision-de-textosRevisa/]);
    await page.screenshot({ path: info.outputPath('elegir-skill.png') });
    for (let n = 0; n < 3; n++) await first.press('ArrowDown');
    await first.press('Enter');
    await expect(first).toHaveValue('/revision-de-textos ');
    await expect(skills).toHaveCount(0);

    await world.play('claude-code', async (agent, text) => {
      if (text.includes('Antes de que nadie empiece')) return agent.say('{"mode":"each"}');
      agent.spends({ input: 30_000, cached: 0, output: 500 });
      agent.say(await agent.tool('skill_read', { name: 'avisos' }));
      agent.say(await agent.tool('skill_read', { name: 'apagada' }));
      agent.spends({ input: 200_000, cached: 190_000, output: 500 });
      await agent.until('claude');
    });
    const consent = await world.start('/avisos Escribe el aviso');
    expect(consent).toContain('Leer las skills que tengas activas en ARCONTE para este proyecto.');
    await expect(lane(page, 'Claude')).toContainText('Leyó la skill avisos');
    await expect(lane(page, 'Claude')).toContainText('Luego, sigue los pasos de avisos.');
    await expect(lane(page, 'Claude')).toContainText('Ninguna skill activa trata de «apagada».');
    await expect(lane(page, 'Claude')).toContainText('230 k tokens');
    await expect(lane(page, 'Codex').locator('.lc-spent')).toHaveCount(0);
    const told = await world.sent('claude-code');
    expect(told.at(-2)).toMatch(/\n- avisos: Escribe avisos cortos\.\n- revision-de-textos: [\s\S]*Antes de que nadie empiece/);
    expect(told.at(-1)).toContain('La persona pide usar la skill avisos: léela');

    const composer = page.locator('.lc-composer textarea');
    await composer.press('/');
    await expect(skills.getByRole('option')).toHaveCount(4);
    await page.screenshot({ path: info.outputPath('skill-leida-y-consumo.png') });
    await composer.press('Escape');
    await composer.fill('');
    await world.signal('claude');
    await chip(page, 'Claude').locator('.lc-who').click();
    const menu = page.getByRole('dialog', { name: 'Opciones de Claude' });
    await expect(menu).toContainText('Consumo en esta conversación');
    await expect(menu.locator('dd').nth(1)).toHaveText(/^190\sk$/);
    await page.screenshot({ path: info.outputPath('consumo-del-agente.png') });
    await page.keyboard.press('Escape');
    await chip(page, 'Codex').locator('.lc-who').click();
    await expect(page.getByRole('dialog', { name: 'Opciones de Codex' })).toContainText('Su cliente no ha dado cifras todavía.');
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 760, height: 800 });
    await expect(lane(page, 'Claude').locator('.lc-spent')).toBeInViewport({ ratio: 1 });
    expect(await lane(page, 'Claude').locator('header').evaluate(head => head.scrollWidth - head.clientWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: info.outputPath('consumo-en-estrecho.png') });

    await world.restart();
    await world.page.getByTestId('nav-direct-chat').click();
    await expect(lane(world.page, 'Claude')).toContainText('230 k tokens');

    // En medio de una frase, «/avi» puede ser una ruta: Enter envía lo escrito mientras no se elija una skill de la lista.
    const box = world.page.locator('.lc-composer textarea'), list = world.page.getByRole('listbox', { name: 'Skills activas' }), marked = list.getByRole('option', { selected: true });
    await box.fill('@Codex /avi');
    await expect(marked).toHaveText(/^\/avisos/);
    for (const keys of [['ArrowDown', 'Enter'], ['Tab']]) {
      await box.fill('@Codex mira /avi');
      await expect(list.getByRole('option')).toHaveCount(1);
      await expect(marked).toHaveCount(0);
      await expect(world.page.locator('.lc-composer [role=status]'), 'Un lector de pantalla también sabe que hay sugerencias.').toHaveText(/Elige una con las flechas/);
      for (const key of keys) await box.press(key);
      await expect(box).toHaveValue('@Codex mira /avisos ');
    }
    await box.fill('@Codex mira /avi');
    await world.page.screenshot({ path: info.outputPath('ruta-en-medio.png') });
    await box.press('Enter');
    await expect(box).toHaveValue('');
    await expect(list, 'Con el mensaje enviado no queda ninguna skill que otro Enter pudiera escribir.').toHaveCount(0);
    await expect.poll(async () => (await world.sent('codex')).at(-1)).toMatch(/@Codex mira \/avi$/);
    expect(world.errors).toEqual([]);
  });
});

test('LIENZO 1.1 · un agente cambia el diseño abierto a la vez que la persona, y cada uno deshace solo lo suyo', async ({}, info) => {
  test.skip(!hasRelay, 'Falta ArconteMcp.exe: npm run build:mcp:win');
  await withLive({ 'a.txt': 'a\n' }, async world => {
    const { page } = world;
    await page.reload();
    await openLienzo(page, '1.1');
    const studio = page.locator('.is-studio-11 .fs-app').first(), pieces = studio.locator('.fs-piece');
    await page.getByTestId('lienzo-live').click();
    await chooseTeam(page, ['Claude']);
    await world.play('claude-code', async agent => {
      await agent.tool('lienzo_new', { name: 'Agenda', w: 390, h: 780, page: 'Portada' });
      const page = 'hoy';
      agent.say(await agent.tool('lienzo_edit', { changes: [
        { do: 'add_page', as: page, name: 'Hoy' },
        { do: 'add', page, kind: 'heading', text: 'Hoy', x: 24, y: 40, w: 300, h: 48 },
        { do: 'add', page, kind: 'button', text: 'Añadir cita', x: 24, y: 640, w: 342, h: 52 },
      ] }));
      await agent.until('claude');
      agent.say('Listo.');
    });
    await world.start('Diseña la pantalla «Hoy»');
    await expect(pieces, '«Portada» está vacía: se enseña la pantalla en la que dibuja').toHaveCount(2);
    await expect(studio.getByText('Añadir cita', { exact: true }).first()).toBeVisible();
    const marks = studio.locator('.fs-hand[data-agent=claude-code]');
    await expect(marks, 'se ve lo que el agente acaba de tocar').toHaveCount(2);
    await page.screenshot({ path: info.outputPath('agente-en-lienzo.png') });

    // La persona añade una forma mientras el agente sigue en su turno. Su Ctrl+Z solo quita lo suyo.
    const insert = async () => {
      await studio.getByRole('button', { name: 'Insertar', exact: true }).click();
      await studio.getByRole('button', { name: 'Insertar Rectángulo' }).click();
    };
    await insert();
    await expect(pieces).toHaveCount(3);
    await page.keyboard.press('Control+z');
    await expect(pieces).toHaveCount(2);
    await page.keyboard.press('Control+z');
    await expect(pieces, 'lo del agente no está en su historial').toHaveCount(2);
    await insert();
    await expect(pieces).toHaveCount(3);
    await expect(marks).toHaveCount(2);
    await world.signal('claude');
    await expect(marks, 'y deja de verse cuando termina').toHaveCount(0);

    // Quitar lo del agente conserva la forma de la persona, con la pantalla en la que está, y se puede volver a poner.
    const card = lane(page, 'Claude').locator('.lc-joined');
    await expect(card).toContainText('Hecho en LIENZO');
    await card.getByRole('button', { name: 'Deshacer' }).click();
    await expect(card).toContainText('Retirado en parte de LIENZO');
    await expect(lane(page, 'Claude')).toContainText('Se conservó lo que alguien cambió o usa desde entonces.');
    await expect(pieces).toHaveCount(1);
    await card.getByRole('button', { name: 'Volver a poner' }).click();
    await expect(pieces).toHaveCount(3);

    // Las teclas del estudio son del estudio: en el chat, Supr y Ctrl + Z no tocan el diseño.
    await pieces.last().click();
    await expect(studio.locator('.fs-piece.is-picked')).toHaveCount(1);
    await page.locator('.lc-thread').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('Delete');
    await page.keyboard.press('Control+z');
    await expect(pieces).toHaveCount(3);
    await pieces.last().click();
    await page.keyboard.press('Delete');
    await expect(pieces).toHaveCount(2);
    await page.keyboard.press('Control+z');
    await expect(pieces).toHaveCount(3);

    // Un diseño guardado sigue siendo trabajo de alguien: ningún agente lo cambia por otro.
    await useTool(studio.locator('.us-tools'), 'Proyecto');
    const project = page.locator('dialog[open]');
    await project.getByRole('button', { name: 'Agregar al proyecto' }).click();
    await expect(project.getByRole('status')).toContainText('Versión 1 verificada');
    await project.getByRole('button', { name: 'Volver al diseño' }).click();

    // En una ventana estrecha cabe uno de los dos, y «Ver» lleva del trabajo del agente a su diseño.
    await page.setViewportSize({ width: 960, height: 900 });
    const front = page.getByRole('group', { name: 'Qué se ve' });
    await expect(studio).toBeHidden();
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: 'Ver', exact: true }).click();
    await expect(studio).toBeVisible();
    expect(await studio.getByLabel('Zoom', { exact: true }).locator('option').first().innerText(), 'el diseño vuelve a su tamaño').not.toBe('Ajustar · 10%');
    await expect(card).toBeHidden();
    await page.screenshot({ path: info.outputPath('estrecho-en-diseno.png') });
    await world.play('claude-code', async agent => {
      agent.say(await agent.tool('lienzo_new', { name: 'Otro', w: 390, h: 780 }));
      agent.say(await agent.run('npm run deploy') ? 'Pude' : 'No pude');
    });
    await front.getByRole('button', { name: 'Agentes' }).click();
    await page.locator('.lc-composer textarea').fill('Empieza otro diseño');
    await page.locator('.lc-composer textarea').press('Enter');
    await front.getByRole('button', { name: 'Diseño' }).click();
    await expect(front.getByRole('img', { name: 'Espera tu respuesta' })).toBeVisible();
    await front.getByRole('button', { name: 'Agentes' }).click();
    await expect(lane(page, 'Claude')).toContainText('ya hay trabajo');
    await ask(page, 'Claude').getByRole('button', { name: 'No permitir' }).click();
    await expect(front.getByRole('img', { name: 'Espera tu respuesta' })).toHaveCount(0);
    await expect(pieces).toHaveCount(3);
    expect(world.errors).toEqual([]);
  });
});
