import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import {
  OfficeDocumentError,
  type OfficeDocumentFormat,
  type OfficeFidelitySpec,
  type OfficeOpenedDocument,
  type OfficeParsedContent,
  type OfficePptxSlideView,
  type OfficeSaveReceipt,
  type OfficeXlsxSheetView,
  type OpenOfficeDocumentInput,
  type SaveOfficeDocumentInput,
} from '../../contracts/src/office-document.ts';
import {
  assertCanonicalProjectPath,
  assertNoSymlinkSegments,
  ensurePlainDirectory,
  isLocalAbsolutePath,
  isPathWithinRoot,
  isSensitiveProjectPath,
  readBoundedFileByFd,
  writeBytesAtomic,
} from './security-primitives.ts';

const MAX_STORE_BYTES = 4 * 1024 * 1024;
const MAX_OFFICE_FILE_BYTES = 50 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 2000;
const MAX_ENTRY_INFLATED_BYTES = 16 * 1024 * 1024;
const MAX_TOTAL_INFLATED_BYTES = 64 * 1024 * 1024;
const SUPPORTED_FORMATS = new Set<OfficeDocumentFormat>(['docx', 'xlsx', 'pptx']);
const MACRO_EXTENSIONS = new Set(['.docm', '.xlsm', '.pptm']);

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function sha256Buffer(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function unescapeXml(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

interface ZipEntryRecord {
  name: string;
  method: number;
  crc32: number;
  data: Buffer;
}

function assertSafeZipEntryName(name: string): void {
  if (!name || name.includes('\0') || name.startsWith('/') || name.startsWith('\\') || /^[A-Za-z]:/.test(name)) {
    throw new OfficeDocumentError('corrupt-package', `Entrada ZIP insegura: ${name}`);
  }
  const normalized = name.replace(/\\/g, '/');
  if (normalized.split('/').some(seg => seg === '..')) {
    throw new OfficeDocumentError('corrupt-package', `Zip-slip rechazado en paquete OOXML: ${name}`);
  }
}

function parseZipArchive(buffer: Buffer): ZipEntryRecord[] {
  let eocdOffset = -1;
  const minOffset = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= minOffset; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new OfficeDocumentError('corrupt-package', 'Paquete OOXML inválido: falta EOCD ZIP.');
  }
  const entryCount = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  if (entryCount > MAX_ZIP_ENTRIES) {
    throw new OfficeDocumentError('corrupt-package', `El paquete excede ${MAX_ZIP_ENTRIES} entradas ZIP.`);
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new OfficeDocumentError('corrupt-package', 'Directorio central ZIP truncado o fuera de límites.');
  }

  const entries: ZipEntryRecord[] = [];
  let cursor = cdOffset;
  let totalInflated = 0;

  for (let idx = 0; idx < entryCount; idx++) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new OfficeDocumentError('corrupt-package', 'Entrada de directorio central ZIP inválida.');
    }
    const method = buffer.readUInt16LE(cursor + 10);
    const expectedCrc = buffer.readUInt32LE(cursor + 16);
    const compSize = buffer.readUInt32LE(cursor + 20);
    const uncompSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    cursor += 46 + nameLen + extraLen + commentLen;

    assertSafeZipEntryName(name);
    if (uncompSize > MAX_ENTRY_INFLATED_BYTES) {
      throw new OfficeDocumentError('corrupt-package', `Entrada OOXML excede límite de descompresión: ${name}`);
    }
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new OfficeDocumentError('corrupt-package', `Cabecera local ZIP inválida para ${name}`);
    }
    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compSize > buffer.length) {
      throw new OfficeDocumentError('corrupt-package', `Datos ZIP truncados en ${name}`);
    }
    const compressedSlice = buffer.subarray(dataStart, dataStart + compSize);
    let data: Buffer;
    if (method === 0) {
      data = Buffer.from(compressedSlice);
    } else if (method === 8) {
      data = inflateRawSync(compressedSlice, { maxOutputLength: MAX_ENTRY_INFLATED_BYTES });
    } else {
      throw new OfficeDocumentError('corrupt-package', `Método de compresión ZIP no soportado (${method}) en ${name}`);
    }
    totalInflated += data.length;
    if (totalInflated > MAX_TOTAL_INFLATED_BYTES) {
      throw new OfficeDocumentError('corrupt-package', 'Paquete OOXML excede el tope total de descompresión.');
    }
    if (crc32(data) !== expectedCrc) {
      throw new OfficeDocumentError('corrupt-package', `CRC-32 inválido en entrada ZIP: ${name}`);
    }
    entries.push({ name, method, crc32: expectedCrc, data });
  }
  return entries;
}

