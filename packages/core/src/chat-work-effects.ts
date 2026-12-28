import { spawn } from 'node:child_process';
import {
  linkSync, lstatSync, mkdtempSync, renameSync, rmdirSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { findOutboundPrivateData } from './outbound-privacy.ts';
import {
  assertCanonicalProjectPath, assertNoSymlinkSegments, buildCleanChildEnv, hashAndReadBoundedFileByFd,
  isLocalAbsolutePath, isPathWithinRoot, isSensitiveProjectPath, validateNativeExecutable, writeBytesAtomic,
} from './security-primitives.ts';
import { findUserNode, NODE_NOT_FOUND } from './user-node.ts';

/** Only reviewed messages and bounded, filtered output can reach Chat. */
export class WorkEffectError extends Error {}

export type WorkEffect = { kind: 'write' | 'check' | 'test' | 'json'; path: string; content?: string };

const MAX_BYTES = 48 * 1024;
const OUTPUT_BYTES = 8 * 1024;
const HIDDEN_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069]/u;
const TEXT_FILE = /\.(?:[cm]?[jt]sx?|jsonc?|mdx?|txt|csv|tsv|html?|css|less|s[ac]ss|vue|svelte|astro|xml|toml|ya?ml|sql|py|java|go|rs|rb|php|c|cpp|cs|h|hpp|swift|kt)$/i;
const PRIVATE_NAME = /(?:^|[._ -])(?:arconte|agents|claude|gemini|codex|auth|oauth|credentials?|profiles?|perfil(?:es)?|secrets?|tokens?|sessions?|cookies?|login|passwords?|passwd|keystore|keys?|claves?|private|id_rsa|id_ed25519|env|lock|shrinkwrap|node_modules)(?:[._ -]|$)/i;
const RESERVED = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$) *(?:\.|$)/i;
const CHANGED = 'La ruta o el contenido cambiaron. Vuelve a revisar la propuesta.';
const INVALID = 'Elige un archivo de texto local permitido, sin enlaces y dentro del proyecto.';
const INCOMPATIBLE = 'Se requiere Node.js 25 o posterior con control de permisos y red desactivada.';

function validateText(text: string) {
  if (typeof text !== 'string' || text.length > MAX_BYTES || Buffer.byteLength(text) > MAX_BYTES ||
      !text.isWellFormed() || HIDDEN_TEXT.test(text)) throw new WorkEffectError('Se requiere texto UTF-8 de hasta 48 KiB sin controles ocultos.');
  if (findOutboundPrivateData([{ source: 'chat', text }]).length) {
    throw new WorkEffectError('Se detectaron posibles datos privados. Elige otro archivo o retira esos datos.');
  }
}

