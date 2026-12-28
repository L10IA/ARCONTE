import {
  apiImageAspectRatios,
  apiImageProtocols,
  apiImageSizes,
  VisualStudioError,
  type GenerateApiImageInput,
  type GenerateCodexImageInput,
} from '../../../../../packages/contracts/src/visual-studio.ts';
import { checkedIpcRecord, rejectUnsafeIpcInput, sanitizeIpcError } from './ipc-input.ts';

const EXTRA_FORBIDDEN_IMAGE_IPC_KEYS = [
  'projectRoot',
  'rootDir',
  'filePath',
  'apiKey',
] as const;

const UNSAFE_SOURCE_KEYS = new Set([
  'rootDir',
  'filePath',
  'statePath',
  'baseDir',
  'apiKey',
  '__proto__',
  'constructor',
  'prototype',
]);

const ALLOWED_GENERATE_IMAGE_KEYS = [
  'projectId',
  'connectionId',
  'model',
  'prompt',
  'relativePath',
  'assetKey',
  'protocol',
  'size',
  'aspectRatio',
  'notes',
  'acknowledgeExternalBilling',
] as const;

const ALLOWED_GENERATE_CODEX_IMAGE_KEYS = [
  'projectId',
  'prompt',
  'model',
  'relativePath',
  'assetKey',
  'notes',
] as const;

function toVisualStudioInputError(msg: string): VisualStudioError {
  if (msg === 'Campo IPC prohibido: projectRoot') {
    // Conserva la etiqueta que ya usaban las demás vistas (y la E2E) para este rechazo.
    return new VisualStudioError(
      'unsafe-source',
      '[visual-studio:unsafe-project-root] El proceso principal resuelve únicamente proyectos registrados; no se acepta projectRoot por IPC.',
    );
  }
  if (msg.startsWith('Campo IPC prohibido: ')) {
    const key = msg.slice('Campo IPC prohibido: '.length);
    if (UNSAFE_SOURCE_KEYS.has(key)) {
      return new VisualStudioError('unsafe-source', `${msg}.`);
    }
  }
  return new VisualStudioError('invalid-input', msg.endsWith('.') ? msg : `${msg}.`);
}

export function rejectUnsafeVisualStudioIpcInput(raw: unknown): void {
  rejectUnsafeIpcInput(raw, EXTRA_FORBIDDEN_IMAGE_IPC_KEYS, {
    onError: toVisualStudioInputError,
  });
}

function parseValidatedObject(
  raw: unknown,
  allowedKeys: readonly string[],
  errorMessage: string,
): Record<string, unknown> {
  rejectUnsafeVisualStudioIpcInput(raw);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new VisualStudioError('invalid-input', errorMessage);
  }
  return checkedIpcRecord(raw, allowedKeys, {
    extraForbidden: EXTRA_FORBIDDEN_IMAGE_IPC_KEYS,
    onError: toVisualStudioInputError,
  });
}

function reqIpcText(obj: Record<string, unknown>, field: string): string {
  const value = obj[field];
  if (typeof value !== 'string' || !value.trim()) {
    throw new VisualStudioError('invalid-input', `El campo ${field} es obligatorio.`);
  }
  return value.trim();
}

function optIpcText(obj: Record<string, unknown>, field: string): string | undefined {
  const value = obj[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new VisualStudioError('invalid-input', `El campo ${field} debe ser texto.`);
  }
  return value;
}

export function sanitizeVisualStudioIpcError(error: unknown): Error {
  return sanitizeIpcError(error, 'No se pudo completar la operación de Estudio Visual.', {
    preserveErrorClasses: [VisualStudioError],
  });
}

/** Valida de forma estricta (fail-closed) la entrada IPC para generar imágenes vía API del usuario. */
export function validateGenerateApiImageIpcInput(raw: unknown): GenerateApiImageInput {
  const obj = parseValidatedObject(raw, ALLOWED_GENERATE_IMAGE_KEYS, 'Parámetros inválidos para generar imagen.');
  const protocol = optIpcText(obj, 'protocol');
  if (protocol !== undefined && !(apiImageProtocols as readonly string[]).includes(protocol)) {
    throw new VisualStudioError('invalid-input', 'Protocolo de generación inválido.');
  }
  const size = optIpcText(obj, 'size');
  if (size !== undefined && !(apiImageSizes as readonly string[]).includes(size)) {
    throw new VisualStudioError('invalid-input', 'Tamaño de imagen inválido.');
  }
  const aspectRatio = optIpcText(obj, 'aspectRatio');
  if (aspectRatio !== undefined && !(apiImageAspectRatios as readonly string[]).includes(aspectRatio)) {
    throw new VisualStudioError('invalid-input', 'Relación de aspecto inválida.');
  }
  if (obj.acknowledgeExternalBilling !== undefined && typeof obj.acknowledgeExternalBilling !== 'boolean') {
    throw new VisualStudioError('invalid-input', 'acknowledgeExternalBilling debe ser booleano.');
  }
  const relativePath = optIpcText(obj, 'relativePath');
  const assetKey = optIpcText(obj, 'assetKey');
  const notes = optIpcText(obj, 'notes');

  return {
    projectId: reqIpcText(obj, 'projectId'),
    connectionId: reqIpcText(obj, 'connectionId'),
    model: reqIpcText(obj, 'model'),
    prompt: reqIpcText(obj, 'prompt'),
    ...(relativePath !== undefined ? { relativePath } : {}),
    ...(assetKey !== undefined ? { assetKey } : {}),
    ...(protocol !== undefined ? { protocol: protocol as GenerateApiImageInput['protocol'] } : {}),
    ...(size !== undefined ? { size: size as GenerateApiImageInput['size'] } : {}),
    ...(aspectRatio !== undefined ? { aspectRatio: aspectRatio as GenerateApiImageInput['aspectRatio'] } : {}),
    ...(notes !== undefined ? { notes } : {}),
    ...(obj.acknowledgeExternalBilling !== undefined
      ? { acknowledgeExternalBilling: obj.acknowledgeExternalBilling }
      : {}),
  };
}

/** Valida de forma estricta (fail-closed) la entrada IPC para generar imágenes con Codex sin API. */
export function validateGenerateCodexImageIpcInput(raw: unknown): GenerateCodexImageInput {
  const obj = parseValidatedObject(
    raw,
    ALLOWED_GENERATE_CODEX_IMAGE_KEYS,
    'Parámetros inválidos para generar imagen con Codex.',
  );
  const model = optIpcText(obj, 'model');
  const relativePath = optIpcText(obj, 'relativePath');
  const assetKey = optIpcText(obj, 'assetKey');
  const notes = optIpcText(obj, 'notes');
  return {
    projectId: reqIpcText(obj, 'projectId'),
    prompt: reqIpcText(obj, 'prompt'),
    ...(model !== undefined ? { model } : {}),
    ...(relativePath !== undefined ? { relativePath } : {}),
    ...(assetKey !== undefined ? { assetKey } : {}),
    ...(notes !== undefined ? { notes } : {}),
  };
}
