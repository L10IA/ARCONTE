import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { dirname, extname, resolve } from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';
import type {
  ImageFormat,
  ImageInspectResult,
  ImageOptimizeRequest,
  ImageOptimizeResult,
  ImagePreviewResult,
} from '../../contracts/src/forge.ts';
import { writeBytesAtomic, ensurePlainDirectory } from './security-primitives.ts';
import {
  assertDistinctOutputPath,
  assertSafeForgePath,
  sha256Buffer,
  sha256File,
} from './forge-paths.ts';

const MAX_IMAGE_BYTES = 40 * 1024 * 1024;
const MAX_DIMENSION_PX = 16384;
/**
 * Presupuesto de pixeles para inspeccionar y decodificar. 40 MP cubren fotos de camara y 8K UHD
 * (7680x4320, unos 33 MP). Cada bufer RGBA ocupa hasta 4 bytes por pixel (unos 160 MiB en el tope)
 * y el decodificador headless mantiene tres a la vez (datos inflados, filas sin filtro y RGBA): asi
 * una cabecera hostil de pocos bytes no puede pedir mas memoria que una imagen legitima grande.
 */
const MAX_IMAGE_PIXELS = 40_000_000;
const DEFAULT_BG_HEX = '#faf9f5';
const ALLOWED_IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp'];
const IMAGE_TARGET_FORMATS: readonly string[] = ['png', 'jpeg', 'webp'] satisfies ImageFormat[];

/**
 * El formato de salida llega del renderer y el tipo de TypeScript no se comprueba en tiempo de
 * ejecución. Sin esta guarda, un renderer comprometido metía separadores y `..` en `targetFormat`
 * y la salida por defecto (`<entrada>.forja.<formato>`) caía en cualquier carpeta no protegida.
 */
export function assertImageTargetFormat(value: unknown): ImageFormat {
  if (typeof value !== 'string' || !IMAGE_TARGET_FORMATS.includes(value)) {
    throw new Error('Formato de salida no admitido. Usa png, jpeg o webp.');
  }
  return value as ImageFormat;
}

export interface ImageTransformPayload {
  inputBuffer: Buffer;
  inputFormat: ImageFormat;
  sourceWidth: number;
  sourceHeight: number;
  targetFormat: ImageFormat;
  targetWidth: number;
  targetHeight: number;
  quality: number;
  backgroundHex: string;
  hasAlpha: boolean;
}

