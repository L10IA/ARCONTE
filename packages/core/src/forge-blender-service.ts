import { spawn } from 'node:child_process';
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, type BigIntStats } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { constants as osConstants, setPriority } from 'node:os';
import { basename, isAbsolute, join } from 'node:path';
import { inspectImageBuffer } from './image-capability.ts';
import {
  blenderLinkedFileMessage, blenderNetworkReferenceMessage, blenderOslMessage, blenderPreflightMessages, inspectBlendReferences,
} from './forge-blend-references.ts';
import { assertSafeForgePath } from './forge-paths.ts';
import { assertNoSymlinkSegments, ensurePlainDirectory, readBoundedFileByFd } from './security-primitives.ts';

const maxSceneBytes = 512n * 1024n * 1024n;
const maxRenderBytes = 32 * 1024 * 1024;
const maxRenderEdge = 1920;

// Este script es fijo. El preflight ya comprobó las bibliotecas antes de que Blender las abriera.
// Una ruta local empieza por una letra de unidad o por una barra. Dos o más caracteres sin barras ni llaves antes de
// los dos puntos son un protocolo (`https:`, `file:`, o los de FFmpeg como `subfile,,…:` y `concat:`) y se rechazan.
// OSL ejecuta código de la escena que puede abrir archivos con `texture()` al renderizar, con rutas que no aparecen
// en `blend_paths`: se rechazan el sombreado OSL y la cámara personalizada, que siempre es OSL. También se rechazan,
// como en el preflight, las listas HLS y las cachés que no son Alembic, porque abren otros archivos.
const renderScript = `
import bpy
import os
import pathlib
import re
import stat
import sys

output, frame, limit, blocked, network_drives = sys.argv[sys.argv.index('--') + 1:]

def reject_path(suffix=''):
    with open(blocked + suffix, 'x', encoding='utf8'):
        pass
    raise RuntimeError('Escena no admitida')

if any(getattr(getattr(item, 'cycles', None), 'shading_system', False) for item in bpy.data.scenes):
    reject_path('-osl')
if any(camera.type == 'CUSTOM' for camera in bpy.data.cameras):
    reject_path('-osl')

def opened_name(path):
    return path.rstrip('. ').lower()

for cache in bpy.data.cache_files:
    for path in [cache.filepath] + [layer.filepath for layer in cache.layers]:
        if path and not opened_name(path).endswith('.abc'):
            reject_path('-linked')

for filepath in bpy.utils.blend_paths(absolute=True, packed=False, local=False):
    if not filepath:
        continue
    normalized = filepath.replace(chr(92), '/')
    if normalized.startswith('//') or re.match(r'^[^/:{]{2,}:', normalized):
        reject_path()
    if opened_name(filepath).endswith(('.m3u8', '.m3u', '.hls', '.mpd')):
        reject_path('-linked')
    local = pathlib.Path(os.path.abspath(filepath))
    if local.drive.rstrip(':').upper() in set(network_drives.upper()):
        reject_path()
    cursor = pathlib.Path(local.anchor)
    for part in local.parts[1:]:
        cursor = cursor / part
        try:
            item = os.lstat(cursor)
        except FileNotFoundError:
            break
        tag = getattr(item, 'st_reparse_tag', None)
        if stat.S_ISLNK(item.st_mode) or tag in (0xA0000003, 0xA000000C):
            reject_path()

scene = bpy.context.scene
render = scene.render
limit = int(limit)
edge = max(render.resolution_x, render.resolution_y)
if edge * render.resolution_percentage > limit * 100:
    render.resolution_x = max(4, render.resolution_x * limit // edge)
    render.resolution_y = max(4, render.resolution_y * limit // edge)
    render.resolution_percentage = 100

# Conservar la composición, evitando destinos de escritura definidos en la escena.
groups = list(bpy.data.node_groups)
for item in bpy.data.scenes:
    tree = getattr(item, 'compositing_node_group', None) or getattr(item, 'node_tree', None)
    if tree is not None:
        groups.append(tree)
    if getattr(item.render, 'use_freestyle', False):
        if any(layer.freestyle_settings.mode == 'SCRIPT' for layer in item.view_layers):
            item.render.use_freestyle = False
for tree in groups:
    for node in tree.nodes:
        if node.bl_idname == 'CompositorNodeOutputFile':
            node.mute = True

render.threads_mode = 'FIXED'
render.threads = 4
render.use_multiview = False
render.use_file_extension = False
render.image_settings.file_format = 'PNG'
render.image_settings.color_mode = 'RGBA'
render.image_settings.color_depth = '8'
render.filepath = output
scene.frame_set(int(frame))
bpy.ops.render.render(write_still=True)
`;

