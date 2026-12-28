import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { dirname } from 'node:path';
import { inflateSync } from 'node:zlib';
import type {
  PdfComposeRequest,
  PdfComposeResult,
  PdfInputReceipt,
  PdfInspectResult,
  PdfPageInfo,
} from '../../contracts/src/forge.ts';
import { writeBytesAtomic, ensurePlainDirectory } from './security-primitives.ts';
import {
  assertDistinctOutputPath,
  assertSafeForgePath,
  sha256Buffer,
  sha256File,
} from './forge-paths.ts';

const MAX_PDF_BYTES = 50 * 1024 * 1024;
/**
 * Topes de descompresion FlateDecode. Solo se inflan flujos de objetos (/ObjStm) y contenidos de
 * pagina (/Contents); las imagenes se copian sin descomprimir. 16 MiB por flujo sobra para una pagina
 * muy densa, y 64 MiB por documento supera el tamano maximo de entrada (50 MiB) pero impide que un
 * archivo con muchas bombas pequenas sume gigabytes en el proceso principal.
 */
const MAX_PDF_STREAM_INFLATED_BYTES = 16 * 1024 * 1024;
const MAX_PDF_DOCUMENT_INFLATED_BYTES = 64 * 1024 * 1024;
const PDF_DECLARED_LIMITS = [
  'Las firmas digitales criptograficas previas no se preservan al recomponer o reordenar paginas.',
  'Los formularios interactivos (AcroForm) complejos y anotaciones widget se omiten al generar el PDF compuesto.',
  'No se recomponen documentos cifrados o protegidos con contrasena (/Encrypt).',
];

interface ParsedPdfObject {
  id: number;
  gen: number;
  dictText: string;
  bodyText: string;
  stream?: Buffer;
}

interface ParsedPageRecord {
  objectId: number;
  mediaBox: [number, number, number, number];
  cropBox?: [number, number, number, number];
  rotate: number;
  resourcesSpec: string;
  contentsIds: number[];
  textPreview: string;
}

interface ParsedPdfDocument {
  path: string;
  sha256: string;
  sizeBytes: number;
  pdfVersion: string;
  rootId: number;
  hasEncryption: boolean;
  hasSignatures: boolean;
  hasAcroForm: boolean;
  objects: Map<number, ParsedPdfObject>;
  pages: ParsedPageRecord[];
}

function skipPdfWhitespaceAndComments(source: string, start: number): number {
  let i = start;
  while (i < source.length) {
    const ch = source.charCodeAt(i);
    if (ch === 37) {
      while (i < source.length && source.charCodeAt(i) !== 10 && source.charCodeAt(i) !== 13) i++;
      continue;
    }
    if (ch === 0 || ch === 9 || ch === 10 || ch === 12 || ch === 13 || ch === 32) {
      i++;
      continue;
    }
    break;
  }
  return i;
}

function readBalancedDictionary(source: string, openIndex: number): { text: string; endIndex: number } {
  let depth = 0;
  let i = openIndex;
  while (i < source.length) {
    if (source[i] === '(') {
      i = skipLiteralString(source, i);
      continue;
    }
    if (source[i] === '<' && source[i + 1] === '<') {
      depth++;
      i += 2;
      continue;
    }
    if (source[i] === '>' && source[i + 1] === '>') {
      depth--;
      i += 2;
      if (depth <= 0) {
        return { text: source.slice(openIndex, i), endIndex: i };
      }
      continue;
    }
    if (source[i] === '%') {
      while (i < source.length && source.charCodeAt(i) !== 10 && source.charCodeAt(i) !== 13) i++;
      continue;
    }
    i++;
  }
  return { text: source.slice(openIndex), endIndex: source.length };
}

function skipLiteralString(source: string, openParenIndex: number): number {
  let depth = 0;
  let i = openParenIndex;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth <= 0) return i + 1;
    }
    i++;
  }
  return source.length;
}

function parseDirectLength(dictText: string): number | undefined {
  const match = /\/Length\s+(\d+)(?!\s+\d+\s+R)\b/.exec(dictText);
  if (!match?.[1]) return undefined;
  const value = Number.parseInt(match[1], 10);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** Bytes que aun puede inflar el documento en curso; se comparte entre todos sus flujos. */
interface PdfInflateBudget {
  remainingBytes: number;
}

function createPdfInflateBudget(): PdfInflateBudget {
  return { remainingBytes: MAX_PDF_DOCUMENT_INFLATED_BYTES };
}

function pdfInflateLimitError(): Error {
  const mb = (bytes: number) => Math.round(bytes / (1024 * 1024));
  return new Error(
    `El PDF contiene un flujo comprimido ilegible: supera el limite seguro de descompresion ` +
    `(${mb(MAX_PDF_STREAM_INFLATED_BYTES)} MB por flujo, ${mb(MAX_PDF_DOCUMENT_INFLATED_BYTES)} MB por documento).`,
  );
}

function decompressStreamIfFlate(dictText: string, stream: Buffer, budget: PdfInflateBudget): Buffer {
  if (/\/Filter\b/.test(dictText) && /\/FlateDecode\b/.test(dictText)) {
    const maxOutputLength = Math.min(MAX_PDF_STREAM_INFLATED_BYTES, budget.remainingBytes);
    // Presupuesto agotado: inflateSync no admite un tope de 0 y ningun flujo mas cabe.
    if (maxOutputLength < 1) throw pdfInflateLimitError();
    let inflated: Buffer;
    try {
      inflated = inflateSync(stream, { maxOutputLength });
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code === 'ERR_BUFFER_TOO_LARGE') throw pdfInflateLimitError();
      return stream;
    }
    budget.remainingBytes -= inflated.length;
    return inflated;
  }
  return stream;
}

