import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import {
  ForgeBuiltinModuleError,
  type ForgeBuiltinInvocationArtifactResult,
  type ForgeBuiltinModuleId,
  type ForgeBuiltinPackageSpec,
  type ForgeBuiltinPipelineResult,
} from '../../contracts/src/forge-builtin-modules.ts';
import type { CapabilityActionSpec, CapabilityReleaseRecord } from '../../contracts/src/capability.ts';
import type { StartForgeAcquisitionInput } from '../../contracts/src/forge-acquisition.ts';
import type { ArtifactRecord } from '../../contracts/src/artifact.ts';
import type { TrustedPublicKeyMap } from '../../contracts/src/forge-verifier.ts';
import type { AGENT_IDS } from '../../contracts/src/agent.ts';
import type { QaEvidenceRecord } from '../../contracts/src/qa.ts';
import type { ArtifactRegistryService } from './artifact-registry-service.ts';
import { ForgeAcquisitionService } from './forge-acquisition-service.ts';
import {
  computePackageDiff,
  ForgeActivationGateService,
  signForgeAttestation,
} from './forge-independent-verifier.ts';
import type { ForgeManifestRegistry } from './forge-manifest-registry.ts';
import type { ForgeModuleHost } from './forge-module-host.ts';
import { createSolidPngBuffer } from './image-capability.ts';
import { createSimplePdfBuffer } from './pdf-capability.ts';
import { readBoundedFileByFd } from './security-primitives.ts';
import { findUserNode, NODE_NOT_FOUND } from './user-node.ts';

