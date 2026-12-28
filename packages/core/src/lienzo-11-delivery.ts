import { createHash } from 'node:crypto';
import { linkSync, lstatSync, renameSync, unlinkSync } from 'node:fs';
import { basename, dirname, parse, resolve } from 'node:path';
import type { BrandKit, Prototype, PrototypeStudio } from '../../contracts/src/lienzo-prototype.ts';
import { validatePrototypeContent } from './lienzo-prototype-store.ts';
import { bufferToDataUrl, inspectImageBuffer } from './image-capability.ts';
import {
  assertCanonicalProjectPath, assertNoSymlinkSegments, hashBoundedFileByFd, isLocalAbsolutePath,
  isSensitiveProjectPath, readBoundedFileByFd, writeBytesAtomic,
} from './security-primitives.ts';

const MiB = 1024 * 1024;
const maxHtml = 56 * MiB;
const hash = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
type Entry = { projectId: string; relativePath: string; currentSha256: string };
type Issue = 'missing' | 'changed' | 'conflict' | 'limit' | 'invalid' | 'omitted' | 'unused';
type Resource = { slot: string; uses: number; sha256?: string; bytes?: number; state: 'included' | Issue };
type Ref = { path: string; sha: string; row: Resource };
export type Lienzo11DeliveryRequest = {
  projectId: string; prototypeId: string; expectedRevision: number; mode: 'originals' | 'without-images';
};
export type Lienzo11DeliveryReport = {
  revision: number; prototypeId: string; mode: Lienzo11DeliveryRequest['mode'];
  screens: number; resources: Resource[]; warnings: string[];
};
type FileInfo = { name: string; bytes: number; sha256: string };
export type Lienzo11Delivery = {
  status: 'saved'; report: Lienzo11DeliveryReport; file: FileInfo; replaced: boolean;
} | {
  status: 'cancelled' | 'resources' | 'source-changed' | 'new-copy' | 'invalid' | 'unverified';
  message: string; report?: Lienzo11DeliveryReport;
};

/**
 * Solo para el proceso principal. Todos los métodos y el destino provienen del anfitrión.
 * isCurrent verifica vigencia, revisión y registro del proyecto sin ceder el turno.
 * Una ruta del solicitante nunca constituye una autorización para escribir.
 */
export type Lienzo11DeliveryHost = {
  readStudio: (projectId: string) => Promise<PrototypeStudio>;
  root: (projectId: string) => string | null;
  gallery: (projectId: string) => Promise<readonly Entry[]>;
  decode: (bytes: Buffer, info: ReturnType<typeof inspectImageBuffer>) => Promise<boolean> | boolean;
  prototypeCode: (proto: Prototype, brand: BrandKit, assets: Record<string, string>) => string;
  isCurrent: (request: Readonly<Lienzo11DeliveryRequest>) => boolean;
  chooseDestination: (report: Lienzo11DeliveryReport, output: { bytes: number; sha256: string }) => Promise<string | null>;
  confirmReplace?: (before: FileInfo, after: FileInfo) => Promise<boolean>;
  /** Requerido para reemplazar. Debe excluir escritores externos durante la publicación. */
  acquireExclusive?: (path: string) => { valid: () => boolean; release: () => void } | null;
};

function inventory(proto: Prototype, brand: BrandKit, report: Lienzo11DeliveryReport) {
  const refs = new Map<string, Ref>();
  function add(slot: string, uses: number, path?: string, sha?: string) {
    const row: Resource = { slot, uses, sha256: sha?.toLowerCase(), state: 'missing' };
    if (!path || !sha) { report.resources.push(row); return; }
    const previous = refs.get(path);
    if (previous) {
      previous.row.uses += uses;
      if (previous.sha !== sha.toLowerCase()) previous.row.state = 'conflict';
      return;
    }
    report.resources.push(row);
    refs.set(path, { path, sha: sha.toLowerCase(), row });
  }
  if (brand.logoPath) add('logo', proto.screens.length, brand.logoPath, brand.logoSha256);
  for (const screen of proto.screens) {
    for (const item of screen.elements) {
      const slot = screen.id + '/' + item.id;
      if (item.kind === 'image') add(slot, 1, item.imagePath, item.imageSha256);
      else if (item.imagePath) report.resources.push({ slot, uses: 0, state: 'unused' });
    }
  }
  return [...refs.values()];
}

function registered(assets: readonly Entry[], projectId: string, ref: Ref) {
  const matches = assets.filter(a => a.projectId === projectId && a.relativePath === ref.path);
  return matches.length === 1 && matches[0]!.currentSha256.toLowerCase() === ref.sha;
}