export interface ImageProcessor {
  transform(payload: ImageTransformPayload): Promise<{ outputBuffer: Buffer; previewDataUrl?: string }>;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function at(arr: ArrayLike<number>, index: number): number {
  return arr[index] ?? 0;
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = (CRC_TABLE[(c ^ at(buf, i)) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.allocUnsafe(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, crcInput, crcBuf]);
}

export function normalizeHexBackground(hex?: string): string {
  const value = (hex ?? DEFAULT_BG_HEX).trim().toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(value)) {
    throw new Error(`Color de fondo invalido (${value}); usa formato hexadecimal #RRGGBB.`);
  }
  return value;
}

function parseHexRgb(hex: string): [number, number, number] {
  const normalized = normalizeHexBackground(hex);
  return [
    Number.parseInt(normalized.slice(1, 3), 16),
    Number.parseInt(normalized.slice(3, 5), 16),
    Number.parseInt(normalized.slice(5, 7), 16),
  ];
}

export function normalizeQuality(quality?: number): number {
  if (quality === undefined) return 82;
  if (!Number.isFinite(quality) || quality < 1 || quality > 100) {
    throw new Error(`La calidad debe estar entre 1 y 100 (recibido: ${quality}).`);
  }
  return Math.round(quality);
}

export function computeTargetDimensions(
  srcWidth: number,
  srcHeight: number,
  maxWidth?: number,
  maxHeight?: number,
): { width: number; height: number } {
  if (maxWidth !== undefined && (!Number.isFinite(maxWidth) || maxWidth < 1 || maxWidth > MAX_DIMENSION_PX)) {
    throw new Error(`Ancho maximo invalido: ${maxWidth}.`);
  }
  if (maxHeight !== undefined && (!Number.isFinite(maxHeight) || maxHeight < 1 || maxHeight > MAX_DIMENSION_PX)) {
    throw new Error(`Alto maximo invalido: ${maxHeight}.`);
  }

  let scale = 1;
  if (maxWidth !== undefined && srcWidth > maxWidth) {
    scale = Math.min(scale, maxWidth / srcWidth);
  }
  if (maxHeight !== undefined && srcHeight > maxHeight) {
    scale = Math.min(scale, maxHeight / srcHeight);
  }
  return {
    width: Math.max(1, Math.round(srcWidth * scale)),
    height: Math.max(1, Math.round(srcHeight * scale)),
  };
}

export function mimeTypeForImageFormat(format: ImageFormat): string {
  if (format === 'png') return 'image/png';
  if (format === 'jpeg') return 'image/jpeg';
  return 'image/webp';
}

export function bufferToDataUrl(buffer: Buffer, format: ImageFormat): string {
  return `data:${mimeTypeForImageFormat(format)};base64,${buffer.toString('base64')}`;
}

/**
 * Rechaza dimensiones nulas, gigantes o con un total de pixeles fuera del presupuesto antes de que
 * nadie reserve memoria con ellas: las cabeceras de imagen vienen de archivos y proveedores externos.
 */
function assertSafeImageDimensions(width: number, height: number, source: string): void {
  if (
    !Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
    width < 1 || height < 1 || width > MAX_DIMENSION_PX || height > MAX_DIMENSION_PX
  ) {
    throw new Error(
      `Dimensiones de imagen fuera del limite seguro (${width}x${height}; de 1 a ${MAX_DIMENSION_PX} px por lado): ${source}`,
    );
  }
  if (width * height > MAX_IMAGE_PIXELS) {
    throw new Error(
      `La imagen supera el limite seguro de ${MAX_IMAGE_PIXELS / 1_000_000} megapixeles (${width}x${height}): ${source}`,
    );
  }
}

export function inspectImageBuffer(buffer: Buffer, filePath: string): ImageInspectResult {
  const inspected = readImageHeader(buffer, filePath);
  assertSafeImageDimensions(inspected.width, inspected.height, filePath);
  return inspected;
}

function hasPngSignature(buffer: Buffer): boolean {
  return (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  );
}

function imageTooLargeError(): Error {
  return new Error(`La imagen supera el limite seguro de ${Math.round(MAX_IMAGE_BYTES / (1024 * 1024))} MB.`);
}

/**
 * Lee una imagen del disco comprobando el tamaño ANTES de cargarla: un archivo enorme con
 * extensión de imagen se rechaza sin llegar a la memoria del proceso principal. La lectura va por
 * el mismo descriptor que se midió y nunca pasa del tamaño declarado, aunque el archivo crezca
 * mientras se lee.
 */
function readImageFileBounded(safePath: string): Buffer {
  const fd = openSync(safePath, 'r');
  try {
    const declared = fstatSync(fd).size;
    if (declared > MAX_IMAGE_BYTES) throw imageTooLargeError();
    const buffer = Buffer.allocUnsafe(declared);
    let total = 0;
    while (total < declared) {
      const n = readSync(fd, buffer, total, declared - total, total);
      if (n <= 0) break;
      total += n;
    }
    return total === declared ? buffer : buffer.subarray(0, total);
  } finally {
    closeSync(fd);
  }
}

function readImageHeader(buffer: Buffer, filePath: string): ImageInspectResult {
  if (buffer.length > MAX_IMAGE_BYTES) {
    throw imageTooLargeError();
  }

  const sha256 = sha256Buffer(buffer);
  const sizeBytes = buffer.length;

  if (buffer.length >= 26 && hasPngSignature(buffer)) {
    const ihdrLength = buffer.readUInt32BE(8);
    const ihdrType = buffer.subarray(12, 16).toString('ascii');
    if (ihdrType !== 'IHDR' || ihdrLength !== 13) throw new Error(`PNG sin cabecera IHDR valida: ${filePath}`);
    const width = buffer.readUInt32BE(16);
    const height = buffer.readUInt32BE(20);
    const colorType = at(buffer, 25);
    let hasAlpha = colorType === 4 || colorType === 6;
    if (!hasAlpha) {
      let offset = 8;
      while (offset + 12 <= buffer.length) {
        const len = buffer.readUInt32BE(offset);
        const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
        if (type === 'tRNS') {
          hasAlpha = true;
          break;
        }
        if (type === 'IEND' || offset + 12 + len > buffer.length) break;
        offset += 12 + len;
      }
    }
    return { path: filePath, sha256, sizeBytes, format: 'png', width, height, hasAlpha };
  }

  if (buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    while (offset + 4 <= buffer.length) {
      if (buffer[offset] !== 0xff) {
        offset++;
        continue;
      }
      while (offset < buffer.length && buffer[offset] === 0xff) offset++;
      if (offset >= buffer.length) break;
      const marker = at(buffer, offset++);
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker >= 0xd0 && marker <= 0xd8) continue;
      if (offset + 2 > buffer.length) break;
      const segLen = buffer.readUInt16BE(offset);
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        if (offset + 7 <= buffer.length) {
          const height = buffer.readUInt16BE(offset + 3);
          const width = buffer.readUInt16BE(offset + 5);
          return { path: filePath, sha256, sizeBytes, format: 'jpeg', width, height, hasAlpha: false };
        }
      }
      offset += Math.max(2, segLen);
    }
    throw new Error(`No se pudieron leer las dimensiones del JPEG: ${filePath}`);
  }

  if (
    buffer.length >= 28 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    const chunkType = buffer.subarray(12, 16).toString('ascii');
    if (chunkType === 'VP8X' && buffer.length >= 30) {
      const flags = at(buffer, 20);
      const width = 1 + at(buffer, 24) + (at(buffer, 25) << 8) + (at(buffer, 26) << 16);
      const height = 1 + at(buffer, 27) + (at(buffer, 28) << 8) + (at(buffer, 29) << 16);
      return {
        path: filePath,
        sha256,
        sizeBytes,
        format: 'webp',
        width,
        height,
        hasAlpha: (flags & 0x10) !== 0,
      };
    }
    if (chunkType === 'VP8L' && buffer.length >= 25 && buffer[20] === 0x2f) {
      const bits = buffer.readUInt32LE(21);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >>> 14) & 0x3fff) + 1;
      const hasAlpha = ((bits >>> 28) & 1) === 1;
      return { path: filePath, sha256, sizeBytes, format: 'webp', width, height, hasAlpha };
    }
    if (chunkType === 'VP8 ' && buffer.length >= 30) {
      if (buffer[23] === 0x9d && buffer[24] === 0x01 && buffer[25] === 0x2a) {
        const width = buffer.readUInt16LE(26) & 0x3fff;
        const height = buffer.readUInt16LE(28) & 0x3fff;
        return { path: filePath, sha256, sizeBytes, format: 'webp', width, height, hasAlpha: false };
      }
    }
    throw new Error(`Cabecera WebP no reconocida en ${filePath}`);
  }

  throw new Error(`Formato de imagen no soportado (solo PNG, JPEG o WebP): ${filePath}`);
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePngToRgba(buffer: Buffer): { width: number; height: number; rgba: Buffer } {
  if (buffer.length < 26 || !hasPngSignature(buffer)) {
    throw new Error('PNG invalido: falta la firma PNG completa.');
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let compressionMethod = 0;
  let filterMethod = 0;
  let interlaceMethod = 0;
  let hasIhdr = false;
  let palette: Buffer | undefined;
  let trns: Buffer | undefined;
  const idatParts: Buffer[] = [];
  let idatBytes = 0;

  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    if (length > buffer.length - offset - 12) {
      throw new Error('Chunk PNG truncado: su longitud declarada se sale del archivo.');
    }
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      if (length !== 13) {
        throw new Error('Cabecera IHDR PNG invalida: su longitud debe ser de 13 bytes.');
      }
      hasIhdr = true;
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = at(data, 8);
      colorType = at(data, 9);
      compressionMethod = at(data, 10);
      filterMethod = at(data, 11);
      interlaceMethod = at(data, 12);
    } else if (type === 'PLTE') {
      palette = data;
    } else if (type === 'tRNS') {
      trns = data;
    } else if (type === 'IDAT') {
      idatBytes += length;
      if (idatBytes > MAX_IMAGE_BYTES) {
        throw new Error(
          `Los datos IDAT del PNG superan el limite seguro de ${Math.round(MAX_IMAGE_BYTES / (1024 * 1024))} MB.`,
        );
      }
      idatParts.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }

  if (!hasIhdr) {
    throw new Error('PNG sin cabecera IHDR valida.');
  }
  assertSafeImageDimensions(width, height, 'PNG');
  if (compressionMethod !== 0 || filterMethod !== 0) {
    throw new Error('Metodo de compresion o filtro PNG invalido.');
  }
  if (bitDepth !== 8) {
    throw new Error(`Profundidad de bits PNG (${bitDepth}) requiere decodificador nativo Electron.`);
  }
  if (interlaceMethod !== 0) {
    throw new Error('PNG entrelazado (Adam7) requiere decodificador nativo Electron.');
  }
  const channels =
    colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : colorType === 6 ? 4 : 0;
  if (!channels) {
    throw new Error(`Tipo de color PNG no soportado en modo headless: ${colorType}`);
  }
  if (colorType === 3 && !palette) {
    throw new Error('PNG indexado sin paleta PLTE.');
  }

  const stride = width * channels;
  // Sin entrelazado, cada fila ocupa un byte de filtro mas `stride`: el tamano inflado es exacto.
  const expectedRawLength = height * (stride + 1);
  let raw: Buffer;
  try {
    raw = inflateSync(Buffer.concat(idatParts), { maxOutputLength: expectedRawLength });
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ERR_BUFFER_TOO_LARGE') {
      throw new Error(
        `Los datos IDAT del PNG se expanden mas alla de lo que declara su cabecera (${width}x${height}): posible bomba de descompresion.`,
      );
    }
    throw error;
  }
  if (raw.length !== expectedRawLength) {
    throw new Error('Los datos IDAT del PNG no coinciden con las dimensiones declaradas (truncados o incompletos).');
  }
  const unfiltered = Buffer.alloc(height * stride);

  for (let y = 0; y < height; y++) {
    const srcRow = y * (stride + 1);
    const filterType = at(raw, srcRow);
    const dstRow = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = at(raw, srcRow + 1 + x);
      const left = x >= channels ? at(unfiltered, dstRow + x - channels) : 0;
      const up = y > 0 ? at(unfiltered, (y - 1) * stride + x) : 0;
      const upLeft = y > 0 && x >= channels ? at(unfiltered, (y - 1) * stride + x - channels) : 0;
      let recon = val;
      if (filterType === 1) recon = (val + left) & 0xff;
      else if (filterType === 2) recon = (val + up) & 0xff;
      else if (filterType === 3) recon = (val + ((left + up) >> 1)) & 0xff;
      else if (filterType === 4) recon = (val + paethPredictor(left, up, upLeft)) & 0xff;
      unfiltered[dstRow + x] = recon;
    }
  }

  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const out = i * 4;
    if (colorType === 6) {
      const src = i * 4;
      rgba[out] = at(unfiltered, src);
      rgba[out + 1] = at(unfiltered, src + 1);
      rgba[out + 2] = at(unfiltered, src + 2);
      rgba[out + 3] = at(unfiltered, src + 3);
    } else if (colorType === 2) {
      const src = i * 3;
      rgba[out] = at(unfiltered, src);
      rgba[out + 1] = at(unfiltered, src + 1);
      rgba[out + 2] = at(unfiltered, src + 2);
      rgba[out + 3] = 255;
    } else if (colorType === 0) {
      const g = at(unfiltered, i);
      rgba[out] = g;
      rgba[out + 1] = g;
      rgba[out + 2] = g;
      rgba[out + 3] = 255;
    } else if (colorType === 4) {
      const src = i * 2;
      const g = at(unfiltered, src);
      rgba[out] = g;
      rgba[out + 1] = g;
      rgba[out + 2] = g;
      rgba[out + 3] = at(unfiltered, src + 1);
    } else if (colorType === 3 && palette) {
      const idx = at(unfiltered, i);
      rgba[out] = palette[idx * 3] ?? 0;
      rgba[out + 1] = palette[idx * 3 + 1] ?? 0;
      rgba[out + 2] = palette[idx * 3 + 2] ?? 0;
      rgba[out + 3] = trns && idx < trns.length ? (trns[idx] ?? 255) : 255;
    }
  }

  return { width, height, rgba };
}

