// Regresión de los P2 de seguridad de Electron del 3 de diciembre de 2026:
// P2-A, permisos y navegación sin política global (main/index.ts), y
// P2-B, CSP de imágenes y URLs `data:` laxas en el renderer.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import {
  denyPermissionsByDefault,
  hardenWebContents,
  installWebSecurityPolicy,
  isOwnPageUrl,
  isPermissionGranted,
  markSessionHardened,
  OWN_PAGE_PERMISSIONS,
  type AppContentsLike,
  type NavigationEventLike,
  type PagedContentsLike,
  type PermissionDetailsLike,
  type PermissionSessionLike,
  type WebSecurityAppLike,
  type WebSecurityPolicyOptions,
} from '../../apps/desktop/src/main/web-security-policy.ts';
import { isSafeRasterDataUrl, safeRasterDataUrl } from '../../apps/desktop/src/renderer/ui/safe-raster-data-url.ts';

const repoRoot = resolve(import.meta.dirname, '../..');
const mainDir = join(repoRoot, 'apps/desktop/src/main');
const rendererDir = join(repoRoot, 'apps/desktop/src/renderer');
const read = (path: string) => readFileSync(path, 'utf8');

// Dirección con espacio codificado, como la de una instalación en «Program Files».
const OWN = 'file:///C:/Program%20Files/ARCONTE/resources/app.asar/out/renderer/index.html';

// ---------------------------------------------------------------------------
// Dobles con forma de Electron

type RequestHandler = Parameters<PermissionSessionLike['setPermissionRequestHandler']>[0];
type CheckHandler = Parameters<PermissionSessionLike['setPermissionCheckHandler']>[0];
type DeviceHandler = Parameters<PermissionSessionLike['setDevicePermissionHandler']>[0];

class FakeSession implements PermissionSessionLike {
  readonly calls = { request: 0, check: 0, device: 0 };
  requestHandler: RequestHandler = null;
  checkHandler: CheckHandler = null;
  deviceHandler: DeviceHandler = null;
  setPermissionRequestHandler(handler: RequestHandler): void { this.calls.request++; this.requestHandler = handler; }
  setPermissionCheckHandler(handler: CheckHandler): void { this.calls.check++; this.checkHandler = handler; }
  setDevicePermissionHandler(handler: DeviceHandler): void { this.calls.device++; this.deviceHandler = handler; }

  request(contents: PagedContentsLike, permission: string, details: PermissionDetailsLike): boolean {
    const handler = this.requestHandler;
    assert.ok(handler, 'la sesión tiene manejador de solicitudes');
    const answer: { granted?: boolean } = {};
    handler(contents, permission, granted => { answer.granted = granted; }, details);
    assert.equal(typeof answer.granted, 'boolean', 'el manejador responde siempre');
    return answer.granted === true;
  }
  check(contents: PagedContentsLike | null, permission: string, details: PermissionDetailsLike): boolean {
    const handler = this.checkHandler;
    assert.ok(handler, 'la sesión tiene manejador de comprobaciones');
    return handler(contents, permission, 'file:///', details);
  }
  device(details: unknown): boolean {
    const handler = this.deviceHandler;
    assert.ok(handler, 'la sesión tiene manejador de dispositivos');
    return handler(details);
  }
}