export function scanPdfObjects(buffer: Buffer, budget: PdfInflateBudget = createPdfInflateBudget()): {
  objects: Map<number, ParsedPdfObject>;
  trailerDicts: string[];
} {
  const source = buffer.toString('latin1');
  const objects = new Map<number, ParsedPdfObject>();
  const trailerDicts: string[] = [];

  const isDigit = (ch: string | undefined): boolean => ch !== undefined && ch >= '0' && ch <= '9';
  const isWhitespace = (ch: string | undefined): boolean => ch !== undefined && /[\x00\x09\x0a\x0c\x0d\x20]/.test(ch);
  let cursor = 0;
  while (cursor < source.length) {
    const objIndex = source.indexOf('obj', cursor);
    if (objIndex < 0) break;
    let pos = objIndex;
    while (pos > cursor && isWhitespace(source[pos - 1])) pos--;
    const genEnd = pos;
    while (pos > cursor && isDigit(source[pos - 1])) pos--;
    const genStart = pos;
    while (pos > cursor && isWhitespace(source[pos - 1])) pos--;
    const idEnd = pos;
    while (pos > cursor && isDigit(source[pos - 1])) pos--;
    const idStart = pos;
    const next = source[objIndex + 3];
    let hasCommentOnLine = false;
    for (let k = idStart - 1; k >= 0; k--) {
      const ch = source[k];
      if (ch === '\n' || ch === '\r') break;
      if (ch === '%') {
        hasCommentOnLine = true;
        break;
      }
    }
    if (hasCommentOnLine || genEnd === objIndex || genStart === genEnd || idEnd === genStart || idStart === idEnd ||
      (idStart > 0 && !/[\x00\x09\x0a\x0c\x0d\x20\[\]()<>\/%]/.test(source[idStart - 1]!)) ||
      (next !== undefined && !/[\x00\x09\x0a\x0c\x0d\x20\[\]()<>\/%]/.test(next))) {
      cursor = objIndex + 3;
      continue;
    }
    const id = Number.parseInt(source.slice(idStart, idEnd), 10);
    const gen = Number.parseInt(source.slice(genStart, genEnd), 10);
    let bodyPos = skipPdfWhitespaceAndComments(source, objIndex + 3);
    const bodyStart = bodyPos;
    let dictText = '';
    let dictEnd = bodyPos;

    if (source[bodyPos] === '<' && source[bodyPos + 1] === '<') {
      const dict = readBalancedDictionary(source, bodyPos);
      dictText = dict.text;
      dictEnd = dict.endIndex;
      bodyPos = skipPdfWhitespaceAndComments(source, dictEnd);
    }

    if (source.startsWith('stream', bodyPos) && (source[bodyPos + 6] === '\r' || source[bodyPos + 6] === '\n')) {
      let dataStart = bodyPos + 6;
      if (source[dataStart] === '\r' && source[dataStart + 1] === '\n') dataStart += 2;
      else dataStart += 1;

      const declaredLen = parseDirectLength(dictText);
      let dataEnd = -1;
      if (declaredLen !== undefined && dataStart + declaredLen <= buffer.length) {
        const probe = source.slice(dataStart + declaredLen, Math.min(source.length, dataStart + declaredLen + 24));
        if (/^(?:\r?\n)?endstream\b/.test(probe)) {
          dataEnd = dataStart + declaredLen;
        }
      }
      if (dataEnd < 0) {
        let endStream = source.indexOf('endstream', dataStart);
        while (endStream >= 0) {
          const next = source[endStream + 9];
          if ((endStream === dataStart || source[endStream - 1] === '\n' || source[endStream - 1] === '\r') &&
              (next === undefined || !/[A-Za-z0-9_]/.test(next))) break;
          endStream = source.indexOf('endstream', endStream + 9);
        }
        dataEnd = endStream < 0 ? dataStart : endStream;
        if (dataEnd > dataStart && source[dataEnd - 1] === '\n') dataEnd--;
        if (dataEnd > dataStart && source[dataEnd - 1] === '\r') dataEnd--;
      }

      const streamBuf = Buffer.from(buffer.subarray(dataStart, dataEnd));
      const endObjIdx = source.indexOf('endobj', dataEnd);
      cursor = endObjIdx >= 0 ? endObjIdx + 6 : source.length;
      objects.set(id, {
        id,
        gen,
        dictText,
        bodyText: dictText,
        stream: streamBuf,
      });
      continue;
    }

    let scan = bodyStart;
    while (scan < source.length) {
      if (source[scan] === '(') {
        scan = skipLiteralString(source, scan);
        continue;
      }
      if (source[scan] === '%') {
        while (scan < source.length && source.charCodeAt(scan) !== 10 && source.charCodeAt(scan) !== 13) scan++;
        continue;
      }
      const prevCh = scan > 0 ? (source[scan - 1] ?? '') : '';
      const nextCh = scan + 6 < source.length ? (source[scan + 6] ?? '') : '';
      if (
        source.startsWith('endobj', scan) &&
        (scan === 0 || /[\s\]\)>]/.test(prevCh)) &&
        (scan + 6 >= source.length || /[\s%<\[]/.test(nextCh))
      ) {
        const rawBody = source.slice(bodyStart, scan).trim();
        objects.set(id, {
          id,
          gen,
          dictText: dictText || (rawBody.startsWith('<<') ? rawBody : ''),
          bodyText: rawBody,
        });
        cursor = scan + 6;
        break;
      }
      scan++;
    }
    if (scan >= source.length) {
      cursor = source.length;
    }
  }

  for (const obj of [...objects.values()]) {
    if (!/\/Type\s*\/ObjStm\b/.test(obj.dictText) || !obj.stream) continue;
    const countMatch = /\/N\s+(\d+)/.exec(obj.dictText);
    const firstMatch = /\/First\s+(\d+)/.exec(obj.dictText);
    if (!countMatch?.[1] || !firstMatch?.[1]) continue;
    const n = Number.parseInt(countMatch[1], 10);
    const first = Number.parseInt(firstMatch[1], 10);
    const unpacked = decompressStreamIfFlate(obj.dictText, obj.stream, budget).toString('latin1');
    const headerNums = unpacked.slice(0, first).trim().split(/\s+/).map(v => Number.parseInt(v, 10));
    const pairs: Array<{ id: number; offset: number }> = [];
    for (let i = 0; i + 1 < headerNums.length && pairs.length < n; i += 2) {
      const pid = headerNums[i];
      const poff = headerNums[i + 1];
      if (pid !== undefined && poff !== undefined) {
        pairs.push({ id: pid, offset: poff });
      }
    }
    for (let idx = 0; idx < pairs.length; idx++) {
      const pair = pairs[idx];
      if (!pair) continue;
      const startOffset = first + pair.offset;
      const nextPair = pairs[idx + 1];
      const endOffset = nextPair ? first + nextPair.offset : unpacked.length;
      const slice = unpacked.slice(startOffset, endOffset).trim();
      const dict = slice.startsWith('<<') ? readBalancedDictionary(slice, 0).text : '';
      if (!objects.has(pair.id)) {
        objects.set(pair.id, {
          id: pair.id,
          gen: 0,
          dictText: dict,
          bodyText: slice,
        });
      }
    }
  }

  const trailerPattern = /\btrailer\s*<</g;
  let trMatch: RegExpExecArray | null;
  while ((trMatch = trailerPattern.exec(source)) !== null) {
    const dict = readBalancedDictionary(source, trMatch.index + trMatch[0].length - 2);
    trailerDicts.push(dict.text);
  }
  for (const obj of objects.values()) {
    if (/\/Type\s*\/XRef\b/.test(obj.dictText)) {
      trailerDicts.push(obj.dictText);
    }
  }

  return { objects, trailerDicts };
}

