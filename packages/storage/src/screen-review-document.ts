import { closeSync, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { resolveTextOutput } from './acp-outputs.ts';

const limit = 2 * 1024 * 1024;
/** Read a bounded UTF-8 snapshot; never render the file as active HTML or modify it. */
export function readScreenReviewDocument(root: string, relativePath: string): string {
  const path = resolveTextOutput(root, relativePath);
  const fd = openSync(path, 'r');
  try {
    const stat = fstatSync(fd);
    const current = lstatSync(resolveTextOutput(root, relativePath));
    if (!stat.isFile() || stat.ino !== current.ino || stat.dev !== current.dev) throw new Error('El resultado cambió mientras se abría. Inténtalo de nuevo.');
    if (stat.size > limit) throw new Error('El visor admite documentos de texto de hasta 2 MiB.');
    // Also bound the actual read if another process grows the file after fstat.
    const buffer = Buffer.alloc(limit + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length > limit) throw new Error('El visor admite documentos de texto de hasta 2 MiB.');
    let text: string;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length)); }
    catch { throw new Error('El visor admite documentos codificados en UTF-8.'); }
    if (text.includes('\0')) throw new Error('Este archivo no es un documento de texto.');
    return text;
  } finally { closeSync(fd); }
}
