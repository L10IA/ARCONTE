import { createHash } from 'node:crypto';
import { dirname, isAbsolute, resolve } from 'node:path';
import { inflateSync } from 'node:zlib';
import { LienzoError } from '../../contracts/src/lienzo.ts';
import { encodePngFromRgba } from './image-capability.ts';
import { findOutboundPrivateData } from './outbound-privacy.ts';
import { assertNoSymlinkSegments, ensurePlainDirectory, isPathWithinRoot, isSensitiveProjectPath, writeBytesAtomic } from './security-primitives.ts';

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_PIXELS = 16_000_000;
const MAX_IMAGE_BYTES = 40 * 1024 * 1024;
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const invalid = (message: string): never => { throw new LienzoError('invalid-input', message); };

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

interface Decoded { width: number; height: number; rgba: Buffer; mask: Buffer }
function decodePng(buffer: Buffer, maskOnly = false): Decoded {
  if (!Buffer.isBuffer(buffer) || buffer.length > (maskOnly ? 4 * 1024 * 1024 : MAX_IMAGE_BYTES) || buffer.length < 45 || !buffer.subarray(0, 8).equals(SIGNATURE)) invalid('PNG inválido o demasiado grande.');
  let offset = 8, width = 0, height = 0, depth = 0, color = -1;
  let header = false, ended = false, sawIdat = false, afterIdat = false;
  const idats: Buffer[] = [];
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    if (length > buffer.length - offset - 12) invalid('Chunk PNG truncado.');
    const typeBytes = buffer.subarray(offset + 4, offset + 8);
    const type = typeBytes.toString('ascii');
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (crc32(buffer.subarray(offset + 4, offset + 8 + length)) !== buffer.readUInt32BE(offset + 8 + length)) invalid('CRC PNG inválido.');
    if (!header && type !== 'IHDR') invalid('Falta IHDR.');
    if (type === 'IHDR') {
      if (header || length !== 13) invalid('IHDR inválido.');
      header = true; width = data.readUInt32BE(0); height = data.readUInt32BE(4); depth = data[8]!; color = data[9]!;
      if (!width || !height || width * height > MAX_PIXELS || data[10] !== 0 || data[11] !== 0 || data[12] !== 0) invalid('Dimensiones o formato PNG no admitidos.');
      if (!((color === 0 && (depth === 1 || depth === 8)) || (!maskOnly && (color === 2 || color === 4) && depth === 8) || (color === 6 && depth === 8))) invalid('Tipo de color PNG no admitido.');
    } else if (type === 'IDAT') {
      if (afterIdat) invalid('IDAT no consecutivo.');
      sawIdat = true; idats.push(data);
    } else if (type === 'IEND') {
      if (!sawIdat || length !== 0 || offset + 12 !== buffer.length) invalid('IEND inválido.');
      ended = true; break;
    } else {
      if (sawIdat) afterIdat = true;
      // No interpretar transparencia ni otros chunks críticos que alterarían los píxeles.
      if ((typeBytes[0]! & 32) === 0 || type === 'tRNS') invalid('Chunk PNG no admitido.');
    }
    offset += length + 12;
  }
  if (!ended) invalid('PNG incompleto.');
  const channels = color === 6 ? 4 : color === 2 ? 3 : color === 4 ? 2 : 1;
  const stride = Math.ceil(width * channels * depth / 8), bpp = Math.max(1, Math.ceil(channels * depth / 8));
  const rawLength = height * (stride + 1);
  let raw: Buffer;
  try { raw = inflateSync(Buffer.concat(idats), { maxOutputLength: rawLength }); } catch { return invalid('Datos PNG comprimidos inválidos.'); }
  if (raw.length !== rawLength) invalid('Longitud PNG inválida.');
  const rows = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    if (filter > 4) invalid('Filtro PNG inválido.');
    for (let x = 0; x < stride; x++) {
      const pos = y * stride + x, a = x >= bpp ? rows[pos - bpp]! : 0, b = y ? rows[pos - stride]! : 0, c = y && x >= bpp ? rows[pos - stride - bpp]! : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const predictor = filter === 1 ? a : filter === 2 ? b : filter === 3 ? Math.floor((a + b) / 2) : filter === 4 ? (pa <= pb && pa <= pc ? a : pb <= pc ? b : c) : 0;
      rows[pos] = (raw[y * (stride + 1) + 1 + x]! + predictor) & 255;
    }
  }
  const rgba = Buffer.alloc(width * height * 4), mask = Buffer.alloc(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x, out = i * 4, src = y * stride + x * channels;
    if (color === 0) {
      const g = depth === 1 ? ((rows[y * stride + (x >> 3)]! >> (7 - (x & 7))) & 1) * 255 : rows[src]!;
      rgba[out] = rgba[out + 1] = rgba[out + 2] = g; rgba[out + 3] = 255; mask[i] = g;
    } else if (color === 6) {
      rows.copy(rgba, out, src, src + 4); mask[i] = rows[src + 3]!;
    } else if (color === 2) {
      rows.copy(rgba, out, src, src + 3); rgba[out + 3] = 255;
    } else {
      rgba[out] = rgba[out + 1] = rgba[out + 2] = rows[src]!; rgba[out + 3] = rows[src + 1]!;
    }
  }
  return { width, height, rgba, mask };
}

