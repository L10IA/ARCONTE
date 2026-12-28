import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import type { LienzoDocument } from '../../../../../packages/contracts/src/lienzo.ts';
import { visualStudioLimits, type VisualStudioApi } from '../../../../../packages/contracts/src/visual-studio.ts';
import { encodePngFromRgba } from '../../../../../packages/core/src/image-capability.ts';
import { executeLocalizedImageRetouch } from '../../../../../packages/core/src/lienzo-retouch.ts';
import type { LienzoService } from '../../../../../packages/core/src/lienzo-service.ts';
import {
  assertNoSymlinkSegments,
  hashAndReadBoundedFileByFd,
  isPathWithinRoot,
  isSensitiveProjectPath,
} from '../../../../../packages/core/src/security-primitives.ts';

export interface LienzoRetouchNodeInput {
  projectId: string;
  documentId: string;
  nodeId: string;
  /** Máscara PNG codificada en base64 (<= 4 MB, dimensiones exactas de la imagen original). */
  maskPngBase64: string;
  /** Parche PNG opcional en base64; si no se envía, se sintetiza un parche local sólido con `fillHex`. */
  patchPngBase64?: string;
  /** Color hexadecimal `#rrggbb` para el modo de relleno local determinista. */
  fillHex?: string;
  instruction: string;
  pinNotes?: string[];
  dataLeavesDevice?: boolean;
  acknowledgeExternalBilling?: boolean;
}

export interface LienzoRetouchNodeResult {
  document: LienzoDocument;
  resultRelativePath: string;
  sourceSha256: string;
  maskSha256: string;
  patchSha256: string;
}

const MAX_BASE64_CHARS = 6 * 1024 * 1024;
const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
/** Mismo tope que aplica el motor de retoque al decodificar. */
const MAX_RETOUCH_PIXELS = 16_000_000;

function decodeBoundedBase64Png(raw: unknown, label: string, maxBytes: number): Buffer {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > MAX_BASE64_CHARS) {
    throw new Error(`${label} inválido o demasiado grande.`);
  }
  const clean = raw.replace(/^data:image\/png;base64,/i, '').trim();
  const buf = Buffer.from(clean, 'base64');
  if (buf.length < 45 || buf.length > maxBytes || !buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error(`${label} debe ser un PNG válido.`);
  }
  return buf;
}

function parseHexRgba(raw?: string): [number, number, number, number] {
  const hex = (raw ?? '#e7ad58').trim();
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match) return [231, 173, 88, 255];
  const value = parseInt(match[1]!, 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255, 255];
}

function readPngDimensions(png: Buffer): { width: number; height: number } {
  if (png.length < 24 || !png.subarray(0, 8).equals(PNG_SIG) || png.subarray(12, 16).toString('ascii') !== 'IHDR') {
    throw new Error('El retoque por máscara solo admite imágenes PNG. Convierte la imagen a PNG e inténtalo de nuevo.');
  }
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  // Las dimensiones vienen del archivo: se acotan antes de reservar memoria con ellas.
  // Una cabecera manipulada pedía hasta varios gigabytes y tumbaba el proceso principal.
  if (!width || !height || width * height > MAX_RETOUCH_PIXELS) {
    throw new Error('La imagen es demasiado grande para el retoque por máscara (máximo 16 megapíxeles).');
  }
  return { width, height };
}

/**
 * Conecta el motor `executeLocalizedImageRetouch` (L3a) al proceso principal de LIENZO:
 * 1. Lee el PNG original desde el proyecto validando symlinks y SHA-256 contra el nodo.
 * 2. Valida la máscara PNG, escanea privacidad saliente y compone pixel-a-pixel en local.
 * 3. Persiste el resultado en `assets/lienzo/retouch-*.png`, registra la versión en VisualStudio
 *    y aplica la operación atómica `retouch-image` (reversible con Ctrl+Z) en `LienzoService`.
 */
export function createLienzoRetouchRunner(
  service: Pick<LienzoService, 'getDocument' | 'applyOperations'>,
  getProjectRoot: (projectId: string) => string | null,
  visual?: Pick<VisualStudioApi, 'registerImageVersion'>,
) {
  return async function retouchImageNode(input: LienzoRetouchNodeInput): Promise<LienzoRetouchNodeResult> {
    const projectRoot = getProjectRoot(input.projectId);
    if (!projectRoot) {
      throw new Error('Selecciona un proyecto con carpeta local para retocar imágenes.');
    }

    const doc = await service.getDocument(input.projectId, input.documentId);
    const node = doc.nodes.find(n => n.id === input.nodeId);
    if (!node || node.kind !== 'image' || !node.imageRelativePath || !node.imageSha256) {
      throw new Error('El nodo seleccionado no es una imagen retocable con archivo local.');
    }
    if (isSensitiveProjectPath(node.imageRelativePath)) {
      throw new Error('Ruta de imagen no permitida.');
    }

    const rootAbs = resolve(projectRoot);
    const sourceAbs = resolve(rootAbs, node.imageRelativePath);
    assertNoSymlinkSegments(rootAbs);
    assertNoSymlinkSegments(sourceAbs);
    if (!isPathWithinRoot(rootAbs, sourceAbs)) {
      throw new Error('La imagen del nodo apunta fuera del proyecto.');
    }

    const read = hashAndReadBoundedFileByFd(sourceAbs, visualStudioLimits.maxImageBytes, { projectRoot: rootAbs });
    if (read.sha256 !== node.imageSha256) {
      throw new Error('La imagen en disco cambió respecto al SHA-256 registrado en el documento.');
    }

    const maskBuffer = decodeBoundedBase64Png(input.maskPngBase64, 'La máscara', 4 * 1024 * 1024);
    const patchBuffer = input.patchPngBase64
      ? decodeBoundedBase64Png(input.patchPngBase64, 'El parche', visualStudioLimits.maxImageBytes)
      : (() => {
          const { width, height } = readPngDimensions(read.content);
          const rgba = Buffer.alloc(width * height * 4);
          const [r, g, b, a] = parseHexRgba(input.fillHex);
          for (let i = 0; i < rgba.length; i += 4) {
            rgba[i] = r;
            rgba[i + 1] = g;
            rgba[i + 2] = b;
            rgba[i + 3] = a;
          }
          return encodePngFromRgba(rgba, width, height, 85);
        })();

    const suffix = createHash('sha256')
      .update(read.sha256)
      .update(maskBuffer)
      .update(patchBuffer)
      .digest('hex')
      .slice(0, 16);
    const resultRelativePath = `assets/lienzo/retouch-${suffix}.png`;

    const op = await executeLocalizedImageRetouch({
      projectRoot: rootAbs,
      resultRelativePath,
      nodeId: node.id,
      sourceBuffer: read.content,
      maskBuffer,
      instruction: input.instruction,
      pinNotes: input.pinNotes,
      dataLeavesDevice: Boolean(input.dataLeavesDevice),
      acknowledgeExternalBilling: input.acknowledgeExternalBilling,
      provider: async () => patchBuffer,
    });

    if (visual) {
      await visual.registerImageVersion({
        projectId: input.projectId,
        relativePath: resultRelativePath,
        provenance: 'Retoque localizado por máscara en LIENZO',
        notes: input.instruction.trim().slice(0, 120),
      });
    }

    const updatedDoc = await service.applyOperations({
      projectId: input.projectId,
      documentId: input.documentId,
      actor: 'user',
      operations: [op],
    });

    return {
      document: updatedDoc,
      resultRelativePath,
      sourceSha256: op.sourceSha256,
      maskSha256: op.maskSha256,
      patchSha256: op.patchSha256,
    };
  };
}
