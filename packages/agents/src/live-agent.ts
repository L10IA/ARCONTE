import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { realpathSync } from 'node:fs';
import type { ModelEffort } from '../../contracts/src/model-effort.ts';
import type { LiveAction, LiveModel, LivePauseReason, LiveUsage } from '../../contracts/src/live-chat.ts';
import type { McpRelayLaunch } from './forge-agent-launch.ts';

/**
 * Un agente del chat en vivo: un proceso del cliente oficial que conserva la conversación entre turnos.
 * Los cuatro clientes hablan protocolos distintos; la sesión solo conoce esta forma común.
 */

export type LiveAgentEvent =
  /** Trozo del mensaje que se está escribiendo. */
  | { type: 'text'; text: string }
  /** Mensaje terminado. Sustituye a los trozos anteriores. */
  | { type: 'message'; text: string }
  | { type: 'activity'; id: string; action: LiveAction; title: string; state: 'running' | 'done' | 'failed' }
  | { type: 'permission'; id: string; action: LiveAction; title: string; detail: string; /** Una orden que pide la red. */ network?: true }
  /** El cliente retiró la pregunta, por ejemplo al interrumpir. */
  | { type: 'permission-closed'; id: string }
  /** Lo gastado desde el aviso anterior. */
  | { type: 'usage'; usage: LiveUsage }
  | { type: 'turn'; status: 'completed' | 'interrupted' }
  | { type: 'turn'; status: 'failed'; reason: LivePauseReason; message: string; resetsAt?: string }
  /** El proceso terminó sin que ARCONTE lo pidiera. */
  | { type: 'closed'; message: string };

/** Lo que un cliente dice de sí mismo sin gastar cuota. */
export interface LiveClientInfo {
  /** Cuenta conectada. `null` si no hay ninguna o el cliente no lo dice. */
  readonly account: string | null;
  readonly models: readonly LiveModel[];
}

export interface LiveAgent extends LiveClientInfo {
  /** Modelo confirmado por el cliente. */
  readonly model: string;
  /** Identificador para retomar la conversación en otro momento, si el cliente lo da. */
  readonly conversation: string | null;
  /** Admite mensajes a mitad de turno. */
  readonly steers: boolean;
  readonly busy: boolean;
  /** `steered` si el turno en curso lo recibe; `started` si abre uno nuevo. */
  send(text: string): Promise<'started' | 'steered'>;
  answer(permissionId: string, allow: boolean): void;
  /** Detiene el turno. El final llega como evento `turn`. */
  interrupt(): Promise<void>;
  close(): Promise<void>;
}

export type SpawnLive = (executable: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv) => ChildProcessWithoutNullStreams;

export interface LiveAgentOptions {
  executable: string;
  /** Copia del agente. */
  cwd: string;
  /** Carpeta temporal propia: las pruebas de un agente no pisan las de otro. */
  temp: string;
  /** Vacío, el predeterminado del cliente. */
  model: string;
  effort?: ModelEffort;
  /** Cómo se trabaja en equipo. Se suma a las instrucciones del cliente. */
  instructions: string;
  /** `conversation` de una sesión anterior. */
  resume?: string;
  mcp?: readonly McpRelayLaunch[];
  clientVersion: string;
  onEvent(event: LiveAgentEvent): void;
  /** Solo para pruebas. */
  spawnProcess?: SpawnLive;
}

export class LiveAgentError extends Error {
  readonly reason: LivePauseReason;
  constructor(reason: LivePauseReason, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'LiveAgentError';
    this.reason = reason;
  }
}

export type JsonObject = Record<string, unknown>;
export const object = (value: unknown): JsonObject => value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {};
export const text = (value: unknown): string => typeof value === 'string' ? value : '';
/** Una cifra del cliente. Cero si no la da. */
export const count = (value: unknown): number => typeof value === 'number' && value > 0 && value < Infinity ? value : 0;

/** Una línea legible y corta para la conversación. */
export function oneLine(value: string, limit = 240): string {
  const line = value.replace(/\s+/g, ' ').trim();
  return line.length > limit ? line.slice(0, limit - 1).trimEnd() + '…' : line;
}

// Antigravity escribe a veces `/C:/…`.
const slashes = (path: string) => path.replaceAll('\\', '/').replace(/^\/(?=[a-z]:\/)/i, '').replace(/\/+$/, '');