async function collect(
  host: Lienzo11DeliveryHost, root: string | null, id: string, refs: Ref[], assets: Record<string, string>, current: () => boolean,
) {
  if (!root || !refs.length) return;
  if (refs.length > 32) {
    for (const ref of refs) ref.row.state = 'limit';
    return;
  }
  let gallery: readonly Entry[];
  try { gallery = await host.gallery(id); } catch { return; }
  let remaining = 32 * MiB;
  let encoded = 48 * MiB;
  for (const ref of refs) {
    if (!current()) return;
    const { path, row, sha } = ref;
    if (row.state === 'conflict') continue;
    try {
      if (!registered(gallery, id, ref)) continue;
      if (isSensitiveProjectPath(path) || !/\.(?:png|webp|jpe?g)$/i.test(path)) {
        row.state = 'invalid';
        continue;
      }
      assertCanonicalProjectPath(root, resolve(root, path));
      const bytes = readBoundedFileByFd(path, Math.min(8 * MiB, remaining), { projectRoot: root });
      remaining -= bytes.length;
      if (hash(bytes) !== sha) { row.state = 'changed'; continue; }
      const info = inspectImageBuffer(bytes, path);
      const format = path.toLowerCase().split('.').at(-1);
      if (info.format !== (format === 'jpg' ? 'jpeg' : format)) { row.state = 'invalid'; continue; }
      const size = (4 * Math.ceil(bytes.length / 3) + ('data:image/' + info.format + ';base64,').length) * row.uses;
      if (info.width * info.height > 12_000_000 || size > encoded) { row.state = 'limit'; continue; }
      if (await host.decode(Buffer.from(bytes), { ...info }) !== true) { row.state = 'invalid'; continue; }
      encoded -= size;
      assets[path] = bufferToDataUrl(bytes, info.format);
      row.state = 'included';
      row.bytes = bytes.length;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      row.state = code === 'ERR_FILE_TOO_LARGE' ? 'limit' : code === 'ENOENT' ? 'missing' : 'invalid';
    }
  }
}

const changed = () => new Error('Cambió la entrega.');
function directory(path: string) {
  if (!isLocalAbsolutePath(path)) throw changed();
  assertNoSymlinkSegments(path);
  const stat = lstatSync(path, { bigint: true });
  if (!stat.isDirectory() || !stat.ino) throw changed();
  return stat.dev + '/' + stat.ino;
}
function inspectDestination(path: string) {
  if (!isLocalAbsolutePath(path) || !path.isWellFormed() || !/\.html$/i.test(path) ||
    isSensitiveProjectPath(path) || path.slice(parse(path).root.length).split(/[/\\]/).some(segment =>
      !segment || /[<>:"|?*\x00-\x1f\u202a-\u202e\u2066-\u2069]|[. ]$/.test(segment) ||
      /^(?:con|aux|prn|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$) *(?:\.|$)/i.test(segment))) throw changed();
  const folder = directory(dirname(path));
  assertNoSymlinkSegments(path, { allowMissingSuffix: true });
  assertCanonicalProjectPath(parse(path).root, path);
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!stat) return { seal: folder };
  if (!stat.isFile() || !stat.ino || stat.nlink !== 1n) throw changed();
  const { size, sha256 } = hashBoundedFileByFd(path, maxHtml);
  return {
    seal: [folder, stat.dev, stat.ino, stat.mtimeNs, sha256].join('/'),
    file: { name: basename(path), bytes: size, sha256 },
  };
}

// El adaptador de confianza genera datos locales. Detectar omisiones o sustituciones de originales.
function verifyEmbeds(html: string, proto: Prototype, refs: Ref[], assets: Record<string, string>) {
  const pages = Array.from(html.matchAll(/<section\b[^>]*?\sdata-proto-screen="([^"]+)"/g), m => m[1]);
  if (!html.startsWith('<!doctype html>') || !html.includes('<meta http-equiv="Content-Security-Policy"') ||
    !html.includes("connect-src 'none'") || !html.includes('</script>') || pages.length !== proto.screens.length ||
    proto.screens.some((screen, i) => screen.id !== pages[i])) throw changed();
  const expected = new Map<string, number>();
  for (const { path, row } of refs) {
    const uri = assets[path];
    if (uri) expected.set(uri, (expected.get(uri) ?? 0) + row.uses);
  }
  for (const match of html.matchAll(/<img\b[^>]*?\ssrc="([^"]*)"/gi)) {
    const uri = match[1]!;
    const count = expected.get(uri);
    if (!count) throw changed();
    if (count === 1) expected.delete(uri);
    else expected.set(uri, count - 1);
  }
  if (expected.size) throw changed();
}

