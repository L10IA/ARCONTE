import type { IpcMainInvokeEvent } from 'electron';
import { isAbsolute, win32 } from 'node:path';

export type AssertSender = (event: IpcMainInvokeEvent) => void;

export interface RejectUnsafeIpcOptions {
  onError?: (message: string) => Error;
}

export interface CheckedIpcRecordOptions extends RejectUnsafeIpcOptions {
  extraForbidden?: readonly string[];
}

export interface SanitizeIpcErrorOptions {
  preserveErrorClasses?: readonly (abstract new (...args: never[]) => Error)[];
  preserveName?: boolean;
}

const RESERVED_WINDOWS_SEGMENT_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const UNC_OR_NT_PREFIX_RE = /^[/\\]{2}|^[/\\](?:\?\?|device)(?:[/\\]|$)/i;

function raiseIpcError(message: string, onError?: (message: string) => Error): never {
  throw onError ? onError(message) : new Error(message);
}

export function rejectUnsafeIpcInput(
  value: unknown,
  extraForbidden: Iterable<string> = [],
  options?: RejectUnsafeIpcOptions,
): void {
  const seen = new WeakSet<object>();
  const forbidden = new Set(['constructor', 'prototype', '__proto__', 'statePath', 'baseDir', ...extraForbidden]);
  const onError = options?.onError;

  function visit(item: unknown): void {
    if (item === null || typeof item !== 'object' || seen.has(item)) return;
    seen.add(item);
    const proto = Object.getPrototypeOf(item);
    if (proto !== null && proto !== Object.prototype && proto !== Array.prototype) {
      raiseIpcError('Campo IPC prohibido.', onError);
    }
    for (const key of Reflect.ownKeys(item)) {
      if (typeof key === 'string' && forbidden.has(key)) {
        raiseIpcError('Campo IPC prohibido: ' + key, onError);
      }
      const desc = Object.getOwnPropertyDescriptor(item, key);
      if (!desc || !('value' in desc)) {
        raiseIpcError('Campo IPC prohibido: ' + String(key), onError);
      }
      visit(desc.value);
    }
  }
  visit(value);
}

export function asRecord(input: unknown, onError?: (message: string) => Error): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    raiseIpcError('Parámetros inválidos.', onError);
  }
  return input as Record<string, unknown>;
}

export function checkedIpcRecord(
  value: unknown,
  allowedKeys: readonly string[],
  options?: CheckedIpcRecordOptions,
): Record<string, unknown> {
  rejectUnsafeIpcInput(value, options?.extraForbidden ?? [], options);
  const record = asRecord(value, options?.onError);
  const allowed = new Set(allowedKeys);
  for (const key of Reflect.ownKeys(record)) {
    const desc = Object.getOwnPropertyDescriptor(record, key);
    if (typeof key !== 'string' || !allowed.has(key) || !desc || !desc.enumerable || !('value' in desc)) {
      raiseIpcError(`Parámetros inválidos: campo no permitido (${String(key)}).`, options?.onError);
    }
  }
  return record;
}

