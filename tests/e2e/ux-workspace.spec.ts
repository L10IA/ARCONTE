import { pickProject } from './helpers/chat-shell.ts';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test, type Locator, type Page } from '@playwright/test';
import { openLienzo, useTool } from './helpers/lienzo.ts';

test.describe.configure({ timeout: 120_000 });

async function isolated(run: (page: Page, root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'arconte-ux-workspace-'));
  const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
  const desktop = await _electron.launch({
    executablePath, args: executablePath ? [] : ['.'],
    env: { ...process.env, ARCONTE_DATA_DIR: join(root, 'state'), ARCONTE_CODEX_MEMORY_ROOT: 'none', ARCONTE_CLAUDE_MEMORY_ROOT: 'none' },
  });
  try {
    const page = await desktop.firstWindow();
    await page.getByRole('button', { name: 'Inicio', exact: true }).click();
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(page.locator('.onboarding-guide')).toBeVisible();
    await run(page, root);
  } finally {
    await desktop.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
}

test('La guía lleva a cada ajuste, respeta la preferencia y devuelve el foco desde Ayuda', async () => {
  await isolated(async page => {
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
    const guide = page.locator('.onboarding-guide');
    await click('Siguiente paso');
    for (const [action, category] of [['Conexiones y llaves', 'integrations'], ['Configurar equipo', 'team']] as const) {
      await click(action);
      await expect(page.getByTestId('settings-nav-' + category)).toHaveAttribute('aria-current', 'true');
      if (category === 'integrations') {
        await expect(page.locator('#integration-api')).toBeFocused();
        await expect(page.getByTestId('api-connections-panel').getByRole('heading', { name: 'Conexiones por API' })).toBeInViewport();
      }
      await click('Inicio');
      await expect(guide.getByRole('button', { name: action })).toBeFocused();
    }
    await guide.getByRole('button', { name: 'Continuidad' }).click();
    await click('Configurar Puente local');
    await expect(page.locator('#integration-hub')).toBeFocused();
    await expect(page.getByRole('heading', { name: 'Puente local', exact: true })).toBeInViewport();
    await click('Inicio');
    await click('Ver opciones de respaldo');
    await expect(page.getByTestId('settings-nav-backups-data')).toHaveAttribute('aria-current', 'true');
    await page.getByTestId('settings-nav-appearance-a11y').click();
    const toggle = page.getByTestId('settings-onboarding-toggle');
    await toggle.uncheck();
    await click('Inicio');
    await expect(guide).toBeHidden();
    await page.getByTestId('nav-settings').click();
    await toggle.check();
    const confirm = page.getByTestId('settings-confirm-close-toggle');
    await confirm.uncheck();
    await expect(page.getByTestId('settings-notice')).toContainText('Preferencia de aviso');
    await page.reload();
    await expect(page.getByTestId('nav-direct-chat')).toHaveAttribute('aria-current','page');
    await click('Inicio');
    await expect(guide).toBeVisible();
    await page.getByTestId('nav-settings').click();
    await expect(confirm).not.toBeChecked();
    await expect(page.getByTestId('settings-error')).toHaveCount(0);
    await click('Inicio');
    const help = page.getByTestId('contextual-help-toggle');
    await help.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('6 pasos');
    await expect(dialog).not.toContainText('docs/manual/');
    await expect(dialog.locator('option')).toHaveCount(9);
    await expect(dialog.locator('option[value="chat"]')).toHaveText('Chat');
    await page.keyboard.press('Escape');
    await expect(help).toBeFocused();
  });
});

