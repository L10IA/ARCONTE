import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { transformSync } from 'esbuild';
import { renderToStaticMarkup } from 'react-dom/server';

const renderer = new URL('../../apps/desktop/src/renderer/', import.meta.url);
const read = (rel: string) => readFileSync(new URL(rel, renderer), 'utf8');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : path.endsWith('.tsx') ? [path] : [];
  });
}

test('FORJA ofrece 5 herramientas reutilizables en un patrón tablist/tabpanel', () => {
  const src = read('forge-workspace.tsx');
  const tabs = src.slice(src.indexOf('const FORGE_TABS'), src.indexOf('];', src.indexOf('const FORGE_TABS')));
  assert.equal(tabs.match(/\{ id: '/g)?.length, 5);
  for (const title of ['Adaptar una herramienta', 'Compositor PDF', 'Optimizador de imágenes', 'Plantillas de flujo y comparación', 'Estudio visual y cola global']) {
    assert.ok(tabs.includes(title), title);
  }
  assert.match(src, /useState<ForgeTab>\('external'\)/);
  assert.ok(tabs.indexOf('Adaptar una herramienta') < tabs.indexOf('Compositor PDF'));
  assert.match(src, /role="tablist"/);
  assert.match(src, /role="tab"/);
  assert.match(src, /role="tabpanel"/);
  assert.match(src, /tabIndex=\{selected \? 0 : -1\}/);
  assert.match(src, /aria-controls=\{selected \? `forge-tabpanel-\$\{item\.id\}` : undefined\}/, 'aria-controls solo apunta al panel que existe');
  assert.match(src, /'ArrowRight'/);
  assert.match(src, /'ArrowLeft'/);
  // Al volver a una pestaña se parte del proyecto de la cabecera. La cola conserva el modo global.
  assert.match(src, /<WorkflowStudioPanel mode="forge"[^>]*initialProjectId=\{isolatedProjectId \|\| undefined\}/);
  assert.match(src, /<QaQueuePanel[^>]*globalMode[^>]*initialProjectId=\{isolatedProjectId \|\| undefined\}/);
  assert.doesNotMatch(src, /<QaQueuePanel[^>]*fixedProjectId/);
  assert.match(src, /data-testid="forge-back-to-project"/);
});

test('«Producción y calidad» es una entrada diferida de Proyectos con 5 pestañas por proyecto', () => {
  const acp = read('acp-workspace.tsx');
  assert.match(acp, /const ProjectProductionView = lazy\(/);
  assert.match(acp, /<Suspense fallback=/);
  assert.match(acp, /<ProjectProductionView\s+key=\{project\.id\}/);
  assert.match(acp, /labSimulatorsEnabled=\{labSimulatorsEnabled\}/);
  const main = read('main.tsx');
  assert.match(main, /<AcpWorkspace[\s\S]*?labSimulatorsEnabled=\{snapshot\?\.labSimulatorsEnabled \?\? false\}/);
  assert.match(main, /<ForgeWorkspace[\s\S]*?onOpenProject=/);
  assert.match(main, /if \(view\.kind !== 'preferences'\) setSettingsCategoryReq\(null\)/, 'la categoría pedida desde FORJA vale para una visita');

  const view = read('production/ProjectProductionView.tsx');
  const tabs = view.slice(view.indexOf('const PRODUCTION_TABS'), view.indexOf('];', view.indexOf('const PRODUCTION_TABS')));
  assert.equal(tabs.match(/\{ id: '/g)?.length, 5);
  for (const panel of ['DeliverablesPanel', 'WorkflowStudioPanel', 'QaQueuePanel', 'CollaborationPanel', 'ProjectEditorPanel']) {
    assert.match(view, new RegExp(`<${panel}\\s+key=\\{project\\.id\\}`), panel + ' se monta de nuevo al cambiar de proyecto');
  }
  assert.match(view, /mode="production"/);
  assert.match(view, /labSimulatorsEnabled=\{labSimulatorsEnabled\}/);
  assert.match(view, /aria-controls=\{selected \? `project-prod-panel-\$\{item\.id\}` : undefined\}/);
  assert.doesNotMatch(view, /project-prod-open-forge-/, 'los enlaces a FORJA viven en sus pestañas');
});

test('el renderer no anida formularios ni muestra identificadores internos en las opciones de proyecto', () => {
  for (const file of walk(new URL('.', renderer).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
    const src = readFileSync(file, 'utf8');
    let depth = 0;
    for (const tag of src.match(/<form\b|<\/form>/g) ?? []) {
      depth += tag === '</form>' ? -1 : 1;
      assert.ok(depth <= 1, 'formulario anidado en ' + file);
    }
    assert.ok(!/\{p\.name\} \(\{p\.id\}\)/.test(src), 'identificador interno visible en ' + file);
  }
});

test('el campo de proyecto fijado muestra el nombre como texto y no un selector', () => {
  const source = new URL('studios/shared/ProjectField.tsx', renderer);
  const { code } = transformSync(readFileSync(source, 'utf8'), { loader: 'tsx', format: 'cjs', jsx: 'automatic' });
  const mod = { exports: {} as Record<string, (props: unknown) => unknown> };
  new Function('module', 'exports', 'require', code)(mod, mod.exports, createRequire(source));
  const ProjectField = mod.exports.ProjectField!;
  const projects = [{ id: 'a', name: 'Alfa' }, { id: 'b', name: 'Beta' }];
  const base = { id: 'x', testId: 'x-select', projects, value: 'a', busy: false, onChange: () => {} };
  const fixed = renderToStaticMarkup(ProjectField({ ...base, fixedProjectId: 'zzz', fixedProjectName: 'Proyecto activo de la conversación' }) as never);
  assert.doesNotMatch(fixed, /<select/);
  assert.match(fixed, /Proyecto activo de la conversación/);
  assert.match(renderToStaticMarkup(ProjectField({ ...base, fixedProjectId: 'b' }) as never), /Beta/);
  const free = renderToStaticMarkup(ProjectField(base) as never);
  assert.match(free, /<select[^>]*data-testid="x-select"/);
  assert.doesNotMatch(free, /\(a\)|\(b\)/);
});
