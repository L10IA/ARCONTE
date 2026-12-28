// Revisión del 8 de diciembre de 2026 · cascarón del renderer (main.tsx, Proyectos, Encuadre, chat lateral).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { transformSync } from 'esbuild';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CONTEXTUAL_HELP_SECTIONS } from '../../apps/desktop/src/renderer/ui/contextual-help-content.ts';

const renderer = new URL('../../apps/desktop/src/renderer/', import.meta.url);
const read = (file: string) => readFileSync(new URL(file, renderer), 'utf8');
const req = createRequire(import.meta.url);

/** Compila un fragmento o módulo sin dependencias locales y devuelve sus exportaciones. */
function compile(source: string, loader: 'ts' | 'tsx'): Record<string, unknown> {
  const { code } = transformSync(source, { loader, format: 'cjs', jsx: 'automatic' });
  const mod = { exports: {} as Record<string, unknown> };
  new Function('module', 'exports', 'require', code)(mod, mod.exports, req);
  return mod.exports;
}

type Snapshot = {
  projects: { id: string; name: string }[];
  tasks: { id: string; projectId: string; state: string; history: { id: string; text: string }[] }[];
  connections: { projectId: string; state: string; activeTaskIds: string[] }[];
  approvals: { id: string; taskId: string }[];
};

function loadReconcile(): (previous: Snapshot | null, next: Snapshot) => Snapshot {
  const src = read('acp-workspace.tsx');
  const start = src.indexOf('// --- reconciliación de la instantánea: inicio ---');
  const end = src.indexOf('// --- reconciliación de la instantánea: fin ---');
  assert.ok(start > 0 && end > start, 'el bloque de reconciliación conserva sus marcas');
  const block = src.slice(start, end).replaceAll('AcpWorkspaceSnapshot', 'any');
  return compile(`${block}\nexport { reconcileSnapshot };`, 'ts').reconcileSnapshot as (previous: Snapshot | null, next: Snapshot) => Snapshot;
}

const sample = (): Snapshot => ({
  projects: [{ id: 'p1', name: 'Uno' }, { id: 'p2', name: 'Dos' }],
  tasks: [
    { id: 't1', projectId: 'p1', state: 'running', history: [{ id: 'h1', text: 'hola' }] },
    { id: 't2', projectId: 'p2', state: 'ready', history: [] },
  ],
  connections: [{ projectId: 'p1', state: 'connected', activeTaskIds: ['t1'] }],
  approvals: [],
});

test('el sondeo conserva la identidad de la instantánea cuando nada cambió', () => {
  const reconcile = loadReconcile();
  const first = sample();
  assert.equal(reconcile(null, first), first, 'la primera lectura se usa tal cual');
  assert.equal(reconcile(first, sample()), first, 'una lectura idéntica devuelve el mismo objeto: no hay nuevo render');
});

test('el sondeo solo sustituye lo que cambió y deja visibles los permisos nuevos', () => {
  const reconcile = loadReconcile();
  const first = sample();

  const withApproval = sample();
  withApproval.approvals.push({ id: 'a1', taskId: 't1' });
  withApproval.tasks[0]!.state = 'waiting-permission';
  const second = reconcile(first, withApproval);
  assert.notEqual(second, first);
  assert.deepEqual(second.approvals, [{ id: 'a1', taskId: 't1' }]);
  assert.equal(second.tasks[0]!.state, 'waiting-permission');
  assert.equal(second.projects, first.projects, 'los proyectos sin cambios conservan su identidad');
  assert.equal(second.projects[0], first.projects[0]);
  assert.equal(second.tasks[1], first.tasks[1], 'la tarea que no cambió es el mismo objeto');
  assert.notEqual(second.tasks[0], first.tasks[0]);
  assert.equal(second.connections, first.connections);

  const longerHistory = sample();
  longerHistory.tasks[0]!.history.push({ id: 'h2', text: 'respuesta' });
  assert.equal(reconcile(first, longerHistory).tasks[0]!.history.length, 2, 'el historial nuevo no se descarta');

  const fewer = sample();
  fewer.projects.pop();
  const third = reconcile(first, fewer);
  assert.equal(third.projects.length, 1);
  assert.equal(third.projects[0], first.projects[0]);

  const reordered = sample();
  reordered.projects.reverse();
  const fourth = reconcile(first, reordered);
  assert.notEqual(fourth.projects, first.projects, 'un cambio de orden cuenta como cambio');
  assert.equal(fourth.projects[0], first.projects[1]);
});

test('la comparación no da por iguales dos objetos con estado interno distinto', () => {
  const reconcile = loadReconcile();
  const withDate = (iso: string) => ({ ...sample(), projects: [{ id: 'p1', name: 'Uno', seen: new Date(iso) }] });
  const first = withDate('2026-12-01T00:00:00Z');
  assert.notEqual(reconcile(first, withDate('2026-12-02T00:00:00Z')), first);
});

