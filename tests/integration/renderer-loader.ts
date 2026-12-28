import { readFileSync } from 'node:fs';
import type { LoadHookSync } from 'node:module';
import { transformSync } from 'esbuild';

// Cada prueba delimita el directorio donde Node necesita cargar TSX en memoria.
export function rendererLoader(root: URL): LoadHookSync {
  return (url, context, next) => {
    if (!url.startsWith(root.href)) return next(url, context);
    if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    if (!url.endsWith('.tsx')) return next(url, context);
    const { code } = transformSync(readFileSync(new URL(url), 'utf8'), { loader: 'tsx', format: 'esm', jsx: 'automatic' });
    return { format: 'module', source: code, shortCircuit: true };
  };
}