/** Match projectPath's two separators, and case-insensitive paths on Windows. */
export function workSourceKey(path: string) {
  const normalized = path.replaceAll('\\', '/');
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function projectPath(root: string, path: string) {
  if (!isLocalAbsolutePath(root) || root.split(/[/\\]/).some(part => part === '..' || part === '.') ||
      typeof path !== 'string' || path.length > 512 || !path.isWellFormed() ||
      !TEXT_FILE.test(path) || HIDDEN_TEXT.test(path) || isSensitiveProjectPath(path) ||
      /[<>:"|?*~\t\r\n]/.test(path)) throw new WorkEffectError(INVALID);
  const parts = path.split(/[/\\]/);
  if (parts.some(part => !part || part !== part.trim() || part.startsWith('.') || part.endsWith('.') ||
      RESERVED.test(part) || PRIVATE_NAME.test(part.replace(/([a-z])([A-Z])/g, '$1-$2')) ||
      /(?:api|private)keys?|(?:auth|access|refresh)tokens?/i.test(part))) throw new WorkEffectError(INVALID);
  validateText(path);
  const target = join(root, ...parts);
  // An application or agent profile must not become a project by selecting a nested folder.
  if (/(?:^|[\\/])\.(?:arconte|ssh|gnupg|aws|git|codex|claude|gemini|agents|config)(?:[\\/]|$)|[\\/]AppData[\\/](?:Local|Roaming)[\\/]ARCONTE(?:[-\\/]|$)/i.test(root)) {
    throw new WorkEffectError(INVALID);
  }
  return target;
}

function identity(path: string, directory: boolean) {
  const st = lstatSync(path, { bigint: true });
  if (!st.ino || (directory ? !st.isDirectory() : !st.isFile() || st.nlink !== 1n)) throw new WorkEffectError(INVALID);
  return directory ? [st.dev, st.ino].join('/') : [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join('/');
}

function snapshot(root: string, target: string, newOnly = false) {
  try {
    assertNoSymlinkSegments(root);
    assertNoSymlinkSegments(target, { allowMissingSuffix: true });
    assertCanonicalProjectPath(root, target);
    const location = identity(root, true) + ':' + identity(dirname(target), true);
    if (!lstatSync(target, { throwIfNoEntry: false })) return { seal: location, bytes: null };
    if (newOnly) throw new WorkEffectError('El destino ya existe.');
    const fileId = identity(target, false);
    const { content, sha256 } = hashAndReadBoundedFileByFd(target, MAX_BYTES, { projectRoot: root });
    if (fileId !== identity(target, false)) throw new WorkEffectError(CHANGED);
    return { seal: location + ':' + fileId + ':' + sha256, bytes: content };
  } catch {
    // Avoid exposing local usernames and absolute paths in IPC and history.
    throw new WorkEffectError('No se pudo comprobar el archivo. Revisa la ruta, los enlaces y el límite de 48 KiB.');
  }
}

function capture(root: string, path: string, create: boolean, newOnly = false) {
  const target = projectPath(root, path);
  const { seal, bytes } = snapshot(root, target, newOnly);
  if (!bytes && !create) throw new WorkEffectError('El archivo no existe.');
  const before = bytes ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) : null;
  if (before !== null) validateText(before);
  const verify = () => {
    if (snapshot(root, target, newOnly).seal !== seal) throw new WorkEffectError(CHANGED);
  };
  return { target, before, verify };
}

/** Sources stay bound to their original project, directory, file identity and bytes. */
export function readWorkSource(root: string, path: string) {
  const { before, verify } = capture(root, path, false);
  return { content: before!, verify };
}

function save(target: string, content: string, create: boolean, verify: () => void) {
  try {
    writeBytesAtomic(target, content, {
      replaceFile(temporary, destination) {
        // The atomic helper has fsynced its sibling. Repeat on every attempted publication.
        verify();
        if (create) {
          // Create-if-absent even if another writer appears after verify().
          linkSync(temporary, destination);
          unlinkSync(temporary);
        } else renameSync(temporary, destination);
      },
    });
  } catch {
    throw new WorkEffectError('No se pudo confirmar el guardado. Comprueba el archivo antes de volver a intentarlo.');
  }
}

function nodeFor(root: string) {
  const node = findUserNode();
  if (!node) throw new WorkEffectError(NODE_NOT_FOUND);
  if (!validateNativeExecutable(node, process.platform === 'win32' ? 'node.exe' : 'node') ||
      isPathWithinRoot(root, node)) throw new WorkEffectError(INCOMPATIBLE);
  return { path: node, id: identity(node, false) };
}

function message(output: Buffer, cwd: string) {
  const text = stripVTControlCharacters(output.toString('utf8'))
    .replaceAll(cwd, '[temporal]').replaceAll(cwd.replaceAll('\\', '/'), '[temporal]').trim();
  return HIDDEN_TEXT.test(text) || findOutboundPrivateData([{ source: 'Node', text }]).length
    ? '[Salida omitida por privacidad]' : text;
}

// Only for trusted, individually reviewed code. Node permissions limit accidental effects,
// not hostile programs. No shell, inherited runtime flags, project modules or other sources.
async function executeNode(node: string, cwd: string, file: string, test: boolean, signal: AbortSignal) {
  // An older runtime that cannot enforce network permissions rejects --no-allow-net.
  const args = [
    '--permission', '--no-allow-net', '--no-addons', '--no-global-search-paths', '--max-old-space-size=96',
    '--disallow-code-generation-from-strings', '--allow-fs-read=' + join(cwd, file),
    ...(test ? ['--test', '--test-isolation=none', '--test-reporter=tap'] : ['--check']),
    './' + file,
  ];
  const child = spawn(node, args, {
    shell: false, cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    // libuv on Windows restores these variables from the parent when omitted.
    // Node also propagates its coverage directory unless explicitly overridden.
    env: buildCleanChildEnv({
      allowedKeys: ['SystemRoot', 'WINDIR'],
      extraEnv: {
        PATH: '', USERPROFILE: '', USERDOMAIN: '', USERNAME: '', LOGONSERVER: '',
        HOMEDRIVE: '', HOMEPATH: '', TEMP: '', NODE_V8_COVERAGE: '',
      },
    }),
  });
  return new Promise<string>((resolve, reject) => {
    let cause: string | null = null;
    const chunks: Buffer[] = [];
    let length = 0;
    const stop = (reason: string) => {
      if (cause) return;
      cause = reason;
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    };
    const cancel = () => stop('Ejecución cancelada.');
    const timer = setTimeout(() => stop('Node superó el límite de 10 segundos.'), 10_000);
    signal.addEventListener('abort', cancel, { once: true });
    const captureOutput = (chunk: Buffer) => {
      if (cause) return;
      length += chunk.length;
      if (length > OUTPUT_BYTES) return stop('Node superó el límite de salida de 8 KiB.');
      chunks.push(chunk);
    };
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', captureOutput);
      stream.once('error', () => stop('Se perdió la salida de Node.js.'));
    }
    child.once('error', () => { cause ??= 'No se pudo iniciar o detener Node.js.'; });
    child.once('close', code => {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      if (cause) return reject(new WorkEffectError(cause));
      if (code === 9) return reject(new WorkEffectError(INCOMPATIBLE));
      const output = message(Buffer.concat(chunks), cwd);
      if (code !== 0) return reject(new WorkEffectError('Node no completó la comprobación.\n' + output));
      resolve(test ? 'Prueba finalizada con código 0.\n' + output : 'Sintaxis JavaScript válida.');
    });
  });
}

async function runCopy(node: string, extension: string, text: string, test: boolean, signal: AbortSignal, verify: () => void) {
  const base = tmpdir();
  if (!isLocalAbsolutePath(base) || /[*?]/.test(base)) throw new WorkEffectError(INVALID);
  assertNoSymlinkSegments(base);
  const cwd = mkdtempSync(join(base, 'arconte-chat-'));
  const file = 'entrada' + extension;
  const path = join(cwd, file);
  const dirId = identity(cwd, true);
  let fileId: string | undefined;
  try {
    writeFileSync(path, text, { mode: 0o600, flag: 'wx' });
    fileId = identity(path, false);
    verify();
    const staged = hashAndReadBoundedFileByFd(path, MAX_BYTES, { projectRoot: cwd });
    if (!staged.content.equals(Buffer.from(text)) || identity(path, false) !== fileId ||
        identity(cwd, true) !== dirId) throw new WorkEffectError(CHANGED);
    signal.throwIfAborted();
    return await executeNode(node, cwd, file, test, signal);
  } finally {
    // Do not recursively remove a directory that can contain unrecognized objects.
    assertNoSymlinkSegments(cwd);
    if (identity(cwd, true) !== dirId) throw new WorkEffectError(CHANGED);
    if (fileId) {
      if (identity(path, false) !== fileId) throw new WorkEffectError(CHANGED);
      unlinkSync(path);
    }
    rmdirSync(cwd);
  }
}

/** Main retains the prepared operation. A renderer decision cannot provide new paths or code. */
export function prepareWorkEffect(root: string, effect: WorkEffect, newOnly = false) {
  const { kind, path, content } = effect;
  if (!['write', 'check', 'test', 'json'].includes(kind)) throw new WorkEffectError('Operación no admitida.');
  if (kind === 'write') {
    if (typeof content !== 'string') throw new WorkEffectError('Falta el contenido propuesto.');
    validateText(content);
  } else if (content !== undefined) throw new WorkEffectError('La comprobación solo admite un archivo existente.');
  if (kind === 'json' && !/\.json$/i.test(path)) throw new WorkEffectError('Selecciona un archivo JSON.');
  const needsNode = kind === 'check' || kind === 'test';
  if (needsNode && !/\.[cm]?js$/i.test(path)) throw new WorkEffectError('Selecciona un archivo JS, MJS o CJS.');
  const { before, target, verify: verifyFile } = capture(root, path, kind === 'write', newOnly);
  const node = needsNode ? nodeFor(root) : null;
  const verify = () => {
    verifyFile();
    if (node) {
      const now = nodeFor(root);
      if (now.path !== node.path || now.id !== node.id) throw new WorkEffectError('Cambió Node.js. Revisa la operación.');
    }
  };
  let used = false;
  return {
    before, verify,
    async apply(signal: AbortSignal): Promise<string> {
      if (used) throw new WorkEffectError('Esta autorización ya se utilizó.');
      used = true;
      signal.throwIfAborted();
      verify();
      if (kind === 'write') {
        save(target, content!, before === null, verify);
        return before === null ? 'Archivo creado.' : 'Archivo actualizado.';
      }
      if (kind === 'json') {
        try { JSON.parse(before!.replace(/^\uFEFF/, '')); } catch { throw new WorkEffectError('El archivo contiene JSON inválido.'); }
        return 'JSON válido.';
      }
      let output: string;
      try {
        output = await runCopy(node!.path, extname(path).toLowerCase(), before!, kind === 'test', signal, verify);
      } catch (error) {
        if (error && typeof error === 'object' && ('path' in error || 'syscall' in error)) {
          throw new WorkEffectError('No se pudo preparar o retirar la copia temporal de Node.js.');
        }
        throw error;
      }
      signal.throwIfAborted();
      verify();
      return output;
    },
  };
}