function parseNumberTuple4(dictText: string, key: string): [number, number, number, number] | undefined {
  const escaped = key.replace('/', '\\/');
  const match = new RegExp(`${escaped}\\s*\\[\\s*([^\\]]+)\\]`).exec(dictText);
  if (!match?.[1]) return undefined;
  const nums = match[1].trim().split(/\s+/).map(Number);
  const a = nums[0];
  const b = nums[1];
  const c = nums[2];
  const d = nums[3];
  if (
    nums.length !== 4 ||
    a === undefined ||
    b === undefined ||
    c === undefined ||
    d === undefined ||
    [a, b, c, d].some(n => !Number.isFinite(n))
  ) {
    return undefined;
  }
  return [a, b, c, d];
}

function normalizeRotate(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0;
  const mod = ((Math.trunc(value) % 360) + 360) % 360;
  return mod;
}

function extractInlineOrRefSpec(dictText: string, key: string): string | undefined {
  const idx = dictText.indexOf(key);
  if (idx < 0) return undefined;
  const pos = skipPdfWhitespaceAndComments(dictText, idx + key.length);
  if (dictText[pos] === '<' && dictText[pos + 1] === '<') {
    return readBalancedDictionary(dictText, pos).text;
  }
  const refPattern = /(\d+)\s+(\d+)\s+R\b/y;
  refPattern.lastIndex = pos;
  const refMatch = refPattern.exec(dictText);
  if (refMatch?.[1] && refMatch[2]) return `${refMatch[1]} ${refMatch[2]} R`;
  return undefined;
}