test('Los controles caben en su columna con texto grande, Entorno y Chat lateral', async () => {
  await isolated(async page => {
    await page.getByTestId('nav-settings').click();
    await page.getByLabel('Tamaño de lectura').selectOption('large');
    await page.getByLabel('Contraste reforzado').selectOption('more');
    const rail = page.getByRole('button', { name: 'Entorno', exact: true });
    if (await rail.getAttribute('aria-expanded') !== 'true') await rail.click();
    for (const side of ['env', 'side-chat']) {
      await page.getByTestId('rail-tab-' + side).click();
      for (const section of ['appearance-a11y', 'models', 'privacy-security', 'backups-data', 'bar-shortcuts', 'integrations', 'local-extensions', 'team']) {
        await page.getByTestId('settings-nav-' + section).click();
        await expect(page.locator('.settings-detail > :not(.status-banner)').first()).toBeVisible();
        for (const width of [1280, 1024, 720, 640]) {
          await page.setViewportSize({ width, height: 800 });
          const outliers = await page.locator('.settings-detail').evaluate(panel => {
            const problems: string[] = [];
            const area = panel.getBoundingClientRect();
            // The native selectedcontent button shares the select's box and is not a second control.
            const controls = [...panel.querySelectorAll<HTMLElement>('input:not([type=hidden]), select, textarea, button:not(select > button)')].filter(el =>
              el.offsetWidth && el.offsetHeight && el.checkVisibility() && !el.closest('dialog'));
            const boxes = controls.map(el => el.getBoundingClientRect());
            if (document.documentElement.scrollWidth > innerWidth) problems.push('desbordamiento horizontal');
            boxes.forEach((box, i) => {
              const name = controls[i]!.id || controls[i]!.textContent?.trim().slice(0, 35) || controls[i]!.tagName;
              if (box.left < area.left - 1 || box.right > area.right + 1) problems.push(name + ' fuera del panel');
              for (const other of boxes.slice(0, i)) {
                if (Math.min(box.right, other.right) - Math.max(box.left, other.left) > 1 &&
                  Math.min(box.bottom, other.bottom) - Math.max(box.top, other.top) > 1) problems.push(name + ' se superpone');
              }
            });
            return problems;
          });
          expect.soft(outliers, side + ' / ' + section + ' / ' + width).toEqual([]);
        }
        await page.setViewportSize({ width: 1280, height: 800 });
      }
    }
  });
});

test('Los selectores con logo muestran el nombre entero y centrado, un solo recuadro y si están desactivados', async () => {
  // Las reglas generales de una pantalla pueden bajar la flecha, que empuja el nombre hacia arriba, o poner borde al botón interior.
  const faults = (pickers: Locator) => pickers.evaluateAll(all => all.flatMap(one => {
    const box = one.getBoundingClientRect(), name = one.querySelector('selectedcontent')!.getBoundingClientRect();
    const label = one.id || one.getAttribute('aria-label') || one.closest('label')?.textContent?.slice(0, 30);
    const off = Math.abs(box.top + box.height / 2 - name.top - name.height / 2);
    const text = one.querySelector('selectedcontent > span'), select = one as HTMLSelectElement;
    const enabled = !select.disabled;
    select.disabled = true;
    const dimmed = Number(getComputedStyle(select).opacity) <= .7;
    select.disabled = !enabled;
    return [
      ...off > 1.5 ? [`${label}: nombre a ${off.toFixed(1)} px del centro`] : [],
      ...text && text.scrollWidth > text.clientWidth + 1 ? [`${label}: nombre cortado`] : [],
      ...dimmed ? [] : [`${label}: desactivado parece activo`],
      ...getComputedStyle(one.querySelector('button')!).borderTopWidth !== '0px' ? [`${label}: otro recuadro dentro`] : [],
    ];
  }));
  await isolated(async (page, root) => {
    const folder = join(root, 'Proyecto');
    await mkdir(folder);
    const id = await page.evaluate(async path => (await window.arconte.acp.createProject('Proyecto', path)).id, folder);
    for (const view of ['Proyectos', 'Organización', 'Chat']) {
      await page.getByRole('navigation').getByRole('button', { name: view, exact: true }).click();
      const pickers = page.locator('select.model-select:visible');
      await expect(pickers.first()).toBeVisible();
      if (view === 'Proyectos') await page.locator('#project-agent').selectOption('opencode');
      expect.soft(await faults(pickers), view).toEqual([]);
    }
    await page.setViewportSize({ width: 720, height: 800 });
    await pickProject(page, id, 'direct');
    await page.getByTestId('chat-provider').selectOption('gemini');
    await expect(page.getByTestId('chat-provider').locator('selectedcontent')).toHaveText('Gemini · Antigravity');
    expect.soft(await faults(page.locator('select.model-select:visible')), 'Chat estrecho').toEqual([]);
    await page.setViewportSize({ width: 1280, height: 800 });
    await openLienzo(page, '1.1');
    await useTool(page.locator('.is-studio-11 .us-tools'), 'Equipo');
    const roles = page.getByTestId('lienzo-team-panel').locator('select.model-select');
    await expect(roles).toHaveCount(3);
    expect.soft(await faults(roles), 'Equipo de LIENZO').toEqual([]);
  });
});