export function validateRetouchMaskPng(buffer: Buffer, expectedWidth: number, expectedHeight: number) {
  const decoded = decodePng(buffer, true);
  if (decoded.width !== expectedWidth || decoded.height !== expectedHeight) invalid('Dimensiones de máscara distintas de la imagen.');
  let active = 0;
  for (const value of decoded.mask) if (value > 0) active++;
  const coverageRatio = active / decoded.mask.length;
  if (active === 0 || coverageRatio > 0.95) invalid('Cobertura de máscara fuera del intervalo permitido.');
  return { width: decoded.width, height: decoded.height, maskBytes: decoded.mask, coverageRatio, maskSha256: hash(buffer) };
}

export function composeLocalizedRetouchPng(sourceBuffer: Buffer, maskBuffer: Buffer, patchBuffer: Buffer) {
  const source = decodePng(sourceBuffer), mask = validateRetouchMaskPng(maskBuffer, source.width, source.height), patch = decodePng(patchBuffer);
  if (patch.width !== source.width || patch.height !== source.height) invalid('Dimensiones del parche distintas de la imagen.');
  const rgba = Buffer.alloc(source.rgba.length);
  for (let i = 0; i < mask.maskBytes.length; i++) {
    const m = mask.maskBytes[i]!;
    for (let c = 0; c < 4; c++) {
      const j = i * 4 + c;
      rgba[j] = Math.round((source.rgba[j]! * (255 - m) + patch.rgba[j]! * m) / 255);
    }
  }
  const buffer = encodePngFromRgba(rgba, source.width, source.height, 85);
  return { buffer, width: source.width, height: source.height, sourceSha256: hash(sourceBuffer), maskSha256: mask.maskSha256, patchSha256: hash(patchBuffer), resultSha256: hash(buffer), coverageRatio: mask.coverageRatio };
}

export function hashUnmaskedPixels(pngBuffer: Buffer, maskBytes: Uint8Array): string {
  const image = decodePng(pngBuffer);
  if (maskBytes.length !== image.width * image.height) invalid('Longitud de máscara incorrecta.');
  const digest = createHash('sha256');
  for (let i = 0; i < maskBytes.length; i++) if (maskBytes[i] === 0) digest.update(image.rgba.subarray(i * 4, i * 4 + 4));
  return digest.digest('hex');
}

export interface LocalizedRetouchRequest {
  projectRoot: string; resultRelativePath: string; nodeId: string; sourceBuffer: Buffer; maskBuffer: Buffer;
  instruction: string; pinNotes?: readonly string[]; dataLeavesDevice: boolean; acknowledgeExternalBilling?: boolean;
  provider: (input: { sourceBuffer: Buffer; maskBuffer: Buffer; instruction: string; pinNotes: readonly string[] }) => Promise<Buffer>;
}

export async function executeLocalizedImageRetouch(input: LocalizedRetouchRequest) {
  if (typeof input.instruction !== 'string' || !input.instruction.trim() || !Array.isArray(input.pinNotes ?? []) || (input.pinNotes ?? []).some(note => typeof note !== 'string')) invalid('Instrucciones inválidas.');
  const notes = input.pinNotes ?? [];
  if (findOutboundPrivateData([{ source: 'instrucción', text: input.instruction }, ...notes.map((text, i) => ({ source: `pin-${i}`, text }))]).length) invalid('Las instrucciones contienen posibles datos privados.');
  if (input.dataLeavesDevice === true && input.acknowledgeExternalBilling !== true) throw new LienzoError('consent-required', 'Se requiere aceptar la facturación externa.');
  const rel = input.resultRelativePath;
  if (typeof rel !== 'string' || !rel || isAbsolute(rel) || /^[a-z]:/i.test(rel) || /[\0\r\n]/.test(rel) || rel.split(/[\\/]/).some(part => !part || part === '.' || part === '..') || isSensitiveProjectPath(rel)) throw new LienzoError('unsafe-path', 'Ruta de resultado inválida.');
  const root = resolve(input.projectRoot), target = resolve(root, rel);
  assertNoSymlinkSegments(root);
  assertNoSymlinkSegments(target, { allowMissingSuffix: true });
  if (!isPathWithinRoot(root, target)) throw new LienzoError('unsafe-path', 'Ruta fuera del proyecto.');
  const source = decodePng(input.sourceBuffer);
  validateRetouchMaskPng(input.maskBuffer, source.width, source.height);
  const patch = await input.provider({ sourceBuffer: Buffer.from(input.sourceBuffer), maskBuffer: Buffer.from(input.maskBuffer), instruction: input.instruction, pinNotes: [...notes] });
  const result = composeLocalizedRetouchPng(input.sourceBuffer, input.maskBuffer, patch);
  ensurePlainDirectory(dirname(target));
  assertNoSymlinkSegments(target, { allowMissingSuffix: true });
  writeBytesAtomic(target, result.buffer);
  return { type: 'retouch-image' as const, nodeId: input.nodeId, maskSha256: result.maskSha256, patchSha256: result.patchSha256, sourceSha256: result.sourceSha256, resultRelativePath: rel, instruction: input.instruction };
}