export function createSolidPngBuffer(
  width: number,
  height: number,
  rgbaTuple: [number, number, number, number],
  drawAccentBox = true,
): Buffer {
  const rgba = Buffer.allocUnsafe(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const inInnerBox =
        drawAccentBox && x >= Math.floor(width / 4) && x < Math.floor((3 * width) / 4) &&
        y >= Math.floor(height / 4) && y < Math.floor((3 * height) / 4);
      rgba[idx] = inInnerBox ? Math.min(255, rgbaTuple[0] + 40) : rgbaTuple[0];
      rgba[idx + 1] = inInnerBox ? Math.max(0, rgbaTuple[1] - 30) : rgbaTuple[1];
      rgba[idx + 2] = rgbaTuple[2];
      rgba[idx + 3] = inInnerBox ? 255 : rgbaTuple[3];
    }
  }
  return encodePngFromRgba(rgba, width, height, 85);
}

export function encodePngFromRgba(rgba: Buffer, width: number, height: number, quality: number): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.allocUnsafe(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 1;
    const srcStart = y * stride;
    for (let x = 0; x < stride; x++) {
      const left = x >= 4 ? at(rgba, srcStart + x - 4) : 0;
      raw[rowStart + 1 + x] = (at(rgba, srcStart + x) - left) & 0xff;
    }
  }
  const level = quality <= 40 ? 9 : quality <= 75 ? 6 : 4;
  const compressed = deflateSync(raw, { level });
  return Buffer.concat([signature, pngChunk('IHDR', ihdr), pngChunk('IDAT', compressed), pngChunk('IEND', Buffer.alloc(0))]);
}