const PDF_MODULE_SOURCE = `import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';

const rl = createInterface({ input: process.stdin });
const lines = rl[Symbol.asyncIterator]();
const startMsg = JSON.parse((await lines.next()).value);
const send = msg => process.stdout.write(JSON.stringify(msg) + '\\n');
const op = async msg => {
  send({ type: 'operation', ...msg });
  return JSON.parse((await lines.next()).value);
};

async function readDeclaredBytes(target) {
  const reply = await op({ operation: 'file-read', target });
  if (reply?.type !== 'operation-result' || typeof reply.contentBase64 !== 'string') {
    throw new Error('Lectura de archivo denegada o inválida.');
  }
  return Buffer.from(reply.contentBase64, 'base64');
}

function parseSimplePdf(buf) {
  const text = buf.toString('latin1');
  if (!text.startsWith('%PDF-')) {
    throw new Error('El archivo no tiene cabecera %PDF- válida.');
  }
  const versionMatch = /^%PDF-(\\d+\\.\\d+)/.exec(text);
  const pdfVersion = versionMatch ? versionMatch[1] : '1.4';
  const hasEncryption = /\\/Encrypt\\b/.test(text);
  const hasSignatures = /\\/ByteRange\\b|\\/Type\\s*\\/Sig\\b/.test(text);

  const objects = new Map();
  const objRe = /(\\d+)\\s+(\\d+)\\s+obj\\b([\\s\\S]*?)endobj/g;
  let match;
  while ((match = objRe.exec(text)) !== null) {
    objects.set(Number(match[1]), match[3]);
  }

  const pages = [];
  for (const [, body] of objects) {
    if (!/\\/Type\\s*\\/Page\\b(?!s)/.test(body)) continue;
    let widthPt = 612;
    let heightPt = 792;
    if (/\\/MediaBox\\b/.test(body)) {
      const boxMatch = /\\/MediaBox\\s*\\[\\s*([-\\d.]+)\\s+([-\\d.]+)\\s+([-\\d.]+)\\s+([-\\d.]+)\\s*\\]/.exec(body);
      if (!boxMatch) {
        throw new Error('MediaBox PDF inválido.');
      }
      const x0 = Number(boxMatch[1]);
      const y0 = Number(boxMatch[2]);
      const x1 = Number(boxMatch[3]);
      const y1 = Number(boxMatch[4]);
      if (!Number.isFinite(x0) || !Number.isFinite(y0) || !Number.isFinite(x1) || !Number.isFinite(y1) || x1 <= x0 || y1 <= y0) {
        throw new Error('MediaBox PDF inválido.');
      }
      widthPt = Math.max(1, x1 - x0);
      heightPt = Math.max(1, y1 - y0);
    }
    const contentsRef = /\\/Contents\\s+(\\d+)\\s+\\d+\\s+R/.exec(body);
    let streamText = 'BT /F1 12 Tf 48 700 Td () Tj ET';
    if (contentsRef) {
      const cBody = objects.get(Number(contentsRef[1])) || '';
      const sm = /stream\\r?\\n([\\s\\S]*?)\\r?\\nendstream/.exec(cBody);
      if (sm) streamText = sm[1];
    }
    pages.push({ widthPt, heightPt, streamText });
  }
  if (pages.length === 0) {
    throw new Error('El PDF no contiene páginas legibles.');
  }
  return {
    pdfVersion,
    byteSize: buf.length,
    sha256: createHash('sha256').update(buf).digest('hex'),
    hasEncryption,
    hasSignatures,
    pages,
  };
}

function buildComposedPdfText(selectedPages) {
  const entries = [
    { id: 1, body: '<< /Type /Catalog /Pages 2 0 R >>' },
    { id: 2, body: '' },
    { id: 3, body: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>' },
  ];
  const pageIds = [];
  let nextId = 4;
  for (const page of selectedPages) {
    const pageId = nextId++;
    const contentId = nextId++;
    pageIds.push(pageId);
    const streamLen = Buffer.byteLength(page.streamText, 'latin1');
    entries.push({
      id: contentId,
      body: '<< /Length ' + streamLen + ' >>\\nstream\\n' + page.streamText + '\\nendstream',
    });
    entries.push({
      id: pageId,
      body: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + page.widthPt + ' ' + page.heightPt + '] /Resources << /Font << /F1 3 0 R >> >> /Contents ' + contentId + ' 0 R >>',
    });
  }
  entries[1].body = '<< /Type /Pages /Count ' + pageIds.length + ' /Kids [' + pageIds.map(id => id + ' 0 R').join(' ') + '] >>';
  entries.sort((a, b) => a.id - b.id);

  const chunks = ['%PDF-1.4\\n'];
  const offsets = new Map();
  let cursor = Buffer.byteLength(chunks[0], 'latin1');
  for (const entry of entries) {
    offsets.set(entry.id, cursor);
    const block = entry.id + ' 0 obj\\n' + entry.body + '\\nendobj\\n';
    chunks.push(block);
    cursor += Buffer.byteLength(block, 'latin1');
  }
  const maxId = entries[entries.length - 1].id;
  const xrefLines = ['xref\\n0 ' + (maxId + 1) + '\\n', '0000000000 65535 f \\n'];
  for (let i = 1; i <= maxId; i++) {
    const off = offsets.get(i) ?? 0;
    xrefLines.push(String(off).padStart(10, '0') + ' 00000 n \\n');
  }
  const trailer = 'trailer\\n<< /Size ' + (maxId + 1) + ' /Root 1 0 R >>\\nstartxref\\n' + cursor + '\\n%%EOF\\n';
  const composed = chunks.join('') + xrefLines.join('') + trailer;
  if (!/^[\\x00-\\x7f]*$/.test(composed)) {
    throw new Error('El PDF compuesto contiene caracteres no ASCII.');
  }
  return composed;
}

try {
  if (startMsg.actionId === 'inspect') {
    const bytes = await readDeclaredBytes(startMsg.input.target);
    const parsed = parseSimplePdf(bytes);
    send({
      type: 'result',
      output: {
        pageCount: parsed.pages.length,
        pdfVersion: parsed.pdfVersion,
        byteSize: parsed.byteSize,
        sha256: parsed.sha256,
        hasEncryption: parsed.hasEncryption,
        hasSignatures: parsed.hasSignatures,
        declaredLimits: ['Firmas digitales previas y formularios AcroForm se omiten al recomponer.'],
      },
    });
  } else if (startMsg.actionId === 'compose') {
    const inputSha256s = [];
    const chosen = [];
    for (const sel of startMsg.input.selections) {
      const bytes = await readDeclaredBytes(sel.target);
      const parsed = parseSimplePdf(bytes);
      if (parsed.hasEncryption) {
        throw new Error('No se permiten PDFs cifrados.');
      }
      inputSha256s.push(parsed.sha256);
      const pages = sel.pages ?? parsed.pages.map((_, idx) => idx + 1);
      for (const p of pages) {
        const page = parsed.pages[p - 1];
        if (!page) throw new Error('Página fuera de rango.');
        chosen.push(page);
      }
    }
    const composedText = buildComposedPdfText(chosen);
    if (Buffer.byteLength(composedText, 'utf8') > 240 * 1024) {
      throw new Error('El PDF compuesto excede el límite por invocación.');
    }
    const writeReply = await op({
      operation: 'file-write',
      target: startMsg.input.outputTarget,
      content: composedText,
    });
    if (writeReply?.type !== 'operation-result' || typeof writeReply.artifactId !== 'string') {
      throw new Error('No se pudo publicar el artefacto PDF.');
    }
    send({
      type: 'result',
      output: {
        outputTarget: startMsg.input.outputTarget,
        artifactId: writeReply.artifactId,
        pageCount: chosen.length,
        outputSha256: createHash('sha256').update(composedText, 'utf8').digest('hex'),
        inputSha256s,
      },
    });
  } else {
    throw new Error('Acción PDF desconocida.');
  }
} finally {
  rl.close();
}
`;