class FakeContents implements AppContentsLike {
  destroyed = false;
  windowOpenHandler: ((details: { url: string }) => { action: 'deny' }) | undefined;
  readonly listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  url: string;
  readonly session: FakeSession;
  constructor(url: string, session: FakeSession) {
    this.url = url;
    this.session = session;
  }
  getURL(): string { return this.url; }
  isDestroyed(): boolean { return this.destroyed; }
  setWindowOpenHandler(handler: (details: { url: string }) => { action: 'deny' }): void { this.windowOpenHandler = handler; }
  on(event: 'will-navigate', listener: (event: NavigationEventLike, url?: string) => void): this;
  on(event: 'will-redirect', listener: (event: NavigationEventLike, url?: string) => void): this;
  on(event: 'will-frame-navigate', listener: (event: NavigationEventLike) => void): this;
  on(event: 'will-attach-webview', listener: (event: { preventDefault(): void }) => void): this;
  on(event: string, listener: (...args: never[]) => void): this {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener as (...args: unknown[]) => void]);
    return this;
  }
  /** Emite `will-navigate` como Electron 45 y dice si alguien la frenó. */
  navigate(url: string, options: { legacyArgumentOnly?: boolean } = {}): boolean {
    let prevented = false;
    const event: NavigationEventLike = {
      url: options.legacyArgumentOnly ? undefined : url,
      preventDefault: () => { prevented = true; },
    };
    for (const listener of this.listeners.get('will-navigate') ?? []) listener(event, url);
    return prevented;
  }
  redirect(url: string): boolean {
    let prevented = false;
    const event: NavigationEventLike = {
      url,
      preventDefault: () => { prevented = true; },
    };
    for (const listener of this.listeners.get('will-redirect') ?? []) listener(event, url);
    return prevented;
  }
  frameNavigate(url: string, isMainFrame: boolean): boolean {
    let prevented = false;
    const event: NavigationEventLike = {
      url,
      isMainFrame,
      preventDefault: () => { prevented = true; },
    };
    for (const listener of this.listeners.get('will-frame-navigate') ?? []) listener(event);
    return prevented;
  }
  attachWebview(): boolean {
    let prevented = false;
    for (const listener of this.listeners.get('will-attach-webview') ?? []) {
      listener({ preventDefault: () => { prevented = true; } }, {}, { src: 'https://example.com/' });
    }
    return prevented;
  }
}

class FakeApp implements WebSecurityAppLike {
  readonly created: Array<(event: unknown, contents: AppContentsLike) => void> = [];
  on(event: 'web-contents-created', listener: (event: unknown, contents: AppContentsLike) => void): this {
    assert.equal(event, 'web-contents-created');
    this.created.push(listener);
    return this;
  }
  create(contents: FakeContents): FakeContents {
    for (const listener of this.created) listener({}, contents);
    return contents;
  }
}

function trustedSetup() {
  const session = new FakeSession();
  const main = new FakeContents(OWN, session);
  const options: WebSecurityPolicyOptions = { ownPageUrl: OWN, isMainAppContents: contents => contents === main };
  return { session, main, options, frame: { requestingUrl: OWN, isMainFrame: true } satisfies PermissionDetailsLike };
}

// Todo lo que Electron 45 puede pedir y la aplicación no usa.
const DENIED_PERMISSIONS = [
  'media', 'display-capture', 'notifications', 'geolocation', 'hid', 'usb', 'serial', 'midi', 'midiSysex',
  'clipboard-read', 'deprecated-sync-clipboard-read', 'fullscreen', 'automatic-fullscreen', 'pointerLock', 'keyboardLock',
  'openExternal', 'idle-detection', 'window-management', 'fileSystem', 'storage-access', 'top-level-storage-access',
  'local-fonts', 'local-network-access', 'mediaKeySystem', 'screen-wake-lock', 'speaker-selection', 'unknown',
];

// ---------------------------------------------------------------------------
// P2-A · política de permisos

test('P2-A: solo `clipboard-sanitized-write` está en la lista de permisos propios', () => {
  assert.deepEqual([...OWN_PAGE_PERMISSIONS], ['clipboard-sanitized-write']);
});

test('P2-A: la página propia en la ventana principal puede escribir en el portapapeles y nada más', () => {
  const { main, options, frame } = trustedSetup();
  assert.equal(isPermissionGranted(main, 'clipboard-sanitized-write', frame, options), true);
  for (const permission of DENIED_PERMISSIONS) {
    assert.equal(isPermissionGranted(main, permission, frame, options), false, `${permission} debe quedar negado`);
  }
});

