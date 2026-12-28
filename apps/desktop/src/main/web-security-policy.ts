// Política global de permisos y navegación de ARCONTE (P2 de seguridad, 3 de diciembre de 2026).
//
// Sin manejadores propios, una sesión de Electron concede a cualquier página
// cámara, micrófono, notificaciones, dispositivos HID y demás permisos web.
// Aquí se niega todo por defecto, en la sesión por defecto y en cualquier otra
// sesión o partición que use un webContents de la aplicación, y a todo
// webContents nuevo se le niegan ventanas emergentes, <webview> y navegaciones
// fuera de la página propia del renderer.
//
// Convive con los manejadores de cada ventana (principal, Encuadre, ventana de
// error de arranque): `setWindowOpenHandler` fijado por la ventana después de
// crearla sustituye al de aquí, y sus `will-navigate` se suman a este, así que
// una ventana que ya lo bloquea todo sigue bloqueándolo todo.
//
// El módulo no carga Electron: recibe objetos con su forma para poder probarlo
// con dobles. `index.ts` solo lo instala.

/**
 * Únicos permisos que se conceden, y solo a la página propia del renderer, en
 * el webContents de la ventana principal y desde su marco principal:
 *
 * - `clipboard-sanitized-write`: los botones «Copiar» (bloques de código,
 *   Markdown de investigación, encargos supervisados, fragmentos de perfiles y
 *   de revisión de código) usan `navigator.clipboard.writeText`, que Chromium
 *   somete a este permiso. Es escritura de texto saneado; leer el portapapeles
 *   (`clipboard-read`) sigue negado.
 *
 * Nada más: la aplicación no usa cámara, micrófono, captura de pantalla,
 * notificaciones web, pantalla completa, bloqueo de puntero ni dispositivos.
 */
export const OWN_PAGE_PERMISSIONS: ReadonlySet<string> = new Set(['clipboard-sanitized-write']);

export interface PermissionDetailsLike {
  readonly requestingUrl?: string;
  readonly isMainFrame?: boolean;
}

export interface PagedContentsLike {
  getURL(): string;
  isDestroyed(): boolean;
}

export interface PermissionSessionLike {
  setPermissionRequestHandler(
    handler:
      | ((
          contents: PagedContentsLike,
          permission: string,
          callback: (granted: boolean) => void,
          details: PermissionDetailsLike,
        ) => void)
      | null,
  ): void;
  setPermissionCheckHandler(
    handler:
      | ((
          contents: PagedContentsLike | null,
          permission: string,
          requestingOrigin: string,
          details: PermissionDetailsLike,
        ) => boolean)
      | null,
  ): void;
  setDevicePermissionHandler(handler: ((details: unknown) => boolean) | null): void;
}

export interface NavigationEventLike {
  readonly url?: string;
  readonly isMainFrame?: boolean;
  preventDefault(): void;
}

export interface AppContentsLike extends PagedContentsLike {
  readonly session: PermissionSessionLike;
  setWindowOpenHandler(handler: (details: { url: string }) => { action: 'deny' }): void;
  on(event: 'will-navigate', listener: (event: NavigationEventLike, url?: string) => void): unknown;
  on(event: 'will-redirect', listener: (event: NavigationEventLike, url?: string) => void): unknown;
  on(event: 'will-frame-navigate', listener: (event: NavigationEventLike) => void): unknown;
  on(event: 'will-attach-webview', listener: (event: { preventDefault(): void }) => void): unknown;
}

export interface WebSecurityAppLike {
  on(event: 'web-contents-created', listener: (event: unknown, contents: AppContentsLike) => void): unknown;
}

export interface WebSecurityPolicyOptions {
  /** Dirección `file://` exacta de `renderer/index.html`: la única página propia. */
  readonly ownPageUrl: string;
  /** Verdadero solo para el webContents vivo de la ventana principal de ARCONTE. */
  readonly isMainAppContents: (contents: PagedContentsLike) => boolean;
}