export interface ForgeBlenderScene {
  path: string;
  name: string;
  identity: BigIntStats;
}

function installCandidates(): string[] {
  if (process.platform === 'darwin') return ['/Applications/Blender.app/Contents/MacOS/Blender'];
  if (process.platform !== 'win32') return ['/usr/bin/blender', '/usr/local/bin/blender'];

  const roots = new Set([process.env.ProgramW6432, process.env.ProgramFiles]);
  const versions = new Intl.Collator('en', { numeric: true });
  const candidates: string[] = [];
  for (const root of roots) {
    if (!root || !isAbsolute(root)) continue;
    const directory = join(root, 'Blender Foundation');
    try {
      assertNoSymlinkSegments(directory);
      const names = readdirSync(directory, { withFileTypes: true })
        .filter(entry => entry.isDirectory() && /^Blender \d+(?:\.\d+){1,2}$/.test(entry.name))
        .map(entry => entry.name).sort((a, b) => versions.compare(b, a));
      candidates.push(...names.map(name => join(directory, name, 'blender.exe')));
    } catch {
      // Una ruta de instalación inexistente o enlazada no es candidata.
    }
  }
  return candidates;
}

export function findInstalledBlender(): string | undefined {
  return installCandidates().find(file => {
    try {
      assertNoSymlinkSegments(file);
      return lstatSync(file).isFile();
    } catch {
      return false;
    }
  });
}

function localEnvironment(directory: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { BLENDER_USER_RESOURCES: directory, TMP: directory, TEMP: directory, TMPDIR: directory };
  if (process.platform === 'win32') {
    env.SystemRoot = process.env.SystemRoot;
    env.WINDIR = process.env.WINDIR;
  }
  return env;
}

class BlenderRenderTimeout extends Error {}

function verifyLocalScene(references: { verifyUnchanged(): void }) {
  try {
    references.verifyUnchanged();
  } catch {
    throw new Error('La escena o una biblioteca de Blender cambió. Abre la escena otra vez antes de renderizar.');
  }
}

function runBlender(executable: string, args: string[], directory: string, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd: directory, env: localEnvironment(directory), stdio: 'ignore', windowsHide: true,
    });
    child.once('spawn', () => {
      try {
        if (child.pid) setPriority(child.pid, osConstants.priority.PRIORITY_BELOW_NORMAL);
      } catch {
        // Algunos sistemas no permiten cambiar la prioridad de un proceso.
      }
    });
    const terminate = () => { child.kill('SIGKILL'); };
    let timedOut = false;
    const deadline = setTimeout(() => {
      timedOut = true;
      terminate();
    }, 10 * 60 * 1000);
    signal.addEventListener('abort', terminate, { once: true });
    let failure: Error | undefined;
    child.once('error', error => { failure = error; });
    child.once('close', code => {
      clearTimeout(deadline);
      signal.removeEventListener('abort', terminate);
      if (timedOut) reject(new BlenderRenderTimeout());
      else if (code === 0 && !failure && !signal.aborted) resolve();
      else reject(failure ?? new Error('Blender terminó sin completar el render.'));
    });
  });
}

function verifyBlendHeader(path: string, identity: BigIntStats) {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const current = fstatSync(fd, { bigint: true });
    if (!current.isFile() || current.nlink !== 1n || current.dev !== identity.dev || current.ino !== identity.ino
        || current.size !== identity.size || current.mtimeNs !== identity.mtimeNs) throw new Error('La escena cambió.');
    const prefix = Buffer.alloc(12);
    if (readSync(fd, prefix, 0, prefix.length, 0) !== prefix.length) throw new Error('Cabecera de escena incompleta.');
    // Blender admite sus archivos sin comprimir, con gzip antiguo o con Zstandard.
    const plain = prefix.toString('ascii', 0, 7) === 'BLENDER';
    const compressed = prefix.readUInt32BE(0) === 0x28b52ffd || prefix.readUInt16BE(0) === 0x1f8b;
    if (!plain && !compressed) throw new Error('Cabecera de escena desconocida.');
  } finally {
    closeSync(fd);
  }
}