test('P2-A: el portapapeles se niega fuera de la página propia, del marco principal o de la ventana principal', () => {
  const { session, main, options, frame } = trustedSetup();
  const write = 'clipboard-sanitized-write';
  assert.equal(isPermissionGranted(null, write, frame, options), false, 'sin webContents (p. ej. un service worker)');
  assert.equal(isPermissionGranted(main, write, undefined, options), false, 'sin detalles');
  assert.equal(isPermissionGranted(main, write, { requestingUrl: OWN, isMainFrame: false }, options), false, 'subtrama');
  assert.equal(isPermissionGranted(main, write, { requestingUrl: OWN }, options), false, 'marco sin declarar');
  assert.equal(isPermissionGranted(main, write, { requestingUrl: 'https://example.com/', isMainFrame: true }, options), false,
    'solicitud desde otra dirección');
  assert.equal(isPermissionGranted(main, write, { requestingUrl: 'file:///C:/Users/x/Downloads/page.html', isMainFrame: true }, options), false,
    'otro archivo local comparte origen file:// pero no es la aplicación');
  // Sin `requestingUrl` (comprobación sin documento) decide la dirección del webContents.
  assert.equal(isPermissionGranted(main, write, { isMainFrame: true }, options), true);

  const other = new FakeContents(OWN, session);
  assert.equal(isPermissionGranted(other, write, frame, options), false, 'otra ventana con la misma página');

  main.url = 'data:text/html,<p>otra</p>';
  assert.equal(isPermissionGranted(main, write, frame, options), false, 'la ventana principal ya no muestra la página propia');
  main.url = OWN;
  main.destroyed = true;
  assert.equal(isPermissionGranted(main, write, frame, options), false, 'webContents destruido');
});

test('P2-A: la sesión niega por defecto solicitudes, comprobaciones y dispositivos', () => {
  const { session, main, options, frame } = trustedSetup();
  denyPermissionsByDefault(session, options);
  assert.deepEqual(session.calls, { request: 1, check: 1, device: 1 });
  for (const permission of DENIED_PERMISSIONS) {
    assert.equal(session.request(main, permission, frame), false, `solicitud de ${permission}`);
    assert.equal(session.check(main, permission, frame), false, `comprobación de ${permission}`);
  }
  assert.equal(session.request(main, 'clipboard-sanitized-write', frame), true);
  assert.equal(session.check(main, 'clipboard-sanitized-write', frame), true);
  assert.equal(session.check(null, 'clipboard-sanitized-write', { isMainFrame: true }), false);
  assert.equal(session.device({ deviceType: 'hid', origin: 'file://' }), false);
  assert.equal(session.device({ deviceType: 'usb', origin: 'file://' }), false);
});

// ---------------------------------------------------------------------------
// P2-A · ventanas nuevas, <webview> y navegación

test('P2-A: la página propia se reconoce por su dirección entera, no por el origen', () => {
  assert.equal(isOwnPageUrl(OWN, OWN), true);
  assert.equal(isOwnPageUrl(`${OWN}#ajustes`, OWN), true, 'el fragmento no cambia de documento');
  assert.equal(isOwnPageUrl(`${OWN}?x=1`, OWN), false);
  assert.equal(isOwnPageUrl('file:///C:/Program%20Files/ARCONTE/resources/app.asar/out/renderer/otra.html', OWN), false);
  assert.equal(isOwnPageUrl('file:///C:/Windows/System32/drivers/etc/hosts', OWN), false);
  assert.equal(isOwnPageUrl('https://example.com/', OWN), false);
  assert.equal(isOwnPageUrl('data:text/html,hola', OWN), false);
  assert.equal(isOwnPageUrl('javascript:alert(1)', OWN), false);
  assert.equal(isOwnPageUrl('no es una dirección', OWN), false);
  assert.equal(isOwnPageUrl(undefined, OWN), false);
  assert.equal(isOwnPageUrl(OWN, 'no es una dirección'), false);
});

test('P2-A: todo webContents niega ventanas nuevas y <webview> y solo navega a la página propia', () => {
  const contents = new FakeContents('data:text/html,ayudante', new FakeSession());
  hardenWebContents(contents, OWN);
  assert.ok(contents.windowOpenHandler);
  for (const url of ['https://example.com/', OWN, 'file:///C:/x.html', 'about:blank']) {
    assert.deepEqual(contents.windowOpenHandler({ url }), { action: 'deny' });
  }
  for (const url of ['https://example.com/', 'http://127.0.0.1:5173/', 'file:///C:/Users/x/page.html', 'data:text/html,x', 'mailto:a@b.c']) {
    assert.equal(contents.navigate(url), true, `navegación a ${url} frenada`);
  }
  assert.equal(contents.navigate('https://example.com/', { legacyArgumentOnly: true }), true, 'usa el argumento antiguo si falta event.url');
  assert.equal(contents.navigate(OWN), false, 'volver a la página propia');
  assert.equal(contents.navigate(`${OWN}#x`), false);
  assert.equal(contents.navigate(OWN, { legacyArgumentOnly: true }), false);
  assert.equal(contents.redirect('https://example.com/'), true, 'redirección externa frenada');
  assert.equal(contents.redirect(OWN), false, 'redirección a página propia en ventana sin filtro');
  assert.equal(contents.frameNavigate(OWN, false), true, 'subframe bloqueado incluso hacia la página propia');
  assert.equal(contents.frameNavigate('https://example.com/', true), true, 'marco principal externo bloqueado');
  assert.equal(contents.frameNavigate(OWN, true), false, 'marco principal propio permitido');
  assert.equal(contents.attachWebview(), true, '<webview> bloqueado');
});