const IMAGE_MODULE_SOURCE = `import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { deflateSync, inflateSync } from 'node:zlib';

const rl = createInterface({ input: process.stdin });
const lines = rl[Symbol.asyncIterator]();
const startMsg = JSON.parse((await lines.next()).value);
const send = msg => process.stdout.write(JSON.stringify(msg) + '\\n');
const op = async msg => {
  send({ type: 'operation', ...msg });
  return JSON.parse((await lines.next()).value);
};

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.allocUnsafe(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

function decodePng(buf) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buf.length < 33 || !buf.subarray(0, 8).equals(sig)) {
    throw new Error('Firma PNG inválida.');
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  let sawIhdr = false;
  let sawIend = false;
  const idat = [];
  while (offset + 12 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    if (length > 40 * 1024 * 1024 || offset + 12 + length > buf.length) {
      throw new Error('Chunk PNG inválido o truncado.');
    }
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const data = buf.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;
    if (type === 'IHDR') {
      if (data.length !== 13) throw new Error('Chunk IHDR PNG inválido.');
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const bitDepth = data[8];
      colorType = data[9];
      const compressionMethod = data[10];
      const filterMethod = data[11];
      const interlaceMethod = data[12];
      if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
        throw new Error('Solo se admiten PNG de 8 bits RGB/RGBA.');
      }
      if (compressionMethod !== 0 || filterMethod !== 0 || interlaceMethod !== 0) {
        throw new Error('Solo se admiten PNG estándar sin entrelazado Adam7.');
      }
      sawIhdr = true;
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      sawIend = true;
      break;
    }
  }
  if (!sawIhdr || !sawIend || !width || !height || width > 4096 || height > 4096 || idat.length === 0) {
    throw new Error('PNG sin IHDR, IDAT o IEND válidos.');
  }
  const channels = colorType === 6 ? 4 : 3;
  const stride = width * channels;
  const expectedRawLen = height * (stride + 1);
  const raw = inflateSync(Buffer.concat(idat), { maxOutputLength: expectedRawLen });
  if (raw.length < expectedRawLen) {
    throw new Error('Datos IDAT PNG truncados o incompletos.');
  }
  const rgba = Buffer.allocUnsafe(width * height * 4);
  const prevRow = Buffer.alloc(stride);
  const curRow = Buffer.alloc(stride);
  let pos = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[pos++];
    for (let x = 0; x < stride; x++) {
      const v = raw[pos++];
      const a = x >= channels ? curRow[x - channels] : 0;
      const b = prevRow[x];
      const c = x >= channels ? prevRow[x - channels] : 0;
      if (filter === 0) curRow[x] = v;
      else if (filter === 1) curRow[x] = (v + a) & 0xff;
      else if (filter === 2) curRow[x] = (v + b) & 0xff;
      else if (filter === 3) curRow[x] = (v + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) curRow[x] = (v + paeth(a, b, c)) & 0xff;
      else throw new Error('Filtro PNG no soportado.');
    }
    curRow.copy(prevRow);
    for (let x = 0; x < width; x++) {
      const dst = (y * width + x) * 4;
      const src = x * channels;
      rgba[dst] = curRow[src];
      rgba[dst + 1] = curRow[src + 1];
      rgba[dst + 2] = curRow[src + 2];
      rgba[dst + 3] = channels === 4 ? curRow[src + 3] : 255;
    }
  }
  return { width, height, rgba };
}

function resizeRgbaNearest(src, srcW, srcH, dstW, dstH) {
  const out = Buffer.allocUnsafe(dstW * dstH * 4);
  for (let y = 0; y < dstH; y++) {
    const sy = Math.min(srcH - 1, Math.floor((y * srcH) / dstH));
    for (let x = 0; x < dstW; x++) {
      const sx = Math.min(srcW - 1, Math.floor((x * srcW) / dstW));
      const sOff = (sy * srcW + sx) * 4;
      const dOff = (y * dstW + x) * 4;
      out[dOff] = src[sOff];
      out[dOff + 1] = src[sOff + 1];
      out[dOff + 2] = src[sOff + 2];
      out[dOff + 3] = src[sOff + 3];
    }
  }
  return out;
}

function encodePng(rgba, width, height) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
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
    raw[rowStart] = 0;
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }
  const compressed = deflateSync(raw, { level: 6 });
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', compressed), pngChunk('IEND', Buffer.alloc(0))]);
}

async function readDeclaredBytes(target) {
  const reply = await op({ operation: 'file-read', target });
  if (reply?.type !== 'operation-result' || typeof reply.contentBase64 !== 'string') {
    throw new Error('Lectura de imagen denegada o inválida.');
  }
  return Buffer.from(reply.contentBase64, 'base64');
}

try {
  if (startMsg.actionId === 'inspect') {
    const bytes = await readDeclaredBytes(startMsg.input.target);
    const decoded = decodePng(bytes);
    send({
      type: 'result',
      output: {
        format: 'png',
        width: decoded.width,
        height: decoded.height,
        byteSize: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      },
    });
  } else if (startMsg.actionId === 'optimize') {
    const bytes = await readDeclaredBytes(startMsg.input.target);
    const decoded = decodePng(bytes);
    let scale = 1;
    if (typeof startMsg.input.maxWidth === 'number' && decoded.width > startMsg.input.maxWidth) {
      scale = Math.min(scale, startMsg.input.maxWidth / decoded.width);
    }
    if (typeof startMsg.input.maxHeight === 'number' && decoded.height > startMsg.input.maxHeight) {
      scale = Math.min(scale, startMsg.input.maxHeight / decoded.height);
    }
    const targetWidth = Math.max(1, Math.round(decoded.width * scale));
    const targetHeight = Math.max(1, Math.round(decoded.height * scale));
    const resized = resizeRgbaNearest(decoded.rgba, decoded.width, decoded.height, targetWidth, targetHeight);
    const outPng = encodePng(resized, targetWidth, targetHeight);
    const outBase64 = outPng.toString('base64');
    if (Buffer.byteLength(outBase64, 'utf8') > 240 * 1024) {
      throw new Error('La imagen optimizada excede el límite por invocación.');
    }
    const writeReply = await op({
      operation: 'file-write',
      target: startMsg.input.outputTarget,
      content: outBase64,
    });
    if (writeReply?.type !== 'operation-result' || typeof writeReply.artifactId !== 'string') {
      throw new Error('No se pudo publicar el artefacto PNG.');
    }
    send({
      type: 'result',
      output: {
        outputTarget: startMsg.input.outputTarget,
        artifactId: writeReply.artifactId,
        format: 'png',
        sourceWidth: decoded.width,
        sourceHeight: decoded.height,
        targetWidth,
        targetHeight,
        outputSha256: createHash('sha256').update(outPng).digest('hex'),
      },
    });
  } else {
    throw new Error('Acción de imagen desconocida.');
  }
} finally {
  rl.close();
}
`;