function extractRefsFromArray(dictText: string, key: string): number[] {
  const escaped = key.replace('/', '\\/');
  const arrayMatch = new RegExp(`${escaped}\\s*\\[([^\\]]*)\\]`).exec(dictText);
  if (arrayMatch?.[1] !== undefined) {
    const ids: number[] = [];
    const refRegex = /(\d+)\s+\d+\s+R\b/g;
    let m: RegExpExecArray | null;
    while ((m = refRegex.exec(arrayMatch[1])) !== null) {
      if (m[1]) ids.push(Number.parseInt(m[1], 10));
    }
    return ids;
  }
  const singleMatch = new RegExp(`${escaped}\\s+(\\d+)\\s+\\d+\\s+R\\b`).exec(dictText);
  return singleMatch?.[1] ? [Number.parseInt(singleMatch[1], 10)] : [];
}

function decodePdfLiteralString(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    const next = raw[i + 1];
    if (next === undefined) break;
    if (next === 'n') { out += '\n'; i++; }
    else if (next === 'r') { out += '\r'; i++; }
    else if (next === 't') { out += '\t'; i++; }
    else if (next === 'b') { out += '\b'; i++; }
    else if (next === 'f') { out += '\f'; i++; }
    else if (next === '(' || next === ')' || next === '\\') { out += next; i++; }
    else if (/[0-7]/.test(next)) {
      const oct = /^[0-7]{1,3}/.exec(raw.slice(i + 1, i + 4))?.[0] ?? next;
      out += String.fromCharCode(Number.parseInt(oct, 8));
      i += oct.length;
    } else {
      out += next;
      i++;
    }
  }
  return out;
}

