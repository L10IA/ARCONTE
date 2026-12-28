import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { aplicacion } from '../fixtures/lienzo-11/aplicacion.ts';
import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { useTool } from './helpers/lienzo.ts';

/** Perfil temporal sin memoria, clientes ni cuentas del equipo. */
async function launch(root: string, language: 'es' | 'en' = 'es') {
  const system = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(systemroot|windir|systemdrive|programfiles|programfiles\(x86\)|programdata|path|pathext|temp|tmp|comspec|os|processor_architecture|number_of_processors)$/i.test(key)));
  const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
  return _electron.launch({ executablePath, args: executablePath ? [] : ['.'], env: {
    ...system, HOME: root, USERPROFILE: root, APPDATA: join(root, 'roaming'), LOCALAPPDATA: join(root, 'local'), CODEX_HOME: join(root, 'codex'),
    ARCONTE_DATA_DIR: join(root, 'state'), ARCONTE_CLAUDE_MEMORY_ROOT: 'none', ARCONTE_CODEX_MEMORY_ROOT: 'none',
    ARCONTE_GEMINI_MEMORY_ROOT: 'none', ARCONTE_ANTIGRAVITY_MEMORY_ROOT: 'none', ARCONTE_OPENCODE_MEMORY_ROOT: 'none',
    ARCONTE_LANGUAGE: language,
  } as Record<string, string> });
}