test('El nombre con logo sigue la letra de su frase y los botones de una lista conservan su color', async () => {
  await isolated(async (page, root) => {
    const folder = join(root, 'Proyecto');
    await mkdir(folder);
    await page.evaluate(async path => {
      const { id } = await window.arconte.acp.createProject('Proyecto', path);
      await window.arconte.policy.grantPermission({ projectId: id, agentId: 'codex', capability: 'file-read', pathScope: path });
    }, folder);
    await page.getByTestId('nav-settings').click();
    await page.getByTestId('settings-nav-privacy-security').click();
    const row = page.locator('li[data-testid^=policy-grant-]').first();
    await expect(row.locator('.model-label')).toHaveText('codex');
    expect(await row.locator('strong').evaluate(title => {
      const label = title.querySelector('.model-label')!, own = getComputedStyle(label), around = getComputedStyle(title);
      const text = (node: Node) => { const range = document.createRange(); range.selectNodeContents(node); return range.getClientRects()[0]!; };
      const name = text(label.lastChild!), logo = label.querySelector('.model-symbol')!.getBoundingClientRect();
      return {
        size: own.fontSize === around.fontSize, color: own.color === around.color,
        line: Math.abs(name.bottom - text(label.nextSibling!).bottom) < .5,
        logo: Math.abs(logo.top + logo.height / 2 - name.top - name.height / 2) < 1.5,
      };
    })).toEqual({ size: true, color: true, line: true, logo: true });
    // La lista pone sus detalles en gris. Un botón con el texto en un «span» quedaría ilegible sobre su fondo.
    expect(await row.evaluate(item => {
      const button = document.createElement('button');
      button.className = 'button primary';
      button.append(document.createElement('span'));
      item.append(button);
      const same = getComputedStyle(button.firstElementChild!).color === getComputedStyle(button).color;
      button.remove();
      return same;
    })).toBe(true);
  });
});

test('Flechas entre paneles y borradores por cliente al consultar el historial', async () => {
  await isolated(async (page, root) => {
    const rail = page.getByRole('button', { name: 'Entorno', exact: true });
    if (await rail.getAttribute('aria-expanded') !== 'true') await rail.click();
    await page.getByTestId('rail-tab-env').focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('rail-tab-side-chat')).toBeFocused();
    await page.keyboard.press('Home');
    await expect(page.getByTestId('rail-tab-env')).toHaveAttribute('aria-selected', 'true');
    const folder = join(root, 'Proyecto');
    await mkdir(folder);
    await page.evaluate(path => window.arconte.acp.createProject('Proyecto', path), folder);
    await page.getByRole('button', { name: 'Proyectos', exact: true }).click();
    await page.locator('#project-agent').selectOption('claude');
    await page.locator('#cli-agent-prompt').fill('Consulta sin enviar');
    await page.locator('#project-agent').selectOption('codex');
    await page.locator('#codex-prompt').fill('Otra consulta sin enviar');
    await page.getByRole('button', { name: 'Historial y decisiones' }).click();
    await page.getByRole('button', { name: 'Conversación', exact: true }).click();
    await expect(page.locator('#codex-prompt')).toHaveValue('Otra consulta sin enviar');
    await page.locator('#project-agent').selectOption('claude');
    await expect(page.locator('#cli-agent-prompt')).toHaveValue('Consulta sin enviar');
    await openLienzo(page, '1.0');
    const tabs = page.getByRole('tablist', { name: 'Modos de LIENZO' });
    await tabs.getByRole('tab').first().focus();
    await page.keyboard.press('End');
    await expect(tabs.getByRole('tab', { name: 'Video' })).toHaveAttribute('aria-selected', 'true');
    await tabs.getByRole('tab').first().click();
    const name = page.getByLabel('Nombre del documento', { exact: true });
    const create = page.getByRole('button', { name: 'Crear documento' });
    const files = page.getByLabel('Documento de LIENZO', { exact: true });
    await name.fill('Boceto');
    await create.click();
    await expect(files).toBeVisible();
    const first = await files.inputValue();
    await files.selectOption('');
    await expect(name).toBeFocused();
    await name.fill('Entrega');
    await create.click();
    await expect(files.locator('option')).toHaveCount(3);
    await files.selectOption(first);
    await expect(files).toHaveValue(first);
    await page.getByRole('button', { name: 'Inicio', exact: true }).click();
    await openLienzo(page, '1.0');
    await expect(files).toHaveValue(first);
    await expect(page.getByRole('group', { name: 'Insertar en Maqueta' })).toBeVisible();
  });
});