test('P2-A: el gancho global asegura cada sesión una vez y endurece cada webContents nuevo', () => {
  const app = new FakeApp();
  const defaultSession = new FakeSession();
  let mainContents: FakeContents | null = null;
  const policy = installWebSecurityPolicy(app, {
    ownPageUrl: OWN,
    isMainAppContents: contents => contents === mainContents,
  });
  assert.equal(app.created.length, 1, 'un único gancho web-contents-created');

  policy.secureSession(defaultSession);
  policy.secureSession(defaultSession);
  assert.deepEqual(defaultSession.calls, { request: 1, check: 1, device: 1 }, 'la sesión por defecto se asegura una vez');

  // Ventana principal: la crea la aplicación en la sesión por defecto.
  mainContents = app.create(new FakeContents(OWN, defaultSession));
  assert.deepEqual(defaultSession.calls, { request: 1, check: 1, device: 1 }, 'no se reinstala en una sesión ya asegurada');
  assert.ok(mainContents.windowOpenHandler, 'ventanas nuevas negadas por defecto');
  assert.equal(mainContents.navigate('https://example.com/'), true);
  assert.equal(mainContents.attachWebview(), true);
  assert.equal(defaultSession.request(mainContents, 'clipboard-sanitized-write', { requestingUrl: OWN, isMainFrame: true }), true);
  assert.equal(defaultSession.request(mainContents, 'media', { requestingUrl: OWN, isMainFrame: true }), false);

  // Ventanas auxiliares en la sesión por defecto (Encuadre, ayudante de FORJA).
  const helper = app.create(new FakeContents('data:text/html,ayudante', defaultSession));
  assert.equal(defaultSession.calls.request, 1);
  assert.equal(defaultSession.request(helper, 'clipboard-sanitized-write', { requestingUrl: OWN, isMainFrame: true }), false);
  assert.equal(helper.navigate('https://example.com/'), true);
  assert.equal(helper.navigate(OWN), true, 'ventana auxiliar no navega ni siquiera a la página propia');
  assert.equal(helper.redirect(OWN), true, 'ventana auxiliar no redirige ni siquiera a la página propia');
  assert.equal(helper.frameNavigate(OWN, true), true, 'ventana auxiliar bloquea will-frame-navigate');

  // Una partición propia ya marcada con markSessionHardened (como startup-error-window)
  // conserva intactos sus manejadores de denegación total.
  const partition = new FakeSession();
  const customReq: RequestHandler = (_contents, _permission, answer) => answer(false);
  const customCheck: CheckHandler = () => false;
  partition.setPermissionRequestHandler(customReq);
  partition.setPermissionCheckHandler(customCheck);
  partition.setDevicePermissionHandler(() => false);
  markSessionHardened(partition);
  const startupError = app.create(new FakeContents('arconte-startup-error://aviso/', partition));
  assert.equal(partition.requestHandler, customReq, 'no se sobrescribe el manejador propio');
  assert.equal(partition.checkHandler, customCheck, 'no se sobrescribe la comprobación propia');
  for (const permission of ['clipboard-sanitized-write', ...DENIED_PERMISSIONS]) {
    assert.equal(partition.request(startupError, permission, { requestingUrl: OWN, isMainFrame: true }), false, permission);
    assert.equal(partition.check(startupError, permission, { requestingUrl: OWN, isMainFrame: true }), false, permission);
  }
  app.create(new FakeContents('arconte-startup-error://aviso/', partition));
  assert.deepEqual(partition.calls, { request: 1, check: 1, device: 1 }, 'partición ya endurecida no se re-instala');

  const startupSrc = read(join(mainDir, 'startup-error-window.ts'));
  assert.match(startupSrc, /markSessionHardened\(own\)/);
  assert.match(startupSrc, /own\.setDevicePermissionHandler\(\(\) => false\)/);
});

