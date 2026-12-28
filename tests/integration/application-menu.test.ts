import test from 'node:test';
import assert from 'node:assert/strict';
import type { MenuItemConstructorOptions as Item } from 'electron';
import { desktopMenuTemplate } from '../../apps/desktop/src/main/application-menu.ts';

function flatten(items: Item[]): Item[] {
  return items.flatMap(item => Array.isArray(item.submenu) ? [item, ...flatten(item.submenu)] : [item]);
}

function checkMnemonics(items: Item[]) {
  const used = new Set<string>();
  for (const item of items) {
    if (item.type === 'separator') continue;
    const key = item.label?.match(/&([a-z])/i)?.[1]?.toLowerCase();
    assert.ok(key && !used.has(key), item.label ?? 'Falta la etiqueta del menú');
    used.add(key);
    if (Array.isArray(item.submenu)) checkMnemonics(item.submenu);
  }
}

test('Windows y Linux conservan los atajos de Electron y tienen accesos de teclado únicos por menú', () => {
  for (const platform of ['win32', 'linux'] as const) {
    const menu = desktopMenuTemplate(platform, true);
    assert.deepEqual(menu.map(item => item.label?.replace('&', '')), ['Archivo', 'Editar', 'Ver', 'Ventana']);
    checkMnemonics(menu);
    const actions = flatten(menu).filter(item => !item.submenu && item.type !== 'separator');
    assert.deepEqual(actions.map(item => item.role), [
      'quit', 'undo', 'redo', 'cut', 'copy', 'paste', 'delete', 'selectAll', 'reload', 'forceReload',
      'resetZoom', 'zoomIn', 'zoomOut', 'togglefullscreen', 'minimize', 'zoom', 'close',
    ]);
    assert.ok(actions.every(item => !item.click && !item.accelerator));
  }
});

test('macOS conserva el menú de aplicación, los servicios, la lectura y la gestión nativa de ventanas', () => {
  const items = flatten(desktopMenuTemplate('darwin', true));
  assert.ok(items.every(item => !item.label?.includes('&')));
  const roles = new Set(items.map(item => item.role));
  for (const role of ['appMenu', 'about', 'services', 'hide', 'hideOthers', 'unhide', 'quit', 'close',
    'pasteAndMatchStyle', 'startSpeaking', 'stopSpeaking', 'windowMenu', 'front'] as const) {
    assert.ok(roles.has(role), role);
  }
});

test('Las herramientas de desarrollo solo aparecen en desarrollo', () => {
  for (const platform of ['win32', 'linux', 'darwin'] as const) {
    const hasDevTools = (packaged: boolean) =>
      flatten(desktopMenuTemplate(platform, packaged)).some(item => item.role === 'toggleDevTools');
    assert.equal(hasDevTools(true), false);
    assert.equal(hasDevTools(false), true);
  }
});
