import { build } from 'esbuild';
import { copyFile, cp, lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCatalog } from './i18n/catalog.mjs';
import { LOOSE_BRIDGES } from './i18n/candidates.mjs';
import { localizationPlugin, localizeScript } from './i18n/plugin.mjs';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outputPath = join(projectRoot, 'out');
if (dirname(outputPath) !== projectRoot) throw new Error('Invalid build output path');
const previousOutput = await lstat(outputPath).catch((error) => {
  if (error.code !== 'ENOENT') throw error;
});
if (previousOutput?.isSymbolicLink()) throw new Error('Build output must not be a link');
process.chdir(projectRoot);
await rm(outputPath, { recursive: true, force: true });

await mkdir('out/renderer', { recursive: true });
await mkdir('out/mcp-bridges/src', { recursive: true });
const catalog = await loadCatalog(projectRoot);
const localized = runtime => [localizationPlugin({ catalog, runtime, root: projectRoot })];
await Promise.all([
  ...LOOSE_BRIDGES.map(async path =>
    writeFile(join('out/mcp-bridges/src', basename(path)), localizeScript(await readFile(path, 'utf8'), path, catalog))),
  build({
    entryPoints: { main: 'apps/desktop/src/main/index.ts' },
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'cjs',
    external: ['electron'],
    // El ejemplo de LIENZO 1.1 viaja dentro del proceso principal.
    loader: { '.webp': 'dataurl' },
    outdir: 'out',
    outExtension: { '.js': '.cjs' },
    plugins: localized('apps/desktop/src/i18n/runtime-main.ts'),
  }),
  build({
    entryPoints: {
      preload: 'apps/desktop/src/main/preload.ts',
      'preload-toolbar': 'apps/desktop/src/main/preload-toolbar.ts',
    },
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'cjs',
    external: ['electron'],
    outdir: 'out',
    outExtension: { '.js': '.cjs' },
    plugins: localized('apps/desktop/src/i18n/runtime-preload.ts'),
  }),
  build({
    entryPoints: ['apps/desktop/src/renderer/main.tsx'],
    bundle: true,
    platform: 'browser',
    target: 'chrome138',
    format: 'iife',
    loader: { '.webp': 'file' },
    define: { 'process.env.NODE_ENV': '"production"' },
    outdir: 'out/renderer',
    plugins: localized('apps/desktop/src/i18n/runtime-renderer.ts'),
  }),
  copyFile('apps/desktop/src/renderer/index.html', 'out/renderer/index.html'),
  copyFile('build/assets/arconte.svg', 'out/renderer/arconte.svg'),
  copyFile('build/assets/arconte.ico', 'out/renderer/arconte.ico'),
  copyFile('design/forja.svg', 'out/renderer/forja.svg'),
  copyFile('design/forja-wordmark.svg', 'out/renderer/forja-wordmark.svg'),
  copyFile('build/assets/arconte.ico', 'out/arconte.ico'),
  cp('apps/desktop/src/renderer/visual', 'out/renderer/visual', { recursive: true, filter: source => !source.endsWith('provenance.json') }),
]);
