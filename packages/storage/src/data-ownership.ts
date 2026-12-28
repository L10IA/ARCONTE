import { closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const DATA_ROOT_MARKER = '.arconte-data-root';
export const DATA_ROOT_MARKER_TEXT = 'ARCONTE data root 1\r\n';

export function isRealFolder(folder: string): boolean {
  const absolute = resolve(folder);
  for (let current = absolute; ; current = dirname(current)) {
    try {
      const status = lstatSync(current);
      if (status.isSymbolicLink() || !status.isDirectory()) return false;
    } catch { return false; }
    if (dirname(current) === current) break;
  }
  try { return realpathSync.native(absolute).toLowerCase() === absolute.toLowerCase(); }
  catch { return false; }
}

function hasMarker(folder: string): boolean {
  if (!isRealFolder(folder)) return false;
  const path = join(folder, DATA_ROOT_MARKER);
  let seen;
  try { seen = lstatSync(path, { bigint: true }); } catch { return false; }
  if (seen.isSymbolicLink() || !seen.isFile() || seen.size !== BigInt(DATA_ROOT_MARKER_TEXT.length)) return false;
  let file: number;
  try { file = openSync(path, 'r'); } catch { return false; }
  try {
    const opened = fstatSync(file, { bigint: true });
    if (opened.ino !== seen.ino || opened.dev !== seen.dev || !opened.isFile()) return false;
    const content = Buffer.alloc(DATA_ROOT_MARKER_TEXT.length + 1);
    const read = readSync(file, content, 0, content.length, 0);
    return read === DATA_ROOT_MARKER_TEXT.length && content.subarray(0, read).toString('latin1') === DATA_ROOT_MARKER_TEXT;
  } finally { closeSync(file); }
}

// Only the default root is eligible; the caller must have just opened its
// compatible task database. A custom ARCONTE_DATA_DIR is never marked here.
export function markDefaultDataRoot(root: string, evidence: 'created' | 'database'): boolean {
  if (evidence !== 'created' && evidence !== 'database') return false;
  if (!isRealFolder(root)) return false;
  try {
    writeFileSync(join(root, DATA_ROOT_MARKER), DATA_ROOT_MARKER_TEXT, { flag: 'wx' });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    return hasMarker(root);
  }
}