export function getBuiltinModuleSpec(moduleId: ForgeBuiltinModuleId, version: string): ForgeBuiltinPackageSpec {
  return {
    moduleId,
    version,
    entrypoint: 'main.mjs',
    packageFiles: ['LICENSE', 'README.md', 'main.mjs'],
  };
}

function actionsForBuiltinModule(moduleId: ForgeBuiltinModuleId): CapabilityActionSpec[] {
  if (moduleId === 'forge-pdf') {
    return [
      {
        id: 'inspect',
        description: 'Inspecciona versión, páginas, cifrado y firma de un PDF autorizado.',
        inputSchema: {
          type: 'object',
          required: ['target'],
          properties: { target: { type: 'string', minLength: 1 } },
          additionalProperties: false,
        },
        outputSchema: {
          type: 'object',
          required: ['pageCount', 'pdfVersion', 'byteSize', 'sha256', 'hasEncryption', 'hasSignatures'],
          properties: {
            pageCount: { type: 'integer', minimum: 1 },
            pdfVersion: { type: 'string', minLength: 1 },
            byteSize: { type: 'integer', minimum: 1 },
            sha256: { type: 'string', minLength: 64, maxLength: 64 },
            hasEncryption: { type: 'boolean' },
            hasSignatures: { type: 'boolean' },
            declaredLimits: { type: 'array', items: { type: 'string' } },
          },
          additionalProperties: false,
        },
        effects: ['read-project-files'],
      },
      {
        id: 'compose',
        description: 'Compone o reordena páginas seleccionadas de PDFs autorizados.',
        inputSchema: {
          type: 'object',
          required: ['outputTarget', 'selections'],
          properties: {
            outputTarget: { type: 'string', minLength: 1 },
            selections: {
              type: 'array',
              minItems: 1,
              items: {
                type: 'object',
                required: ['target'],
                properties: {
                  target: { type: 'string', minLength: 1 },
                  pages: { type: 'array', minItems: 1, items: { type: 'integer', minimum: 1 } },
                },
                additionalProperties: false,
              },
            },
          },
          additionalProperties: false,
        },
        outputSchema: {
          type: 'object',
          required: ['outputTarget', 'artifactId', 'pageCount', 'outputSha256', 'inputSha256s'],
          properties: {
            outputTarget: { type: 'string', minLength: 1 },
            artifactId: { type: 'string', minLength: 1 },
            pageCount: { type: 'integer', minimum: 1 },
            outputSha256: { type: 'string', minLength: 64, maxLength: 64 },
            inputSha256s: { type: 'array', items: { type: 'string', minLength: 64, maxLength: 64 } },
          },
          additionalProperties: false,
        },
        effects: ['read-project-files', 'write-declared-output'],
      },
    ];
  }

  return [
    {
      id: 'inspect',
      description: 'Inspecciona formato, dimensiones y huella de una imagen PNG autorizada.',
      inputSchema: {
        type: 'object',
        required: ['target'],
        properties: { target: { type: 'string', minLength: 1 } },
        additionalProperties: false,
      },
      outputSchema: {
        type: 'object',
        required: ['format', 'width', 'height', 'byteSize', 'sha256'],
        properties: {
          format: { type: 'string', enum: ['png'] },
          width: { type: 'integer', minimum: 1 },
          height: { type: 'integer', minimum: 1 },
          byteSize: { type: 'integer', minimum: 1 },
          sha256: { type: 'string', minLength: 64, maxLength: 64 },
        },
        additionalProperties: false,
      },
      effects: ['read-project-files'],
    },
    {
      id: 'optimize',
      description: 'Redimensiona y optimiza una imagen PNG dentro de límites declarados.',
      inputSchema: {
        type: 'object',
        required: ['target', 'outputTarget'],
        properties: {
          target: { type: 'string', minLength: 1 },
          outputTarget: { type: 'string', minLength: 1 },
          maxWidth: { type: 'integer', minimum: 1, maximum: 4096 },
          maxHeight: { type: 'integer', minimum: 1, maximum: 4096 },
        },
        additionalProperties: false,
      },
      outputSchema: {
        type: 'object',
        required: ['outputTarget', 'artifactId', 'format', 'sourceWidth', 'sourceHeight', 'targetWidth', 'targetHeight', 'outputSha256'],
        properties: {
          outputTarget: { type: 'string', minLength: 1 },
          artifactId: { type: 'string', minLength: 1 },
          format: { type: 'string', enum: ['png'] },
          sourceWidth: { type: 'integer', minimum: 1 },
          sourceHeight: { type: 'integer', minimum: 1 },
          targetWidth: { type: 'integer', minimum: 1 },
          targetHeight: { type: 'integer', minimum: 1 },
          outputSha256: { type: 'string', minLength: 64, maxLength: 64 },
        },
        additionalProperties: false,
      },
      effects: ['read-project-files', 'write-declared-output'],
    },
  ];
}