function resizeRgbaBilinear(
  src: Buffer,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): Buffer {
  if (srcW === dstW && srcH === dstH) return Buffer.from(src);
  const dst = Buffer.alloc(dstW * dstH * 4);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;

  for (let dy = 0; dy < dstH; dy++) {
    const gy = (dy + 0.5) * scaleY - 0.5;
    const y0 = Math.max(0, Math.min(srcH - 1, Math.floor(gy)));
    const y1 = Math.max(0, Math.min(srcH - 1, y0 + 1));
    const fy = Math.max(0, Math.min(1, gy - y0));

    for (let dx = 0; dx < dstW; dx++) {
      const gx = (dx + 0.5) * scaleX - 0.5;
      const x0 = Math.max(0, Math.min(srcW - 1, Math.floor(gx)));
      const x1 = Math.max(0, Math.min(srcW - 1, x0 + 1));
      const fx = Math.max(0, Math.min(1, gx - x0));

      const i00 = (y0 * srcW + x0) * 4;
      const i10 = (y0 * srcW + x1) * 4;
      const i01 = (y1 * srcW + x0) * 4;
      const i11 = (y1 * srcW + x1) * 4;

      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const out = (dy * dstW + dx) * 4;
      for (let c = 0; c < 4; c++) {
        dst[out + c] = Math.round(
          at(src, i00 + c) * w00 + at(src, i10 + c) * w10 + at(src, i01 + c) * w01 + at(src, i11 + c) * w11,
        );
      }
    }
  }
  return dst;
}

function compositeRgbaOverRgb(rgba: Buffer, bgRgb: [number, number, number]): Buffer {
  const out = Buffer.from(rgba);
  for (let i = 0; i < out.length; i += 4) {
    const a = at(out, i + 3) / 255;
    if (a < 1) {
      out[i] = Math.round(at(out, i) * a + bgRgb[0] * (1 - a));
      out[i + 1] = Math.round(at(out, i + 1) * a + bgRgb[1] * (1 - a));
      out[i + 2] = Math.round(at(out, i + 2) * a + bgRgb[2] * (1 - a));
      out[i + 3] = 255;
    }
  }
  return out;
}

const ZIGZAG = [
  0, 1, 5, 6, 14, 15, 27, 28,
  2, 4, 7, 13, 16, 26, 29, 42,
  3, 8, 12, 17, 25, 30, 41, 43,
  9, 11, 18, 24, 31, 40, 44, 53,
  10, 19, 23, 32, 39, 45, 52, 54,
  20, 22, 33, 38, 46, 51, 55, 60,
  21, 34, 37, 47, 50, 56, 59, 61,
  35, 36, 48, 49, 57, 58, 62, 63,
];

const STD_Y_QUANT = [
  16, 11, 10, 16, 24, 40, 51, 61,
  12, 12, 14, 19, 26, 58, 60, 55,
  14, 13, 16, 24, 40, 57, 69, 56,
  14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77,
  24, 35, 55, 64, 81, 104, 113, 92,
  49, 64, 78, 87, 103, 121, 120, 101,
  72, 92, 95, 98, 112, 100, 103, 99,
];

const STD_UV_QUANT = [
  17, 18, 24, 47, 99, 99, 99, 99,
  18, 21, 26, 66, 99, 99, 99, 99,
  24, 26, 56, 99, 99, 99, 99, 99,
  47, 66, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
];