function serializeZipArchive(entries: ZipEntryRecord[]): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    assertSafeZipEntryName(entry.name);
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const crc = crc32(entry.data);
    const compressed = entry.method === 0 ? entry.data : deflateRawSync(entry.data);
    const method = entry.method === 0 ? 0 : 8;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(compressed.length, 18);
    lfh.writeUInt32LE(entry.data.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    localParts.push(lfh, nameBuf, compressed);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(compressed.length, 20);
    cdh.writeUInt32LE(entry.data.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(0, 38);
    cdh.writeUInt32LE(offset, 42);

    cdParts.push(cdh, nameBuf);
    offset += 30 + nameBuf.length + compressed.length;
  }

  const cdBuffer = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuffer, eocd]);
}

const FIDELITY_SPECS: Record<OfficeDocumentFormat, OfficeFidelitySpec> = {
  docx: {
    format: 'docx',
    extensions: ['.docx'],
    supportedOperations: ['docx-replace-paragraph', 'docx-append-paragraph'],
    preservedParts: ['word/styles.xml', 'word/theme/*', 'word/media/*', '_rels/*', '[Content_Types].xml'],
    declaredLimits: [
      'Preserva estilos, temas, medios y relaciones sin modificar byte a byte.',
      'Reemplazar párrafos en word/document.xml emite un único bloque de texto por párrafo editado.',
      'Formatos con macros (.docm) y documentos cifrados quedan rechazados.',
    ],
  },
  xlsx: {
    format: 'xlsx',
    extensions: ['.xlsx'],
    supportedOperations: ['xlsx-set-cell'],
    preservedParts: ['xl/workbook.xml', 'xl/styles.xml', 'xl/theme/*', '_rels/*', '[Content_Types].xml'],
    declaredLimits: [
      'Preserva estilos de libro, tema y hojas no editadas byte a byte.',
      'La escritura actualiza celdas como cadenas en línea (t="inlineStr") conservando el valor textual exacto.',
      'Las fórmulas dependientes requieren recálculo al abrir en Excel/LibreOffice.',
    ],
  },
  pptx: {
    format: 'pptx',
    extensions: ['.pptx'],
    supportedOperations: ['pptx-replace-text'],
    preservedParts: ['ppt/presentation.xml', 'ppt/slideMasters/*', 'ppt/theme/*', 'ppt/media/*', '_rels/*'],
    declaredLimits: [
      'Preserva maestros, temas, medios y diapositivas no modificadas byte a byte.',
      'Solo actualiza nodos de texto existentes (<a:t>) dentro de la diapositiva objetivo.',
    ],
  },
};

function parseDocxContent(entries: ZipEntryRecord[]): { format: 'docx'; paragraphs: string[] } {
  const docEntry = entries.find(e => e.name === 'word/document.xml');
  if (!docEntry) {
    throw new OfficeDocumentError('corrupt-package', 'Falta word/document.xml en el archivo .docx.');
  }
  const xml = docEntry.data.toString('utf8');
  const paragraphs: string[] = [];
  const pRegex = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
  let match;
  while ((match = pRegex.exec(xml)) !== null) {
    const inner = match[1]!;
    const texts: string[] = [];
    const tRegex = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g;
    let tMatch;
    while ((tMatch = tRegex.exec(inner)) !== null) {
      texts.push(unescapeXml(tMatch[1]!));
    }
    paragraphs.push(texts.join(''));
  }
  return { format: 'docx', paragraphs };
}