export async function deliverLienzo11(
  input: Lienzo11DeliveryRequest, host: Lienzo11DeliveryHost,
): Promise<Lienzo11Delivery> {
  let report: Lienzo11DeliveryReport | undefined;
  let published = false;
  let choosing = false;
  const stale = () => ({
    status: 'source-changed' as const, report,
    message: 'Cambió el proyecto, la autorización o un recurso. Revisa la entrega de nuevo.',
  });
  const another = () => ({
    status: 'new-copy' as const, report,
    message: 'No se pudo asegurar el destino. Guarda una copia nueva en otra ruta local.',
  });
  const cancel = () => ({ status: 'cancelled' as const, report, message: 'Se canceló antes de guardar.' });
  try {
    const { projectId, prototypeId, expectedRevision, mode } = input;
    const req = Object.freeze({ projectId, prototypeId, expectedRevision, mode });
    if (typeof projectId !== 'string' || !projectId.trim() || typeof prototypeId !== 'string' || !prototypeId.trim() || !Number.isSafeInteger(expectedRevision) ||
      expectedRevision < 0 || !['originals', 'without-images'].includes(mode) ||
      Reflect.ownKeys(input).some(k => !Object.hasOwn(req, k))) throw changed();
    const root = host.root(projectId);
    const identity = root ? directory(root) : null;
    function current() {
      return host.isCurrent(req) === true && host.root(projectId) === root && (!root || directory(root) === identity);
    }
    if (!current()) return stale();
    const read = async () => {
      const studio = await host.readStudio(projectId);
      if (studio.projectId !== projectId || studio.revision !== expectedRevision) return;
      const matches = studio.prototypes.filter(p => p.id === prototypeId);
      if (matches.length !== 1 || matches[0]!.screens.length === 0) return;
      const content = { brand: studio.brand, prototypes: matches };
      const seal = hash(validatePrototypeContent(content));
      return { seal, proto: structuredClone(matches[0]!), brand: structuredClone(studio.brand) };
    };
    const base = await read();
    if (!base || !current()) return stale();
    const { proto, brand } = base;
    report = {
      revision: expectedRevision, prototypeId, mode, screens: proto.screens.length, resources: [],
      warnings: ['El formulario usa datos de prueba. Las fuentes del sistema pueden variar en otro equipo.'],
    };
    const refs = inventory(proto, brand, report);
    const assets: Record<string, string> = Object.create(null);
    if (mode === 'without-images') {
      for (const row of report.resources) if (row.state !== 'unused') row.state = 'omitted';
      report.warnings.push('Copia sin imágenes. Los recursos se sustituyen por marcadores.');
    } else {
      if (refs.length) report.warnings.push('Los originales pueden incluir metadatos. Revisa los permisos antes de compartir.');
      await collect(host, root, projectId, refs, assets, current);
      if (!current()) return stale();
      if (report.resources.some(row => row.state !== 'included' && row.state !== 'unused')) {
        return { status: 'resources', report, message: 'Revisa los recursos señalados o elige una copia sin imágenes.' };
      }
    }
    const html = host.prototypeCode(structuredClone(proto), brand, { ...assets });
    const bytes = Buffer.byteLength(html);
    if (!bytes || bytes > maxHtml) throw changed();
    verifyEmbeds(html, proto, refs, assets);
    const output = { bytes, sha256: hash(html) };
    if (!current()) return stale();
    choosing = true;
    const target = await host.chooseDestination(structuredClone(report), { ...output });
    if (target === null) return cancel();
    if (!current()) return stale();
    const before = inspectDestination(target);
    const file = { name: basename(target), ...output };
    if (before.file) {
      if (!host.confirmReplace || !host.acquireExclusive) return another();
      if (await host.confirmReplace({ ...before.file }, { ...file }) !== true) return cancel();
    }
    // Tras los diálogos, volver a contrastar autorización, edición y bytes de cada original.
    if (!current()) return stale();
    try {
      const gallery = mode === 'originals' && refs.length ? await host.gallery(projectId) : [];
      if (!current() || (await read())?.seal !== base.seal || !current()) return stale();
      if (mode === 'originals') {
        for (const ref of refs) {
          if (!root || !registered(gallery, projectId, ref) ||
            hashBoundedFileByFd(ref.path, 8 * MiB, { projectRoot: root }).sha256 !== ref.sha) return stale();
        }
      }
    } catch {
      return stale();
    }
    const exclusive = before.file ? host.acquireExclusive!(target) : null;
    if (before.file && !exclusive) return another();
    try {
      if (!current()) return stale();
      if (inspectDestination(target).seal !== before.seal || exclusive && !exclusive.valid()) return another();
      writeBytesAtomic(target, html, {
        replaceFile(temp, destination) {
          if (!current() || inspectDestination(target).seal !== before.seal ||
            hashBoundedFileByFd(String(temp), maxHtml).sha256 !== output.sha256) throw changed();
          if (before.file) {
            if (exclusive?.valid() !== true) throw changed();
            renameSync(temp, destination);
            published = true;
          } else {
            // Crear si sigue libre, incluso frente a una aparición después de la última lectura.
            linkSync(temp, destination);
            published = true;
            unlinkSync(temp);
          }
        },
      });
      const verified = inspectDestination(target).file;
      if (verified?.sha256 !== file.sha256 || verified.bytes !== bytes) throw changed();
      return { status: 'saved', report, file, replaced: !!before.file };
    } finally {
      exclusive?.release();
    }
  } catch {
    if (published) return { status: 'unverified', report, message: 'Revisa el archivo antes de repetir. No se pudo verificar la entrega.' };
    if (choosing) return another();
    return { status: 'invalid', report, message: 'Revisa el prototipo guardado, sus recursos y el tamaño de la entrega.' };
  }
}