test('LIENZO abre en 1.1, guarda versiones, recupera cambios y permite volver a 1.0 en cada proyecto', async ({}, info) => {
  test.setTimeout(150_000);
  const root = await mkdtemp(join(tmpdir(), 'arconte-lienzo-11-'));
  let app: ElectronApplication | undefined;
  try {
    for (const name of ['uno', 'dos', 'roaming', 'local', 'codex']) await mkdir(join(root, name));
    app = await launch(root);
    let page = await app.firstWindow();
    const errors: string[] = [];
    const watch = () => page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    watch();
    const shot = (name: string) => page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' });
    await page.setViewportSize({ width: 1440, height: 940 });
    await page.getByTestId('nav-lienzo').waitFor();
    await page.evaluate(async base => {
      await window.arconte.acp.createProject('Uno', base + '\\uno');
      await window.arconte.acp.createProject('Dos', base + '\\dos');
    }, root);
    await page.getByTestId('nav-lienzo').click();
    const picker = page.getByLabel('Proyecto de LIENZO', { exact: true });
    await picker.selectOption({ label: 'Uno' });
    const studio = page.locator('.is-studio-11 .fs-app');
    await expect(studio.getByRole('button', { name: 'Probar', exact: true })).toBeVisible();
    await shot('estudio');
    // Ayuda abre la guía de este estudio.
    await page.getByTestId('contextual-help-toggle').click();
    await page.getByTestId('help-product-guide').click();
    const guide = studio.getByLabel('Función', { exact: true });
    await expect(guide).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(guide).toHaveCount(0);
    await useTool(studio.locator('.us-tools'), 'Equipo');
    const team = page.getByTestId('lienzo-team-panel');
    await team.getByRole('button', { name: /Simplifica esta pieza/ }).click();
    await expect(team.getByLabel('Objetivo del cambio')).toHaveValue('Simplifica esta pieza sin cambiar su función.');
    await expect(team.getByRole('button', { name: 'Enviar a dirección' })).toBeDisabled();
    await shot('equipo');
    await page.keyboard.press('Escape');
    await expect(team).toHaveCount(0);

    const title = studio.getByLabel('Proyecto', { exact: true }).and(page.locator('input'));
    const rename = async (name: string) => { await title.fill(name); await title.press('Enter'); };
    await rename('Reserva del lago');
    await expect(studio.getByRole('button', { name: 'Recuperación' })).toHaveText('Copia protegida', { timeout: 30_000 });

    await useTool(studio.locator('.us-tools'), 'Proyecto');
    const dialog = page.locator('dialog[open]');
    await expect(dialog.getByLabel('Proyecto de destino')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Agregar al proyecto' }).click();
    await expect(dialog.getByRole('status')).toContainText('Versión 1 verificada');
    await shot('proyecto');
    await dialog.getByRole('button', { name: 'Volver al diseño' }).click();

    // La prueba interactiva usa una ventana aparte, sin acceso a ARCONTE.
    await studio.getByRole('button', { name: 'Probar', exact: true }).click();
    await expect(dialog.locator('img.us-still')).toBeVisible();
    await shot('probar');
    const opening = app.waitForEvent('window');
    await dialog.getByRole('button', { name: 'Abrir prueba interactiva' }).click();
    const trial = await opening;
    await trial.locator('section:not([hidden]) button').last().waitFor();
    expect(await trial.evaluate(() => 'arconte' in window)).toBe(false);
    const first = await trial.locator('section:not([hidden])').getAttribute('data-free-page');
    for (const field of await trial.locator('section:not([hidden]) input').all()) await field.fill('persona@example.invalid');
    await trial.locator('section:not([hidden]) button').last().click();
    await expect(trial.locator(`section[data-free-page="${first}"]`)).toBeHidden();
    await trial.screenshot({ path: info.outputPath('ventana.png') });
    await page.bringToFront();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    // Cambiar de proyecto retira la vista del anterior sin intervención manual.
    await picker.selectOption({ label: 'Dos' });
    await expect.poll(() => trial.isClosed()).toBe(true);
    await expect(title).toBeVisible();
    await expect(title).not.toHaveValue('Reserva del lago');
    await picker.selectOption({ label: 'Uno' });
    await expect(title).toHaveValue('Reserva del lago');
    await rename('Cambio sin guardar');
    await page.getByTestId('lienzo-version').click();
    await expect(page.locator('#lienzo-new-name')).toBeVisible();
    await page.getByTestId('lienzo-version').click();
    await expect(title).toHaveValue('Cambio sin guardar');
    await expect(studio.getByText('Se recuperó una copia independiente', { exact: false })).toBeVisible();

    // Los atajos del estudio no actúan fuera de LIENZO.
    const layers = await studio.locator('.fs-note').innerText();
    await studio.locator('.fs-piece').first().click();
    await page.getByTestId('nav-settings').click();
    await page.keyboard.press('Delete');
    await page.getByTestId('nav-lienzo').click();
    await expect(title).toHaveValue('Cambio sin guardar');
    expect((await studio.locator('.fs-note').innerText()).split('\n')[0]).toBe(layers.split('\n')[0]);
    await expect(studio.locator('footer')).not.toContainText('Cambio local');

    await page.setViewportSize({ width: 900, height: 760 });
    await expect(studio.getByRole('button', { name: 'Propiedades', exact: true })).toBeVisible();
    await shot('estrecho');
    // Si la ventana no puede confirmar la copia, la opción predeterminada mantiene el estudio abierto.
    const failedExit = await app.evaluate(async ({ BrowserWindow, dialog }) => {
      const win = BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && w.isVisible())!;
      const contents = win.webContents;
      const original = contents.postMessage;
      const prompt = dialog.showMessageBoxSync;
      let warning: { message: string; defaultId?: number; cancelId?: number } | undefined;
      try {
        contents.postMessage = (channel, data, ports) => {
          if (channel !== 'arconte:lienzo-11') return original.call(contents, channel, data, ports);
          throw new Error('Canal de recuperación no disponible en la prueba');
        };
        dialog.showMessageBoxSync = ((...args: unknown[]) => {
          const { message, defaultId, cancelId } = args.at(-1) as import('electron').MessageBoxSyncOptions;
          warning = { message, defaultId, cancelId };
          return 0;
        }) as typeof prompt;
        const closing = new Promise<void>(resolve => win.once('close', () => resolve()));
        win.close();
        await closing;
        return { warning, enabled: !win.isDestroyed() && win.isEnabled() };
      } finally {
        contents.postMessage = original;
        dialog.showMessageBoxSync = prompt;
      }
    });
    expect(failedExit).toEqual({ enabled: true, warning: {
      message: 'No se pudo confirmar la última copia de LIENZO.', defaultId: 0, cancelId: 0,
    } });
    await expect(title).toHaveValue('Cambio sin guardar');
    // Cerrar inmediatamente, antes del temporizador de recuperación.
    await page.setViewportSize({ width: 1440, height: 940 });
    await rename('Última edición al cerrar');
    await app.close();

    app = await launch(root);
    page = await app.firstWindow();
    watch();
    await page.getByTestId('nav-lienzo').click();
    await page.getByLabel('Proyecto de LIENZO', { exact: true }).selectOption({ label: 'Uno' });
    await expect(page.locator('.is-studio-11 input[aria-label="Proyecto"]')).toHaveValue('Última edición al cerrar');
    expect(errors).toEqual([]);
  } finally {
    await app?.close().catch(() => {});
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('LIENZO 1.1 · efectos, trazos, movimiento, marcas y componentes se aplican, se prueban y se deshacen', async ({}, info) => {
  test.setTimeout(150_000);
  const root = await mkdtemp(join(tmpdir(), 'arconte-lienzo-11-mov-'));
  let app: ElectronApplication | undefined;
  try {
    for (const name of ['uno', 'roaming', 'local', 'codex']) await mkdir(join(root, name));
    app = await launch(root);
    const page = await app.firstWindow();
    const errors: string[] = [];
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    const shot = (name: string) => page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' });
    await page.setViewportSize({ width: 1440, height: 940 });
    await page.getByTestId('nav-lienzo').waitFor();
    await page.evaluate(base => window.arconte.acp.createProject('Uno', base + '\\uno'), root);
    await page.getByTestId('nav-lienzo').click();
    await page.getByLabel('Proyecto de LIENZO', { exact: true }).selectOption({ label: 'Uno' });
    const studio = page.locator('.is-studio-11 .fs-app');
    const tools = studio.locator('.us-tools');
    const dialog = page.locator('dialog[open]');
    const top = dialog.last();
    const right = studio.locator('.fs-right');
    const picked = studio.locator('.fs-piece.is-picked');
    const close = async () => { while (await dialog.count()) { const n = await dialog.count(); await page.keyboard.press('Escape'); await expect(dialog).toHaveCount(n - 1); } };

    // Documento en blanco para partir de posiciones conocidas.
    await studio.getByRole('button', { name: 'Nuevo', exact: true }).click();
    await dialog.getByRole('button', { name: /^Móvil/ }).click();
    await dialog.getByRole('button', { name: /^(Empezar|Reemplazar proyecto)$/ }).click();

    // Efectos: se ven en el lienzo y se retiran sin tocar la pieza.
    await studio.getByRole('button', { name: 'Insertar Rectángulo' }).click();
    await right.getByLabel('Degradado', { exact: true }).check();
    await right.getByLabel('Sombra', { exact: true }).check();
    await right.getByLabel('Máscara', { exact: true }).selectOption('arch');
    const look = picked.locator('> div').first();
    await expect(look).toHaveCSS('background-image', /linear-gradient/);
    await expect(look).toHaveCSS('filter', /drop-shadow/);
    await expect(look).toHaveCSS('clip-path', /inset/);

    // Trazo: los puntos se mueven con el puntero y con el teclado.
    await studio.getByRole('button', { name: 'Insertar Trazo' }).click();
    const line = picked.locator('svg path');
    const initial = await line.getAttribute('d');
    const handle = (await picked.getByRole('button', { name: 'Punto 3' }).boundingBox())!;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + handle.width / 2, handle.y - 12, { steps: 4 });
    await page.mouse.up();
    await expect(line).not.toHaveAttribute('d', initial!);
    const dragged = await line.getAttribute('d');
    await right.getByLabel('Punto X', { exact: true }).fill('300');
    await right.getByLabel('Punto X', { exact: true }).press('Enter');
    await expect(line).not.toHaveAttribute('d', dragged!);
    await shot('efectos-y-trazo');

    // Movimiento descrito, revisado a cámara lenta y guardado en la pieza.
    await studio.getByRole('button', { name: 'Insertar Botón' }).click();
    await useTool(tools, 'Animar');
    await dialog.getByLabel('Describe el movimiento').fill('Que aparezca desde abajo en 600 ms');
    await dialog.getByRole('button', { name: 'Preparar movimiento' }).click();
    await expect(dialog.getByLabel('Duración, ms')).toHaveValue('600');
    await dialog.getByRole('button', { name: 'Fotograma 1', exact: true }).click();
    await dialog.getByLabel('Momento').fill('300');
    await dialog.getByRole('button', { name: 'Añadir fotograma' }).click();
    await expect(dialog.locator('.mo-track button')).toHaveCount(3);
    await shot('animar');
    // A un cuarto de velocidad, 600 ms tardan 2,4 s y terminan en el diseño.
    await dialog.getByLabel('Velocidad', { exact: true }).selectOption('0.25');
    const started = Date.now();
    await dialog.getByRole('button', { name: 'Reproducir' }).click();
    await expect(dialog.getByLabel('Momento')).toHaveValue('600', { timeout: 8_000 });
    expect(Date.now() - started).toBeGreaterThan(2_000);
    await dialog.getByText('Biblioteca del documento').click();
    await dialog.getByLabel('Nombre del movimiento').fill('Entrada suave');
    await dialog.getByRole('button', { name: 'Guardar este movimiento' }).click();
    await expect(dialog.getByRole('status')).toHaveText('Guardado en la biblioteca.');
    await dialog.getByRole('button', { name: 'Aplicar a la pieza' }).click();
    await expect(dialog.getByRole('status')).toHaveText('Movimiento guardado.');
    await dialog.getByRole('button', { name: 'Pantalla', exact: true }).click();
    await dialog.getByLabel('Transición', { exact: true }).selectOption('rise');
    await close();

    // Componente: una copia cambia de aspecto y la otra la sigue tras la revisión.
    await page.keyboard.press('Control+d');
    await expect(studio.locator('.fs-piece')).toHaveCount(4);
    await useTool(tools, 'Componentes');
    await dialog.getByRole('button', { name: 'Crear componente' }).first().click();
    await expect(dialog.getByText('Todas las copias coinciden.')).toBeVisible();
    await close();
    await right.getByLabel('Radio', { exact: true }).fill('3');
    await right.getByLabel('Radio', { exact: true }).press('Enter');
    await useTool(tools, 'Componentes');
    await dialog.getByLabel('Copia de referencia', { exact: true }).selectOption({ index: 1 });
    await dialog.getByRole('button', { name: 'Revisar actualización' }).click();
    await shot('componente');
    await top.getByRole('button', { name: 'Aplicar al documento' }).click();
    await close();
    const buttons = studio.locator('.fs-piece').filter({ has: page.locator('div', { hasText: /\S/ }) }).locator('> div');
    await expect(buttons).toHaveCount(2);
    for (const item of await buttons.all()) await expect(item).toHaveCSS('border-radius', '3px');

    // Marcas: una línea desde la pieza la mueve solo después de confirmar.
    const left = right.getByLabel('Y', { exact: true });
    await useTool(tools, 'Marcar');
    const ink = (await dialog.locator('.mk-ink').boundingBox())!;
    const piece = await dialog.locator('.pl-board .fs-piece').last().boundingBox();
    const from = { x: piece!.x + piece!.width - 4, y: piece!.y + piece!.height - 3 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(ink.x + ink.width * 0.6, ink.y + ink.height - 40, { steps: 12 });
    await page.mouse.up();
    await expect(dialog.getByText(/^1 · Flecha desde/)).toBeVisible();
    await shot('marcar');
    await dialog.getByRole('button', { name: 'Revisar marcas' }).click();
    const before = await left.inputValue();
    await top.getByRole('button', { name: 'Aplicar al documento' }).click();
    await close();
    expect(Number(await left.inputValue())).toBeGreaterThan(Number(before));

    // La ventana aislada anima con CSS y respeta el movimiento reducido.
    await studio.getByRole('button', { name: 'Probar', exact: true }).click();
    await expect(dialog.locator('img.us-still')).toBeVisible();
    await shot('vista-svg');
    const opening = app.waitForEvent('window');
    await dialog.getByRole('button', { name: 'Abrir prueba interactiva' }).click();
    const trial = await opening;
    const moving = trial.locator('section:not([hidden]) button').first();
    await expect(moving).toHaveCSS('animation-duration', '0.6s');
    await moving.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
    await trial.screenshot({ path: info.outputPath('vista-html.png') });
    await trial.emulateMedia({ reducedMotion: 'reduce' });
    await expect(moving).toHaveCSS('animation-name', 'none');
    await trial.close();
    await close();
    await studio.getByRole('button', { name: 'Deshacer', exact: true }).click();
    await expect(studio.locator('footer')).toContainText('Cambio deshecho.');
    expect(errors).toEqual([]);
  } finally {
    await app?.close().catch(() => {});
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('LIENZO 1.1 · se edita en el lienzo con ratón y teclado, con varias piezas, guías, copias y tres tamaños', async ({}, info) => {
  test.setTimeout(150_000);
  const root = await mkdtemp(join(tmpdir(), 'arconte-lienzo-11-edit-'));
  let app: ElectronApplication | undefined;
  try {
    for (const name of ['uno', 'roaming', 'local', 'codex']) await mkdir(join(root, name));
    app = await launch(root);
    const page = await app.firstWindow();
    const errors: string[] = [];
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    const shot = (name: string) => page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' });
    await page.setViewportSize({ width: 1440, height: 940 });
    await page.getByTestId('nav-lienzo').waitFor();
    await page.evaluate(base => window.arconte.acp.createProject('Uno', base + '\\uno'), root);
    await page.getByTestId('nav-lienzo').click();
    await page.getByLabel('Proyecto de LIENZO', { exact: true }).selectOption({ label: 'Uno' });
    const studio = page.locator('.is-studio-11 .fs-app');
    const dialog = page.locator('dialog[open]');
    const right = studio.locator('.fs-right');
    const pieces = studio.locator('.fs-piece');
    const picked = studio.locator('.fs-piece.is-picked');
    const undo = studio.getByRole('button', { name: 'Deshacer', exact: true });
    const redo = studio.getByRole('button', { name: 'Rehacer', exact: true });
    const field = (name: string) => right.getByLabel(name, { exact: true });
    const set = async (name: string, value: string) => { await field(name).fill(value); await field(name).press('Enter'); };
    const spots = () => pieces.evaluateAll(list => list.map(item => { const s = (item as HTMLElement).style; return [s.left, s.top, s.width, s.height].map(v => Math.round(parseFloat(v))); }));
    const center = async (index: number) => { const b = (await pieces.nth(index).boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
    const insert = (name: string) => studio.getByRole('button', { name: 'Insertar ' + name }).click();

    await studio.getByRole('button', { name: 'Nuevo', exact: true }).click();
    await dialog.getByRole('button', { name: /^Móvil/ }).click();
    await dialog.getByRole('button', { name: /^(Empezar|Reemplazar proyecto)$/ }).click();

    // Tres botones en posiciones conocidas. El texto, el orden y la visibilidad se cambian sin agentes.
    for (const [x, y] of [[30, 60], [90, 200], [150, 500]]) {
      await insert('Botón');
      await set('Ancho', '120');
      await set('X', String(x));
      await set('Y', String(y));
    }
    await field('Texto de capa').fill('Guardar cambios');
    await expect(pieces.nth(2)).toContainText('Guardar cambios');
    await undo.click();
    await expect(pieces.nth(2)).not.toContainText('Guardar cambios');
    await redo.click();
    await expect(pieces.nth(2)).toContainText('Guardar cambios');

    // Un recuadro elige las tres. Alinear y repartir son una entrada del historial cada uno.
    const board = (await studio.locator('.fs-board').boundingBox())!;
    await page.mouse.move(board.x + 4, board.y + 4);
    await page.mouse.down();
    await page.mouse.move(board.x + board.width - 4, board.y + board.height - 4, { steps: 6 });
    await expect(studio.locator('.fs-band')).toBeVisible();
    await page.mouse.up();
    await expect(picked).toHaveCount(3);
    await right.getByRole('button', { name: 'Izquierda', exact: true }).click();
    expect((await spots()).map(s => s[0])).toEqual([30, 30, 30]);
    await right.getByRole('button', { name: 'En vertical', exact: true }).click();
    const spread = await spots();
    expect(spread[1]![1]! - spread[0]![1]!).toBe(spread[2]![1]! - spread[1]![1]!);
    await shot('varias-piezas');
    await undo.click();
    await undo.click();
    expect((await spots()).map(s => s.slice(0, 2))).toEqual([[30, 60], [90, 200], [150, 500]]);

    // Una pieza con candado se conserva aunque forme parte de la selección.
    await page.mouse.click((await center(2)).x, (await center(2)).y);
    await right.getByRole('button', { name: 'Bloquear capa' }).click();
    await studio.locator('.fs-strip').first().click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('Control+a');
    await expect(picked).toHaveCount(3);
    await expect(right.getByText(/^Con candado, sin cambios/)).toBeVisible();
    await page.keyboard.press('Shift+ArrowDown');
    expect((await spots()).map(s => s[1])).toEqual([70, 210, 500]);
    await field('Tamaño común').fill('20');
    await field('Tamaño común').press('Enter');
    await expect(pieces.nth(0).locator('> div').first()).toHaveCSS('font-size', '20px');
    await expect(pieces.nth(2).locator('> div').first()).toHaveCSS('font-size', '16px');

    // Mayús y clic quita una pieza. El conjunto se arrastra con guías y distancias visibles.
    const last = await center(2);
    await page.keyboard.down('Shift');
    await page.mouse.click(last.x, last.y);
    await page.keyboard.up('Shift');
    await expect(picked).toHaveCount(2);
    const grab = await center(0);
    const factor = (await studio.locator('.fs-board').boundingBox())!.width / 390;
    const guides = studio.locator('.fs-guides');
    const original = await spots();
    const firstPiece = pieces.first();
    // El dispositivo puede cancelar un gesto ya visible. Se usa el puntero real de este arrastre.
    const pointer = await firstPiece.evaluateHandle(el => {
      const active = { id: -1 };
      el.addEventListener('pointerdown', e => { active.id = (e as PointerEvent).pointerId; }, { once: true });
      return active;
    });
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(grab.x + 32 * factor, grab.y, { steps: 3 });
    await expect(guides).toBeVisible();
    await firstPiece.evaluate((el, { id }) => {
      if (!el.hasPointerCapture(id)) throw Error('El arrastre perdió la captura antes de cancelar');
      el.dispatchEvent(new PointerEvent('pointercancel', { pointerId: id, bubbles: true }));
    }, pointer);
    await pointer.dispose();
    await expect(guides).toHaveCount(0);
    await page.mouse.up();
    expect(await spots()).toEqual(original);
    await expect(picked).toHaveCount(2);

    // Soltar sin intercalar una captura PNG. Las guías son temporales y se comprueban mientras se arrastra.
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(grab.x + 62 * factor, grab.y, { steps: 5 });
    await expect(guides.locator('[data-guide="x"]')).toHaveAttribute('x1', '270');
    await expect(guides.locator('[data-gap]').first()).toBeVisible();
    await page.mouse.up();
    await expect(guides).toHaveCount(0);
    const moved = await spots();
    expect(moved[1]![0]! - moved[0]![0]!).toBe(60);
    // El borde derecho del conjunto queda en el borde derecho de la pieza fija.
    expect(moved[1]![0]! + 120).toBe(270);
    expect(moved.map(s => s.slice(0, 2))).toEqual([[90, 70], [150, 210], [150, 500]]);
    await shot('ajuste-con-guias');
    await expect(picked).toHaveCount(2);

    // Soltar enseguida tras un movimiento final distinto de la última posición ya pintada.
    const back = await center(0);
    await page.mouse.move(back.x, back.y);
    await page.mouse.down();
    await page.mouse.move(grab.x + 30 * factor, grab.y);
    await expect(guides).toBeVisible();
    expect((await spots())[0]![0]).toBe(60);
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.up();
    await expect(guides).toHaveCount(0);
    expect(await spots()).toEqual(original);
    await undo.click();
    expect(await spots()).toEqual(moved);
    await expect(picked).toHaveCount(2);

    // Escape también cancela antes de que llegue pointerup. Solo el gesto confirmado entra en el historial.
    await page.mouse.move(back.x, back.y);
    await page.mouse.down();
    await page.mouse.move(grab.x, grab.y, { steps: 3 });
    await expect(guides).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(guides).toHaveCount(0);
    await page.mouse.up();
    expect(await spots()).toEqual(moved);
    await undo.click();
    expect(await spots()).toEqual(original);
    await redo.click();
    expect(await spots()).toEqual(moved);

    // Con Mayús la esquina conserva la proporción.
    await page.mouse.click((await center(0)).x, (await center(0)).y);
    await expect(picked).toHaveCount(1);
    const size = (await spots())[0]!;
    const grip = (await picked.locator('.fs-grip').boundingBox())!;
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.keyboard.down('Shift');
    await page.mouse.move(grip.x + 40 * factor, grip.y + 4, { steps: 4 });
    await page.mouse.up();
    await page.keyboard.up('Shift');
    const grown = (await spots())[0]!;
    expect(grown[2]!).toBeGreaterThan(size[2]!);
    expect(Math.abs(grown[2]! / grown[3]! - size[2]! / size[3]!)).toBeLessThan(0.05);

    // La copia en otra pantalla es independiente. Orden, ocultar y zoom no tocan el resto.
    await studio.getByRole('button', { name: 'Añadir pantalla' }).click();
    await expect(pieces).toHaveCount(0);
    await studio.locator('.fs-left [data-free-help="pages"] .fs-list').first().click();
    await studio.locator('.fs-strip').first().click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('Control+a');
    await right.getByRole('button', { name: 'Copiar aquí' }).click();
    await expect(pieces).toHaveCount(2);
    await expect(picked).toHaveCount(2);
    await page.keyboard.press('Delete');
    await expect(pieces).toHaveCount(0);
    await page.keyboard.press('Control+z');
    await expect(pieces).toHaveCount(2);
    await studio.getByLabel('Zoom', { exact: true }).selectOption('0.25');
    expect((await studio.locator('.fs-board').boundingBox())!.width).toBeCloseTo(97.5, 0);
    await studio.getByLabel('Zoom', { exact: true }).selectOption('4');
    expect((await studio.locator('.fs-board').boundingBox())!.width).toBeCloseTo(1560, 0);
    await studio.getByLabel('Zoom', { exact: true }).selectOption('0');
    await page.mouse.click((await center(0)).x, (await center(0)).y);
    await right.getByRole('button', { name: 'Ocultar capa' }).click();
    await expect(pieces).toHaveCount(1);
    await page.keyboard.press('Control+z');
    await expect(pieces).toHaveCount(2);

    // Panorama: todas las pantallas y la misma en tres tamaños, sin cambiar el documento.
    const status = await studio.locator('footer').innerText();
    await studio.getByRole('button', { name: 'Panorama', exact: true }).click();
    await expect(dialog.locator('.fs-screens img')).toHaveCount(2);
    await shot('panorama');
    await dialog.getByRole('button', { name: 'Tres tamaños' }).click();
    await dialog.getByLabel('Pantalla para comparar').selectOption({ index: 0 });
    await expect(dialog.locator('.fs-sizes img')).toHaveCount(3);
    await shot('tres-tamanos');
    await dialog.getByRole('button', { name: 'Todas las pantallas' }).click();
    await dialog.locator('.fs-screens button').first().click();
    await expect(dialog).toHaveCount(0);
    await expect(pieces).toHaveCount(3);
    expect(await studio.locator('footer').innerText()).toBe(status.replace('2 capas', '3 capas'));

    // La lista y el lienzo comparten la selección. El orden cambia la superposición y las medidas no salen de la pantalla.
    const ids = () => pieces.evaluateAll(list => list.map(item => (item as HTMLElement).dataset.piece));
    const before = await ids();
    await studio.getByRole('button', { name: 'Capas · 3' }).click();
    const layer = studio.locator('.fs-left .fs-list').filter({ hasText: 'Botón 2' });
    await layer.click();
    await expect(layer).toHaveAttribute('aria-pressed', 'true');
    await expect(picked).toHaveAttribute('data-piece', before[1]!);
    await right.getByRole('button', { name: 'Enviar atrás' }).click();
    expect(await ids()).toEqual([before[1], before[0], before[2]]);
    await right.getByRole('button', { name: 'Traer adelante' }).click();
    expect(await ids()).toEqual(before);
    await set('X', '999');
    expect(await field('X').inputValue()).toBe('270');

    // El mismo gesto mide lo mismo a 25, 100 y 400 %. Con Alt no hay ajuste y el cambio se deshace de una vez.
    for (const zoom of [0.25, 1, 4]) {
      await studio.getByLabel('Zoom', { exact: true }).selectOption(String(zoom));
      await pieces.nth(0).scrollIntoViewIfNeeded();
      const from = await spots(), hold = await center(0);
      await page.mouse.move(hold.x, hold.y);
      await page.mouse.down();
      await page.keyboard.down('Alt');
      await page.mouse.move(hold.x + 40 * zoom, hold.y, { steps: 4 });
      await expect(studio.locator('.fs-guides [data-gap]').first()).toBeAttached();
      await expect(studio.locator('.fs-guides [data-guide]')).toHaveCount(0);
      await page.mouse.up();
      await page.keyboard.up('Alt');
      expect((await spots())[0]![0]! - from[0]![0]!, 'zoom ' + zoom).toBe(40);
      await undo.click();
      expect(await spots()).toEqual(from);
    }
    await studio.getByLabel('Zoom', { exact: true }).selectOption('0');

    // Una imagen local se sustituye en su sitio. Un archivo no admitido se rechaza y conserva la anterior.
    await studio.getByRole('button', { name: 'Insertar', exact: true }).click();
    await insert('Imagen');
    const picture = picked.locator('img'), upload = right.locator('input[type=file]');
    const clip = { x: 0, y: 0, width: 64, height: 48 };
    await upload.setInputFiles({ name: 'uno.png', mimeType: 'image/png', buffer: await page.screenshot({ clip }) });
    await expect(picture).toHaveAttribute('src', /^data:image\//);
    const first = await picture.getAttribute('src');
    await upload.setInputFiles({ name: 'nota.txt', mimeType: 'text/plain', buffer: Buffer.from('hola') });
    await expect(studio.getByRole('alert')).toContainText('Elige una imagen');
    expect(await picture.getAttribute('src')).toBe(first);
    await upload.setInputFiles({ name: 'dos.png', mimeType: 'image/png', buffer: await page.screenshot({ clip: { ...clip, x: 300, y: 300 } }) });
    await expect(picture).not.toHaveAttribute('src', first!);

    // Eliminar una pantalla se confirma y se puede deshacer.
    const screens = studio.locator('.fs-left [data-free-help="pages"] .fs-list');
    await screens.nth(1).click();
    await right.getByRole('button', { name: 'Eliminar pantalla' }).click();
    await dialog.getByRole('button', { name: 'Confirmar eliminación' }).click();
    await expect(screens).toHaveCount(1);
    await undo.click();
    await expect(screens).toHaveCount(2);
    expect(errors).toEqual([]);
  } finally {
    await app?.close().catch(() => {});
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('LIENZO 1.1 · el vídeo se reproduce con su movimiento y aprender no guarda el registro', async ({}, info) => {
  test.setTimeout(150_000);
  const root = await mkdtemp(join(tmpdir(), 'arconte-lienzo-11-video-'));
  let app: ElectronApplication | undefined;
  try {
    for (const name of ['uno', 'roaming', 'local', 'codex']) await mkdir(join(root, name));
    app = await launch(root);
    const page = await app.firstWindow();
    const errors: string[] = [];
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    const shot = (name: string) => page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' });
    const saveTo = (path: string) => app!.evaluate(({ session }, target) => { session.defaultSession.once('will-download', (_event, item) => item.setSavePath(target)); }, path);
    await page.setViewportSize({ width: 1440, height: 940 });
    await page.getByTestId('nav-lienzo').waitFor();
    await page.evaluate(base => window.arconte.acp.createProject('Uno', base + '\\uno'), root);
    await page.getByTestId('nav-lienzo').click();
    await page.getByLabel('Proyecto de LIENZO', { exact: true }).selectOption({ label: 'Uno' });
    const studio = page.locator('.is-studio-11 .fs-app');
    const tools = studio.locator('.us-tools');
    const dialog = page.locator('dialog[open]');
    const close = async () => { while (await dialog.count()) { const n = await dialog.count(); await page.keyboard.press('Escape'); await expect(dialog).toHaveCount(n - 1); } };

    await studio.getByRole('button', { name: 'Capas · ' }).click();
    await studio.locator('.fs-left .fs-list').filter({ hasText: 'Botón' }).first().click();
    await useTool(tools, 'Animar');
    await dialog.getByLabel('Describe el movimiento').fill('Que aparezca desde la izquierda en 800 ms, 200 px');
    await dialog.getByRole('button', { name: 'Preparar movimiento' }).click();
    await dialog.getByRole('button', { name: 'Aplicar a la pieza' }).click();
    await expect(dialog.getByRole('status')).toHaveText('Movimiento guardado.');
    await close();

    // El vídeo se crea en la ventana, se comprueba y se reproduce en otra que no comparte nada con ARCONTE.
    const file = join(root, 'video.webm');
    await useTool(tools, 'Entregar');
    await dialog.getByRole('button', { name: 'Vídeo', exact: true }).click();
    await dialog.getByLabel('Pausa por pantalla').selectOption('500');
    await dialog.getByLabel('Contenido del vídeo').selectOption({ index: 1 });
    await expect(dialog.getByText('390 × ', { exact: false }).first()).toContainText('1.3 s · 39 fotogramas');
    await saveTo(file);
    await dialog.getByRole('button', { name: 'Descargar WebM' }).click();
    await expect(dialog.getByText('Descarga solicitada', { exact: false })).toBeVisible({ timeout: 60_000 });
    await shot('video');
    await expect.poll(() => readFile(file).then(value => value.length, () => 0)).toBeGreaterThan(5_000);
    await close();
    const opening = app.waitForEvent('window');
    await app.evaluate(({ BrowserWindow }, path) => {
      const win = new BrowserWindow({ width: 500, height: 900, webPreferences: { partition: 'prueba-video', sandbox: true } });
      void win.loadFile(path);
    }, file);
    const player = await opening;
    await player.locator('video').waitFor();
    const facts = await player.locator('video').evaluate(async (element) => {
      const video = element as HTMLVideoElement;
      video.pause();
      video.controls = false;
      if (video.readyState < 2) await new Promise(done => video.addEventListener('loadeddata', done, { once: true }));
      return { duration: video.duration, w: video.videoWidth, h: video.videoHeight, problem: video.error?.message };
    });
    expect(facts.problem).toBeUndefined();
    expect(facts.duration).toBeCloseTo(1.3, 1);
    expect(facts.w).toBe(390);
    const at = async (time: number, name: string) => {
      await player.locator('video').evaluate((element, to) => new Promise<void>(done => {
        const video = element as HTMLVideoElement;
        video.addEventListener('seeked', () => requestAnimationFrame(() => requestAnimationFrame(() => done())), { once: true });
        video.currentTime = to;
      }), time);
      return (await player.screenshot({ path: info.outputPath(name + '.png') })).toString('base64');
    };
    const start = await at(0.1, 'video-inicio');
    const rest = await at(1, 'video-final');
    expect(start).not.toBe(rest);
    await player.close();

    // Los datos de ejemplo se quedan en la ventana. El documento solo conserva el experimento escrito.
    await useTool(tools, 'Aprender');
    await expect(dialog.getByLabel('Registro CSV')).toBeDisabled();
    await dialog.getByLabel('Tengo permiso', { exact: false }).check();
    await dialog.getByLabel('Registro CSV').setInputFiles({ name: 'uso.csv', mimeType: 'text/csv', buffer: Buffer.from('session,screen,event\nana@example.com,Acceso,view\n') });
    await expect(dialog.getByRole('alert')).toContainText('datos personales');
    await dialog.getByRole('button', { name: 'Cargar datos de ejemplo' }).click();
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await expect(dialog.getByText(/^Sesiones: 240 · Eventos: /)).toBeVisible();
    await expect(dialog.locator('.rv-map circle').first()).toBeAttached();
    await shot('aprender-datos');
    await dialog.getByRole('button', { name: 'Preparar experimento' }).first().click();
    await expect(dialog.getByLabel('Hipótesis')).not.toHaveValue('');
    await dialog.getByLabel('Cambio en la versión B').fill('Botón más alto');
    await expect(dialog.getByText('Sesiones necesarias por versión · 3,839')).toBeVisible();
    await dialog.getByRole('button', { name: 'Guardar experimento' }).click();
    await dialog.getByText('Anotar resultado').click();
    await dialog.getByRole('button', { name: 'Usar el registro · A / B' }).click();
    await expect(dialog.getByLabel('Sesiones en A')).toHaveValue('120');
    await expect(dialog.getByText('La diferencia no está demostrada.')).toBeVisible();
    await dialog.getByRole('button', { name: 'Guardar resultado' }).click();
    await expect(dialog.getByText('Resultado guardado.')).toBeVisible();
    await shot('aprender-experimento');
    const lessons = join(root, 'aprendizajes.json');
    await dialog.getByRole('button', { name: 'Aprendizajes', exact: true }).click();
    await saveTo(lessons);
    await dialog.getByRole('button', { name: 'Descargar aprendizajes' }).click();
    await expect.poll(() => readFile(lessons, 'utf8').then(value => value.includes('Botón más alto') && !value.includes('sessions'), () => false)).toBe(true);
    await dialog.getByLabel('Archivo de aprendizajes').setInputFiles(lessons);
    await expect(dialog.getByText('Botón más alto')).toHaveCount(2);
    await close();
    await useTool(tools, 'Aprender');
    await expect(dialog.getByText(/^Sesiones: /)).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Experimentos', exact: true }).click();
    await expect(dialog.getByText('Botón más alto')).toBeVisible();
    await close();
    expect(errors).toEqual([]);
  } finally {
    await app?.close().catch(() => {});
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

const SPANISH = /[¿¡áéíóúñ«»]|(?<![\p{L}/\\.])(?:el|los|las|una|del|que|para|con|sin|por|según|este|esta|cada|todo|todas|abrir|cerrar|guardar|nuevo|buscar|proyecto|pantalla|pantallas|capa|capas|agente|revisar|elegir|añadir|quitar|crear|enviar|cancelar|ninguna|viaje|viajes|reserva|reservas)(?![\p{L}/\\])/iu;

/** Todo texto, etiqueta y ayuda de la ventana, incluidas las opciones plegadas. */
async function expectEnglish(page: Page, where: string) {
  const texts = await page.evaluate(() => {
    const found = document.body.innerText.split('\n');
    for (const element of document.querySelectorAll('*')) {
      for (const name of ['aria-label', 'title', 'placeholder', 'alt']) found.push(element.getAttribute(name) ?? '');
      if (element instanceof HTMLOptionElement) found.push(element.text);
      if (element instanceof HTMLDetailsElement) found.push(...(element.textContent ?? '').split('\n'));
    }
    return found;
  });
  expect([...new Set(texts.filter(text => SPANISH.test(text) && text.trim() !== 'Español'))], where).toEqual([]);
}

test('LIENZO 1.1 en inglés · ventanas, guías, chat, respuesta de agente, boceto y exportación', async ({}, info) => {
  test.setTimeout(150_000);
  const root = await mkdtemp(join(tmpdir(), 'arconte-lienzo-11-en-'));
  let app: ElectronApplication | undefined;
  try {
    for (const name of ['uno', 'roaming', 'local', 'codex']) await mkdir(join(root, name));
    app = await launch(root, 'en');
    const page = await app.firstWindow();
    const errors: string[] = [];
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    const shot = (name: string) => page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' });
    await page.setViewportSize({ width: 1440, height: 940 });
    await page.getByTestId('nav-lienzo').waitFor();
    await page.evaluate(base => window.arconte.acp.createProject('One', base + '\\uno'), root);
    await page.getByTestId('nav-lienzo').click();
    await page.getByLabel('LIENZO project', { exact: true }).selectOption({ label: 'One' });
    const studio = page.locator('.is-studio-11 .fs-app');
    const tools = studio.locator('.us-tools');
    const dialog = page.locator('dialog[open]');
    const top = dialog.last();
    await expect(studio.getByRole('button', { name: 'Test', exact: true })).toBeVisible();
    await expect(studio.getByText('Access', { exact: true }).first()).toBeVisible();
    await expectEnglish(page, 'estudio');
    await shot('estudio-en');

    // Cada ventana del documento, en inglés y sin avisos.
    const closeAll = async () => {
      for (let left = await dialog.count(); left > 0; left--) {
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(left - 1);
      }
    };
    for (const name of ['Sketch', 'Chat', 'Animate', 'Components', 'Mark up', 'Adapt', 'Text and languages', 'Deliver', 'Recovery', 'Project']) {
      await useTool(tools, name);
      await expect(dialog).toHaveCount(1);
      await expectEnglish(page, name);
      await shot('en-' + name.toLowerCase().replaceAll(' ', '-'));
      await closeAll();
    }
    // Los paneles con pestañas se recorren completos.
    for (const [name, tabs] of [['Review', ['Audit', 'Journeys', 'Specialists', 'Tests']], ['Code', ['Edit HTML', 'Compare with design']],
      ['Animate', ['Screen', 'Piece']], ['Mark up', ['Vector stroke', 'Edit with marks']], ['Text and languages', ['Voice guide']], ['Deliver', ['React project', 'Video']], ['Learn', ['Experiments', 'Lessons']]] as const) {
      await useTool(tools, name);
      for (const tab of tabs) {
        await dialog.getByRole('button', { name: tab, exact: true }).click();
        await expectEnglish(page, name + ' · ' + tab);
        await shot('en-' + tab.toLowerCase().replaceAll(' ', '-'));
      }
      await closeAll();
    }
    await useTool(tools, 'Learn');
    await dialog.getByRole('button', { name: 'Load sample data' }).click();
    await expect(dialog.getByText(/^Sessions: 240 · Events: /)).toBeVisible();
    await expectEnglish(page, 'datos de ejemplo');
    await shot('en-learn-data');
    await closeAll();
    for (const name of ['Brand and typography', 'Variables and assets', 'Creative direction', 'Design alternatives', 'Web test', 'Bruma map', 'Flows and states']) {
      await useTool(tools, 'Bruma');
      await dialog.getByRole('button', { name, exact: true }).click();
      await expect(dialog).toHaveCount(1);
      await expectEnglish(page, name);
      // Los paneles de Bruma llegaron a abrirse sin estilos, con el aspecto por defecto del navegador.
      expect(await dialog.evaluate(box => parseFloat(getComputedStyle(box).borderTopLeftRadius)), name).toBeGreaterThan(8);
      await shot('en-' + name.toLowerCase().replaceAll(' ', '-'));
      await closeAll();
    }
    for (const name of ['New', 'Test', 'Export', 'Overview']) {
      await studio.getByRole('button', { name, exact: true }).first().click();
      await expect(dialog).toHaveCount(1);
      await expectEnglish(page, name);
      await closeAll();
    }
    await studio.getByRole('button', { name: 'Overview', exact: true }).click();
    await dialog.getByRole('button', { name: 'Three sizes' }).click();
    await expect(dialog.locator('.fs-sizes img')).toHaveCount(3);
    await expectEnglish(page, 'tres tamaños');
    await closeAll();
    await studio.locator('.fs-piece').first().click();
    await page.keyboard.press('Control+a');
    await expect(studio.locator('.fs-right').getByRole('button', { name: 'Duplicate selection' })).toBeVisible();
    await expectEnglish(page, 'varias piezas');
    await shot('en-several');
    await page.keyboard.press('Escape');
    // Todas las guías de los dos índices.
    await tools.getByRole('button', { name: 'Document guides' }).click();
    await studio.page().getByLabel('Document guide', { exact: true }).waitFor();
    for (const [open, label] of [[undefined, 'Document guide'], ['Studio guides', 'Feature']] as const) {
      if (open) { await closeAll(); await studio.getByRole('button', { name: open }).click(); }
      const index = dialog.getByLabel(label, { exact: true });
      const topics = await index.locator('option').evaluateAll(list => list.map(item => (item as HTMLOptionElement).value));
      expect(topics.length).toBeGreaterThan(5);
      for (const topic of topics) {
        await index.selectOption(topic);
        await expectEnglish(page, 'guía ' + topic);
      }
    }
    await closeAll();

    // Chat local: la instrucción en inglés se revisa antes de aplicarse.
    await studio.getByRole('button', { name: 'Layers · ' }).click();
    await studio.locator('.fs-left .fs-list').filter({ hasText: 'Button' }).first().click();
    const text = studio.getByLabel('Layer text', { exact: true });
    await expect(text).toHaveValue('Sign in');
    await useTool(tools, 'Chat');
    await dialog.getByLabel('Instruction', { exact: true }).fill('Text "Book now", background blue and size 18');
    await dialog.getByRole('button', { name: 'Prepare changes' }).click();
    await expect(dialog.locator('.fc-diff li')).toHaveCount(3);
    await expectEnglish(page, 'cambios del chat');
    await dialog.getByRole('button', { name: 'Review in the document' }).click();
    await expectEnglish(page, 'revisión del chat');
    await expect(text).toHaveValue('Sign in');
    await top.getByRole('button', { name: 'Apply to the document' }).click();
    await expect(text).toHaveValue('Book now');
    await closeAll();

    // Respuesta de agente pegada a mano: no se envía nada y solo se acepta el formato del encargo.
    await useTool(tools, 'Chat');
    await dialog.getByRole('button', { name: 'With agent' }).click();
    await dialog.getByLabel('Instruction', { exact: true }).fill('Make the label shorter');
    await dialog.getByRole('button', { name: 'Prepare brief' }).click();
    const brief = await dialog.getByLabel('Exact brief').inputValue();
    expect(brief).toContain('"Text 1":"Book now"');
    expect(brief).not.toMatch(SPANISH);
    await dialog.getByLabel('JSON response').fill('{"changes":{"Texto 1":"Ir"}}');
    await dialog.getByRole('button', { name: 'Validate response' }).click();
    await expect(dialog.getByRole('alert')).toBeVisible();
    await dialog.getByLabel('JSON response').fill('{"changes":{"Text 1":"Go"}}');
    await dialog.getByRole('button', { name: 'Validate response' }).click();
    await expectEnglish(page, 'respuesta del agente');
    await dialog.getByRole('button', { name: 'Review in the document' }).click();
    await top.getByRole('button', { name: 'Apply to the document' }).click();
    await expect(text).toHaveValue('Go');
    await closeAll();
    await studio.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(text).toHaveValue('Book now');

    // Boceto con el ejemplo de dos hojas.
    const screens = studio.locator('.fs-left [data-free-help="pages"] .fs-list');
    const before = await screens.count();
    await useTool(tools, 'Sketch');
    await dialog.getByRole('button', { name: 'Visit example' }).click();
    await dialog.getByRole('button', { name: 'See proposal' }).click();
    await expectEnglish(page, 'boceto');
    await shot('boceto-en');
    await dialog.getByRole('button', { name: 'Review layers' }).click();
    await expectEnglish(page, 'revisión del boceto');
    await top.getByRole('button', { name: 'Apply to the document' }).click();
    await expect(screens).toHaveCount(before + 2);
    await closeAll();
    await expectEnglish(page, 'estudio con boceto');
    await studio.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(screens).toHaveCount(before);

    // El HTML descargado se abre aislado y recorre las pantallas.
    const file = join(root, 'export.html');
    await app.evaluate(({ session }, path) => { session.defaultSession.once('will-download', (_event, item) => item.setSavePath(path)); }, file);
    await studio.getByRole('button', { name: 'Export', exact: true }).first().click();
    await dialog.getByRole('button', { name: 'Download HTML' }).click();
    await expect.poll(() => readFile(file, 'utf8').then(value => value.endsWith('</html>'), () => false)).toBe(true);
    const html = await readFile(file, 'utf8');
    expect(html).toContain('<html lang="en">');
    expect(html.replace(/data:image[^"]+/g, '')).not.toMatch(/[¿¡áéíóúñ«»]/i);
    await closeAll();

    // Ese mismo HTML se abre en copia: se edita una pieza, se mira aislada y se compara con el diseño.
    await useTool(tools, 'Code');
    await dialog.getByRole('button', { name: 'Edit HTML', exact: true }).click();
    await dialog.locator('input[type="file"]').setInputFiles(file);
    await dialog.getByRole('option').filter({ hasText: 'Book now' }).first().click();
    await dialog.locator('textarea').first().fill('Reserve');
    await dialog.getByRole('button', { name: 'Review change', exact: true }).click();
    await expectEnglish(page, 'propuesta de código');
    const copying = app.waitForEvent('window');
    await dialog.getByRole('button', { name: 'See proposal', exact: true }).click();
    const copy = await copying;
    await expect(copy.getByText('Reserve', { exact: true }).first()).toBeAttached();
    expect(await copy.evaluate(() => 'arconte' in window)).toBe(false);
    await copy.close();
    await dialog.getByRole('button', { name: 'Apply to copy', exact: true }).click();
    await dialog.getByRole('button', { name: 'Compare with design', exact: true }).click();
    await dialog.getByRole('button', { name: 'Compare now', exact: true }).click();
    await expect(dialog.getByText(/^Fidelity · \d+ out of 100$/)).toBeVisible();
    await expectEnglish(page, 'fidelidad');
    await shot('en-fidelidad');
    await dialog.locator('.ct-option input:enabled').first().check();
    await dialog.getByRole('button', { name: 'Fix 1 in the copy' }).click();
    await dialog.getByRole('button', { name: 'Compare now', exact: true }).click();
    await expect(dialog.getByText('Fidelity · 100 out of 100')).toBeVisible();
    expect(await readFile(file, 'utf8')).toBe(html);
    await closeAll();

    // Un arreglo de la auditoría pasa por revisión y se puede deshacer.
    const size = studio.getByLabel('Size', { exact: true });
    await size.fill('11');
    await size.press('Enter');
    await useTool(tools, 'Review');
    const fix = dialog.getByLabel('Include fix').first();
    await fix.check();
    await dialog.getByRole('button', { name: 'Review fixes · 1' }).click();
    await expectEnglish(page, 'arreglo de la auditoría');
    await top.getByRole('button', { name: 'Apply to the document' }).click();
    await closeAll();
    await expect(size).toHaveValue('14');
    await studio.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(size).toHaveValue('11');

    const zip = join(root, 'react.zip');
    await app.evaluate(({ session }, path) => { session.defaultSession.once('will-download', (_event, item) => item.setSavePath(path)); }, zip);
    await useTool(tools, 'Deliver');
    await dialog.getByRole('button', { name: 'React project', exact: true }).click();
    await dialog.getByRole('button', { name: /^Download/ }).last().click();
    await expect.poll(() => readFile(zip).then(value => value.subarray(0, 2).toString() === 'PK' && value.includes('App.tsx'), () => false)).toBe(true);
    await closeAll();

    // La prueba interactiva avisa en inglés y avanza con datos ficticios.
    await studio.getByRole('button', { name: 'Test', exact: true }).click();
    const opening = app.waitForEvent('window');
    await dialog.getByRole('button', { name: 'Open interactive test' }).click();
    const trial = await opening;
    const visible = trial.locator('section:not([hidden])');
    const enter = visible.getByRole('button', { name: 'Book now' });
    await enter.click();
    await expect(trial.locator('#notice')).toHaveText('Fill in the required field.');
    await visible.locator('input[type="email"]').fill('not an address');
    await enter.click();
    await expect(trial.locator('#notice')).toHaveText('Check the email format.');
    await visible.locator('input[type="email"]').fill('ana@example.com');
    await visible.locator('input[type="password"]').fill('forest26');
    await enter.click();
    await expect(visible.getByRole('button', { name: 'Sign out' })).toBeVisible();
    await trial.screenshot({ path: info.outputPath('ventana-en.png') });
    await trial.close();
    expect(errors).toEqual([]);
  } finally {
    await app?.close().catch(() => {});
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('LIENZO 1.1 en inglés · edición HTML del proyecto, restauración y preferencias', async ({}, info) => {
  test.setTimeout(90_000);
  const root = await mkdtemp(join(tmpdir(), 'arconte-lienzo-11-project-en-'));
  let app: ElectronApplication | undefined;
  try {
    for (const name of ['dock', 'roaming', 'local', 'codex']) await mkdir(join(root, name));
    const folder = join(root, 'dock'), path = join(folder, 'index.html');
    const original = '<!doctype html><html><head><title>Dock</title></head><body><main><h1>Welcome</h1></main></body></html>';
    await writeFile(path, original);
    app = await launch(root, 'en');
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1440, height: 940 });
    await page.getByTestId('nav-lienzo').waitFor();
    await page.evaluate(dir => window.arconte.acp.createProject('Dock', dir), folder);
    await page.getByTestId('nav-lienzo').click();
    await page.getByLabel('LIENZO project', { exact: true }).selectOption({ label: 'Dock' });
    const tools = page.locator('.us-tools'), dialog = page.locator('dialog[open]');
    await useTool(tools, 'Code');
    await expect(dialog.getByAltText('Screen preview generated from code')).toBeVisible({ timeout: 30_000 });
    const list = dialog.getByRole('listbox', { name: 'Screen pieces' });
    await expect(list.getByRole('option', { name: /^title ·/ })).toHaveCount(0);
    await list.getByRole('option', { name: 'h1 · Welcome' }).click();
    const picked = dialog.getByRole('region', { name: 'Selected piece' });
    await picked.getByLabel('Text', { exact: true }).fill('Welcome back');
    await picked.getByRole('button', { name: 'Add to proposal' }).click();
    await dialog.getByRole('button', { name: 'Review proposal' }).click();
    const draft = dialog.getByRole('region', { name: 'Code proposal' });
    await expect(draft.getByAltText('Screen preview generated from code')).toBeVisible();
    await expectEnglish(page, 'propuesta de proyecto HTML');
    expect(await readFile(path, 'utf8')).toBe(original);
    await draft.getByLabel('Reason for your decision').fill('Returning visitors');
    await draft.getByRole('button', { name: 'Write 1 to the project' }).click();
    await expect(dialog.getByRole('status')).toContainText('Change written to 1 file.');
    expect(await readFile(path, 'utf8')).toBe(original.replace('Welcome', 'Welcome back'));
    await dialog.getByRole('button', { name: 'Restore', exact: true }).click();
    await expect(dialog.getByRole('status')).toContainText('Previous version restored.');
    expect(await readFile(path, 'utf8')).toBe(original);
    await dialog.getByRole('button', { name: 'Return to the design' }).click();
    await useTool(tools, 'Preferences');
    await expect(dialog.getByRole('region', { name: 'Decisions' })).toContainText('Returning visitors');
    const rules = dialog.getByRole('region', { name: 'Project rules' });
    await rules.getByLabel('Rule', { exact: true }).fill('Keep titles short');
    await rules.getByRole('button', { name: 'Add rule' }).click();
    await expect(rules.getByRole('button', { name: 'Edit rule Keep titles short' })).toBeVisible();
    await expectEnglish(page, 'preferencias de proyecto');
    await page.screenshot({ path: info.outputPath('en-project-preferences.png'), animations: 'disabled' });
    await dialog.getByRole('button', { name: 'Delete project preferences' }).click();
    await dialog.getByRole('button', { name: 'Delete all' }).click();
    await expect(rules).toContainText('Your rules · 0');
  } finally {
    await app?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
});

test('LIENZO 1.1 edita una aplicación React: elegir, aprobar una parte, restaurar y recordar la decisión', async ({}, info) => {
  test.setTimeout(150_000);
  const root = await mkdtemp(join(tmpdir(), 'arconte-lienzo-11-codigo-'));
  let app: ElectronApplication | undefined;
  try {
    for (const name of ['roaming', 'local', 'codex']) await mkdir(join(root, name));
    const folder = join(root, 'muelle');
    for (const [file, text] of Object.entries(aplicacion)) {
      await mkdir(dirname(join(folder, file)), { recursive: true });
      await writeFile(join(folder, file), text);
    }
    const disk = (file: string) => readFile(join(folder, file), 'utf8');
    app = await launch(root);
    const page = await app.firstWindow();
    const errors: string[] = [];
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    const shot = (name: string) => page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' });
    await page.setViewportSize({ width: 1440, height: 940 });
    await page.getByTestId('nav-lienzo').waitFor();
    await page.evaluate(path => window.arconte.acp.createProject('Muelle', path), folder);
    await page.getByTestId('nav-lienzo').click();
    await page.getByLabel('Proyecto de LIENZO', { exact: true }).selectOption({ label: 'Muelle' });
    const tools = page.locator('.us-tools'), dialog = page.locator('dialog[open]');
    await useTool(tools, 'Código');
    const image = dialog.getByAltText('Pantalla calculada a partir del código');
    await expect(image).toBeVisible({ timeout: 30_000 });
    expect(await image.evaluate((e: HTMLImageElement) => e.naturalWidth)).toBe(1120);
    await shot('acceso');

    // Estado de error y segunda pantalla sin ejecutar la aplicación.
    const list = dialog.getByRole('listbox', { name: 'Piezas de la pantalla' });
    await dialog.getByLabel('Acceso · error').selectOption({ label: 'El servicio no responde. Inténtalo más tarde.' });
    await expect(list.getByRole('option', { name: /^p · El servicio no responde/ })).toBeVisible();
    await dialog.getByLabel('App · pantalla').selectOption({ label: 'panel' });
    await expect(list.getByRole('option', { name: 'h1 · Reservas' })).toBeVisible();

    // La segunda tarjeta se elige sobre la imagen; el inspector señala su dato exacto.
    const picked = dialog.getByRole('region', { name: 'Pieza elegida' });
    await list.getByRole('option', { name: 'strong · Sala sur' }).first().click();
    await expect(dialog.locator('.pj-pick')).toBeVisible();
    const box = (await dialog.locator('.pj-pick').boundingBox())!, frame = (await image.boundingBox())!;
    await list.getByRole('option', { name: 'h1 · Reservas' }).click();
    await expect(picked).toContainText('src/Panel.tsx:16');
    await image.click({ position: { x: box.x - frame.x + 6, y: box.y - frame.y + box.height / 2 } });
    await expect(picked).toContainText('src/Panel.tsx:20');
    await expect(picked).toContainText('Elemento 2 de una pieza repetida');
    await picked.getByLabel('Texto', { exact: true }).fill('Sala este');
    await picked.getByRole('button', { name: 'Añadir a la propuesta' }).click();

    // Un estilo compartido pide decidir antes de añadirlo.
    await list.getByRole('option', { name: 'button · Salir' }).click();
    await picked.getByLabel('Fondo', { exact: true }).fill('#7a1f3d');
    await expect(picked).toContainText('Cambia 2 piezas de esta pantalla');
    await expect(picked.getByRole('button', { name: 'Añadir a la propuesta' })).toBeDisabled();
    await picked.getByLabel('Cambiar todas').check();
    await picked.getByRole('button', { name: 'Añadir a la propuesta' }).click();
    await dialog.getByRole('button', { name: 'Revisar propuesta' }).click();
    const draft = dialog.getByRole('region', { name: 'Propuesta de código' });
    await expect(draft.getByAltText('Pantalla calculada a partir del código')).toBeVisible();
    await expect(draft.locator('.pj-diff [data-kind=add]')).toHaveCount(2);
    await shot('propuesta');
    expect(await disk('src/Panel.tsx')).toBe(aplicacion['src/Panel.tsx']);
    await draft.getByRole('checkbox').nth(1).uncheck();
    await expect(draft.locator('.pj-diff [data-kind=add]')).toHaveCount(1);
    await expect(draft.locator('.pj-diff')).toContainText('Sala este');
    await expect(draft.locator('.pj-diff')).not.toContainText('#7a1f3d');
    await expect(draft.getByAltText('Pantalla calculada a partir del código')).toBeVisible();
    await draft.getByLabel('Motivo de tu decisión').fill('Nombre correcto de la sala');
    await draft.getByRole('button', { name: 'Escribir 1 en el proyecto' }).click();
    await expect(dialog.getByRole('status')).toContainText('Cambio escrito en 1 archivo.');
    expect(await disk('src/Panel.tsx')).toBe(aplicacion['src/Panel.tsx']!.replace("titulo: 'Sala sur'", "titulo: 'Sala este'"));
    expect(await disk('src/marca.css')).toBe(aplicacion['src/marca.css']);
    await expect(list.getByRole('option', { name: 'strong · Sala este' })).toBeVisible();

    // Una edición en el archivo aparece sola; con un error se conserva la última vista.
    await writeFile(join(folder, 'src/Panel.tsx'), (await disk('src/Panel.tsx')).replace('>Reservas<', '>Reservas de hoy<'));
    await expect(list.getByRole('option', { name: 'h1 · Reservas de hoy' })).toBeVisible({ timeout: 10_000 });
    const valid = await disk('src/Panel.tsx'), broken = valid.replace('</ul>', '');
    await writeFile(join(folder, 'src/Panel.tsx'), broken);
    await expect(dialog.getByRole('alert')).toContainText('Se conserva la última vista válida', { timeout: 10_000 });
    await expect(list.getByRole('option', { name: 'h1 · Reservas de hoy' })).toBeVisible();
    await shot('error-de-sintaxis');
    expect(await disk('src/Panel.tsx')).toBe(broken);
    await writeFile(join(folder, 'src/Panel.tsx'), valid.replace('Reservas de hoy', 'Reservas'));
    await expect(dialog.getByRole('alert')).toHaveCount(0, { timeout: 10_000 });
    await dialog.getByRole('button', { name: 'Restaurar', exact: true }).click();
    await expect(dialog.getByRole('status')).toContainText('Se restauró la versión anterior.');
    expect(await disk('src/Panel.tsx')).toBe(aplicacion['src/Panel.tsx']);

    // Cinco propuestas sobre una pieza y descarte total, sin escribir nada.
    await list.getByRole('option', { name: 'button · Salir' }).click();
    await picked.getByLabel('También en las piezas que comparten estilo').check();
    await picked.getByRole('button', { name: 'Ver cinco propuestas' }).click();
    const five = dialog.getByRole('region', { name: 'Cinco propuestas' });
    await expect(five.getByAltText('Pantalla calculada a partir del código')).toHaveCount(5, { timeout: 60_000 });
    await five.scrollIntoViewIfNeeded();
    await shot('cinco-propuestas');
    await five.getByRole('button', { name: 'Descartar todas' }).click();
    await expect(five).toHaveCount(0);
    expect(await disk('src/marca.css')).toBe(aplicacion['src/marca.css']);

    // Las decisiones quedan en las preferencias de este proyecto, se corrigen y se borran.
    await dialog.getByRole('button', { name: 'Volver al diseño' }).click();
    await useTool(tools, 'Preferencias');
    await expect(dialog.getByRole('region', { name: 'Decisiones' }).getByText('Motivo: Nombre correcto de la sala')).toHaveCount(1);
    const rules = dialog.getByRole('region', { name: 'Reglas del proyecto' });
    await rules.getByLabel('Regla', { exact: true }).fill('Sin signos de exclamación');
    await rules.getByRole('button', { name: 'Añadir regla' }).click();
    await rules.getByRole('button', { name: 'Corregir la regla Sin signos de exclamación' }).click();
    await rules.getByLabel('Regla', { exact: true }).fill('Evita las exclamaciones');
    await rules.getByRole('button', { name: 'Guardar corrección' }).click();
    await expect(rules).toContainText('Evita las exclamaciones');
    await shot('preferencias');
    await page.getByTestId('lienzo-version').evaluate((e: HTMLElement) => { e.click(); });
    await page.getByTestId('lienzo-version').click();
    await useTool(tools, 'Preferencias');
    await expect(rules).toContainText('Evita las exclamaciones');
    await dialog.getByRole('button', { name: 'Borrar las preferencias del proyecto' }).click();
    await dialog.getByRole('button', { name: 'Borrar todo' }).click();
    await expect(rules).toContainText('Tus reglas · 0');
    expect(errors).toEqual([]);
  } finally {
    await app?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
});