function withoutFragment(value: string): string | null {
  try {
    const parsed = new URL(value);
    parsed.hash = '';
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * Verdadero si `url` es la página propia del renderer. Se compara la dirección
 * entera (sin el fragmento), no el origen: todo `file://` comparte origen, y
 * cualquier otro archivo local no es la aplicación.
 */
export function isOwnPageUrl(url: unknown, ownPageUrl: string): boolean {
  if (typeof url !== 'string') return false;
  const target = withoutFragment(url);
  const own = withoutFragment(ownPageUrl);
  return target !== null && own !== null && target === own;
}

/** Decide una solicitud o comprobación de permiso. Por defecto, no. */
export function isPermissionGranted(
  contents: PagedContentsLike | null,
  permission: string,
  details: PermissionDetailsLike | undefined,
  options: WebSecurityPolicyOptions,
): boolean {
  if (!OWN_PAGE_PERMISSIONS.has(permission)) return false;
  if (!contents || contents.isDestroyed()) return false;
  if (!options.isMainAppContents(contents)) return false;
  if (details?.isMainFrame !== true) return false;
  if (details.requestingUrl !== undefined && !isOwnPageUrl(details.requestingUrl, options.ownPageUrl)) return false;
  return isOwnPageUrl(contents.getURL(), options.ownPageUrl);
}

/** Niega por defecto solicitudes, comprobaciones y dispositivos de una sesión. */
export function denyPermissionsByDefault(session: PermissionSessionLike, options: WebSecurityPolicyOptions): void {
  session.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(isPermissionGranted(contents, permission, details, options));
  });
  session.setPermissionCheckHandler((contents, permission, _requestingOrigin, details) =>
    isPermissionGranted(contents, permission, details, options),
  );
  // HID, USB y puertos serie: ningún dispositivo, ni siquiera uno ya elegido.
  session.setDevicePermissionHandler(() => false);
}

/** Política de navegación para un webContents recién creado. */
export function hardenWebContents(
  contents: AppContentsLike,
  ownPageUrl: string,
  isMainAppContents?: (contents: PagedContentsLike) => boolean,
): void {
  const isAllowedOwnNavigation = (url: unknown): boolean =>
    (isMainAppContents ? isMainAppContents(contents) : true) && isOwnPageUrl(url, ownPageUrl);

  // Ninguna página abre ventanas nuevas.
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // `will-navigate` no salta con `loadURL`/`loadFile` ni con cambios de fragmento:
  // solo frena navegaciones que pide la página. Únicamente la ventana principal puede volver a la suya.
  contents.on('will-navigate', (event, url) => {
    if (!isAllowedOwnNavigation(event.url ?? url)) event.preventDefault();
  });
  contents.on('will-redirect', (event, url) => {
    if (!isAllowedOwnNavigation(event.url ?? url)) event.preventDefault();
  });
  contents.on('will-frame-navigate', event => {
    if (event.isMainFrame !== true || !isAllowedOwnNavigation(event.url)) event.preventDefault();
  });
  contents.on('will-attach-webview', event => event.preventDefault());
}

const HARDENED_SESSIONS = new WeakSet<PermissionSessionLike>();

/** Marca una sesión aislada ya endurecida por su ventana dedicada para no sobrescribir sus manejadores. */
export function markSessionHardened(session: PermissionSessionLike): void {
  HARDENED_SESSIONS.add(session);
}

export interface WebSecurityPolicy {
  /** Niega permisos por defecto en `session` (una vez por sesión). */
  secureSession(session: PermissionSessionLike): void;
}

/**
 * Instala la política para todo webContents que cree la aplicación desde ahora,
 * y asegura su sesión o partición la primera vez que aparece. Llamar antes de
 * crear cualquier ventana; la sesión por defecto se asegura además con
 * `secureSession(session.defaultSession)` en cuanto la aplicación esté lista.
 */
export function installWebSecurityPolicy(app: WebSecurityAppLike, options: WebSecurityPolicyOptions): WebSecurityPolicy {
  const secured = new WeakSet<PermissionSessionLike>();
  const secureSession = (session: PermissionSessionLike): void => {
    if (secured.has(session) || HARDENED_SESSIONS.has(session)) return;
    denyPermissionsByDefault(session, options);
    secured.add(session);
  };
  app.on('web-contents-created', (_event, contents) => {
    secureSession(contents.session);
    hardenWebContents(contents, options.ownPageUrl, options.isMainAppContents);
  });
  return { secureSession };
}
