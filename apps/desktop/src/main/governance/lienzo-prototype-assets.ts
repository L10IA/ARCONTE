import { resolve } from 'node:path';
import type { PrototypeContent, PrototypeStudio } from '../../../../../packages/contracts/src/lienzo-prototype.ts';
import type { VisualImageAsset } from '../../../../../packages/contracts/src/visual-studio.ts';
import { inspectImageBuffer } from '../../../../../packages/core/src/image-capability.ts';
import { validatePrototypeContent } from '../../../../../packages/core/src/lienzo-prototype-store.ts';
import {
  assertCanonicalProjectPath, isSensitiveProjectPath, readBoundedFileByFd,
} from '../../../../../packages/core/src/security-primitives.ts';
import { checkedIpcRecord } from './ipc-input.ts';

type Reference = { path: string; sha: string };
type ReadStudio = (projectId: string) => Promise<PrototypeStudio>;
type Asset = Pick<VisualImageAsset, 'projectId' | 'relativePath' | 'currentSha256'>;
type Raster = ReturnType<typeof inspectImageBuffer>;

export interface PrototypeMedia {
  root: (projectId: string) => string | null;
  gallery: (projectId: string) => Promise<readonly Asset[]>;
  thumbnail: (bytes: Buffer, info: Raster) => Buffer | null;
}

const MiB = 1024 * 1024;
function references(content: PrototypeContent) {
  const result = new Map<string, Reference>();
  const { brand } = content;
  if (brand.logoPath && brand.logoSha256) {
    result.set('logo', { path: brand.logoPath, sha: brand.logoSha256.toLowerCase() });
  }
  for (const proto of content.prototypes) {
    for (const screen of proto.screens) {
      for (const item of screen.elements) {
        if (item.imagePath && item.imageSha256) {
          result.set(JSON.stringify([proto.id, screen.id, item.id]), { path: item.imagePath, sha: item.imageSha256.toLowerCase() });
        }
      }
    }
  }
  return result;
}

// La galería identifica el activo. Se comprueba también la huella de los mismos
// bytes que se reducen, ya que el archivo pudo cambiar sin actualizar el índice.
async function reader(projectId: string, media?: PrototypeMedia) {
  if (!media) throw new Error('La galería del proyecto no está disponible.');
  const assets = await media.gallery(projectId);
  const root = media.root(projectId);
  if (!root) throw new Error('El proyecto necesita una carpeta local para mostrar imágenes.');
  let remaining = 32 * MiB;
  return ({ path, sha }: Reference) => {
    if (!assets.some(asset => asset.projectId === projectId && asset.relativePath === path && asset.currentSha256.toLowerCase() === sha) ||
        isSensitiveProjectPath(path) || !/\.(?:png|webp|jpe?g)$/i.test(path)) return;
    assertCanonicalProjectPath(root, resolve(root, path));
    const bytes = readBoundedFileByFd(path, Math.min(8 * MiB, remaining), { projectRoot: root });
    remaining -= bytes.length;
    const info = inspectImageBuffer(bytes, path);
    if (info.sha256 !== sha || info.width * info.height > 12_000_000 || !['jpeg', 'png', 'webp'].includes(info.format)) return;
    return { bytes, info };
  };
}

function revision(input: Record<string, unknown>) {
  if (typeof input.projectId !== 'string' || !input.projectId.trim() || input.projectId.length > 1000 ||
      !Number.isSafeInteger(input.expectedRevision) || Number(input.expectedRevision) < 0) {
    throw new Error('Selecciona el proyecto y una versión válida del prototipo.');
  }
  return input.projectId;
}

function checkRevision(studio: PrototypeStudio, version: unknown) {
  if (studio.revision !== version) throw new Error('Hay otra versión de los prototipos. Vuelve a abrirlos antes de continuar.');
}