export function buildBuiltinAcquisitionInput(
  moduleId: ForgeBuiltinModuleId,
  version: string,
  options: { previousSafeVersion?: string | null; overwriteDraft?: boolean } = {},
): StartForgeAcquisitionInput {
  const isPdf = moduleId === 'forge-pdf';
  return {
    capabilityId: moduleId,
    version,
    name: isPdf ? 'Capacidades PDF de FORJA' : 'Capacidades de Imagen de FORJA',
    goal: isPdf
      ? 'Inspeccionar, fusionar y reordenar páginas PDF en módulo aislado.'
      : 'Inspeccionar y optimizar imágenes PNG dentro de límites seguros.',
    examples: [
      isPdf ? 'Reordenar páginas de input/doc-a.pdf e input/doc-b.pdf' : 'Optimizar input/logo.png a máximo 32x32 px',
    ],
    acceptanceCriteria: [
      {
        id: `${moduleId}-functional`,
        title: isPdf ? 'Ejecuta inspect y compose PDF sin errores' : 'Ejecuta inspect y optimize PNG sin errores',
        mandatory: true,
        verificationMethod: 'node-module-stdio-smoke',
      },
    ],
    overwriteDraft: options.overwriteDraft ?? false,
    source: {
      sourceKind: 'built-in-forge',
      location: `forja://builtin/${moduleId}@${version}`,
      commitOrHash: createHash('sha256')
        .update(isPdf ? PDF_MODULE_SOURCE : IMAGE_MODULE_SOURCE, 'utf8')
        .digest('hex'),
      authors: ['ARCONTE FORJA'],
      licensing: {
        spdxExpression: 'MIT',
        notices: ['Copyright (c) 2026 ARCONTE'],
        attributionPreserved: true,
        dependencies: [],
        compatibilityResolved: true,
      },
      runtime: {
        entrypoint: 'main.mjs',
        engine: 'node',
        platforms: [`${process.platform}-${process.arch}`, process.platform],
        runtimeVersionRange: '>=24.0.0',
        compatibleDependencies: { node: '24' },
      },
      actions: actionsForBuiltinModule(moduleId),
      permissions: {
        files: isPdf ? ['input/*.pdf', 'output/*.pdf'] : ['input/*.png', 'output/*.png'],
        processes: [],
        network: [],
        accounts: [],
        allowPrivilegeEscalation: false,
        allowPowerControl: false,
      },
      uiExtensions: {
        extensionPoints: [isPdf ? 'document-action' : 'workflow-tool'],
        associatedDocuments: ['README.md'],
        injectsIntoPrivilegedRenderer: false,
      },
      lifecycle: {
        migrations: [],
        disableStrategy: `Deshabilitar acciones de ${moduleId} en el registro.`,
        rollbackStrategy: `Revertir ${moduleId} a la versión segura anterior verificada.`,
        previousSafeVersion: options.previousSafeVersion ?? null,
      },
    },
  };
}