/** Cómo se llama en el disco un archivo que puede no existir todavía. */
function onDisk(path: string): string | null {
  for (let at = path; at.includes('/'); at = at.slice(0, at.lastIndexOf('/'))) {
    try { return slashes(realpathSync.native(at)) + path.slice(at.length); } catch { /* Se prueba con su carpeta. */ }
  }
  return null;
}

/**
 * La ruta como la ve la persona: relativa a la copia, o completa si está fuera. Con su nombre en el disco: `GIT~1` es
 * `.git`, y un acceso puede llevar a una carpeta que no es de la copia.
 */
export function shownPath(cwd: string, path: string): string {
  const root = slashes(cwd), full = slashes(path);
  const under = (base: string, value: string) => (value + '/').toLowerCase().startsWith(base.toLowerCase() + '/') ? value.slice(base.length + 1) || '.' : null;
  const written = under(root, full);
  if (written === null) return full;
  const home = onDisk(root), real = home && onDisk(full);
  return real ? under(home, real) ?? real : written;
}

/** Separa una orden escrita con comillas de estilo POSIX, como la entregan los clientes. `null` si no cierra. */
function splitWords(command: string): string[] | null {
  const words: string[] = [];
  let word = '', open = false;
  for (let i = 0; i < command.length; i++) {
    const char = command[i]!;
    if (/\s/.test(char)) { if (open) words.push(word); word = ''; open = false; continue; }
    open = true;
    if (char === "'" || char === '"') {
      for (i++; i < command.length && command[i] !== char; i++) {
        if (char === '"' && command[i] === '\\' && /["\\$`]/.test(command[i + 1] ?? '')) i++;
        word += command[i];
      }
      if (i >= command.length) return null;
    } else word += char;
  }
  if (open) words.push(word);
  return words;
}

/** Qué se busca y dónde. La carpeta va a la vista: con otra, la misma búsqueda es otra petición. */
export function shownSearch(cwd: string, pattern: string, path: string): string {
  const place = path && shownPath(cwd, path);
  if (!place || place === '.') return pattern;
  return pattern ? `${pattern} (${place})` : place;
}

/** Los intérpretes donde los instala Windows, PowerShell o Git. En otra carpeta podría ser un programa escrito por el agente. */
const shells = new RegExp('^(?:(?:[a-z]:/(?:' + [
  'windows/(?:system32|syswow64|sysnative)(?:/windowspowershell/v1\\.0)?', 'program files(?: \\(x86\\))?/powershell/[\\w-]+', 'program files/windowsapps/microsoft\\.powershell[\\w.-]*',
  '(?:program files(?: \\(x86\\))?|users/[^/]+/appdata/local/programs)/git/(?:usr/)?bin', 'users/[^/]+/appdata/local/microsoft/windowsapps',
].join('|') + ')|(?:/usr)?/bin)/)?(?:pwsh|powershell|cmd|bash)(?:\\.exe)?$', 'i');

/** Quita lo que añade el cliente para llegar a la copia o abrir su intérprete. Lo demás se muestra entero. */
export function shownCommand(cwd: string, command: string): string {
  let shown = command.trim();
  if (/^["']?[^"']*(?:pwsh|powershell|cmd|bash)(?:\.exe)?["']?\s/i.test(shown)) {
    const words = splitWords(shown);
    const at = words?.findIndex((word, i) => i > 0 && !/^-(?:noprofile|nologo|noninteractive)$/i.test(word)) ?? -1;
    if (words && at === words.length - 2 && /^(?:-command|-lc|-c|\/c)$/i.test(words[at]!) && shells.test(words[0]!.replaceAll('\\', '/'))) shown = words[at + 1]!.trim();
  }
  const moved = /^cd\s+(?:"([^"]+)"|'([^']+)'|(\S+))\s*&&\s*([\s\S]+)$/.exec(shown);
  return moved && shownPath(cwd, moved[1] ?? moved[2] ?? moved[3]!) === '.' ? moved[4]!.trim() : shown;
}

export function resetTime(value: unknown): string | undefined {
  const date = typeof value === 'number' ? new Date(value < 1e12 ? value * 1000 : value) : typeof value === 'string' && value ? new Date(value) : null;
  return date && Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

/** Carpeta temporal propia. Lo último evita que `cmd` ejecute un programa de la copia con el nombre de una orden conocida. */
export const liveTempEnv = (temp: string) => ({ TEMP: temp, TMP: temp, TMPDIR: temp, NoDefaultCurrentDirectoryInExePath: '1' });