test('P2-A: un manejador por ventana fijado después de crearla sigue mandando', () => {
  const app = new FakeApp();
  installWebSecurityPolicy(app, { ownPageUrl: OWN, isMainAppContents: () => false });
  const contents = app.create(new FakeContents(OWN, new FakeSession()));
  // Lo que hace openWindow() en index.ts justo después de crear la ventana principal.
  const ownHandler = () => ({ action: 'deny' as const });
  contents.setWindowOpenHandler(ownHandler);
  contents.on('will-navigate', event => event.preventDefault());
  assert.equal(contents.windowOpenHandler, ownHandler, 'setWindowOpenHandler de la ventana sustituye al global');
  assert.equal(contents.navigate(OWN), true, 'la ventana principal sigue sin navegar a ninguna parte');
  assert.equal(contents.listeners.get('will-navigate')?.length, 2, 'el gancho global suma su escucha, no quita la de la ventana');
});

// ---------------------------------------------------------------------------
// P2-A · instalación en main

test('P2-A estático: index.ts instala la política antes de crear ventanas y asegura la sesión por defecto al arrancar', () => {
  const src = read(join(mainDir, 'index.ts'));
  assert.match(src, /import \{ installWebSecurityPolicy \} from '\.\/web-security-policy\.ts';/);
  assert.match(src, /import \{[^}]*\bsession\b[^}]*\} from 'electron';/);
  assert.match(src, /const rendererUrl = pathToFileURL\(rendererPath\)\.href;/);

  const install = src.indexOf('const webSecurity = installWebSecurityPolicy(app, {');
  assert.ok(install > 0, 'index.ts instala la política global');
  const call = src.slice(install, src.indexOf('});', install));
  assert.match(call, /ownPageUrl:\s*rendererUrl,/);
  assert.match(call, /isMainAppContents:\s*contents\s*=>\s*window !== null && !window\.isDestroyed\(\) && contents === window\.webContents/);
  for (const later of ['async function openWindow(', 'new BrowserWindow(', 'void app.whenReady()']) {
    const at = src.indexOf(later);
    assert.ok(at > install, `la política se instala antes de ${later}`);
  }

  const ready = src.indexOf('void app.whenReady().then(async () => {');
  assert.ok(ready > 0);
  const firstStatement = src.slice(ready).split('\n')[1]?.trim();
  assert.equal(firstStatement, 'webSecurity.secureSession(session.defaultSession);', 'primera sentencia al estar lista la aplicación');
});

test('P2-A estático: los manejadores por ventana existentes siguen en su sitio', () => {
  const index = read(join(mainDir, 'index.ts'));
  const openWindow = index.slice(index.indexOf('async function openWindow('), index.indexOf('void app.whenReady()'));
  assert.match(openWindow, /next\.webContents\.setWindowOpenHandler\(\(\) => \(\{ action: 'deny' \}\)\);/);
  assert.match(openWindow, /next\.webContents\.on\('will-navigate', \(event\) => event\.preventDefault\(\)\);/);
  assert.match(openWindow, /next\.webContents\.on\('will-attach-webview', \(event\) => event\.preventDefault\(\)\);/);
  assert.match(openWindow, /await next\.loadURL\(rendererUrl\);/, 'carga la misma dirección que se comprueba');

  const screen = read(join(mainDir, 'screen-control.ts'));
  assert.match(screen, /function secure\(window: BrowserWindow\): void \{\s*window\.webContents\.setWindowOpenHandler\(\(\) => \(\{ action: 'deny' \}\)\);/);
  assert.equal(screen.match(/\bsecure\((?:doc|frame|toolbar)\)/g)?.length, 3, 'visor, marco y barra de Encuadre');

  const startup = read(join(mainDir, 'startup-error-window.ts'));
  assert.match(startup, /own\.setPermissionRequestHandler\(\(_contents, _permission, answer\) => answer\(false\)\);/);
  assert.match(startup, /own\.setPermissionCheckHandler\(\(\) => false\);/);

  // Ningún módulo de main abre enlaces fuera ni permite ventanas nuevas.
  const walk = (dir: string): string[] => readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : path.endsWith('.ts') ? [path] : [];
  });
  for (const file of walk(mainDir)) {
    const text = read(file);
    assert.doesNotMatch(text, /action:\s*'allow'/, `${file} no permite ventanas nuevas`);
    if (file === join(mainDir, 'desktop-updater.ts')) {
      // Solo las novedades y la página de descarga, con direcciones escritas en `update-channel.ts`.
      assert.deepEqual(text.match(/shell\.openExternal[^,\n]*/g), [
        'shell.openExternal(updateNotesUrl(service.version))', 'shell.openExternal(DOWNLOAD_PAGE_URL)',
      ]);
      continue;
    }
    if (file === join(mainDir, 'governance.ts')) {
      assert.equal(
        (text.match(/shell\.openExternal/g) ?? []).length,
        1,
        'governance.ts solo permite un sink shell.openExternal OAuth acotado',
      );
      assert.match(text, /LIENZO_OAUTH_PROVIDERS/);
      assert.match(text, /ALLOWED_OAUTH_EXTERNAL_HOSTS/);
      assert.match(text, /parsed\.protocol\s*!==\s*'https:'/);
    } else {
      assert.doesNotMatch(text, /shell\.openExternal/, `${file} no abre direcciones externas`);
    }
  }
});