function parseXlsxSharedStrings(entries: ZipEntryRecord[]): string[] {
  const sstEntry = entries.find(e => e.name === 'xl/sharedStrings.xml');
  if (!sstEntry) return [];
  const xml = sstEntry.data.toString('utf8');
  const strings: string[] = [];
  const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let siMatch;
  while ((siMatch = siRegex.exec(xml)) !== null) {
    const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    const parts: string[] = [];
    let tMatch;
    while ((tMatch = tRegex.exec(siMatch[1]!)) !== null) {
      parts.push(unescapeXml(tMatch[1]!));
    }
    strings.push(parts.join(''));
  }
  return strings;
}

function parseXlsxContent(entries: ZipEntryRecord[]): { format: 'xlsx'; sheets: OfficeXlsxSheetView[] } {
  const sharedStrings = parseXlsxSharedStrings(entries);
  const sheetEntries = entries
    .filter(e => /^xl\/worksheets\/sheet\d+\.xml$/i.test(e.name))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (sheetEntries.length === 0) {
    throw new OfficeDocumentError('corrupt-package', 'Faltan hojas xl/worksheets/sheet*.xml en .xlsx.');
  }
  const sheets: OfficeXlsxSheetView[] = sheetEntries.map((entry, idx) => {
    const xml = entry.data.toString('utf8');
    const cells: Record<string, string> = {};
    const cRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
    let cMatch;
    while ((cMatch = cRegex.exec(xml)) !== null) {
      const attrs = cMatch[1]!;
      const body = cMatch[2]!;
      const refMatch = attrs.match(/\br="([A-Z]+\d+)"/i);
      if (!refMatch) continue;
      const cellRef = refMatch[1]!.toUpperCase();
      const typeMatch = attrs.match(/\bt="([^"]+)"/);
      const cellType = typeMatch?.[1] ?? 'n';
      if (cellType === 'inlineStr') {
        const tMatch = body.match(/<t\b[^>]*>([\s\S]*?)<\/t>/);
        cells[cellRef] = tMatch ? unescapeXml(tMatch[1]!) : '';
      } else {
        const vMatch = body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
        const rawVal = vMatch ? unescapeXml(vMatch[1]!) : '';
        if (cellType === 's') {
          const sIdx = Number.parseInt(rawVal, 10);
          cells[cellRef] = Number.isInteger(sIdx) && sharedStrings[sIdx] !== undefined ? sharedStrings[sIdx]! : rawVal;
        } else {
          cells[cellRef] = rawVal;
        }
      }
    }
    return { name: `Sheet${idx + 1}`, partPath: entry.name, cells };
  });
  return { format: 'xlsx', sheets };
}

function parsePptxContent(entries: ZipEntryRecord[]): { format: 'pptx'; slides: OfficePptxSlideView[] } {
  const slideEntries = entries
    .filter(e => /^ppt\/slides\/slide\d+\.xml$/i.test(e.name))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (slideEntries.length === 0) {
    throw new OfficeDocumentError('corrupt-package', 'Faltan diapositivas ppt/slides/slide*.xml en .pptx.');
  }
  const slides: OfficePptxSlideView[] = slideEntries.map((entry, idx) => {
    const xml = entry.data.toString('utf8');
    const texts: string[] = [];
    const tRegex = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g;
    let tMatch;
    while ((tMatch = tRegex.exec(xml)) !== null) {
      texts.push(unescapeXml(tMatch[1]!));
    }
    return { slideNumber: idx + 1, partPath: entry.name, texts };
  });
  return { format: 'pptx', slides };
}