async function runModuleSelfTestInProcess(
  moduleId: ForgeBuiltinModuleId,
  nodeExecutable: string,
  mainJsPath: string,
  actionId: string,
  input: Record<string, unknown>,
  virtualFiles: Map<string, Buffer>,
): Promise<{ output: Record<string, unknown>; writes: Map<string, Buffer> }> {
  const maxOutputBytes = 4 * 1024 * 1024;
  const maxOperations = 64;
  return new Promise((resolveRun, rejectRun) => {
    // Mismo tope que el anfitrión normal de módulos: un módulo que reserve memoria sin escribir salida
    // ya no crece hasta que lo corte el plazo.
    const child = spawn(nodeExecutable, ['--max-old-space-size=128', mainJsPath], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const writes = new Map<string, Buffer>();
    let buffer = '';
    let stderr = '';
    let finished = false;
    let outputBytes = 0;
    let operations = 0;
    let output: Record<string, unknown> | undefined;
    const timer = setTimeout(() => fail(new Error(`${moduleId} superó el tiempo límite en autocomprobación QA.`)), 15_000);
    const cleanup = () => {
      clearTimeout(timer);
      try { child.stdin.end(); } catch { /* ignore */ }
    };
    function fail(error: Error): void {
      if (finished) return;
      finished = true;
      cleanup();
      try { child.kill(); } catch { /* El proceso ya pudo terminar. */ }
      rejectRun(error);
    }
    const acceptChunk = (chunk: string): boolean => {
      if (finished) return false;
      outputBytes += Buffer.byteLength(chunk, 'utf8');
      if (outputBytes <= maxOutputBytes) return true;
      fail(new Error(`${moduleId} superó el límite de salida en autocomprobación QA.`));
      return false;
    };

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => {
      if (acceptChunk(chunk)) stderr += chunk;
    });
    child.on('error', fail);
    child.stdin.on('error', fail);
    child.on('close', code => {
      if (finished) return;
      if (code !== 0 || !output || buffer.trim()) {
        fail(new Error(`${moduleId} terminó inesperadamente (${code}): ${stderr}`));
        return;
      }
      finished = true;
      cleanup();
      resolveRun({ output, writes });
    });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      if (!acceptChunk(chunk)) return;
      buffer += chunk;
      let nl: number;
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        if (output) {
          fail(new Error('El módulo produjo otro mensaje después del resultado de QA.'));
          return;
        }
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(line) as Record<string, unknown>;
        } catch (parseErr) {
          fail(parseErr instanceof Error ? parseErr : new Error('Salida JSON inválida durante QA.'));
          return;
        }
        if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
          fail(new Error('Salida JSON inválida durante QA.'));
          return;
        }
        if (msg.type === 'operation') {
          if (++operations > maxOperations) {
            fail(new Error(`${moduleId} superó el límite de operaciones en autocomprobación QA.`));
            return;
          }
          if (msg.operation === 'file-read' && typeof msg.target === 'string') {
            const bytes = virtualFiles.get(msg.target);
            if (!bytes) {
              child.stdin.write(JSON.stringify({ type: 'operation-error', error: 'Archivo ausente' }) + '\n');
              continue;
            }
            child.stdin.write(
              JSON.stringify({ type: 'operation-result', contentBase64: bytes.toString('base64') }) + '\n',
            );
          } else if (msg.operation === 'file-write' && typeof msg.target === 'string' && typeof msg.content === 'string') {
            const artifactId = `qa-art-${randomUUID()}`;
            writes.set(
              msg.target,
              moduleId === 'forge-image' ? Buffer.from(msg.content, 'base64') : Buffer.from(msg.content, 'utf8'),
            );
            child.stdin.write(JSON.stringify({ type: 'operation-result', artifactId }) + '\n');
          }
        } else if (msg.type === 'result' && msg.output && typeof msg.output === 'object' && !Array.isArray(msg.output)) {
          output = msg.output as Record<string, unknown>;
          child.stdin.end();
        } else {
          fail(new Error('Mensaje no admitido durante QA.'));
          return;
        }
      }
    });

    child.stdin.write(JSON.stringify({ type: 'invoke', schemaVersion: 1, actionId, input }) + '\n');
  });
}