function extractTextFromContentBuffers(buffers: Buffer[]): string {
  const segments: string[] = [];
  for (const buf of buffers) {
    const content = buf.toString('latin1');
    let i = 0;
    while (i < content.length) {
      if (content[i] === '(') {
        const end = skipLiteralString(content, i);
        const literal = decodePdfLiteralString(content.slice(i + 1, Math.max(i + 1, end - 1)));
        const tail = content.slice(end, Math.min(content.length, end + 16));
        if (/^\s*(?:Tj|'|")/.test(tail) || segments.length >= 0) {
          if (literal.trim()) segments.push(literal.trim());
        }
        i = end;
        continue;
      }
      i++;
    }
  }
  return segments.join(' ').replace(/\s+/g, ' ').trim();
}

function pdfTooLargeError(): Error {
  return new Error(`El PDF supera el limite seguro de ${Math.round(MAX_PDF_BYTES / (1024 * 1024))} MB.`);
}

/**
 * Lee un PDF del disco comprobando el tamaño ANTES de cargarlo: un archivo enorme con extensión
 * .pdf se rechaza sin llegar a la memoria del proceso principal. La lectura va por el mismo
 * descriptor que se midió y nunca pasa del tamaño declarado, aunque el archivo crezca mientras
 * se lee.
 */
function readPdfFileBounded(safePath: string): Buffer {
  const fd = openSync(safePath, 'r');
  try {
    const declared = fstatSync(fd).size;
    if (declared > MAX_PDF_BYTES) throw pdfTooLargeError();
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

function parsePdfBuffer(filePath: string, buffer: Buffer): ParsedPdfDocument {
  if (buffer.length > MAX_PDF_BYTES) {
    throw pdfTooLargeError();
  }
  const header = buffer.subarray(0, 16).toString('latin1');
  const versionMatch = /^%PDF-(\d+\.\d+)/.exec(header);
  if (!versionMatch) {
    throw new Error(`El archivo no tiene una cabecera PDF valida: ${filePath}`);
  }

  const sha256 = sha256Buffer(buffer);
  const inflateBudget = createPdfInflateBudget();
  const { objects, trailerDicts } = scanPdfObjects(buffer, inflateBudget);
  const mergedTrailer = trailerDicts[trailerDicts.length - 1] ?? '';

  let rootId = 0;
  for (let i = trailerDicts.length - 1; i >= 0; i--) {
    const dict = trailerDicts[i];
    if (!dict) continue;
    const match = /\/Root\s+(\d+)\s+\d+\s+R\b/.exec(dict);
    if (match?.[1]) {
      rootId = Number.parseInt(match[1], 10);
      break;
    }
  }
  if (!rootId) {
    for (const obj of objects.values()) {
      if (/\/Type\s*\/Catalog\b/.test(obj.dictText)) {
        rootId = obj.id;
        break;
      }
    }
  }
  if (!rootId || !objects.has(rootId)) {
    throw new Error(`No se encontro el catalogo raiz (/Root) en el PDF: ${filePath}`);
  }

  const hasEncryption =
    trailerDicts.some(dict => /\/Encrypt\b/.test(dict)) ||
    /\/Encrypt\b/.test(mergedTrailer);

  let hasSignatures = false;
  let hasAcroForm = /\/AcroForm\b/.test(objects.get(rootId)?.dictText ?? '');
  for (const obj of objects.values()) {
    if (/\/Type\s*\/Sig\b|\/FT\s*\/Sig\b|\/ByteRange\b|\/SigFlags\b/.test(obj.dictText)) {
      hasSignatures = true;
    }
    if (/\/AcroForm\b|\/Subtype\s*\/Widget\b/.test(obj.dictText)) {
      hasAcroForm = true;
    }
  }

  const catalogObj = objects.get(rootId)!;
  const pagesRootMatch = /\/Pages\s+(\d+)\s+\d+\s+R\b/.exec(catalogObj.dictText);
  if (!pagesRootMatch?.[1]) {
    throw new Error(`El catalogo no apunta a un arbol /Pages valido: ${filePath}`);
  }
  const pagesRootId = Number.parseInt(pagesRootMatch[1], 10);

  const pages: ParsedPageRecord[] = [];
  const visited = new Set<number>();
  const decompressedContentsCache = new Map<number, Buffer>();

  interface InheritedAttrs {
    mediaBox: [number, number, number, number];
    cropBox?: [number, number, number, number];
    rotate: number;
    resourcesSpec: string;
  }

  const walkPagesTree = (nodeId: number, inherited: InheritedAttrs): void => {
    if (visited.has(nodeId)) return;
    visited.add(nodeId);
    const node = objects.get(nodeId);
    if (!node) return;
    const dict = node.dictText;
    const nextMediaBox = parseNumberTuple4(dict, '/MediaBox') ?? inherited.mediaBox;
    const nextCropBox = parseNumberTuple4(dict, '/CropBox') ?? inherited.cropBox;
    const rotateMatch = /\/Rotate\s+(-?\d+)/.exec(dict);
    const nextRotate = rotateMatch?.[1]
      ? normalizeRotate(Number.parseInt(rotateMatch[1], 10))
      : inherited.rotate;
    const nextResources = extractInlineOrRefSpec(dict, '/Resources') ?? inherited.resourcesSpec;

    const kids = extractRefsFromArray(dict, '/Kids');
    const isPagesNode = /\/Type\s*\/Pages\b/.test(dict) || kids.length > 0;
    if (isPagesNode && kids.length > 0) {
      for (const kidId of kids) {
        walkPagesTree(kidId, {
          mediaBox: nextMediaBox,
          cropBox: nextCropBox,
          rotate: nextRotate,
          resourcesSpec: nextResources,
        });
      }
      return;
    }

    if (!isPagesNode || /\/Type\s*\/Page\b/.test(dict)) {
      const contentsIds = extractRefsFromArray(dict, '/Contents');
      const contentBuffers: Buffer[] = [];
      for (const contentId of contentsIds) {
        const contentObj = objects.get(contentId);
        if (contentObj?.stream) {
          let decompressed = decompressedContentsCache.get(contentId);
          if (!decompressed) {
            decompressed = decompressStreamIfFlate(contentObj.dictText, contentObj.stream, inflateBudget);
            decompressedContentsCache.set(contentId, decompressed);
          }
          contentBuffers.push(decompressed);
        }
      }
      pages.push({
        objectId: nodeId,
        mediaBox: nextMediaBox,
        cropBox: nextCropBox,
        rotate: nextRotate,
        resourcesSpec: nextResources,
        contentsIds,
        textPreview: extractTextFromContentBuffers(contentBuffers).slice(0, 180),
      });
    }
  };

  walkPagesTree(pagesRootId, {
    mediaBox: [0, 0, 612, 792],
    rotate: 0,
    resourcesSpec: '<<>>',
  });

  return {
    path: filePath,
    sha256,
    sizeBytes: buffer.length,
    pdfVersion: versionMatch[1] ?? '1.4',
    rootId,
    hasEncryption,
    hasSignatures,
    hasAcroForm,
    objects,
    pages,
  };
}

function toInspectResult(doc: ParsedPdfDocument): PdfInspectResult {
  const pages: PdfPageInfo[] = doc.pages.map((page, index) => ({
    pageNumber: index + 1,
    widthPt: Number((page.mediaBox[2] - page.mediaBox[0]).toFixed(2)),
    heightPt: Number((page.mediaBox[3] - page.mediaBox[1]).toFixed(2)),
    rotate: page.rotate,
    textPreview: page.textPreview,
  }));
  return {
    path: doc.path,
    sha256: doc.sha256,
    sizeBytes: doc.sizeBytes,
    pdfVersion: doc.pdfVersion,
    pageCount: pages.length,
    pages,
    hasEncryption: doc.hasEncryption,
    hasSignatures: doc.hasSignatures,
    hasAcroForm: doc.hasAcroForm,
    declaredLimits: [...PDF_DECLARED_LIMITS],
  };
}

export function rewritePdfTextWithDeps(
  text: string,
  cloneObject: (origId: number) => number,
  skipParentRefs: boolean,
): string {
  const sanitized = skipParentRefs
    ? text
        .replace(/\/Parent\s+\d+\s+\d+\s+R\b/g, '')
        .replace(/\/P\s+\d+\s+\d+\s+R\b/g, '')
        .replace(/\/StructParents?\s+\d+/g, '')
    : text;

  let result = '';
  let i = 0;
  const refPattern = /(\d+)\s+(\d+)\s+R\b/y;
  while (i < sanitized.length) {
    if (sanitized[i] === '(') {
      const end = skipLiteralString(sanitized, i);
      result += sanitized.slice(i, end);
      i = end;
      continue;
    }
    if (sanitized[i] === '%') {
      const start = i;
      while (i < sanitized.length && sanitized.charCodeAt(i) !== 10 && sanitized.charCodeAt(i) !== 13) i++;
      result += sanitized.slice(start, i);
      continue;
    }
    const prevChar = i > 0 ? (sanitized[i - 1] ?? '') : '';
    refPattern.lastIndex = i;
    const refMatch = (i === 0 || /[\s\[<\]\)>]/.test(prevChar)) && sanitized[i]! >= '0' && sanitized[i]! <= '9'
      ? refPattern.exec(sanitized) : null;
    if (refMatch?.[1]) {
      const origId = Number.parseInt(refMatch[1], 10);
      const mappedId = cloneObject(origId);
      result += `${mappedId} 0 R`;
      i += refMatch[0].length;
      continue;
    }
    result += sanitized[i];
    i++;
  }
  return result;
}

function replaceStreamLengthInDict(dictText: string, streamLen: number): string {
  const stripped = dictText
    .replace(/\/Length\s+\d+\s+\d+\s+R\b/g, '')
    .replace(/\/Length\s+\d+\b/g, '');
  const closeIdx = stripped.lastIndexOf('>>');
  if (closeIdx < 0) return `<< /Length ${streamLen} >>`;
  return `${stripped.slice(0, closeIdx)} /Length ${streamLen} >>`;
}

function serializePdfObjects(entries: Array<{ id: number; body: Buffer }>): Buffer {
  const sorted = [...entries].sort((a, b) => a.id - b.id);
  const headerPrefix = Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'latin1');
  const chunks: Buffer[] = [headerPrefix];
  const offsets = new Map<number, number>();
  let totalBytes = headerPrefix.length;

  for (const entry of sorted) {
    offsets.set(entry.id, totalBytes);
    const header = Buffer.from(`${entry.id} 0 obj\n`, 'latin1');
    const footer = Buffer.from('\nendobj\n', 'latin1');
    chunks.push(header, entry.body, footer);
    totalBytes += header.length + entry.body.length + footer.length;
  }

  const maxId = sorted.reduce((max, item) => Math.max(max, item.id), 0);
  const xrefOffset = totalBytes;
  const xrefLines = [`xref`, `0 ${maxId + 1}`, `0000000000 65535 f `];
  for (let id = 1; id <= maxId; id++) {
    const off = offsets.get(id) ?? 0;
    xrefLines.push(`${String(off).padStart(10, '0')} 00000 n `);
  }
  const trailer =
    `${xrefLines.join('\n')}\n` +
    `trailer\n<< /Size ${maxId + 1} /Root 1 0 R >>\n` +
    `startxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(Buffer.from(trailer, 'latin1'));
  return Buffer.concat(chunks);
}

export function createSimplePdfBuffer(
  pages: Array<{ text: string; widthPt?: number; heightPt?: number; rotate?: number }>,
): Buffer {
  if (pages.length === 0) {
    throw new Error('Se requiere al menos una pagina para crear un PDF.');
  }

  const fontId = 3;
  const entries: Array<{ id: number; body: Buffer }> = [
    {
      id: fontId,
      body: Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', 'latin1'),
    },
  ];
  const pageIds: number[] = [];
  let nextId = 4;

  for (const page of pages) {
    const pageId = nextId++;
    const contentId = nextId++;
    pageIds.push(pageId);
    const escapedText = page.text
      .replace(/\\/g, '\\\\')
      .replace(/\(/g, '\\(')
      .replace(/\)/g, '\\)')
      .replace(/[\r\n]+/g, ' ');
    const width = page.widthPt ?? 612;
    const height = page.heightPt ?? 792;
    const rotate = normalizeRotate(page.rotate ?? 0);
    const streamStr = `BT\n/F1 12 Tf\n48 ${Math.max(72, height - 72)} Td\n(${escapedText}) Tj\nET`;
    const streamBytes = Buffer.from(streamStr, 'latin1');

    entries.push({
      id: contentId,
      body: Buffer.concat([
        Buffer.from(`<< /Length ${streamBytes.length} >>\nstream\n`, 'latin1'),
        streamBytes,
        Buffer.from('\nendstream', 'latin1'),
      ]),
    });

    const rotatePart = rotate !== 0 ? ` /Rotate ${rotate}` : '';
    entries.push({
      id: pageId,
      body: Buffer.from(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}]${rotatePart} /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`,
        'latin1',
      ),
    });
  }

  entries.unshift(
    {
      id: 1,
      body: Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'latin1'),
    },
    {
      id: 2,
      body: Buffer.from(
        `<< /Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] >>`,
        'latin1',
      ),
    },
  );

  return serializePdfObjects(entries);
}