const STD_DC_Y_NRCODES = [0, 0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const STD_DC_Y_VALUES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const STD_DC_UV_NRCODES = [0, 0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0];
const STD_DC_UV_VALUES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const STD_AC_Y_NRCODES = [0, 0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d];
const STD_AC_Y_VALUES = [
  0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07,
  0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0,
  0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
  0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49,
  0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69,
  0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
  0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7,
  0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5,
  0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
  0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
  0xf9, 0xfa,
];
const STD_AC_UV_NRCODES = [0, 0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77];
const STD_AC_UV_VALUES = [
  0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71,
  0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0,
  0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26,
  0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48,
  0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68,
  0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87,
  0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5,
  0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3,
  0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda,
  0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
  0xf9, 0xfa,
];

function computeHuffmanTable(nrcodes: number[], values: number[]): Array<[number, number]> {
  const table: Array<[number, number]> = Array.from({ length: 256 }, (): [number, number] => [0, 0]);
  let code = 0;
  let k = 0;
  for (let len = 1; len <= 16; len++) {
    const count = nrcodes[len] ?? 0;
    for (let i = 1; i <= count; i++) {
      const sym = values[k] ?? 0;
      table[sym] = [code, len];
      code++;
      k++;
    }
    code <<= 1;
  }
  return table;
}

const HT_DC_Y = computeHuffmanTable(STD_DC_Y_NRCODES, STD_DC_Y_VALUES);
const HT_AC_Y = computeHuffmanTable(STD_AC_Y_NRCODES, STD_AC_Y_VALUES);
const HT_DC_UV = computeHuffmanTable(STD_DC_UV_NRCODES, STD_DC_UV_VALUES);
const HT_AC_UV = computeHuffmanTable(STD_AC_UV_NRCODES, STD_AC_UV_VALUES);

function fdctAndQuantize(data: Float64Array, fdtbl: Float64Array): Int32Array {
  for (let i = 0; i < 8; i++) {
    const r = i * 8;
    const d0 = data[r] ?? 0;
    const d1 = data[r + 1] ?? 0;
    const d2 = data[r + 2] ?? 0;
    const d3 = data[r + 3] ?? 0;
    const d4 = data[r + 4] ?? 0;
    const d5 = data[r + 5] ?? 0;
    const d6 = data[r + 6] ?? 0;
    const d7 = data[r + 7] ?? 0;

    const t0 = d0 + d7;
    const t7 = d0 - d7;
    const t1 = d1 + d6;
    const t6 = d1 - d6;
    const t2 = d2 + d5;
    const t5 = d2 - d5;
    const t3 = d3 + d4;
    const t4 = d3 - d4;

    const t10 = t0 + t3;
    const t13 = t0 - t3;
    const t11 = t1 + t2;
    const t12 = t1 - t2;

    data[r] = t10 + t11;
    data[r + 4] = t10 - t11;
    const z1 = (t12 + t13) * 0.707106781;
    data[r + 2] = t13 + z1;
    data[r + 6] = t13 - z1;

    const z10 = t4 + t5;
    const z11 = t5 + t6;
    const z12 = t6 + t7;
    const z5 = (z10 - z12) * 0.382683433;
    const z2 = 0.5411961 * z10 + z5;
    const z4 = 1.306562965 * z12 + z5;
    const z3 = z11 * 0.707106781;
    const z11p = t7 + z3;
    const z13p = t7 - z3;
    data[r + 5] = z13p + z2;
    data[r + 3] = z13p - z2;
    data[r + 1] = z11p + z4;
    data[r + 7] = z11p - z4;
  }

  for (let i = 0; i < 8; i++) {
    const d0 = data[i] ?? 0;
    const d1 = data[i + 8] ?? 0;
    const d2 = data[i + 16] ?? 0;
    const d3 = data[i + 24] ?? 0;
    const d4 = data[i + 32] ?? 0;
    const d5 = data[i + 40] ?? 0;
    const d6 = data[i + 48] ?? 0;
    const d7 = data[i + 56] ?? 0;

    const t0 = d0 + d7;
    const t7 = d0 - d7;
    const t1 = d1 + d6;
    const t6 = d1 - d6;
    const t2 = d2 + d5;
    const t5 = d2 - d5;
    const t3 = d3 + d4;
    const t4 = d3 - d4;

    const t10 = t0 + t3;
    const t13 = t0 - t3;
    const t11 = t1 + t2;
    const t12 = t1 - t2;

    data[i] = t10 + t11;
    data[i + 32] = t10 - t11;
    const z1 = (t12 + t13) * 0.707106781;
    data[i + 16] = t13 + z1;
    data[i + 48] = t13 - z1;

    const z10 = t4 + t5;
    const z11 = t5 + t6;
    const z12 = t6 + t7;
    const z5 = (z10 - z12) * 0.382683433;
    const z2 = 0.5411961 * z10 + z5;
    const z4 = 1.306562965 * z12 + z5;
    const z3 = z11 * 0.707106781;
    const z11p = t7 + z3;
    const z13p = t7 - z3;
    data[i + 40] = z13p + z2;
    data[i + 24] = z13p - z2;
    data[i + 8] = z11p + z4;
    data[i + 56] = z11p - z4;
  }

  const out = new Int32Array(64);
  for (let i = 0; i < 64; i++) {
    const val = (data[i] ?? 0) * (fdtbl[i] ?? 1);
    out[i] = val > 0 ? Math.floor(val + 0.5) : Math.ceil(val - 0.5);
  }
  return out;
}

function encodeJpegFromRgb(rgba: Buffer, width: number, height: number, quality: number): Buffer {
  const sf = quality < 50 ? Math.floor(5000 / quality) : 200 - quality * 2;
  const yTable = new Uint8Array(64);
  const uvTable = new Uint8Array(64);
  const aan = [1.0, 1.387039845, 1.306562965, 1.175875602, 1.0, 0.785694958, 0.5411961, 0.275899379];
  const fdtY = new Float64Array(64);
  const fdtUV = new Float64Array(64);

  for (let i = 0; i < 64; i++) {
    const zi = ZIGZAG[i] ?? i;
    yTable[zi] = Math.max(1, Math.min(255, Math.floor(((STD_Y_QUANT[i] ?? 16) * sf + 50) / 100)));
    uvTable[zi] = Math.max(1, Math.min(255, Math.floor(((STD_UV_QUANT[i] ?? 17) * sf + 50) / 100)));
  }
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const idx = row * 8 + col;
      const denom = (aan[row] ?? 1) * (aan[col] ?? 1) * 8.0;
      const zi = ZIGZAG[idx] ?? idx;
      fdtY[idx] = 1.0 / ((yTable[zi] ?? 16) * denom);
      fdtUV[idx] = 1.0 / ((uvTable[zi] ?? 17) * denom);
    }
  }

  const bytes: number[] = [];
  const pushU16 = (v: number): void => { bytes.push((v >> 8) & 0xff, v & 0xff); };
  const pushDht = (nr: number[], vals: number[], clsId: number): void => {
    bytes.push(0xff, 0xc4);
    pushU16(2 + 1 + 16 + vals.length);
    bytes.push(clsId);
    for (let i = 1; i <= 16; i++) bytes.push(nr[i] ?? 0);
    for (const v of vals) bytes.push(v);
  };

  bytes.push(0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00);
  bytes.push(0xff, 0xdb, 0x00, 0x84, 0x00);
  for (let i = 0; i < 64; i++) bytes.push(yTable[i] ?? 16);
  bytes.push(0x01);
  for (let i = 0; i < 64; i++) bytes.push(uvTable[i] ?? 17);
  bytes.push(0xff, 0xc0, 0x00, 0x11, 0x08);
  pushU16(height);
  pushU16(width);
  bytes.push(0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01);
  pushDht(STD_DC_Y_NRCODES, STD_DC_Y_VALUES, 0x00);
  pushDht(STD_AC_Y_NRCODES, STD_AC_Y_VALUES, 0x10);
  pushDht(STD_DC_UV_NRCODES, STD_DC_UV_VALUES, 0x01);
  pushDht(STD_AC_UV_NRCODES, STD_AC_UV_VALUES, 0x11);
  bytes.push(0xff, 0xda, 0x00, 0x0c, 0x03, 0x01, 0x00, 0x02, 0x11, 0x03, 0x11, 0x00, 0x3f, 0x00);

  let bitAcc = 0;
  let bitCount = 0;
  const writeBits = (code: number, len: number): void => {
    let pos = len - 1;
    while (pos >= 0) {
      if ((code & (1 << pos)) !== 0) bitAcc |= 1 << (7 - bitCount);
      bitCount++;
      if (bitCount === 8) {
        bytes.push(bitAcc);
        if (bitAcc === 0xff) bytes.push(0x00);
        bitAcc = 0;
        bitCount = 0;
      }
      pos--;
    }
  };
  const writeHt = (table: Array<[number, number]>, sym: number): void => {
    const pair = table[sym] ?? [0, 0];
    writeBits(pair[0], pair[1]);
  };
  const encodeCategory = (val: number): [number, number] => {
    const abs = val < 0 ? -val : val;
    let cat = 0;
    let t = abs;
    while (t > 0) { cat++; t >>= 1; }
    const bits = val < 0 ? (val - 1) & ((1 << cat) - 1) : val;
    return [bits, cat];
  };

  const processDU = (
    du: Float64Array,
    fdt: Float64Array,
    prevDc: number,
    htDc: Array<[number, number]>,
    htAc: Array<[number, number]>,
  ): number => {
    const coeffs = fdctAndQuantize(du, fdt);
    const dcVal = coeffs[0] ?? 0;
    const diff = dcVal - prevDc;
    if (diff === 0) {
      writeHt(htDc, 0);
    } else {
      const [bits, cat] = encodeCategory(diff);
      writeHt(htDc, cat);
      writeBits(bits, cat);
    }

    let end0 = 63;
    while (end0 > 0 && (coeffs[end0] ?? 0) === 0) end0--;
    if (end0 === 0) {
      writeHt(htAc, 0x00);
      return dcVal;
    }

    let i = 1;
    while (i <= end0) {
      const startZero = i;
      while (i <= end0 && (coeffs[i] ?? 0) === 0) i++;
      let zeroes = i - startZero;
      while (zeroes >= 16) {
        writeHt(htAc, 0xf0);
        zeroes -= 16;
      }
      const [bits, cat] = encodeCategory(coeffs[i] ?? 0);
      const sym = (zeroes << 4) | cat;
      writeHt(htAc, sym);
      writeBits(bits, cat);
      i++;
    }
    if (end0 !== 63) {
      writeHt(htAc, 0x00);
    }
    return dcVal;
  };

  const yBlock = new Float64Array(64);
  const uBlock = new Float64Array(64);
  const vBlock = new Float64Array(64);
  let dcY = 0;
  let dcU = 0;
  let dcV = 0;

  for (let by = 0; by < height; by += 8) {
    for (let bx = 0; bx < width; bx += 8) {
      for (let py = 0; py < 8; py++) {
        const sy = Math.min(height - 1, by + py);
        for (let px = 0; px < 8; px++) {
          const sx = Math.min(width - 1, bx + px);
          const idx = (sy * width + sx) * 4;
          const r = at(rgba, idx);
          const g = at(rgba, idx + 1);
          const b = at(rgba, idx + 2);
          const blockIdx = py * 8 + px;
          yBlock[blockIdx] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
          uBlock[blockIdx] = -0.16874 * r - 0.33126 * g + 0.5 * b;
          vBlock[blockIdx] = 0.5 * r - 0.41869 * g - 0.08131 * b;
        }
      }
      dcY = processDU(yBlock, fdtY, dcY, HT_DC_Y, HT_AC_Y);
      dcU = processDU(uBlock, fdtUV, dcU, HT_DC_UV, HT_AC_UV);
      dcV = processDU(vBlock, fdtUV, dcV, HT_DC_UV, HT_AC_UV);
    }
  }

  if (bitCount > 0) {
    bytes.push(bitAcc | ((1 << (8 - bitCount)) - 1));
    if (bytes[bytes.length - 1] === 0xff) bytes.push(0x00);
  }
  bytes.push(0xff, 0xd9);
  return Buffer.from(bytes);
}

