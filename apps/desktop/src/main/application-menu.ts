import type { MenuItemConstructorOptions as Item } from 'electron';

// Electron keeps the native shortcuts and routes each role to the focused window.
// Ampersands mark keyboard mnemonics on Windows and Linux, but render literally on macOS.
export function desktopMenuTemplate(platform: NodeJS.Platform, packaged: boolean): Item[] {
  const mac = platform === 'darwin';
  const label = (text: string) => mac ? text.replace('&', '') : text;
  const item = (role: NonNullable<Item['role']>, text: string): Item => ({ role, label: label(text) });
  const separator: Item = { type: 'separator' };
  const menu: Item[] = [];

  if (mac) {
    menu.push({ role: 'appMenu', label: 'ARCONTE', submenu: [
      item('about', 'Acerca de ARCONTE'), separator, item('services', 'Servicios'), separator,
      item('hide', 'Ocultar ARCONTE'), item('hideOthers', 'Ocultar las demás'),
      item('unhide', 'Mostrar todas'), separator, item('quit', 'Salir de ARCONTE'),
    ] });
  }

  const edit: Item[] = [
    item('undo', '&Deshacer'), item('redo', '&Rehacer'), separator,
    item('cut', 'Cor&tar'), item('copy', '&Copiar'), item('paste', '&Pegar'),
  ];
  if (mac) edit.push(item('pasteAndMatchStyle', 'Pegar con el mismo estilo'));
  edit.push(item('delete', '&Eliminar'), item('selectAll', '&Seleccionar todo'));
  if (mac) {
    edit.push(separator, { label: 'Habla', submenu: [
      item('startSpeaking', 'Iniciar lectura'), item('stopSpeaking', 'Detener lectura'),
    ] });
  }

  const view: Item[] = [item('reload', '&Recargar'), item('forceReload', 'Recargar sin usar la &caché')];
  if (!packaged) view.push(item('toggleDevTools', '&Herramientas de desarrollo'));
  view.push(separator, item('resetZoom', '&Tamaño real'), item('zoomIn', '&Acercar'),
    item('zoomOut', 'A&lejar'), separator, item('togglefullscreen', '&Pantalla completa'));

  const windows: Item[] = [item('minimize', '&Minimizar'), item('zoom', '&Ampliar')];
  if (mac) windows.push(separator, item('front', 'Traer todas al frente'), separator);
  else windows.push(item('close', '&Cerrar'));

  menu.push(
    { role: 'fileMenu', label: label('&Archivo'), submenu: [mac ? item('close', 'Cerrar') : item('quit', '&Salir')] },
    { role: 'editMenu', label: label('&Editar'), submenu: edit },
    { role: 'viewMenu', label: label('&Ver'), submenu: view },
    { role: 'windowMenu', label: label('Ve&ntana'), submenu: windows },
  );
  return menu;
}