export async function runBuiltinModulePipeline(params: {
  dataRoot: string;
  registry: ForgeManifestRegistry;
  moduleId: ForgeBuiltinModuleId;
  version: string;
  verifierId: string;
  authorAgentId: string;
  keyId: string;
  privateKeyPem: string;
  trustedKeys: TrustedPublicKeyMap;
  approvedBy: string;
  previousRelease?: CapabilityReleaseRecord | null;
  previousSafeVersion?: string | null;
  overwriteDraft?: boolean;
  moduleSourceOverride?: string;
  qaRunnerOverride?: (context: { acquisitionId: string; workspaceDir: string }) => Promise<{ runId: string; evidence: QaEvidenceRecord[] }>;
  now?: () => Date;
  /** Node.js de la autocomprobación del módulo. */
  findNode?: () => string | null;
}): Promise<ForgeBuiltinPipelineResult> {
  const {
    dataRoot,
    registry,
    moduleId,
    version,
    verifierId,
    authorAgentId,
    keyId,
    privateKeyPem,
    trustedKeys,
    approvedBy,
    previousRelease = null,
    previousSafeVersion = null,
    overwriteDraft = false,
    moduleSourceOverride,
    qaRunnerOverride,
    now = () => new Date(),
    findNode = findUserNode,
  } = params;

  const request = buildBuiltinAcquisitionInput(moduleId, version, {
    previousSafeVersion,
    overwriteDraft,
  });

  const acqService = new ForgeAcquisitionService(dataRoot, {
    registry,
    now,
    prototypeRunner: ({ workspaceDir }) => {
      const source =
        moduleSourceOverride ??
        (moduleId === 'forge-pdf' ? PDF_MODULE_SOURCE : IMAGE_MODULE_SOURCE);
      writeFileSync(join(workspaceDir, 'main.mjs'), source, 'utf8');
      writeFileSync(join(workspaceDir, 'LICENSE'), 'MIT License\nCopyright (c) 2026 ARCONTE\n', 'utf8');
      writeFileSync(
        join(workspaceDir, 'README.md'),
        `# ${moduleId}@${version}\nCapacidad integrada FORJA.\n`,
        'utf8',
      );
      return { packageFiles: ['LICENSE', 'README.md', 'main.mjs'] };
    },
    qaRunner: async ({ acquisitionId, workspaceDir }) => {
      if (qaRunnerOverride) {
        return qaRunnerOverride({ acquisitionId, workspaceDir });
      }
      const node = findNode();
      if (!node) throw new ForgeBuiltinModuleError('pipeline-failed', NODE_NOT_FOUND);
      const runId = `qa-${moduleId}-${version}-${now().getTime()}`;
      const mainPath = join(workspaceDir, 'main.mjs');
      const outcome: QaEvidenceRecord['outcome'] = 'passed';
      let hashHex = '';
      if (moduleId === 'forge-pdf') {
        const pdfA = createSimplePdfBuffer([{ text: 'Pagina Uno' }, { text: 'Pagina Dos' }]);
        const virtual = new Map<string, Buffer>([['input/a.pdf', pdfA]]);
        const inspected = await runModuleSelfTestInProcess('forge-pdf', node, mainPath, 'inspect', { target: 'input/a.pdf' }, virtual);
        const composed = await runModuleSelfTestInProcess(
          'forge-pdf',
          node,
          mainPath,
          'compose',
          { outputTarget: 'output/merged.pdf', selections: [{ target: 'input/a.pdf', pages: [2, 1] }] },
          virtual,
        );
        if (inspected.output.pageCount !== 2 || composed.output.pageCount !== 2) {
          throw new ForgeBuiltinModuleError('pipeline-failed', 'La verificación funcional de forge-pdf falló.');
        }
        hashHex = String(composed.output.outputSha256);
      } else {
        const png = createSolidPngBuffer(8, 8, [30, 120, 210, 255]);
        const virtual = new Map<string, Buffer>([['input/sample.png', png]]);
        const inspected = await runModuleSelfTestInProcess('forge-image', node, mainPath, 'inspect', { target: 'input/sample.png' }, virtual);
        const optimized = await runModuleSelfTestInProcess(
          'forge-image',
          node,
          mainPath,
          'optimize',
          { target: 'input/sample.png', outputTarget: 'output/thumb.png', maxWidth: 4, maxHeight: 4 },
          virtual,
        );
        if (inspected.output.width !== 8 || optimized.output.targetWidth !== 4 || optimized.output.targetHeight !== 4) {
          throw new ForgeBuiltinModuleError('pipeline-failed', 'La verificación funcional de forge-image falló.');
        }
        hashHex = String(optimized.output.outputSha256);
      }

      const evidence: QaEvidenceRecord[] = [
        {
          schemaVersion: 1,
          id: `ev-${moduleId}-${version}`,
          planId: `plan-${moduleId}`,
          caseId: `case-${moduleId}-functional`,
          runId,
          snapshot: version,
          criterionId: `${moduleId}-functional`,
          outcome,
          command: `${basename(node)} main.mjs`,
          outputExcerpt: 'ok',
          artifactIds: [`qa-${moduleId}-${version}.log`],
          artifactSha256s: { [`${moduleId}.qa.sha256`]: hashHex },
          recordedAt: now().toISOString(),
          satisfiesCriterion: true,
        },
      ];
      return { runId, evidence };
    },
  });

  const acquisition = await acqService.startAcquisition(request);
  if (acquisition.status !== 'proposed' || !acquisition.proposal || !acquisition.workspaceDir) {
    throw new ForgeBuiltinModuleError(
      'pipeline-failed',
      `Adquisición bloqueada para ${moduleId}@${version} (${acquisition.status}): ${acquisition.error ?? 'sin detalle'}`,
    );
  }

  const diffEntries = computePackageDiff(
    previousRelease ? previousRelease.manifest.distribution.fileSha256s : null,
    acquisition.proposal.digests.fileSha256s,
  );
  const issuedAt = now().toISOString();
  const expiresAt = new Date(now().getTime() + 60 * 60 * 1000).toISOString();
  const attestation = signForgeAttestation(
    {
      schemaVersion: 1,
      attestationId: `att-${moduleId}-${version}-${randomUUID()}`,
      verifierId,
      keyId,
      authorAgentId,
      acquisitionId: acquisition.id,
      capabilityId: moduleId,
      version,
      packageSha256: acquisition.proposal.digests.packageSha256,
      fileSha256s: acquisition.proposal.digests.fileSha256s,
      qaRunId: acquisition.proposal.runId,
      qaPassed: true,
      mandatoryChecksPassed: true,
      effectivePermissions: acquisition.proposal.effectivePermissions,
      diffEntries,
      issuedAt,
      expiresAt,
    },
    privateKeyPem,
  );

  const gate = new ForgeActivationGateService(dataRoot, { now });
  await gate.recordAttestation(attestation, trustedKeys);
  const approval = await gate.recordHumanApproval(
    {
      attestationId: attestation.payload.attestationId,
      approvedBy,
      rollbackPlanConfirmed: true,
      note: `Aprobación ${moduleId}@${version}`,
    },
    trustedKeys,
  );

  const activated = await gate.verifyAndActivate({
    registry,
    proposal: acquisition.proposal,
    previousRelease,
    packageDir: acquisition.workspaceDir,
    attestation,
    approval,
    trustedKeys,
  });

  return {
    moduleId,
    version,
    acquisition,
    attestation,
    approval,
    reviewPacket: activated.reviewPacket,
    release: activated.release,
    packageDir: acquisition.workspaceDir,
  };
}