function reverseBits8(value: number): number {
  let out = 0;
  for (let i = 0; i < 8; i++) {
    if ((value & (1 << i)) !== 0) out |= 1 << (7 - i);
  }
  return out;
}

function encodeLosslessWebpFromRgba(rgba: Buffer, width: number, height: number, hasAlpha: boolean): Buffer {
  const bytes: number[] = [];
  let acc = 0;
  let bitsInAcc = 0;
  const writeBitsLsb = (value: number, count: number): void => {
    for (let i = 0; i < count; i++) {
      if ((value & (1 << i)) !== 0) acc |= 1 << bitsInAcc;
      bitsInAcc++;
      if (bitsInAcc === 8) {
        bytes.push(acc);
        acc = 0;
        bitsInAcc = 0;
      }
    }
  };

  writeBitsLsb(0x2f, 8);
  writeBitsLsb(width - 1, 14);
  writeBitsLsb(height - 1, 14);
  writeBitsLsb(hasAlpha ? 1 : 0, 1);
  writeBitsLsb(0, 3);
  writeBitsLsb(0, 1);
  writeBitsLsb(0, 1);
  writeBitsLsb(0, 1);

  const writeFixed256Tree = (alphabetSize: number): void => {
    writeBitsLsb(0, 1);
    writeBitsLsb(7, 4);
    const clLens = [2, 0, 2, 0, 0, 0, 0, 0, 1, 0, 0];
    for (const l of clLens) writeBitsLsb(l, 3);
    writeBitsLsb(0, 1);
    for (let i = 0; i < 256; i++) {
      writeBitsLsb(0, 1);
    }
    let remaining = alphabetSize - 256;
    while (remaining >= 10) {
      writeBitsLsb(0b01, 2);
      writeBitsLsb(7, 3);
      remaining -= 10;
    }
    if (remaining >= 3) {
      writeBitsLsb(0b01, 2);
      writeBitsLsb(remaining - 3, 3);
      remaining = 0;
    }
    while (remaining > 0) {
      writeBitsLsb(0b11, 2);
      remaining--;
    }
  };

  writeFixed256Tree(280);
  writeFixed256Tree(256);
  writeFixed256Tree(256);
  if (hasAlpha) {
    writeFixed256Tree(256);
  } else {
    writeBitsLsb(1, 1);
    writeBitsLsb(0, 1);
    writeBitsLsb(1, 1);
    writeBitsLsb(255, 8);
  }
  writeBitsLsb(1, 1);
  writeBitsLsb(0, 1);
  writeBitsLsb(0, 1);
  writeBitsLsb(0, 1);

  for (let i = 0; i < rgba.length; i += 4) {
    writeBitsLsb(reverseBits8(at(rgba, i + 1)), 8);
    writeBitsLsb(reverseBits8(at(rgba, i)), 8);
    writeBitsLsb(reverseBits8(at(rgba, i + 2)), 8);
    if (hasAlpha) {
      writeBitsLsb(reverseBits8(at(rgba, i + 3)), 8);
    }
  }
  if (bitsInAcc > 0) bytes.push(acc);

  const payload = Buffer.from(bytes);
  const riffSize = 4 + 8 + payload.length + (payload.length % 2);
  const header = Buffer.allocUnsafe(20);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(riffSize, 4);
  header.write('WEBP', 8, 'ascii');
  header.write('VP8L', 12, 'ascii');
  header.writeUInt32LE(payload.length, 16);
  return payload.length % 2 === 1
    ? Buffer.concat([header, payload, Buffer.from([0])])
    : Buffer.concat([header, payload]);
}