// ---------------------------------------------------------------------------
// P2-B · guarda de imágenes en línea

const b64 = (bytes: number[]) => Buffer.from(bytes).toString('base64');

test('P2-B: la guarda acepta PNG, JPEG y WebP en base64 canónico', () => {
  const samples = [
    `data:image/png;base64,${b64([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])}`,
    `data:image/jpeg;base64,${b64([0xff, 0xd8, 0xff, 0xe0, 0x00])}`,
    `data:image/webp;base64,${b64([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57])}`,
    'data:image/png;base64,iVBORw0KGgo=',
    'data:image/png;base64,iVBORw0KGg==',
    'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ+/',
  ];
  for (const url of samples) {
    assert.equal(isSafeRasterDataUrl(url), true, url);
    assert.equal(safeRasterDataUrl(url), url);
  }
});

test('P2-B: la guarda rechaza SVG, HTML, otros esquemas y base64 con caracteres extraños', () => {
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64');
  const rejected: unknown[] = [
    `data:image/svg+xml;base64,${svg}`,
    'data:image/svg+xml,<svg onload="alert(1)"/>',
    `data:text/html;base64,${Buffer.from('<script>alert(1)</script>').toString('base64')}`,
    'data:text/html,<script>alert(1)</script>',
    'javascript:alert(1)',
    'data:image/gif;base64,R0lGODlhAQABAAAAACw=',
    'data:image/jpg;base64,/9j/4AAQ',
    'data:image/png,iVBORw0KGgo',
    'data:image/png;charset=utf-8;base64,iVBORw0KGgo=',
    'DATA:IMAGE/PNG;BASE64,iVBORw0KGgo=',
    'data:image/png;base64,',
    'data:image/png;base64,iVBOR w0KGgo=',
    'data:image/png;base64,iVBORw0K\nGgo=',
    'data:image/png;base64,iVBORw0KGgo=\n',
    ' data:image/png;base64,iVBORw0KGgo=',
    'data:image/png;base64,iVBORw0KGgo=" onerror="alert(1)',
    'data:image/png;base64,iVBOR-w0K_Ggo',
    'data:image/png;base64,iVBORw0KGgo%3D',
    'data:image/png;base64,iVBORw0KGgo===',
    'data:image/png;base64,iVBO=Rw0KGgo',
    'blob:file:///6f1c7f9e-0000-4000-8000-000000000000',
    'file:///C:/Users/x/imagen.png',
    'https://example.com/imagen.png',
    './visual/modelos/claude.svg',
    '',
    null,
    undefined,
    42,
    { toString: () => 'data:image/png;base64,iVBORw0KGgo=' },
  ];
  for (const value of rejected) {
    assert.equal(isSafeRasterDataUrl(value), false, String(value));
    assert.equal(safeRasterDataUrl(value), null, String(value));
  }
});

// ---------------------------------------------------------------------------
// P2-B · CSP y vistas