export async function verifyNewPrototypeAssets(raw: unknown, read: ReadStudio, media?: PrototypeMedia) {
  const input = checkedIpcRecord(raw, ['projectId', 'expectedRevision', 'content']);
  const projectId = revision(input);
  const content = input.content as PrototypeContent;
  validatePrototypeContent(content);
  const next = references(content);
  if (!next.size) return;
  const previous = await read(projectId);
  checkRevision(previous, input.expectedRevision);
  const old = references(previous);
  const added = new Map<string, Reference>();
  for (const [key, ref] of next) {
    const before = old.get(key);
    // Una imagen que ya faltaba no impide corregir textos ni recuperar versiones anteriores.
    if (before?.path !== ref.path || before.sha !== ref.sha) added.set(JSON.stringify(ref), ref);
  }
  if (!added.size) return;
  if (added.size > 32) throw new Error('Añade como máximo 32 imágenes distintas por edición.');
  try {
    const load = await reader(projectId, media);
    for (const ref of added.values()) {
      if (!load(ref)) throw new Error();
    }
  } catch {
    throw new Error('No se pudo verificar una imagen nueva. Elige un PNG, JPEG o WebP de la galería del proyecto. Se admiten hasta 8 MiB y 12 megapíxeles por imagen y 32 MiB por edición.');
  }
}

async function thumbnails(studio: PrototypeStudio, content: PrototypeContent, media?: PrototypeMedia) {
  const assets: Record<string, string> = Object.create(null);
  const wanted = new Map<string, { path: string; sha: string; uses: number }>();
  for (const [key, ref] of references(content)) {
    const entry = wanted.get(ref.path) ?? { ...ref, uses: 0 };
    if (entry.sha !== ref.sha) entry.sha = '';
    entry.uses += key === 'logo' ? content.prototypes[0]!.screens.length : 1;
    wanted.set(ref.path, entry);
  }
  if (!wanted.size || !media) return assets;
  const load = await reader(studio.projectId, media).catch(() => null);
  if (!load) return assets;
  let budget = 2 * MiB;
  for (const ref of [...wanted.values()].slice(0, 32)) {
    if (!ref.sha) continue;
    try {
      const source = load(ref);
      if (!source) continue;
      const png = media.thumbnail(source.bytes, source.info);
      if (!png || png.length > 256 * 1024) continue;
      const result = inspectImageBuffer(png, ref.path);
      if (result.format !== 'png' || Math.max(result.width, result.height) > 512) continue;
      const url = 'data:image/png;base64,' + png.toString('base64');
      if (url.length * ref.uses > budget) continue;
      budget -= url.length * ref.uses;
      assets[ref.path] = url;
    } catch { /* Si la versión ya no se puede verificar, se muestra el marcador sin la imagen. */ }
  }
  return assets;
}

export async function resolvePrototype(raw: unknown, preview: boolean, read: ReadStudio, media?: PrototypeMedia) {
  const input = checkedIpcRecord(raw, ['projectId', 'expectedRevision', 'prototypeId', ...(preview ? ['width'] : [])]);
  const projectId = revision(input);
  if (typeof input.prototypeId !== 'string' || (preview && input.width !== 390 && input.width !== 1120)) {
    throw new Error('Selecciona un prototipo y un tamaño de vista previa válidos.');
  }
  const studio = await read(projectId);
  checkRevision(studio, input.expectedRevision);
  const proto = studio.prototypes.find(item => item.id === input.prototypeId);
  if (!proto) throw new Error('Este prototipo ya no está en el proyecto. Vuelve a abrir la lista.');
  const assets = await thumbnails(studio, { brand: studio.brand, prototypes: [proto] }, media);
  // El catálogo es asíncrono. No entregar imágenes tras cambiar de versión o retirar el proyecto.
  checkRevision(await read(projectId), input.expectedRevision);
  const width: 390 | 1120 = input.width === 390 ? 390 : 1120;
  return { proto, brand: studio.brand, assets, width };
}
