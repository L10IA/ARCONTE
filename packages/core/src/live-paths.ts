import { isSensitiveProjectPath } from './security-primitives.ts';

/** Rutas del proyecto que el chat en vivo trata con más cuidado que el resto. Todas son relativas, con `/` o con `\`. */

/** Llaves y credenciales que la lista común no nombra. Un proyecto sin `.gitignore` puede tenerlas a la vista. */
const secrets = new RegExp('(?:^|/)(?:' + [
  '\\.envrc', '\\.git-credentials', '\\.pgpass', '\\.my\\.cnf', '\\.s3cfg', '\\.boto', '\\.htpasswd', '\\.docker/config\\.json', '\\.kube/config', 'id_(?:dsa|ecdsa)',
  'credentials\\.json', 'client_secret[^/]*\\.json', 'service[-_]?account[^/]*\\.json', 'secrets\\.(?:json|ya?ml|toml|env)',
  '[^/]+\\.(?:tfvars|tfstate(?:\\.backup)?|jks|keystore|kdbx|ppk)',
].join('|') + ')$', 'i');
/** Una plantilla de `.env` dice qué variables hacen falta, sin sus valores. */
const template = /(^|\/)\.env\.(?:example|sample|template|dist)$/i;
/** Con estos archivos, un cliente arranca programas al abrir la carpeta. Los de Claude Code, Codex y VS Code los aparta la lista común. */
const launchers = new RegExp('(?:^|/)(?:' + [
  '[._]agents?/(?:mcp_config\\.json|hooks\\.json|settings\\.json|plugins(?:/|$))', '\\.mcp\\.json$', 'opencode\\.jsonc?$', '\\.opencode/(?!skills?(?:/|$))',
  '\\.gemini/(?:settings\\.json$|extensions(?:/|$))', '\\.cursor/(?:mcp|hooks)\\.json$',
].join('|') + ')', 'i');

const plain = (path: string) => path.replaceAll('\\', '/');

/** No llega a la copia de ningún agente ni se une a la carpeta de la persona. */
export function isPrivateLivePath(path: string): boolean {
  const full = plain(path);
  return isSensitiveProjectPath(full.replace(template, '$1env')) || secrets.test(full) || launchers.test(full);
}

/** Windows lee `.git.` como `.git` y `a.json::$DATA` como `a.json`. */
const disguised = /:|[. ](?:\/|$)/;

/**
 * Cambiar estos archivos decide qué programas se ejecutan después: se pregunta aunque estén en la copia.
 * `path` lleva los nombres que tienen en el disco, porque `GIT~1` también es `.git`.
 */
export const decidesPrograms = (path: string) => [/(?:^|\/)\.git(?:\/|$)/i, launchers, disguised].some(rule => rule.test(plain(path)));

const literal = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const decoded = (value: string) => { try { return decodeURI(value); } catch { return value; } };

/**
 * Un mensaje como lo leen la persona y los demás agentes: las rutas de la copia de quien lo escribe pasan a ser las del
 * proyecto, y los enlaces a sus archivos, la ruta con su línea. `root` es esa copia. Con `writing`, el texto sigue llegando
 * y una ruta que llega hasta el final puede no estar completa.
 */
export function projectText(text: string, root: string, writing = false): string {
  const drive = /^[a-z](?=:)/i.exec(root)?.[0], parts = plain(root).replace(/^[a-z]:/i, '').split('/').filter(Boolean);
  const home = new RegExp(`(?:file:/{2})?${drive ? `(?:/?${drive}:|/(?:mnt/)?${drive})` : ''}${parts.map(part => `[\\\\/]{1,2}(?:${literal(part)}|${literal(encodeURI(part))})`).join('')}`
    + `(?:([\\\\/]{1,2}(?=[^\\s"'\`)\\]>]))|[\\\\/]*(?![\\w-]|\\.\\w${writing ? '|[\\\\/]*$' : ''}))`, 'gi');
  return text.replace(home, (whole, more?: string) => more ? '' : /^file:/i.test(whole) ? encodeURI(parts.at(-1)!) : parts.at(-1)!)
    // Dentro de un trozo de código, un enlace es parte del código. `lista[0](x)`, sin comillas, también es código.
    .replace(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)|(?<![\w!\])])\[([^[\]\n]+)\]\((?:<([^<>\n]+)>|([^()\s]+))\)/g, (whole, code?: string, label = '', quoted?: string, bare = '') => {
      const target = decoded(quoted ?? bare);
      if (code || /^(?:[a-z][\w+-]*:(?!\d)|[#/\\])/i.test(target)) return whole;
      const [, path = target, from, to] = /^(.+?)(?:(?:#L?|:)(\d+)(?::\d+)?(?:-L?(\d+))?)?$/i.exec(target) ?? [];
      const place = `\`${path}${from ? ':' + from + (to ? '-' + to : '') : ''}\``, named = label.replace(/[`*]/g, '').replace(/[:#].*$/, '');
      return named === path || named === path.split(/[\\/]/).at(-1) ? place : `${label} (${place})`;
    });
}