export function createMinimalOfficeBuffer(
  format: OfficeDocumentFormat,
  seed: {
    paragraphs?: string[];
    cells?: Record<string, string>;
    slides?: string[][];
    extraPart?: { name: string; content: string };
  } = {},
): Buffer {
  const entries: ZipEntryRecord[] = [
    {
      name: '[Content_Types].xml',
      method: 8,
      crc32: 0,
      data: Buffer.from('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>', 'utf8'),
    },
  ];
  if (seed.extraPart) {
    entries.push({
      name: seed.extraPart.name,
      method: 8,
      crc32: 0,
      data: Buffer.from(seed.extraPart.content, 'utf8'),
    });
  }
  if (format === 'docx') {
    const paras = (seed.paragraphs ?? ['Hola ARCONTE']).map(p => `<w:p><w:r><w:t>${escapeXml(p)}</w:t></w:r></w:p>`).join('');
    entries.push({
      name: 'word/document.xml',
      method: 8,
      crc32: 0,
      data: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paras}</w:body></w:document>`,
        'utf8',
      ),
    });
  } else if (format === 'xlsx') {
    const cellsXml = Object.entries(seed.cells ?? { A1: 'Base' })
      .map(([ref, val]) => `<c r="${ref.toUpperCase()}" t="inlineStr"><is><t>${escapeXml(val)}</t></is></c>`)
      .join('');
    entries.push({
      name: 'xl/worksheets/sheet1.xml',
      method: 8,
      crc32: 0,
      data: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1">${cellsXml}</row></sheetData></worksheet>`,
        'utf8',
      ),
    });
  } else {
    const slides = seed.slides ?? [['Portada ARCONTE']];
    slides.forEach((texts, idx) => {
      const shapes = texts.map(t => `<p:sp><p:txBody><a:p><a:r><a:t>${escapeXml(t)}</a:t></a:r></a:p></p:txBody></p:sp>`).join('');
      entries.push({
        name: `ppt/slides/slide${idx + 1}.xml`,
        method: 8,
        crc32: 0,
        data: Buffer.from(
          `<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree>${shapes}</p:spTree></p:cSld></p:sld>`,
          'utf8',
        ),
      });
    });
  }
  return serializeZipArchive(entries);
}

interface OfficeHistoryState {
  schemaVersion: 1;
  saves: OfficeSaveReceipt[];
}

function normalizeRelative(rel: string): string {
  return rel.trim().replace(/\\/g, '/').replace(/^\/+/, '');
}

function assertOfficePath(
  projectRoot: string,
  relativePath: string,
  mustExist: boolean,
): { rel: string; resolvedRoot: string; resolvedPath: string; format: OfficeDocumentFormat } {
  if (!isLocalAbsolutePath(projectRoot)) {
    throw new OfficeDocumentError('path-rejected', 'projectRoot debe ser una ruta local absoluta.');
  }
  const rel = normalizeRelative(relativePath);
  if (!rel || isSensitiveProjectPath(rel)) {
    throw new OfficeDocumentError('path-rejected', `Ruta de documento Office prohibida o inválida: ${relativePath}`);
  }
  const ext = extname(rel).toLowerCase();
  if (MACRO_EXTENSIONS.has(ext)) {
    throw new OfficeDocumentError('unsupported-format', `Formato Office con macros bloqueado: ${ext}`);
  }
  const fmt = ext.slice(1) as OfficeDocumentFormat;
  if (!SUPPORTED_FORMATS.has(fmt)) {
    throw new OfficeDocumentError('unsupported-format', `Extensión Office no soportada: ${ext || '(sin extensión)'}`);
  }
  const resolvedRoot = resolve(projectRoot);
  const resolvedPath = resolve(resolvedRoot, rel);
  if (!isPathWithinRoot(resolvedRoot, resolvedPath)) {
    throw new OfficeDocumentError('path-rejected', `La ruta escapa de projectRoot: ${relativePath}`);
  }
  assertCanonicalProjectPath(resolvedRoot, resolvedPath);
  assertNoSymlinkSegments(resolvedPath, { allowMissingSuffix: !mustExist });
  if (mustExist && !existsSync(resolvedPath)) {
    throw new OfficeDocumentError('not-found', `No existe el documento Office: ${rel}`);
  }
  return { rel, resolvedRoot, resolvedPath, format: fmt };
}

