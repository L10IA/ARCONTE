import { execFile, type ExecFileOptions } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { isAbsolute, join, resolve, win32 } from 'node:path';
import type { LienzoDocument } from '../../contracts/src/lienzo.ts';
import { validateLienzoVideoTimeline } from './lienzo-video-motion.ts';
import { assertCanonicalProjectPath, assertLocalPath, assertNoSymlinkSegments, buildCleanChildEnv, ensurePlainDirectory, hashBoundedFileByFd, isPathWithinRoot, isSensitiveProjectPath, validateNativeExecutable } from './security-primitives.ts';

type ErrorCode = 'binary-missing' | 'license-denied' | 'invalid-timeline' | 'unsafe-path' | 'render-failed' | 'timeout';

export class ForgeFfmpegError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = 'ForgeFfmpegError';
  }
}

export type ForgeFfmpegExec = (
  file: string, args: string[], options: ExecFileOptions,
  callback: (error: (Error & { code?: string | number; killed?: boolean }) | null, stdout: string | Buffer, stderr: string | Buffer) => void,
) => unknown;

const defaultExec: ForgeFfmpegExec = (file, args, options, callback) => execFile(file, args, options, callback);
const missingMessage = 'Instala FFmpeg LGPL desde FORJA antes de exportar video.';
const timeoutMs = 120_000;

export function verifyFfmpegLgplVersionOutput(versionOutput: string): { version: string; license: 'LGPL' } {
  const match = /^ffmpeg version\s+(\S+)/im.exec(versionOutput);
  // Sin la línea «configuration:» no hay nada que demuestre que el binario se compiló sin GPL ni
  // nonfree: la ausencia de esas opciones solo cuenta si la configuración está a la vista.
  const declaresConfiguration = /^[ \t]*configuration:/im.test(versionOutput);
  if (!match || !declaresConfiguration || /--enable-(?:gpl|nonfree)\b/i.test(versionOutput)) {
    throw new ForgeFfmpegError('license-denied', 'La licencia de FFmpeg no cumple los requisitos LGPL.');
  }
  return { version: match[1]!, license: 'LGPL' };
}

// Entorno mínimo para el binario de FFmpeg que aporta el usuario: solo lo que Windows necesita para
// arrancar un proceso y la carpeta temporal. Sin esto heredaba el entorno completo del proceso
// principal, con sus credenciales y rutas, igual que evitan los lanzadores de Blender y VBoxManage.
const FFMPEG_ENV_KEYS = ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR'] as const;

function ffmpegChildEnv(): NodeJS.ProcessEnv {
  return buildCleanChildEnv({ allowedKeys: FFMPEG_ENV_KEYS });
}

function run(file: string, args: string[], execImpl: ForgeFfmpegExec, signal?: AbortSignal): Promise<string> {
  return new Promise((resolveRun, reject) => {
    if (signal?.aborted) {
      reject(new ForgeFfmpegError('render-failed', 'La ejecución de FFmpeg fue cancelada.'));
      return;
    }
    try {
      execImpl(file, args, { shell: false, timeout: timeoutMs, signal, maxBuffer: 1024 * 1024, windowsHide: true, env: ffmpegChildEnv() }, (error, stdout) => {
        if (error) {
          const timedOut = !signal?.aborted && (error.killed || error.code === 'ETIMEDOUT');
          reject(new ForgeFfmpegError(timedOut ? 'timeout' : 'render-failed', timedOut ? 'FFmpeg agotó el tiempo disponible.' : 'Falló la ejecución de FFmpeg.'));
        } else resolveRun(String(stdout));
      });
    } catch {
      reject(new ForgeFfmpegError('render-failed', 'No se pudo ejecutar FFmpeg.'));
    }
  });
}

export async function verifyFfmpegLgplBinary(binaryPath: string, execImpl: ForgeFfmpegExec = defaultExec): Promise<{ version: string; license: 'LGPL' }> {
  return verifyFfmpegLgplVersionOutput(await run(binaryPath, ['-version'], execImpl));
}