export function createDefaultNodeImageProcessor(): ImageProcessor {
  return {
    async transform(payload: ImageTransformPayload): Promise<{ outputBuffer: Buffer; previewDataUrl?: string }> {
      if (payload.inputFormat !== 'png') {
        throw new Error(
          `La conversion headless desde ${payload.inputFormat.toUpperCase()} requiere el motor visual de Electron.`,
        );
      }

      const decoded = decodePngToRgba(payload.inputBuffer);
      assertSafeImageDimensions(payload.targetWidth, payload.targetHeight, 'targetDimensions');
      let rgba = resizeRgbaBilinear(
        decoded.rgba,
        decoded.width,
        decoded.height,
        payload.targetWidth,
        payload.targetHeight,
      );

      let hasOutputAlpha = payload.hasAlpha;
      if (payload.targetFormat === 'jpeg') {
        rgba = compositeRgbaOverRgb(rgba, parseHexRgb(payload.backgroundHex));
        hasOutputAlpha = false;
      }

      let outputBuffer: Buffer;
      if (payload.targetFormat === 'png') {
        outputBuffer = encodePngFromRgba(rgba, payload.targetWidth, payload.targetHeight, payload.quality);
      } else if (payload.targetFormat === 'jpeg') {
        outputBuffer = encodeJpegFromRgb(rgba, payload.targetWidth, payload.targetHeight, payload.quality);
      } else {
        outputBuffer = encodeLosslessWebpFromRgba(
          rgba,
          payload.targetWidth,
          payload.targetHeight,
          hasOutputAlpha,
        );
      }

      return {
        outputBuffer,
        previewDataUrl: bufferToDataUrl(outputBuffer, payload.targetFormat),
      };
    },
  };
}

export function inspectImageFile(input: { path: string; projectRoot?: string }): ImageInspectResult {
  const safePath = assertSafeForgePath(input.path, {
    mustExist: true,
    projectRoot: input.projectRoot,
    allowedExtensions: ALLOWED_IMAGE_EXTENSIONS,
  });
  return inspectImageBuffer(readImageFileBounded(safePath), safePath);
}

function buildImageWarnings(
  inspected: ImageInspectResult,
  targetFormat: ImageFormat,
  backgroundHex: string,
  targetWidth: number,
  targetHeight: number,
): { alphaFlattened: boolean; warnings: string[] } {
  const warnings: string[] = [];
  const alphaFlattened = inspected.hasAlpha && targetFormat === 'jpeg';
  if (alphaFlattened) {
    warnings.push(
      `La imagen original tiene canal alfa; al exportar a JPEG se aplana sobre el fondo ${backgroundHex}.`,
    );
  }
  if (targetWidth < inspected.width || targetHeight < inspected.height) {
    warnings.push(
      `Redimension proporcional de ${inspected.width}x${inspected.height} a ${targetWidth}x${targetHeight}.`,
    );
  }
  return { alphaFlattened, warnings };
}

