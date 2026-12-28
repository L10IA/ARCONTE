/**
 * D2. Perfil LIENZO ZIP32 STORE, sin directorios explícitos, campos adicionales ni comentarios.
 * El manifiesto canónico detecta daños. No autentica al autor ni habilita ejecutar el HTML.
 */
type Files = Record<string, Uint8Array>;
type Bytes = Uint8Array<ArrayBuffer>;
type FileEntry = { path: string; bytes: Bytes };
const MiB = 1024 * 1024;
const manifest = 'manifiesto.json';
const limits = { count: 64, total: 32 * MiB, file: 16 * MiB, manifest: 64 * 1024, path: 240, zip: 33 * MiB };
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function check(condition: unknown, message = 'ZIP incompatible o dañado. Usa un paquete de LIENZO 1.1.'): asserts condition {
  if (!condition) throw new Error(message);
}
function same(a: Uint8Array, b: Bytes) {
  return a.byteLength === b.byteLength && b.every((v, i) => a[i] === v);
}
function safePath(path: string) {
  if (!path || path.length > limits.path || path.normalize('NFC') !== path ||
    encoder.encode(path).length > limits.path) return false;
  const parts = path.split('/');
  if (parts.length > 8 || parts.some(part =>
    !/^[\p{L}\p{N}_][\p{L}\p{M}\p{N}_ .()-]*$/u.test(part) || /[. ]$/.test(part) ||
    /^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9]|__PROTO__|CONSTRUCTOR|PROTOTYPE) *(?:\.|$)/i.test(part.normalize('NFKC'))
  )) return false;
  if ([manifest, 'index.html', 'lienzo.json', 'estilos.css'].includes(path)) return true;
  return path.toUpperCase() !== manifest.toUpperCase() &&
    /\.(?:txt|md|csv|json|bin|dat|png|jpe?g|webp|avif|gif|woff2?)$/i.test(path);
}

// Validar cantidad, topes y árbol antes de copiar cargas. Aislar todos los bytes antes del primer await.
const reactPaths = ['index.html', 'estilos.css', 'main.tsx', 'App.tsx', 'package.json', 'tsconfig.json',
  'datos.json', 'README.md'];
// La plantilla Bruma entrega siempre sus dos imágenes. Un documento combinado entrega las que use.
const templateImages = ['recursos/marca.webp', 'recursos/lago.webp'];
const documentImage = /^recursos\/imagen-[1-9]\d?\.(?:png|jpg|webp)$/;
type React11 = 'template' | 'document';
function snapshot(files: Files, withManifest: boolean, react?: React11): FileEntry[] {
  check(files && typeof files === 'object' && [null, Object.prototype].includes(Object.getPrototypeOf(files)),
    'Se esperaba una carpeta de datos.');
  const keys = Reflect.ownKeys(files);
  check(keys.length <= limits.count + Number(withManifest), 'El paquete admite hasta 64 archivos de contenido.');
  const seen = new Map<string, string>([[manifest.toUpperCase(), manifest]]);
  const entries: { path: string; bytes: Uint8Array }[] = [];
  let total = 0;
  for (const path of keys) {
    check(typeof path === 'string' && (react ? reactPaths.includes(path) || (react === 'template' ? templateImages.includes(path) : documentImage.test(path)) : safePath(path)), 'Ruta o tipo de archivo no permitido.');
    const parts = path.split('/');
    for (let n = 1; n <= parts.length; n++) {
      const segment = parts.slice(0, n).join('/');
      const key = segment.normalize('NFKC').toUpperCase();
      const name = segment + (n === parts.length ? '' : '/');
      check(!seen.has(key) || seen.get(key) === name, 'Dos rutas o carpetas se confunden entre sí.');
      seen.set(key, name);
    }
    const field = Object.getOwnPropertyDescriptor(files, path);
    check(field?.enumerable && 'value' in field && field.value instanceof Uint8Array &&
      field.value.buffer instanceof ArrayBuffer, 'Se requieren bytes locales de cada archivo.');
    const bytes = new Uint8Array(field.value.buffer, field.value.byteOffset, field.value.byteLength);
    if (path === manifest) {
      check(withManifest && bytes.length <= limits.manifest, 'El manifiesto está reservado o es demasiado grande.');
    } else {
      total += bytes.length;
      check(bytes.length <= limits.file && total <= limits.total, 'El límite es 16 MiB por archivo y 32 MiB en total.');
    }
    entries.push({ path, bytes });
  }
  for (const path of react ? [...reactPaths, ...(react === 'template' ? templateImages : [])] : withManifest ? ['index.html', 'lienzo.json', manifest] : ['index.html', 'lienzo.json']) {
    check(entries.some(entry => entry.path === path && entry.bytes.length > 0), 'Falta el archivo requerido ' + path + '.');
  }
  entries.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return entries.map(({ path, bytes }) => ({ path, bytes: new Uint8Array(bytes) }));
}