export function resolveForgeFfmpegPath(dataRoot: string, env: NodeJS.ProcessEnv = process.env): string {
  const explicit = validateNativeExecutable(env.ARCONTE_FORGE_FFMPEG_PATH);
  if (explicit) return explicit;
  const standard = validateNativeExecutable(join(dataRoot, 'forge', 'tools', 'ffmpeg-lgpl', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'));
  if (standard) return standard;
  throw new ForgeFfmpegError('binary-missing', missingMessage);
}

function unsafe(message = 'La ruta de video no es segura.'): never {
  throw new ForgeFfmpegError('unsafe-path', message);
}

function bounded(value: number | undefined, fallback: number, min: number, max: number, even = false): number {
  const clamped = Math.min(max, Math.max(min, Number.isFinite(value) ? value! : fallback));
  return even ? Math.floor(clamped / 2) * 2 : Math.floor(clamped);
}

function validateAssetPath(root: string, value: string): void {
  if (!value || /[\x00-\x1f\x7f:]/.test(value) || isAbsolute(value) || win32.isAbsolute(value) ||
      value.split(/[/\\]/).some(part => part === '..') || isSensitiveProjectPath(value)) unsafe();
  try {
    const target = resolve(root, value.replace(/[/\\]/g, '/'));
    assertNoSymlinkSegments(target, { allowMissingSuffix: true });
    if (!isPathWithinRoot(root, target)) unsafe();
    assertCanonicalProjectPath(root, target);
  } catch { unsafe(); }
}

export function buildLienzoFfmpegRenderPlan(doc: LienzoDocument, options: { projectRoot: string; format: 'mp4' | 'webm'; width?: number; height?: number; fps?: number }) {
  const fps = bounded(options.fps, 30, 1, 60);
  const width = bounded(options.width, 1920, 320, 1920, true);
  const height = bounded(options.height, 1080, 240, 1080, true);
  const report = validateLienzoVideoTimeline(doc, fps);
  if (!report.valid || doc.clips.some(clip => !Number.isFinite(clip.startSec) || !Number.isFinite(clip.durationSec) || clip.startSec < 0 || clip.durationSec <= 0)) {
    throw new ForgeFfmpegError('invalid-timeline', 'La línea de tiempo no es válida.');
  }
  const durationSec = Math.max(0.5, Math.min(600, report.durationSec));
  if (!/^[a-zA-Z0-9_-]+$/.test(doc.id) || !Number.isSafeInteger(doc.revision) || doc.revision < 0 || !['mp4', 'webm'].includes(options.format)) unsafe();
  let root: string;
  try {
    assertLocalPath(options.projectRoot);
    assertNoSymlinkSegments(options.projectRoot);
    root = resolve(options.projectRoot);
    if (!lstatSync(root).isDirectory()) unsafe();
  } catch { return unsafe(); }
  for (const clip of doc.clips) if (clip.assetRelativePath !== undefined) validateAssetPath(root, clip.assetRelativePath);
  const relativePath = `assets/lienzo/renders/lienzo-${doc.id}-r${doc.revision}.${options.format}`;
  const outputPath = join(root, ...relativePath.split('/'));
  try {
    assertNoSymlinkSegments(outputPath, { allowMissingSuffix: true });
    if (!isPathWithinRoot(root, outputPath)) unsafe();
    assertCanonicalProjectPath(root, outputPath);
    const existing = lstatSync(outputPath, { throwIfNoEntry: false });
    if (existing && (!existing.isFile() || existing.nlink !== 1)) unsafe();
  } catch { return unsafe(); }
  const args = ['-y', '-nostdin', '-protocol_whitelist', 'file', '-f', 'lavfi', '-i',
    `color=c=0x1e1d1a:s=${width}x${height}:d=${durationSec}:r=${fps}`,
    '-c:v', options.format === 'mp4' ? 'mpeg4' : 'libvpx', '-pix_fmt', 'yuv420p', outputPath];
  return { relativePath, outputPath, args, format: options.format, width, height, fps, durationSec };
}

export async function renderLienzoVideoWithFfmpeg(options: {
  dataRoot: string; projectRoot: string; doc: LienzoDocument; format: 'mp4' | 'webm'; width?: number; height?: number; fps?: number;
  binaryPath?: string; signal?: AbortSignal; execImpl?: ForgeFfmpegExec;
}) {
  const plan = buildLienzoFfmpegRenderPlan(options.doc, options);
  const binary = options.binaryPath === undefined ? resolveForgeFfmpegPath(options.dataRoot) : validateNativeExecutable(options.binaryPath);
  if (!binary) throw new ForgeFfmpegError('binary-missing', missingMessage);
  const execImpl = options.execImpl ?? defaultExec;
  const version = verifyFfmpegLgplVersionOutput(await run(binary, ['-version'], execImpl, options.signal));
  try {
    const dir = join(resolve(options.projectRoot), 'assets', 'lienzo', 'renders');
    ensurePlainDirectory(dir);
    assertNoSymlinkSegments(dir);
    assertNoSymlinkSegments(plan.outputPath, { allowMissingSuffix: true });
    if (!isPathWithinRoot(resolve(options.projectRoot), plan.outputPath)) unsafe();
  } catch { unsafe(); }
  await run(binary, plan.args, execImpl, options.signal);
  try {
    assertNoSymlinkSegments(plan.outputPath);
    const { size, sha256 } = hashBoundedFileByFd(plan.outputPath, 256 * 1024 * 1024, { projectRoot: resolve(options.projectRoot) });
    return { relativePath: plan.relativePath, sha256, sizeBytes: size, format: plan.format, width: plan.width, height: plan.height, fps: plan.fps, durationSec: plan.durationSec, license: version.license, ffmpegVersion: version.version };
  } catch {
    throw new ForgeFfmpegError('render-failed', 'No se pudo verificar el archivo renderizado.');
  }
}