export function inspectPdfFile(input: { path: string; projectRoot?: string }): PdfInspectResult {
  const safePath = assertSafeForgePath(input.path, {
    mustExist: true,
    projectRoot: input.projectRoot,
    allowedExtensions: ['.pdf'],
  });
  const doc = parsePdfBuffer(safePath, readPdfFileBounded(safePath));
  return toInspectResult(doc);
}

function validatePageNumbers(pages: number[], maxPage: number, label: string): void {
  if (!Array.isArray(pages) || pages.length === 0) {
    throw new Error(`Debes indicar numeros de pagina base 1 para ${label}.`);
  }
  for (const page of pages) {
    if (!Number.isInteger(page) || page < 1 || page > maxPage) {
      throw new Error(`Numero de pagina invalido (${page}); el documento tiene ${maxPage} paginas (base 1).`);
    }
  }
}

export function composePdfFiles(request: PdfComposeRequest): PdfComposeResult {
  if (!Array.isArray(request.inputPaths) || request.inputPaths.length === 0) {
    throw new Error('Selecciona al menos un archivo PDF de entrada.');
  }

  const safeInputs = request.inputPaths.map(p =>
    assertSafeForgePath(p, {
      mustExist: true,
      projectRoot: request.projectRoot,
      allowedExtensions: ['.pdf'],
    }),
  );
  const safeOutput = assertSafeForgePath(request.outputPath, {
    mustExist: false,
    projectRoot: request.projectRoot,
    allowedExtensions: ['.pdf'],
  });
  assertDistinctOutputPath(safeInputs, safeOutput);

  // Cada entrada se mide antes de cargarse y su huella previa sale del mismo búfer ya acotado:
  // calcularla desde el disco cargaba el archivo entero aunque superara el límite.
  const loadedInputs = safeInputs.map(p => {
    const buffer = readPdfFileBounded(p);
    return { sha256: sha256Buffer(buffer), doc: parsePdfBuffer(p, buffer) };
  });
  const beforeHashes = loadedInputs.map(item => item.sha256);
  const docs = loadedInputs.map(item => item.doc);

  for (const doc of docs) {
    if (doc.hasEncryption) {
      throw new Error(`El documento esta cifrado y no puede recomponerse en FORJA: ${doc.path}`);
    }
    if (doc.pages.length === 0) {
      throw new Error(`El PDF no contiene paginas legibles: ${doc.path}`);
    }
  }

  const chosen: Array<{ docIndex: number; pageIndexZero: number }> = [];
  if (request.operation === 'merge') {
    if (request.selections && request.selections.length > 0) {
      for (const sel of request.selections) {
        const doc = docs[sel.sourceIndex];
        if (!Number.isInteger(sel.sourceIndex) || !doc) {
          throw new Error(`Indice de documento fuente fuera de rango: ${sel.sourceIndex}.`);
        }
        const pages = sel.pages ?? Array.from({ length: doc.pages.length }, (_, i) => i + 1);
        validatePageNumbers(pages, doc.pages.length, `combinar ${doc.path}`);
        for (const p of pages) chosen.push({ docIndex: sel.sourceIndex, pageIndexZero: p - 1 });
      }
    } else {
      for (let d = 0; d < docs.length; d++) {
        const doc = docs[d];
        if (!doc) continue;
        for (let p = 0; p < doc.pages.length; p++) {
          chosen.push({ docIndex: d, pageIndexZero: p });
        }
      }
    }
  } else if (request.operation === 'extract') {
    const firstDoc = docs[0];
    if (docs.length !== 1 || !firstDoc) {
      throw new Error('La extraccion de paginas opera sobre exactamente un PDF de entrada.');
    }
    const pages = request.pages ?? [];
    validatePageNumbers(pages, firstDoc.pages.length, 'extraer paginas');
    for (const p of pages) chosen.push({ docIndex: 0, pageIndexZero: p - 1 });
  } else if (request.operation === 'reorder') {
    const firstDoc = docs[0];
    if (docs.length !== 1 || !firstDoc) {
      throw new Error('El reordenamiento de paginas opera sobre exactamente un PDF de entrada.');
    }
    const pages = request.pages ?? [];
    validatePageNumbers(pages, firstDoc.pages.length, 'reordenar paginas');
    const seen = new Set(pages);
    if (seen.size !== pages.length || pages.length !== firstDoc.pages.length) {
      throw new Error(
        `El reordenamiento debe incluir exactamente una vez cada pagina del 1 al ${firstDoc.pages.length}.`,
      );
    }
    for (const p of pages) chosen.push({ docIndex: 0, pageIndexZero: p - 1 });
  } else {
    throw new Error(`Operacion PDF no soportada: ${String(request.operation)}`);
  }

  if (chosen.length === 0) {
    throw new Error('La composicion no selecciono ninguna pagina.');
  }

  const outputEntries: Array<{ id: number; body: Buffer }> = [];
  const remapped = new Map<string, number>();
  let nextId = 3;

  const cloneObject = (docIndex: number, origId: number): number => {
    const key = `${docIndex}:${origId}`;
    const existing = remapped.get(key);
    if (existing !== undefined) return existing;

    const src = docs[docIndex]?.objects.get(origId);
    const assignedId = nextId++;
    remapped.set(key, assignedId);

    if (!src) {
      outputEntries.push({ id: assignedId, body: Buffer.from('null', 'latin1') });
      return assignedId;
    }

    if (/\/Type\s*\/Pages?\b/.test(src.dictText)) {
      outputEntries.push({ id: assignedId, body: Buffer.from('null', 'latin1') });
      return assignedId;
    }

    if (src.stream) {
      const updatedDict = replaceStreamLengthInDict(
        rewritePdfTextWithDeps(src.dictText, id => cloneObject(docIndex, id), true),
        src.stream.length,
      );
      outputEntries.push({
        id: assignedId,
        body: Buffer.concat([
          Buffer.from(`${updatedDict}\nstream\n`, 'latin1'),
          src.stream,
          Buffer.from('\nendstream', 'latin1'),
        ]),
      });
      return assignedId;
    }

    const rewrittenBody = rewritePdfTextWithDeps(src.bodyText, id => cloneObject(docIndex, id), true);
    outputEntries.push({ id: assignedId, body: Buffer.from(rewrittenBody, 'latin1') });
    return assignedId;
  };

  const newPageIds: number[] = [];
  const preservedRotations: number[] = [];

  for (const item of chosen) {
    const doc = docs[item.docIndex];
    const page = doc?.pages[item.pageIndexZero];
    if (!doc || !page) continue;
    const newPageId = nextId++;
    newPageIds.push(newPageId);
    preservedRotations.push(page.rotate);

    const rewrittenResources = rewritePdfTextWithDeps(
      page.resourcesSpec,
      id => cloneObject(item.docIndex, id),
      true,
    );
    const newContentIds = page.contentsIds.map(id => cloneObject(item.docIndex, id));
    const mediaBoxStr = `[${page.mediaBox.join(' ')}]`;
    const cropBoxPart = page.cropBox ? ` /CropBox [${page.cropBox.join(' ')}]` : '';
    const rotatePart = page.rotate !== 0 ? ` /Rotate ${page.rotate}` : '';
    const contentsPart =
      newContentIds.length === 1
        ? ` /Contents ${newContentIds[0]} 0 R`
        : newContentIds.length > 1
          ? ` /Contents [${newContentIds.map(id => `${id} 0 R`).join(' ')}]`
          : '';

    const pageDict =
      `<< /Type /Page /Parent 2 0 R /MediaBox ${mediaBoxStr}` +
      `${cropBoxPart}${rotatePart} /Resources ${rewrittenResources}${contentsPart} >>`;
    outputEntries.push({ id: newPageId, body: Buffer.from(pageDict, 'latin1') });
  }

  outputEntries.unshift(
    { id: 1, body: Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'latin1') },
    {
      id: 2,
      body: Buffer.from(
        `<< /Type /Pages /Count ${newPageIds.length} /Kids [${newPageIds.map(id => `${id} 0 R`).join(' ')}] >>`,
        'latin1',
      ),
    },
  );

  const outputBuffer = serializePdfObjects(outputEntries);
  ensurePlainDirectory(dirname(safeOutput));
  writeBytesAtomic(safeOutput, outputBuffer);

  const inputReceipts: PdfInputReceipt[] = safeInputs.map((inputPath, index) => {
    const sha256Before = beforeHashes[index] ?? '';
    const sha256After = sha256File(inputPath);
    return {
      path: inputPath,
      sha256Before,
      sha256After,
      pageCount: docs[index]?.pages.length ?? 0,
      unchanged: sha256After === sha256Before,
    };
  });

  const warnings: string[] = [];
  if (docs.some(d => d.hasSignatures)) {
    warnings.push(
      'Uno o mas PDF originales tenian firmas digitales; el nuevo documento compuesto no conserva firmas criptograficas previas.',
    );
  }
  if (docs.some(d => d.hasAcroForm)) {
    warnings.push(
      'Uno o mas PDF originales contenian formularios AcroForm/widgets; los campos interactivos no se conservan al recomponer.',
    );
  }

  return {
    operation: request.operation,
    outputPath: safeOutput,
    outputSha256: sha256Buffer(outputBuffer),
    outputBytes: outputBuffer.length,
    pageCount: newPageIds.length,
    inputReceipts,
    preservedRotations,
    warnings,
    declaredLimits: [...PDF_DECLARED_LIMITS],
  };
}