async function describe(entries: FileEntry[], format = 'lienzo-1.1'): Promise<Bytes> {
  const files = [];
  for (const { path, bytes } of entries) {
    if (path === manifest) continue;
    const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    const sha256 = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
    files.push({ path, size: bytes.length, sha256 });
  }
  return encoder.encode(JSON.stringify({ format, version: 1, files }) + '\n');
}

export async function manifestLienzo11(files: Files): Promise<Bytes> {
  return describe(snapshot(files, false));
}

export async function validateFolder11(files: Files): Promise<Files> {
  const entries = snapshot(files, true);
  const supplied = entries.find(entry => entry.path === manifest)!;
  // Comparar la forma exacta evita interpretar JSON arbitrario, claves duplicadas o versiones futuras.
  check(same(supplied.bytes, await describe(entries)),
    'El manifiesto no coincide con la versión, los nombres, los tamaños o las huellas de los archivos.');
  return Object.fromEntries(entries.filter(e => e !== supplied).map(e => [e.path, e.bytes]));
}

const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let bit = 0; bit < 8; bit++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
  return n;
});
function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const b of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ b) & 255]!;
  return (crc ^ 0xffffffff) >>> 0;
}

// La fecha DOS fija (1 enero 1980) produce la misma entrega en cualquier equipo.
function headers(path: string, bytes: Uint8Array, offset: number) {
  const name = encoder.encode(path);
  const local = new Uint8Array(30 + name.length);
  const a = new DataView(local.buffer);
  a.setUint32(0, 0x04034b50, true);
  a.setUint16(4, 20, true);
  a.setUint16(6, 0x0800, true); // UTF-8
  a.setUint16(12, 33, true);
  a.setUint32(14, crc32(bytes), true);
  a.setUint32(18, bytes.length, true);
  a.setUint32(22, bytes.length, true);
  a.setUint16(26, name.length, true);
  local.set(name, 30);
  const central = new Uint8Array(46 + name.length);
  const b = new DataView(central.buffer);
  b.setUint32(0, 0x02014b50, true);
  b.setUint16(4, 20, true);
  central.set(local.subarray(4, 30), 6);
  b.setUint32(42, offset, true);
  central.set(name, 46);
  return { local, central };
}
function end(count: number, offset: number, size: number) {
  const bytes = new Uint8Array(22);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x06054b50, true);
  view.setUint16(8, count, true);
  view.setUint16(10, count, true);
  view.setUint32(12, size, true);
  view.setUint32(16, offset, true);
  return bytes;
}

export async function packLienzo11(files: Files): Promise<Bytes> {
  const entries = snapshot(files, false);
  entries.push({ path: manifest, bytes: await describe(entries) });
  return writeZip(entries);
}

// Only for the outgoing project. The editable reader still accepts passive documents only.
export async function packReact11(files: Files, kind: React11 = 'template'): Promise<Bytes> {
  const entries = snapshot(files, false, kind);
  entries.push({ path: manifest, bytes: await describe(entries, 'lienzo-react-1.1') });
  return writeZip(entries);
}
function writeZip(entries: FileEntry[]): Bytes {
  const parts: Bytes[] = [];
  const directory: Bytes[] = [];
  let offset = 0, size = 0;
  for (const { path, bytes } of entries) {
    const { local, central } = headers(path, bytes, offset);
    parts.push(local, bytes);
    directory.push(central);
    offset += local.length + bytes.length;
    size += central.length;
  }
  check(offset + size + 22 <= limits.zip);
  const out = new Uint8Array(offset + size + 22);
  let pos = 0;
  for (const part of [...parts, ...directory, end(entries.length, offset, size)]) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

export async function unpackLienzo11(zip: Uint8Array): Promise<Files> {
  check(zip instanceof Uint8Array && zip.buffer instanceof ArrayBuffer && zip.length >= 22 && zip.length <= limits.zip);
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const tail = zip.length - 22;
  const count = view.getUint16(tail + 10, true);
  const start = view.getUint32(tail + 16, true);
  check(count >= 3 && count <= limits.count + 1 && start <= tail);
  check(same(zip.subarray(tail), end(count, start, tail - start)));
  const files: Files = Object.create(null);
  let pos = 0, dir = start;
  for (let i = 0; i < count; i++) {
    check(pos + 30 <= start && dir + 46 <= tail);
    const size = view.getUint32(pos + 22, true);
    const length = view.getUint16(pos + 26, true);
    const body = pos + 30 + length;
    check(length > 0 && length <= limits.path && body + size <= start && dir + 46 + length <= tail);
    const path = decoder.decode(zip.subarray(pos + 30, body));
    check(safePath(path) && !Object.hasOwn(files, path), 'El ZIP contiene una ruta repetida o no admitida.');
    check(size <= (path === manifest ? limits.manifest : limits.file));
    const bytes = zip.subarray(body, body + size);
    // Reconstruir ambas cabeceras verifica CRC, método, tamaños, permisos, desplazamientos y nombre.
    const { local, central } = headers(path, bytes, pos);
    check(same(zip.subarray(pos, body), local) && same(zip.subarray(dir, dir + central.length), central));
    files[path] = bytes;
    pos = body + size;
    dir += central.length;
  }
  check(pos === start && dir === tail);
  return validateFolder11(files);
}