export function redactIpcPaths(message: string): string {
  return message
    .replace(
      /(["'`])(?:(?<![A-Za-z0-9+.-])[A-Za-z]:[\\/]|\\\\|\\(?:\?\?|Device)[\\/]|\/\/\?\/|\/(?:\?\?|Device)[\\/]|file:\/\/|\/(?!\/))[^"'`\r\n]*\1/gi,
      '[ruta oculta]',
    )
    .replace(
      /(?:\bfile:\/\/|(?<![A-Za-z0-9+.-])[A-Za-z]:[\\/]|\\\\|\\(?:\?\?|Device)[\\/]|\/\/\?\/|\/(?:\?\?|Device)[\\/])[^\r\n,;"'`)]*/gi,
      '[ruta oculta]',
    )
    .replace(/(^|[\s('"=])\/(?!\/)[^\r\n,;"'`)]*/g, '$1[ruta oculta]');
}

export function sanitizeIpcError(
  error: unknown,
  fallbackMessage: string,
  options?: SanitizeIpcErrorOptions,
): Error {
  if (options?.preserveErrorClasses) {
    const preserved =
      error instanceof Error && options.preserveErrorClasses.some(ErrorClass => error instanceof ErrorClass);
    if (!preserved) {
      const out = new Error(fallbackMessage);
      if (options.preserveName && error instanceof Error) out.name = error.name;
      return out;
    }
  }

  if (error instanceof Error) {
    const sanitized = redactIpcPaths(error.message);
    if (sanitized !== error.message) {
      const desc = Object.getOwnPropertyDescriptor(error, 'message');
      if (!desc || desc.configurable) {
        Object.defineProperty(error, 'message', {
          value: sanitized,
          configurable: true,
          writable: true,
          enumerable: false,
        });
      } else if (desc.writable) {
        error.message = sanitized;
      } else {
        const copy = new Error(sanitized);
        copy.name = error.name;
        if ('code' in error) {
          (copy as Error & { code?: unknown }).code = (error as Error & { code?: unknown }).code;
        }
        return copy;
      }
    }
    return error;
  }

  return new Error(fallbackMessage);
}

export function maskIpcPath(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  return win32.basename(trimmed);
}

export function maskSnapshotStatePath<T>(value: T): T {
  if (!value || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  let next: Record<string, unknown> | undefined;
  if (typeof record.statePath === 'string') {
    next = { ...record, statePath: maskIpcPath(record.statePath) };
  }
  if (record.snapshot && typeof record.snapshot === 'object' && !Array.isArray(record.snapshot)) {
    const snap = record.snapshot as Record<string, unknown>;
    if (typeof snap.statePath === 'string') {
      next ??= { ...record };
      next.snapshot = { ...snap, statePath: maskIpcPath(snap.statePath) };
    }
  }
  return (next ?? value) as T;
}

export function assertSafeIpcLocalPath(
  value: unknown,
  fieldLabel: string,
  onError?: (message: string) => Error,
): string {
  if (typeof value !== 'string') {
    raiseIpcError(`${fieldLabel} debe ser una ruta local absoluta válida.`, onError);
  }
  if (/[\x00-\x1f\x7f]/.test(value)) {
    raiseIpcError(`${fieldLabel} contiene caracteres de control inválidos.`, onError);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    raiseIpcError(`${fieldLabel} no puede estar vacío.`, onError);
  }
  if (UNC_OR_NT_PREFIX_RE.test(trimmed)) {
    raiseIpcError(`${fieldLabel} no admite rutas UNC ni prefijos de dispositivo.`, onError);
  }
  if (!isAbsolute(trimmed) || (process.platform === 'win32' && !/^[A-Za-z]:[\\/]/.test(trimmed))) {
    raiseIpcError(`${fieldLabel} debe ser una ruta local absoluta válida.`, onError);
  }
  const segments = trimmed.split(/[/\\]+/).filter(Boolean);
  if (segments.includes('..')) {
    raiseIpcError(`${fieldLabel} no admite segmentos '..'.`, onError);
  }
  for (const segment of segments) {
    if (/^[A-Za-z]:$/.test(segment)) continue;
    if (RESERVED_WINDOWS_SEGMENT_RE.test(segment)) {
      raiseIpcError(`${fieldLabel} contiene un nombre reservado de Windows.`, onError);
    }
  }
  return trimmed;
}

export function optionalProjectId(input: unknown): string | undefined {
  if (typeof input === 'string') {
    const trimmed = input.trim();
    return trimmed || undefined;
  }
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    const raw = (input as { projectId?: unknown }).projectId;
    if (typeof raw === 'string' && raw.trim()) return raw.trim();
  }
  return undefined;
}

export function rejectIpcProjectRoot(payload: Record<string, unknown>, scopeLabel: string): Record<string, unknown> {
  if ('projectRoot' in payload && payload.projectRoot !== undefined && payload.projectRoot !== null) {
    const raw = String(payload.projectRoot).trim();
    if (raw) {
      throw new Error(
        `[${scopeLabel}] El proceso principal resuelve únicamente proyectos registrados; no se acepta projectRoot por IPC.`,
      );
    }
  }
  const sanitized = { ...payload };
  delete sanitized.projectRoot;
  return sanitized;
}