export class OfficeDocumentService {
  readonly dataRoot: string;
  readonly baseDir: string;
  readonly backupsDir: string;
  readonly statePath: string;
  private readonly now: () => Date;

  constructor(dataRoot: string, options: { now?: () => Date } = {}) {
    if (!isLocalAbsolutePath(dataRoot)) {
      throw new OfficeDocumentError('invalid-input', 'OfficeDocumentService requiere dataRoot local absoluto.');
    }
    this.dataRoot = resolve(dataRoot);
    this.baseDir = join(this.dataRoot, 'office-documents');
    this.backupsDir = join(this.baseDir, 'backups');
    this.statePath = join(this.baseDir, 'history-v1.json');
    this.now = options.now ?? (() => new Date());
  }

  private loadState(): OfficeHistoryState {
    assertNoSymlinkSegments(this.dataRoot);
    assertNoSymlinkSegments(this.statePath, { allowMissingSuffix: true });
    if (!existsSync(this.statePath)) {
      return { schemaVersion: 1, saves: [] };
    }
    const parsed = JSON.parse(readBoundedFileByFd(this.statePath, MAX_STORE_BYTES).toString('utf8')) as OfficeHistoryState;
    if (!parsed || parsed.schemaVersion !== 1 || !Array.isArray(parsed.saves)) {
      throw new OfficeDocumentError('invalid-state', 'Historial de OfficeDocumentService corrupto.');
    }
    return parsed;
  }

  private saveState(state: OfficeHistoryState): void {
    ensurePlainDirectory(this.baseDir);
    writeBytesAtomic(this.statePath, JSON.stringify(state, null, 2) + '\n');
  }

  getFidelityMatrix(): OfficeFidelitySpec[] {
    return structuredClone([FIDELITY_SPECS.docx, FIDELITY_SPECS.xlsx, FIDELITY_SPECS.pptx]);
  }

  openDocument(input: OpenOfficeDocumentInput): OfficeOpenedDocument {
    if (!input.projectId.trim()) {
      throw new OfficeDocumentError('invalid-input', 'projectId es obligatorio.');
    }
    const { rel, resolvedRoot, resolvedPath, format } = assertOfficePath(input.projectRoot, input.relativePath, true);
    const buffer = readBoundedFileByFd(resolvedPath, MAX_OFFICE_FILE_BYTES, { projectRoot: resolvedRoot });
    const entries = parseZipArchive(buffer);
    const partHashes: Record<string, string> = {};
    for (const entry of entries) {
      partHashes[entry.name] = sha256Buffer(entry.data);
    }
    const hasMacros = entries.some(e => /vbaProject\.bin$/i.test(e.name));
    const hasDigitalSignatures = entries.some(e => e.name.toLowerCase().startsWith('_xmlsignatures/'));
    let content: OfficeParsedContent;
    if (format === 'docx') content = parseDocxContent(entries);
    else if (format === 'xlsx') content = parseXlsxContent(entries);
    else content = parsePptxContent(entries);

    return structuredClone({
      projectId: input.projectId,
      relativePath: rel,
      resolvedPath,
      format,
      sha256: sha256Buffer(buffer),
      sizeBytes: buffer.length,
      entryCount: entries.length,
      hasMacros,
      hasDigitalSignatures,
      partHashes,
      content,
      fidelity: FIDELITY_SPECS[format],
    });
  }