export async function previewImageTransform(
  request: ImageOptimizeRequest,
  processor: ImageProcessor,
): Promise<ImagePreviewResult> {
  const targetFormat = assertImageTargetFormat(request.targetFormat);
  const safeInput = assertSafeForgePath(request.inputPath, {
    mustExist: true,
    projectRoot: request.projectRoot,
    allowedExtensions: ALLOWED_IMAGE_EXTENSIONS,
  });
  const inputBuffer = readImageFileBounded(safeInput);
  const inspected = inspectImageBuffer(inputBuffer, safeInput);
  const quality = normalizeQuality(request.quality);
  const backgroundHex = normalizeHexBackground(request.backgroundHex);
  const target = computeTargetDimensions(
    inspected.width,
    inspected.height,
    request.maxWidth,
    request.maxHeight,
  );

  const transformed = await processor.transform({
    inputBuffer,
    inputFormat: inspected.format,
    sourceWidth: inspected.width,
    sourceHeight: inspected.height,
    targetFormat,
    targetWidth: target.width,
    targetHeight: target.height,
    quality,
    backgroundHex,
    hasAlpha: inspected.hasAlpha,
  });

  const estimatedBytes = transformed.outputBuffer.length;
  const sizeDeltaBytes = estimatedBytes - inspected.sizeBytes;
  const savingsPercent =
    inspected.sizeBytes > 0
      ? Number((((inspected.sizeBytes - estimatedBytes) / inspected.sizeBytes) * 100).toFixed(1))
      : 0;
  const { alphaFlattened, warnings } = buildImageWarnings(
    inspected,
    targetFormat,
    backgroundHex,
    target.width,
    target.height,
  );

  return {
    input: inspected,
    targetFormat,
    targetWidth: target.width,
    targetHeight: target.height,
    quality,
    backgroundHex,
    alphaFlattened,
    estimatedBytes,
    sizeDeltaBytes,
    savingsPercent,
    originalDataUrl: bufferToDataUrl(inputBuffer, inspected.format),
    previewDataUrl:
      transformed.previewDataUrl ?? bufferToDataUrl(transformed.outputBuffer, targetFormat),
    warnings,
  };
}

/** Sin salida elegida, el resultado queda siempre en la misma carpeta que la entrada. */
export function defaultOutputPathForImage(inputPath: string, targetFormat: ImageFormat): string {
  const ext = extname(inputPath);
  const base = ext ? inputPath.slice(0, -ext.length) : inputPath;
  const outExt = assertImageTargetFormat(targetFormat) === 'jpeg' ? '.jpg' : `.${targetFormat}`;
  const output = `${base}.forja${outExt}`;
  if (dirname(resolve(output)) !== dirname(resolve(inputPath))) {
    throw new Error('La salida por defecto debe quedar junto a la imagen de entrada.');
  }
  return output;
}

export async function optimizeImageFile(
  request: ImageOptimizeRequest,
  processor: ImageProcessor,
): Promise<ImageOptimizeResult> {
  const targetFormat = assertImageTargetFormat(request.targetFormat);
  const safeInput = assertSafeForgePath(request.inputPath, {
    mustExist: true,
    projectRoot: request.projectRoot,
    allowedExtensions: ALLOWED_IMAGE_EXTENSIONS,
  });
  const desiredOutput = request.outputPath?.trim()
    ? request.outputPath
    : defaultOutputPathForImage(safeInput, targetFormat);
  const safeOutput = assertSafeForgePath(desiredOutput, {
    mustExist: false,
    projectRoot: request.projectRoot,
    allowedExtensions: ALLOWED_IMAGE_EXTENSIONS,
  });
  assertDistinctOutputPath([safeInput], safeOutput);

  // La huella previa sale del mismo búfer ya acotado: calcularla desde el disco antes de medir
  // cargaba el archivo entero aunque superara el límite.
  const inputBuffer = readImageFileBounded(safeInput);
  const shaBefore = sha256Buffer(inputBuffer);
  const inspected = inspectImageBuffer(inputBuffer, safeInput);
  const quality = normalizeQuality(request.quality);
  const backgroundHex = normalizeHexBackground(request.backgroundHex);
  const target = computeTargetDimensions(
    inspected.width,
    inspected.height,
    request.maxWidth,
    request.maxHeight,
  );

  const transformed = await processor.transform({
    inputBuffer,
    inputFormat: inspected.format,
    sourceWidth: inspected.width,
    sourceHeight: inspected.height,
    targetFormat,
    targetWidth: target.width,
    targetHeight: target.height,
    quality,
    backgroundHex,
    hasAlpha: inspected.hasAlpha,
  });

  ensurePlainDirectory(dirname(safeOutput));
  writeBytesAtomic(safeOutput, transformed.outputBuffer);

  const shaAfter = sha256File(safeInput);
  const outputBytes = transformed.outputBuffer.length;
  const savingsPercent =
    inspected.sizeBytes > 0
      ? Number((((inspected.sizeBytes - outputBytes) / inspected.sizeBytes) * 100).toFixed(1))
      : 0;
  const { alphaFlattened, warnings } = buildImageWarnings(
    inspected,
    targetFormat,
    backgroundHex,
    target.width,
    target.height,
  );

  return {
    inputPath: safeInput,
    inputSha256Before: shaBefore,
    inputSha256After: shaAfter,
    inputUnchanged: shaBefore === shaAfter,
    outputPath: safeOutput,
    outputSha256: sha256Buffer(transformed.outputBuffer),
    format: targetFormat,
    width: target.width,
    height: target.height,
    originalBytes: inspected.sizeBytes,
    outputBytes,
    savingsPercent,
    quality,
    backgroundHex,
    alphaFlattened,
    originalDataUrl: bufferToDataUrl(inputBuffer, inspected.format),
    outputDataUrl:
      transformed.previewDataUrl ?? bufferToDataUrl(transformed.outputBuffer, targetFormat),
    warnings,
  };
}