export class ForgeBlenderService {
  private readonly dataRoot: string;

  constructor(dataRoot: string) {
    this.dataRoot = dataRoot;
  }

  openScene(file: string): ForgeBlenderScene {
    try {
      const path = assertSafeForgePath(file, { mustExist: true, allowedExtensions: ['.blend'] });
      const identity = lstatSync(path, { bigint: true });
      if (!identity.isFile() || identity.nlink !== 1n || !identity.ino || identity.size < 12n || identity.size > maxSceneBytes) {
        throw new Error('Escena fuera del límite.');
      }
      verifyBlendHeader(path, identity);
      return { path, name: basename(path).slice(0, 120), identity };
    } catch {
      throw new Error('Elige un archivo .blend local de hasta 512 MB.');
    }
  }

  private verifySceneIdentity(scene: ForgeBlenderScene) {
    const { identity: selected } = scene;
    try {
      const current = this.openScene(scene.path).identity;
      if (current.dev === selected.dev && current.ino === selected.ino && current.mtimeNs === selected.mtimeNs && current.size === selected.size) return;
    } catch {
      // Una escena que dejó de ser accesible tampoco coincide con la elegida.
    }
    throw new Error('La escena cambió. Ábrela otra vez antes de renderizar.');
  }

  async renderFrame(scene: ForgeBlenderScene, frame: number, signal: AbortSignal): Promise<Buffer> {
    if (!Number.isInteger(frame) || frame < -1048574 || frame > 1048574) throw new Error('El fotograma está fuera del rango de Blender.');
    signal.throwIfAborted();
    const executable = findInstalledBlender();
    if (!executable) throw new Error('No se encontró Blender en la carpeta de instalación del sistema.');
    this.verifySceneIdentity(scene);
    let references: Awaited<ReturnType<typeof inspectBlendReferences>>;
    try {
      references = await inspectBlendReferences(scene.path, scene.identity, signal);
    } catch (cause) {
      if (signal.aborted) throw new Error('Render cancelado.');
      if (cause instanceof Error && blenderPreflightMessages.has(cause.message)) throw cause;
      throw new Error('No se pudo verificar que la escena y sus bibliotecas sean locales. Revisa el archivo antes de renderizar.');
    }

    const root = join(this.dataRoot, 'forge', 'blender');
    ensurePlainDirectory(root);
    const directory = await mkdtemp(join(root, 'render-'));
    const output = join(directory, 'frame.png');
    const blocked = join(directory, 'references-blocked');
    try {
      verifyLocalScene(references);
      let content: Buffer;
      try {
        await runBlender(executable, ['--background', '--factory-startup', '--disable-autoexec', '--offline-mode',
          scene.path, '--python-exit-code', '1', '--python-expr', renderScript, '--', output, String(frame), String(maxRenderEdge),
          blocked, references.networkDrives], directory, signal);
        signal.throwIfAborted();
        content = readBoundedFileByFd(output, maxRenderBytes, { projectRoot: directory });
        const image = inspectImageBuffer(content, 'frame.png');
        if (image.format !== 'png' || Math.max(image.width, image.height) > maxRenderEdge) throw new Error('PNG inválido.');
      } catch (cause) {
        if (signal.aborted) throw new Error('Render cancelado.');
        if (lstatSync(`${blocked}-osl`, { throwIfNoEntry: false })?.isFile()) throw new Error(blenderOslMessage);
        if (lstatSync(`${blocked}-linked`, { throwIfNoEntry: false })?.isFile()) throw new Error(blenderLinkedFileMessage);
        if (lstatSync(blocked, { throwIfNoEntry: false })?.isFile()) throw new Error(blenderNetworkReferenceMessage);
        if (cause instanceof BlenderRenderTimeout) throw new Error('El render agotó el plazo de 10 minutos.');
        throw new Error('Blender no pudo renderizar el fotograma. Revisa la escena y su cámara activa.');
      }
      verifyLocalScene(references);
      return content;
    } finally {
      await rm(directory, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }).catch(() => {});
    }
  }
}