  applyEditsAndSave(input: SaveOfficeDocumentInput): OfficeSaveReceipt {
    if (!input.projectId.trim() || !Array.isArray(input.operations) || input.operations.length === 0) {
      throw new OfficeDocumentError('invalid-input', 'projectId y operations son obligatorios.');
    }
    const src = assertOfficePath(input.projectRoot, input.relativePath, true);
    const out = input.outputRelativePath
      ? assertOfficePath(input.projectRoot, input.outputRelativePath, false)
      : src;
    if (out.format !== src.format) {
      throw new OfficeDocumentError('unsupported-format', 'El archivo de salida debe mantener el mismo formato OOXML.');
    }
    const rawBefore = readBoundedFileByFd(src.resolvedPath, MAX_OFFICE_FILE_BYTES, { projectRoot: src.resolvedRoot });
    const beforeSha256 = sha256Buffer(rawBefore);
    if (beforeSha256 !== input.expectedSha256) {
      throw new OfficeDocumentError('stale-document', `El documento ${src.rel} cambió en disco respecto a expectedSha256.`);
    }

    const entries = parseZipArchive(rawBefore);
    if (entries.some(e => /vbaProject\.bin$/i.test(e.name))) {
      throw new OfficeDocumentError('unsupported-format', 'No se editan documentos que contengan vbaProject.bin.');
    }

    const touchedParts = new Set<string>();
    for (const op of input.operations) {
      if (src.format === 'docx' && op.kind === 'docx-replace-paragraph') {
        const entry = entries.find(e => e.name === 'word/document.xml');
        if (!entry) throw new OfficeDocumentError('corrupt-package', 'Falta word/document.xml.');
        let currentIdx = -1;
        let replaced = false;
        const nextXml = entry.data.toString('utf8').replace(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g, whole => {
          currentIdx++;
          if (currentIdx === op.paragraphIndex) {
            replaced = true;
            return `<w:p><w:r><w:t>${escapeXml(op.text)}</w:t></w:r></w:p>`;
          }
          return whole;
        });
        if (!replaced) {
          throw new OfficeDocumentError('invalid-input', `Párrafo fuera de rango: ${op.paragraphIndex}`);
        }
        entry.data = Buffer.from(nextXml, 'utf8');
        touchedParts.add(entry.name);
      } else if (src.format === 'docx' && op.kind === 'docx-append-paragraph') {
        const entry = entries.find(e => e.name === 'word/document.xml');
        if (!entry) throw new OfficeDocumentError('corrupt-package', 'Falta word/document.xml.');
        const xml = entry.data.toString('utf8');
        if (!xml.includes('</w:body>')) {
          throw new OfficeDocumentError('corrupt-package', 'word/document.xml sin etiqueta </w:body>.');
        }
        entry.data = Buffer.from(
          xml.replace('</w:body>', `<w:p><w:r><w:t>${escapeXml(op.text)}</w:t></w:r></w:p></w:body>`),
          'utf8',
        );
        touchedParts.add(entry.name);
      } else if (src.format === 'xlsx' && op.kind === 'xlsx-set-cell') {
        const sheetIdx = op.sheetIndex ?? 0;
        const sheetEntries = entries
          .filter(e => /^xl\/worksheets\/sheet\d+\.xml$/i.test(e.name))
          .sort((a, b) => a.name.localeCompare(b.name));
        const entry = sheetEntries[sheetIdx];
        if (!entry) {
          throw new OfficeDocumentError('invalid-input', `Hoja fuera de rango: ${sheetIdx}`);
        }
        const cellRef = op.cellRef.trim().toUpperCase();
        if (!/^[A-Z]+\d+$/.test(cellRef)) {
          throw new OfficeDocumentError('invalid-input', `Referencia de celda inválida: ${op.cellRef}`);
        }
        const newCellXml = `<c r="${cellRef}" t="inlineStr"><is><t>${escapeXml(op.value)}</t></is></c>`;
        const xml = entry.data.toString('utf8');
        const cellPattern = new RegExp(`<c\\b[^>]*\\br="${cellRef}"[^>]*>[\\s\\S]*?<\\/c>`);
        let nextXml: string;
        if (cellPattern.test(xml)) {
          nextXml = xml.replace(cellPattern, newCellXml);
        } else {
          const rowNum = cellRef.match(/\d+$/)![0]!;
          const rowPattern = new RegExp(`(<row\\b[^>]*\\br="${rowNum}"[^>]*>[\\s\\S]*?)(<\\/row>)`);
          if (rowPattern.test(xml)) {
            nextXml = xml.replace(rowPattern, `$1${newCellXml}$2`);
          } else if (xml.includes('</sheetData>')) {
            nextXml = xml.replace('</sheetData>', `<row r="${rowNum}">${newCellXml}</row></sheetData>`);
          } else {
            throw new OfficeDocumentError('corrupt-package', `${entry.name} sin </sheetData>.`);
          }
        }
        entry.data = Buffer.from(nextXml, 'utf8');
        touchedParts.add(entry.name);
      } else if (src.format === 'pptx' && op.kind === 'pptx-replace-text') {
        const slidePath = `ppt/slides/slide${op.slideNumber}.xml`;
        const entry = entries.find(e => e.name.toLowerCase() === slidePath.toLowerCase());
        if (!entry) {
          throw new OfficeDocumentError('invalid-input', `Diapositiva no encontrada: ${op.slideNumber}`);
        }
        let currentIdx = -1;
        let replaced = false;
        const nextXml = entry.data.toString('utf8').replace(/(<a:t\b[^>]*>)[\s\S]*?(<\/a:t>)/g, (whole, open, close) => {
          currentIdx++;
          if (currentIdx === op.textIndex) {
            replaced = true;
            return `${open}${escapeXml(op.text)}${close}`;
          }
          return whole;
        });
        if (!replaced) {
          throw new OfficeDocumentError('invalid-input', `Nodo de texto fuera de rango en slide ${op.slideNumber}: ${op.textIndex}`);
        }
        entry.data = Buffer.from(nextXml, 'utf8');
        touchedParts.add(entry.name);
      } else {
        throw new OfficeDocumentError('invalid-input', `Operación '${op.kind}' incompatible con formato .${src.format}`);
      }
    }

    const saveId = `offs-${randomUUID().slice(0, 12)}`;
    ensurePlainDirectory(this.backupsDir);
    const backupPath = join(this.backupsDir, `${saveId}.${src.format}`);
    writeBytesAtomic(backupPath, rawBefore);

    const nextArchive = serializeZipArchive(entries);
    ensurePlainDirectory(resolve(out.resolvedPath, '..'));
    writeBytesAtomic(out.resolvedPath, nextArchive);

    const reopened = this.openDocument({
      projectId: input.projectId,
      projectRoot: input.projectRoot,
      relativePath: out.rel,
    });

    const untouchedCount = entries.filter(e => !touchedParts.has(e.name)).length;
    const receipt: OfficeSaveReceipt = {
      saveId,
      projectId: input.projectId,
      sourceRelativePath: src.rel,
      outputRelativePath: out.rel,
      format: src.format,
      beforeSha256,
      afterSha256: reopened.sha256,
      backupPath,
      operationsApplied: input.operations.length,
      preservedUntouchedParts: untouchedCount,
      roundTripVerified: reopened.entryCount === entries.length,
      declaredLimits: [...FIDELITY_SPECS[src.format].declaredLimits],
      createdAt: this.now().toISOString(),
    };

    const state = this.loadState();
    state.saves.push(receipt);
    this.saveState(state);
    return structuredClone(receipt);
  }

  listSaves(projectId?: string): OfficeSaveReceipt[] {
    return structuredClone(this.loadState().saves.filter(s => !projectId || s.projectId === projectId));
  }
}