test('Proyectos sigue sondeando en «Producción y calidad» sin volver a pintarla en cada lectura', () => {
  const acp = read('acp-workspace.tsx');
  assert.doesNotMatch(acp, /if \(!active \|\| surface === 'production'\) return;/, 'el sondeo ya no se detiene en producción');
  assert.match(acp, /setSnapshot\(current => reconcileSnapshot\(current, next\)\)/);
  assert.match(acp, /surfaceRef\.current === 'production' \? PRODUCTION_POLL_MS : pollDelayRef\.current/);
  assert.match(acp, /\}, \[refresh, active\]\);/, 'cambiar de superficie no reinicia el sondeo');
  assert.match(acp, /const ProductionSurface = memo\(/);
  assert.match(acp, /<ErrorBoundary key=\{project\.id\}[^>]*onRetry=\{loadProjectProductionView\}>\s*<ProductionSurface/);
  assert.match(acp, /attempt\.catch\(\(\) => \{ if \(productionViewPromise === attempt\) productionViewPromise = null; \}\)/,
    'una carga fallida no queda guardada para siempre');
});

test('la primera instrucción de una conversación nueva acompaña a la tarea creada', () => {
  const acp = read('acp-workspace.tsx');
  const send = acp.slice(acp.indexOf('  function send('), acp.indexOf('  function reviewPermission('));
  // El alta puede terminar después de cambiar de proyecto. Guardar el borrador
  // en la tarea original es independiente de seleccionarla en la vista actual.
  assert.match(acp, /keyFor = .*JSON\.stringify\(\[selectedProjectId, project\?\.root, id\]\)/);
  const steps = [
    'const created = await api.createTask(',
    'if (created.projectId !== project.id)',
    'const createdKey = keyFor(created.id);',
    'const next = { ...current, [createdKey]: pendingDraft };',
    'delete next[currentDraftKey];',
    'await verifyDestination(created);',
    'if (stillHere()) setTaskId(created.id);',
    'await deliver(created.id);',
    "current[createdKey] === submitted ? { ...current, [createdKey]: '' }",
  ];
  let previous = -1;
  for (const step of steps) {
    const index = send.indexOf(step);
    assert.ok(index > previous, 'Falta un paso o está fuera de orden en el envío inicial · ' + step);
    previous = index;
  }
});

test('los datos sugeridos de «Nuevo proyecto» se olvidan al guardar y al cerrar el formulario', () => {
  const acp = read('acp-workspace.tsx');
  const create = acp.slice(acp.indexOf('const handleCreateProject'), acp.indexOf('function createTask('));
  assert.match(create, /setProjectFormOpen\(false\);\s*setProjectPrefill\(null\);/);
  assert.match(acp, /if \(projectFormOpen\) setProjectPrefill\(null\);/);
  assert.equal(acp.match(/setProjectPrefill\(null\)/g)?.length, 3);
});

test('el aviso de permisos usa singular y plural', () => {
  const acp = read('acp-workspace.tsx');
  assert.match(acp, /approvals\.length === 1 \? '1 permiso pendiente' : approvals\.length \? `\$\{approvals\.length\} permisos pendientes` : ''/);
});

test('LIENZO no muestra el encabezado de tarea y recibe el foco en su propio título', () => {
  const main = read('main.tsx');
  assert.match(main, /view\.kind === 'organization' \|\| view\.kind === 'lienzo' \|\| view\.kind === 'forge' \|\| view\.kind === 'preferences' \? null/);
  assert.match(main, /<h1 ref=\{lienzoHeading\} tabIndex=\{-1\} className="visually-hidden">LIENZO · Estudio creativo<\/h1>\s*<MemoLienzoWorkspace/);
  assert.match(main, /next\.kind === 'lienzo' \? lienzoHeading\.current/);
});