test('P2-B estático: la CSP admite data: solo en img-src y no relaja nada más', () => {
  const html = read(join(rendererDir, 'index.html'));
  const metas = [...html.matchAll(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]*)"/gi)];
  assert.equal(metas.length, 1, 'una sola CSP');
  const csp = metas[0]![1]!;
  const directives = Object.fromEntries(
    csp.split(';').map(part => part.trim()).filter(Boolean).map(part => {
      const [name, ...values] = part.split(/\s+/);
      return [name, values];
    }),
  );
  assert.deepEqual(directives, {
    'default-src': ["'none'"],
    'script-src': ["'self'"],
    'style-src': ["'self'"],
    'img-src': ["'self'", 'data:'],
    'base-uri': ["'none'"],
    'form-action': ["'none'"],
  });
  assert.doesNotMatch(csp, /unsafe-|\*|blob:|https?:|filesystem:|mediastream:|ws:|wss:/);
});

const rendererFiles = (dir: string): string[] => readdirSync(dir).flatMap(name => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? rendererFiles(path) : /\.tsx?$/.test(name) ? [path] : [];
});

test('P2-B estático: las vistas auditadas usan la guarda compartida al recibir y al pintar', () => {
  const audited = [
    'codex-project.tsx',
    'cli-agent-project.tsx',
    'visual-studio-panel.tsx',
    'studios/visual-studio/VisualGallerySection.tsx',
    'studios/visual-studio/AnnotationCanvas.tsx',
    'forge-workspace.tsx',
  ];
  for (const name of audited) {
    const src = read(join(rendererDir, name));
    assert.match(src, /from '(?:\.\.\/)*(?:\.\/)?ui\/safe-raster-data-url\.ts';/, `${name} importa la guarda`);
  }
  // Al recibir la miniatura del proceso principal.
  for (const name of ['codex-project.tsx', 'cli-agent-project.tsx', 'visual-studio-panel.tsx']) {
    assert.match(read(join(rendererDir, name)), /isSafeRasterDataUrl\(res\.dataUrl\)/, `${name} valida la miniatura recibida`);
  }
  // La vista que se pasa al lienzo de anotación también sale de la guarda.
  assert.match(
    read(join(rendererDir, 'visual-studio-panel.tsx')),
    /const activeCanvasPreview = useMemo\(\(\) => \{[\s\S]{0,400}?return entry\?\.status === 'ready' \? safeRasterDataUrl\(entry\.dataUrl\) : null;\s*\}, \[activeAssetForCanvas, previews\]\);/,
  );
  // Nada en el renderer vuelve a la comprobación laxa por prefijo.
  for (const file of rendererFiles(rendererDir)) {
    assert.doesNotMatch(read(file), /startsWith\(\s*['"`]data:/, `${file} no valida data: por prefijo`);
  }
});

test('P2-B estático: toda <img> con src dinámico del renderer pinta una URL que pasó la guarda', () => {
  let dynamic = 0;
  for (const file of rendererFiles(rendererDir).filter(path => path.endsWith('.tsx'))) {
    const src = read(file);
    let at = src.indexOf('<img');
    while (at >= 0) {
      const tag = src.slice(at, src.indexOf('/>', at) + 2);
      const literal = /\bsrc="([^"]*)"/.exec(tag);
      const expression = /\bsrc=\{([^}]*)\}/.exec(tag)?.[1]?.trim();
      if (literal) {
        assert.ok(literal[1]!.startsWith('./'), `${file}: src literal ${literal[1]} debe ser un recurso propio`);
      } else {
        assert.ok(expression, `${file}: <img> sin src reconocible`);
        dynamic++;
        if (expression.startsWith('`./')) {
          assert.doesNotMatch(expression, /data:|blob:|:\/\//, `${file}: plantilla de recurso propio`);
        } else {
          assert.match(expression, /^[A-Za-z_$][\w$]*$/, `${file}: src={${expression}} debe ser una variable guardada`);
          const declaration = new RegExp(`const ${expression} =([^;]*);`).exec(src);
          assert.ok(declaration, `${file}: falta la declaración de ${expression}`);
          assert.match(declaration[1]!, /\bsafeRasterDataUrl\(/, `${file}: ${expression} debe salir de safeRasterDataUrl`);
        }
      }
      at = src.indexOf('<img', at + 4);
    }
  }
  assert.ok(dynamic >= 7, `se esperaban al menos 7 <img> con src dinámico, encontradas ${dynamic}`);
});