export async function invokeAndRegisterArtifacts(params: {
  registry: ForgeManifestRegistry;
  host: ForgeModuleHost;
  artifactRegistry: ArtifactRegistryService;
  moduleId: ForgeBuiltinModuleId;
  actionId: string;
  projectId: string;
  actorId: string;
  agentId: (typeof AGENT_IDS)[number];
  input: Record<string, unknown>;
  outputFileName?: string;
}): Promise<ForgeBuiltinInvocationArtifactResult> {
  const { registry, host, artifactRegistry, moduleId, actionId, projectId, actorId, agentId, input, outputFileName } = params;
  const hostResponse = await host.invoke({
    schemaVersion: 1,
    projectId,
    capabilityId: moduleId,
    actionId,
    actor: { id: actorId, agentId },
    input,
  });

  const storedArtifacts: ArtifactRecord[] = [];
  if (hostResponse.ok && hostResponse.invocation.artifactIds.length > 0) {
    const artifactDir = join(registry.forgeDir, 'module-artifacts', hostResponse.invocation.id);
    for (const artifactId of hostResponse.invocation.artifactIds) {
      const stagedPath = join(artifactDir, artifactId);
      const rawBytes = readBoundedFileByFd(stagedPath, 256 * 1024, { projectRoot: artifactDir });
      const finalBytes =
        moduleId === 'forge-image' ? Buffer.from(rawBytes.toString('utf8'), 'base64') : rawBytes;
      const stored = await artifactRegistry.storeFromBytes({
        bytes: finalBytes,
        originalName: outputFileName ?? (moduleId === 'forge-pdf' ? 'composed.pdf' : 'optimized.png'),
        kind: moduleId === 'forge-pdf' ? 'document' : 'other',
        mimeType: moduleId === 'forge-pdf' ? 'application/pdf' : 'image/png',
        projectId,
        runId: hostResponse.invocation.id,
        sourceTag: moduleId,
      });
      storedArtifacts.push(stored.artifact);
    }
  }

  return { hostResponse, storedArtifacts };
}