test('el título de «Nueva tarea local» se conserva al visitar otra vista y las fechas inválidas no rompen la lista', () => {
  const main = read('main.tsx');
  assert.match(main, /<form className="composer" hidden=\{hidden\}/);
  assert.match(main, /<LocalTaskComposer titleInput=\{titleInput\} hidden=\{view\.kind !== 'home' && view\.kind !== 'tasks'\}/);
  assert.doesNotMatch(main, /\{snapshot && \(view\.kind === 'home' \|\| view\.kind === 'tasks'\) && \(\s*<LocalTaskComposer/);
  assert.doesNotMatch(main, /Format\.format\(new Date\(/, 'toda fecha pasa por la guarda');

  const start = main.indexOf('function formatDate(');
  const { formatDate } = compile(`${main.slice(start, main.indexOf('\n}', start) + 2)}\nexport { formatDate };`, 'ts') as {
    formatDate: (format: Intl.DateTimeFormat, value: string) => string;
  };
  const day = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium' });
  assert.equal(formatDate(day, 'no es una fecha'), 'no es una fecha');
  assert.equal(formatDate(day, '2026-12-08T12:00:00Z'), day.format(new Date('2026-12-08T12:00:00Z')));
});

test('el renderer tiene un límite de errores en la raíz con mensaje llano y «Reintentar»', async () => {
  const main = read('main.tsx');
  assert.match(main, /<ErrorBoundary fullWindow message="[^"]+">\s*<QuotaCheckpointProvider><App \/><\/QuotaCheckpointProvider>\s*<\/ErrorBoundary>/);

  const source = read('ui/error-boundary.tsx');
  assert.doesNotMatch(source, /#[0-9a-fA-F]{3,8}\b|rgba?\(|style=/, 'sin colores ni estilos en línea');
  type State = { failed: boolean; retrying: boolean };
  type Boundary = { state: State; setState: (patch: Partial<State>) => void; render: () => ReactNode; retry: () => Promise<void> };
  const { ErrorBoundary } = compile(source, 'tsx') as {
    ErrorBoundary: (new (props: Record<string, unknown>) => Boundary) & { getDerivedStateFromError: () => Partial<State> };
  };
  assert.deepEqual(ErrorBoundary.getDerivedStateFromError(), { failed: true });
  assert.equal(
    renderToStaticMarkup(createElement(ErrorBoundary as never, null, createElement('p', null, 'contenido'))),
    '<p>contenido</p>',
  );

  const instance = (props: Record<string, unknown>) => {
    const boundary = new ErrorBoundary(props);
    boundary.setState = patch => { boundary.state = { ...boundary.state, ...patch }; };
    boundary.state = { ...boundary.state, ...ErrorBoundary.getDerivedStateFromError() };
    return boundary;
  };

  const failing = instance({ fullWindow: true, message: 'No se pudo mostrar la vista.', onRetry: () => Promise.reject(new Error('sigue sin cargar')) });
  const html = renderToStaticMarkup(failing.render());
  assert.match(html, /^<main><div role="alert" class="notice">/);
  assert.match(html, /No se pudo mostrar la vista\./);
  assert.match(html, /<button class="button" type="button">Reintentar<\/button>/);
  await failing.retry();
  assert.deepEqual(failing.state, { failed: true, retrying: false }, 'si el reintento falla, el aviso permanece');

  let calls = 0;
  const recovering = instance({ onRetry: async () => { calls++; } });
  assert.match(renderToStaticMarkup(recovering.render()), /^<div role="alert" class="notice">/);
  await recovering.retry();
  assert.equal(calls, 1);
  assert.deepEqual(recovering.state, { failed: false, retrying: false });
});

test('Encuadre solo consulta el visor con Proyectos a la vista y sin llamadas superpuestas', () => {
  const panel = read('screen-control-panel.tsx');
  assert.doesNotMatch(panel, /setInterval\(/);
  assert.match(panel, /if \(!active\) return;/);
  assert.match(panel, /if \(live\) timer = setTimeout\(\(\) => void poll\(\), 500\);/, 'la siguiente lectura se programa al terminar la anterior');
  assert.match(panel, /\}, \[active\]\);/);
  assert.match(read('acp-workspace.tsx'), /<ScreenControlPanel projectId=\{project\.id\} active=\{active\} \/>/);
});

test('la ayuda de LIENZO anuncia el atajo Escape solo si la vista lo atiende', () => {
  const handlesEscape = readdirSync(renderer).filter(name => /^lienzo-.*\.tsx$/.test(name)).some(name => /'Escape'/.test(read(name)));
  const listsEscape = CONTEXTUAL_HELP_SECTIONS.lienzo.shortcuts.some(item => item.keys === 'Escape');
  assert.equal(listsEscape, handlesEscape, 'la ayuda de LIENZO y el manejo de Escape en lienzo-*.tsx deben coincidir');
});

test('el chat lateral no trae datos de demostración en la selección', () => {
  const chat = read('side-chat-panel.tsx');
  assert.doesNotMatch(chat, /src\/billing\.ts/);
  assert.match(chat, /const \[filePath, setFilePath\] = useState\(''\);/);
  assert.match(chat, /const \[startLineText, setStartLineText\] = useState\(''\);/);
  assert.match(chat, /const \[endLineText, setEndLineText\] = useState\(''\);/);
  assert.match(chat, /disabled=\{busy \|\| !projectId \|\| !filePath\.trim\(\)\}/, 'sin archivo no se puede fijar la selección');
  assert.match(chat, /\.\.\.\(Number\.isInteger\(startLine\) \? \{ startLine \} : \{\}\)/, 'las líneas vacías se omiten y el servicio aplica su rango');
  assert.doesNotMatch(chat, /useLiveAnnounce/);
});
