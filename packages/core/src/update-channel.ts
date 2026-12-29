// Canal de versiones de ARCONTE. Nada de este archivo se obtiene del aviso, del perfil, del
// entorno ni de FORJA. Las compilaciones de prueba lo sustituyen entero al empaquetar.

/**
 * Claves públicas Ed25519 que pueden firmar una versión: la principal y la de reserva.
 * Vacío significa que el canal no está configurado y ARCONTE no busca nada.
 */
export const UPDATE_NOTICE_KEYS: readonly string[] = [
  '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEABD+zjgJIEki6pKSZ6vA21rmoNfrgyv32bIstIoz1y+c=\n-----END PUBLIC KEY-----\n',
  '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAaCeYrid8lPy7ABot/l/SpB4cGcVvn4RMx+drXhDx+EY=\n-----END PUBLIC KEY-----\n',
];

/** Solo se actualiza la aplicación instalada, no una copia abierta desde el código. */
export const UPDATE_NEEDS_INSTALLED_APP: boolean = true;

const REPOSITORY_PATH = '/L10IA/ARCONTE/';
const RELEASES = 'https://github.com' + REPOSITORY_PATH + 'releases';
const ASSET_HOSTS = new Set(['release-assets.githubusercontent.com', 'objects.githubusercontent.com']);

export const UPDATE_ARTIFACT = 'ARCONTE-Setup-x64.exe';
export const UPDATE_MANIFEST_URL = RELEASES + '/latest/download/latest.json';
export const DOWNLOAD_PAGE_URL = 'https://getarconte.com/descargas/';

function stable(version: string): string {
  if (!/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version)) throw new Error('Versión inesperada.');
  return version;
}

/** La versión llega firmada; la dirección se construye aquí y nunca se lee del aviso. */
export const updateArtifactUrl = (version: string): string =>
  RELEASES + '/download/v' + stable(version) + '/' + UPDATE_ARTIFACT;

export const updateNotesUrl = (version: string): string => RELEASES + '/tag/v' + stable(version);

/** Destinos admitidos, también al seguir una redirección. */
export function isUpdateAddress(address: string): boolean {
  let url: URL;
  try { url = new URL(address); } catch { return false; }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return false;
  return ASSET_HOSTS.has(url.hostname) ||
    (url.hostname === 'github.com' && url.pathname.startsWith(REPOSITORY_PATH));
}
