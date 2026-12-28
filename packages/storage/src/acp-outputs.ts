import { lstatSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AcpOutput, AcpTask } from '../../contracts/src/acp-workspace.ts';
import { assertLocalProjectPath, assertPlainDirectory } from './acp-workspace-store.ts';

/** Shared by discovery and opening: revalidate the file immediately before use. */
export function resolveTextOutput(root: string, requested: string): string {
  assertLocalProjectPath(root);
  if (isAbsolute(requested) || requested.includes(':') || requested.includes('\0')) throw new Error('Usa una ruta dentro del proyecto.');
  const output = resolve(root, requested);
  const within = relative(root, output);
  if (!within || within === '..' || within.startsWith('..' + sep) || isAbsolute(within) || !/\.(md|txt|csv|json)$/i.test(output)) {
    throw new Error('Solo se abren documentos de texto dentro del proyecto.');
  }
  assertPlainDirectory(dirname(output));
  const item = lstatSync(output);
  if (!item.isFile() || item.isSymbolicLink()) throw new Error('El resultado debe ser un archivo regular.');
  return output;
}

const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** Paths come from completed edit records, never from arbitrary prose or a directory scan. */
export function listTaskOutputs(root: string, task: AcpTask): AcpOutput[] {
  const outputs = new Map<string, AcpOutput>();
  for (const entry of task.history) {
    const tool = entry.data;
    if (entry.kind !== 'tool' || tool?.kind !== 'edit' || tool.status !== 'completed') continue;
    const sources = [tool.rawInput, tool.args, ...(Array.isArray(tool.locations) ? tool.locations : []), ...(Array.isArray(tool.content) ? tool.content : [])];
    for (const source of sources) {
      const value = record(source);
      const path = ['Path', 'path', 'filePath', 'file_path', 'TargetFile', 'target_file'].map(key => value[key]).find(item => typeof item === 'string');
      if (typeof path !== 'string' || !path) continue;
      // ACP can prefix a Windows drive with a slash, e.g. /C:/work/report.md.
      const normalized = process.platform === 'win32' ? path.replace(/^\/([a-z]:\/)/i, '$1') : path;
      try {
        const requested = isAbsolute(normalized) ? relative(root, normalized) : normalized;
        const absolute = resolveTextOutput(root, requested);
        const relativePath = relative(root, absolute);
        outputs.set(process.platform === 'win32' ? relativePath.toLowerCase() : relativePath, { relativePath, fileUrl: pathToFileURL(absolute).href });
      } catch { /* A missing or unsupported file is not an available result. */ }
    }
  }
  return [...outputs.values()];
}
