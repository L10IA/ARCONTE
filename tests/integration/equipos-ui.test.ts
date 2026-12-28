import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';
import { rendererLoader } from './renderer-loader.ts';
import {
  BASE_TEAM_TEMPLATE,
  BASE_TEAM_TEMPLATE_ID,
  validateTeamTemplate,
  type ApiConnection,
  type ApiConnectionsSnapshot,
  type TeamTemplate,
} from '../../packages/contracts/src/api-workers.ts';

// Transformar también los controles compartidos de ui/ que usan los paneles de equipos.
const teamsDir = new URL('../../apps/desktop/src/renderer/teams/', import.meta.url);
const hook = registerHooks({ load: rendererLoader(new URL('../', teamsDir)) });
after(() => hook.deregister());

const { createElement } = await import('react');
const { renderToStaticMarkup } = await import('react-dom/server');
const connectionsUi = await import('../../apps/desktop/src/renderer/teams/api-connections-panel.tsx');
const templatesUi = await import('../../apps/desktop/src/renderer/teams/team-templates-panel.tsx');
const sectionUi = await import('../../apps/desktop/src/renderer/teams/teams-settings-section.tsx');
const model = await import('../../apps/desktop/src/renderer/teams/teams-model.ts');

const noop = () => undefined;
const connectionHandlers = {
  onCreate: noop, onSetKey: noop, onForgetKey: noop, onRemove: noop, onTest: noop, onDiscover: noop, onSetEnabledModels: noop,
};
const templateHandlers = { onSelect: noop, onDuplicate: noop, onSetDefault: noop, onRemove: noop, onSave: noop };

// Llave ficticia construida por concatenación para que los escáneres no la confundan con un secreto real.
const FAKE_KEY = 'nvapi-' + 'Zq9'.repeat(8) + '-ficticia';

const nim: ApiConnection = {
  id: 'conn-0123456789ab',
  label: 'Mi NIM',
  preset: 'nvidia-nim',
  baseUrl: 'https://integrate.api.nvidia.com/v1',
  host: 'integrate.api.nvidia.com',
  dataLeavesDevice: true,
  hasKey: true,
  keyStorage: 'encrypted',
  enabledModels: ['moonshotai/kimi-k3.1-pro'],
  createdAt: '2026-11-28T00:00:00.000Z',
  updatedAt: '2026-11-28T00:00:00.000Z',
};
const local: ApiConnection = {
  ...nim,
  id: 'conn-ba9876543210',
  label: 'Ollama',
  preset: 'local',
  baseUrl: 'http://127.0.0.1:11434/v1',
  host: '127.0.0.1:11434',
  dataLeavesDevice: false,
  hasKey: false,
  keyStorage: null,
  enabledModels: [],
};

function renderConnections(snapshot: ApiConnectionsSnapshot | null, extra: Record<string, unknown> = {}) {
  return renderToStaticMarkup(createElement(connectionsUi.ApiConnectionsView, { snapshot, ...connectionHandlers, ...extra }));
}

function customTemplate(patch: Partial<TeamTemplate> = {}): TeamTemplate {
  const base = structuredClone(BASE_TEAM_TEMPLATE) as TeamTemplate;
  return { ...base, id: 'tpl-0123456789ab', name: 'Mi equipo', builtin: false, revision: 3, ...patch };
}

function assertButtonsTyped(html: string) {
  const buttons = html.match(/<button\b[^>]*>/g) ?? [];
  assert.ok(buttons.length > 0, 'se esperaban botones');
  for (const tag of buttons) assert.match(tag, /\btype="(?:button|submit)"/, `botón sin type: ${tag}`);
}

function assertControlsLabelled(html: string) {
  const controls = html.match(/<(?:input|select|textarea)\b[^>]*>/g) ?? [];
  assert.ok(controls.length > 0, 'se esperaban controles');
  for (const tag of controls) {
    const id = tag.match(/\bid="([^"]+)"/)?.[1];
    assert.ok(id, `control sin id: ${tag}`);
    assert.ok(html.includes(`for="${id}"`), `control sin <label for>: ${id}`);
  }
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'los id del DOM deben ser únicos');
  for (const [, refs] of html.matchAll(/aria-describedby="([^"]+)"/g)) {
    for (const ref of refs!.split(/\s+/)) assert.ok(ids.includes(ref), `aria-describedby apunta a un id inexistente: ${ref}`);
  }
}

test('Conexiones por API: estado vacío explica que ARCONTE no trae llaves y avisa del cobro', () => {
  const html = renderConnections({ connections: [], encryptionAvailable: true });
  assert.ok(html.includes('Aún no tienes conexiones'));
  assert.ok(html.includes('ARCONTE no incluye llaves, conexiones activas ni modelos preconfigurados'));
  assert.ok(html.includes('Tú traes tu propia llave'));
  assert.ok(html.includes('pueden facturarse en tu propia cuenta'));
  assert.ok(html.includes('role="status"'), 'la región viva existe antes de cualquier aviso');
  // El alta sugiere la URL de la plantilla y es editable.
  assert.match(html, /id="api-connection-base-url"[^>]*value="https:\/\/integrate\.api\.nvidia\.com\/v1"/);
  assert.doesNotMatch(html, /id="api-connection-base-url"[^>]*readonly/i);
  assertButtonsTyped(html);
  assertControlsLabelled(html);
});

test('una conexión con llave nunca muestra la llave y declara el host de destino', () => {
  // Aunque un objeto trajera la llave por error, la vista no la pinta.
  const leaky = { ...nim, apiKey: FAKE_KEY } as ApiConnection;
  const html = renderConnections({ connections: [leaky], encryptionAvailable: true }, {
    testResults: { [nim.id]: { ok: true, latencyMs: 1234, detail: 'Conexión correcta.' } },
    discovered: { [nim.id]: ['nvidia/nemotron-3-ultra-550b-a55b'] },
  });
  assert.ok(!html.includes(FAKE_KEY) && !html.includes('nvapi-'), 'la llave no aparece en el HTML');
  assert.ok(html.includes('Los datos salen a integrate.api.nvidia.com'));
  assert.ok(html.includes('Llave guardada cifrada'));
  assert.match(html, /<input[^>]*type="password"[^>]*>/);
  const password = html.match(/<input[^>]*type="password"[^>]*>/)![0];
  assert.match(password, /autoComplete="off"|autocomplete="off"/);
  assert.match(password, /value=""/, 'el campo de llave se pinta vacío');
  assert.ok(html.includes('Olvidar llave') && html.includes('Probar conexión') && html.includes('Buscar modelos'));
  assert.ok(html.includes('Eliminar conexión') && html.includes('<dialog'), 'eliminar pide confirmación en un <dialog> nativo');
  assert.ok(html.includes('1.234 ms') || html.includes('1,234 ms'));
  assert.ok(html.includes('nvidia/nemotron-3-ultra-550b-a55b'), 'los modelos descubiertos se ofrecen para habilitar');
  assert.match(html, /data-brand="nvidia"[^>]*>nvidia\/nemotron-3-ultra-550b-a55b/);
  assert.ok(!html.includes('Solo durante esta sesión'), 'con cifrado disponible no se ofrece la casilla de sesión');
  assertButtonsTyped(html);
  assertControlsLabelled(html);
});

test('una conexión local indica que los datos no salen del equipo; sin cifrado exige «Solo durante esta sesión»', () => {
  const html = renderConnections({ connections: [local], encryptionAvailable: false }, { error: 'No se pudo conectar.' });
  assert.ok(html.includes('Los datos no salen del equipo'));
  assert.ok(!html.includes('Los datos salen a'));
  assert.ok(html.includes('Sin llave'));
  assert.match(html, /<input[^>]*type="checkbox"[^>]*required=""[^>]*>/);
  assert.ok(html.includes('Solo durante esta sesión'));
  assert.ok(html.includes('role="alert"') && html.includes('No se pudo conectar.'));
  assert.ok(!html.includes('Olvidar llave'), 'sin llave no hay nada que olvidar');
  assertButtonsTyped(html);
  assertControlsLabelled(html);
});

test('friendlyError quita el código interno, traduce la revisión obsoleta y nunca repite la llave', () => {
  const ipc = new Error(`Error invoking remote method 'arconte:api-connections': Error: [api-workers:invalid-key] La llave ${FAKE_KEY} es inválida.`);
  const text = model.friendlyError(ipc, FAKE_KEY);
  assert.ok(!text.includes(FAKE_KEY) && !text.includes('[api-workers'));
  assert.ok(text.startsWith('La llave'));
  assert.equal(model.friendlyError(new Error('[team-templates:stale-revision] La plantilla cambió.')), model.STALE_REVISION_MESSAGE);
});

test('«Equipo base» se muestra de fábrica y en solo lectura, con Duplicar disponible', () => {
  const html = renderToStaticMarkup(createElement(templatesUi.TeamTemplatesView, {
    snapshot: { templates: [BASE_TEAM_TEMPLATE], defaultTemplateId: BASE_TEAM_TEMPLATE_ID },
    connections: [],
    selectedId: null,
    ...templateHandlers,
  }));
  assert.ok(html.includes('De fábrica'));
  assert.ok(html.includes('es de fábrica y no se edita. Duplícala para personalizarla.'));
  assert.match(html, /Estructura válida.*qué agentes están disponibles/);
  assert.match(html, /Con un cliente local, ARCONTE prepara el reparto.*modelo por API.*autorización/);
  assert.match(html, /mismo cliente en varios frentes/);
  assert.match(html, /Cambiar de modelo dentro del mismo cliente no basta/);
  assert.match(html, /Los puestos por API comparten este límite de tokens/);
  assert.match(html, /<fieldset class="teams-editor-body" disabled=""/);
  assert.ok(!html.includes('Guardar plantilla'), 'no se ofrece guardar una plantilla de fábrica');
  assert.ok(html.includes('>Duplicar<'));
  assert.ok(!/>Eliminar</.test(html.replace(/Eliminar plantilla/g, '')), 'la plantilla de fábrica no se puede borrar');
  assert.ok(html.includes('Plantilla predeterminada'));
  const agyOptions = html.match(/<option\b[^>]*value="antigravity"[^>]*>[\s\S]*?<\/option>/g) ?? [];
  assert.ok(agyOptions.length > 0, 'se ofrece Antigravity en los puestos compatibles');
  assert.ok(agyOptions.every(option => !option.includes('disabled') && !option.includes('requiere relevo')));
  assert.ok(agyOptions.every(option => option.includes('data-brand="antigravity"')));
  const roles = html.match(/data-testid="team-organigram">([\s\S]*?)<\/p>/)?.[1] ?? '';
  assert.deepEqual([...roles.matchAll(/data-brand="([^"]+)"/g)].map(m => m[1]), ['claude', 'openai', 'openai', 'claude']);
  assertButtonsTyped(html);
  assertControlsLabelled(html);

  const unsupported = customTemplate();
  unsupported.levels = unsupported.levels.map(l => (
    l.role === 'workers'
      ? { ...l, seats: [{ ...l.seats[0]!, member: { kind: 'cli-agent', agentId: 'opencode', model: 'omniroute/auto/best-coding' } }, l.seats[1]!] }
      : l
  ));
  const unsupportedHtml = renderToStaticMarkup(createElement(templatesUi.TeamTemplateEditor, {
    template: unsupported,
    connections: [],
    onSave: noop,
  }));
  const opencodeOptions = unsupportedHtml.match(/<option\b[^>]*value="opencode"[^>]*>[\s\S]*?<\/option>/g) ?? [];
  assert.ok(opencodeOptions.length > 0 && opencodeOptions.every(o => o.includes('disabled') && o.includes('requiere relevo')));
});

test('el editor marca un verificador por API y un solo frente junto al campo afectado', () => {
  const template = customTemplate();
  template.verifier = { ...template.verifier, member: { kind: 'api-worker', connectionId: nim.id, model: nim.enabledModels[0]! }, fallback: [] };
  template.levels = template.levels.map(l => (l.role === 'workers' ? { ...l, seats: l.seats.slice(0, 1) } : l));
  const errors = validateTeamTemplate(template);
  assert.ok(errors.includes('El verificador y sus respaldos requieren un cliente compatible, como Claude Code o Codex.'));
  assert.ok(errors.some(e => /Frentes.*de 2 a 8 puestos/.test(e)));
  const grouped = model.groupTemplateErrors(template, errors);
  assert.ok(grouped.verifier.length > 0, 'el error del verificador queda junto al verificador');
  assert.ok(grouped.levels[1]!.some(e => /de 2 a 8 puestos/.test(e)), 'el error de frentes queda junto a su nivel');

  const html = renderToStaticMarkup(createElement(templatesUi.TeamTemplateEditor, { template, connections: [nim], onSave: noop }));
  assert.ok(html.includes('El verificador y sus respaldos requieren un cliente compatible, como Claude Code o Codex.'));
  assert.match(html, /Nivel «Frentes»: de 2 a 8 puestos\./);
  assert.match(html, /id="team-verifier-member-connection"[^>]*aria-invalid="true"[^>]*aria-describedby="team-verifier-errors"|id="team-verifier-member-connection"[^>]*aria-describedby="team-verifier-errors"[^>]*aria-invalid="true"/);
  assert.match(html, /id="team-verifier-errors"/);
  assert.match(html, /<fieldset aria-describedby="team-level-1-errors">/);
  assert.match(html, /<button type="submit"[^>]*disabled=""[^>]*>Guardar plantilla<\/button>/);
  assert.ok(html.includes('Obrero por API (no admitido aquí)'));
  assert.ok(html.includes('problemas por corregir'));
  assertButtonsTyped(html);
  assertControlsLabelled(html);
});

test('la segunda opinión explica el envío, el posible coste y quién decide antes de activarla', () => {
  const html = renderToStaticMarkup(createElement(templatesUi.TeamTemplateEditor, {
    template: { ...customTemplate(), secondOpinion: null }, connections: [nim], onSave: noop,
  }));
  const toggle = html.match(/<input\b[^>]*id="team-second-opinion-enabled"[^>]*>/)?.[0] ?? '';
  assert.match(toggle, /aria-describedby="team-second-opinion-hint"/);
  assert.doesNotMatch(toggle, /\bchecked\b/);
  const hint = html.match(/<p\b[^>]*id="team-second-opinion-hint"[^>]*>([^<]+)<\/p>/)?.[1] ?? '';
  assert.match(hint, /Al verificar.*puede recibir los informes y el contenido de las fuentes/);
  assert.match(hint, /consumir cuota o generar cargos de API/);
  assert.match(hint, /orientativa.*verificador emite el dictamen.*tú decides/);
});

test('el editor de una plantilla válida ofrece respaldos, supervisión y presupuesto con controles accesibles', () => {
  const template = customTemplate();
  template.verifier.fallback = [{ kind: 'cli-agent', agentId: 'antigravity', model: 'gemini-helium-high' }];
  template.levels = [
    template.levels[0]!,
    { id: 'gerencia', name: 'Gerencia', role: 'supervision', seats: [{ ...template.levels[1]!.seats[1]!, id: 'gerente', label: 'Gerente', fallback: [] }] },
    { ...template.levels[1]!, seats: [...template.levels[1]!.seats, { ...template.levels[1]!.seats[1]!, id: 'ws-3', label: 'Línea 3', member: { kind: 'api-worker', connectionId: nim.id, model: nim.enabledModels[0]! } }] },
  ];
  assert.deepEqual(validateTeamTemplate(template), []);
  const html = renderToStaticMarkup(createElement(templatesUi.TeamTemplateEditor, { template, connections: [nim], onSave: noop }));
  assert.match(html, /Estructura válida.*Al preparar el plan/);
  assert.ok(html.includes('Añadir respaldo') && html.includes('Subir') && html.includes('Bajar'));
  assert.ok(html.includes('Añadir nivel de supervisión') && html.includes('Quitar nivel') && html.includes('Añadir frente'));
  assert.ok(html.includes('Tokens de salida por llamada') && html.includes('Llamadas simultáneas'));
  assert.ok(html.includes('Proponer escritura'));
  assert.ok(!html.includes('aria-invalid="true"'));
  assertButtonsTyped(html);
  assertControlsLabelled(html);
});

test('describeOrganigram describe orquestación, supervisión, frentes y verificación en texto', () => {
  assert.equal(
    model.describeOrganigram(BASE_TEAM_TEMPLATE, []),
    'Orquesta: Claude Code (claude-opus-5-5) · Supervisa: nadie · Frentes: Codex (gpt-6.2-astra), Codex (gpt-6.2-astra) · Verifica: Claude Code (claude-opus-5-5)',
  );
  const template = customTemplate();
  const gemini = { kind: 'cli-agent', agentId: 'antigravity', model: 'gemini-4-neon-high' } as const;
  template.levels[0]!.seats[0]!.member = gemini;
  template.levels[1]!.seats[0]!.member = { kind: 'cli-agent', agentId: 'claude-code', model: 'claude-opus-5-5' };
  template.verifier.member = gemini;
  template.levels.splice(1, 0, { id: 'gerencia', name: 'Gerencia', role: 'supervision', seats: [{ ...template.verifier, id: 'gerente', member: { kind: 'cli-agent', agentId: 'claude-code', model: 'claude-opus-5-5' } }] });
  template.levels[2]!.seats[1] = { ...template.levels[2]!.seats[1]!, member: { kind: 'api-worker', connectionId: nim.id, model: 'moonshotai/kimi-k3.1-pro' } };
  template.secondOpinion = { ...template.verifier, id: 'segunda-opinion', member: { kind: 'api-worker', connectionId: 'conn-ffffffffffff', model: 'x-model' } };
  assert.equal(
    templatesUi.describeOrganigram(template, [nim]),
    'Orquesta: Antigravity (gemini-4-neon-high) · Supervisa: Gerencia: Claude Code (claude-opus-5-5) · Frentes: Claude Code (claude-opus-5-5), Mi NIM (moonshotai/kimi-k3.1-pro) · Verifica: Antigravity (gemini-4-neon-high) · Segunda opinión: Conexión no disponible (x-model)',
  );
});

test('el catálogo de modelos CLI sale de los catálogos del proyecto y Codex usa el suyo', () => {
  assert.ok(model.modelsForAgent('claude-code').includes('claude-opus-5-5'));
  assert.ok(model.modelsForAgent('antigravity').includes('gemini-4-neon-high'));
  assert.ok(model.modelsForAgent('antigravity').includes('gemini-helium-high'));
  assert.ok(!model.modelsForAgent('antigravity').includes('gemini-pro-orchestrator-neon'));
  assert.deepEqual(model.modelsForAgent('codex'), ['gpt-6.2-astra']);
  assert.deepEqual(model.modelsForAgent('codex', ['gpt-6.2-sol', 'claude-opus-5-5']), ['gpt-6.2-sol']);
  assert.equal(model.defaultModelFor('antigravity'), 'gemini-4-neon-high');
});

test('TeamsSettingsSection compone ambos paneles sin window.arconte y teams/ cumple las reglas de estilo', () => {
  const html = renderToStaticMarkup(createElement(sectionUi.TeamsSettingsSection, {}));
  assert.ok(html.includes('Conexiones por API') && html.includes('Equipo'));
  assert.ok(html.includes('Cargando conexiones') && html.includes('Cargando plantillas'));

  const css = readFileSync(new URL('teams.css', teamsDir), 'utf8');
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i, 'sin colores hexadecimales fijos');
  assert.doesNotMatch(css, /\brgba?\(|\bhsla?\(/i, 'solo propiedades personalizadas existentes');
  assert.match(css, /\.teams-dialog::backdrop\s*\{\s*background:\s*var\(--backdrop\);/);
  assert.match(css, /@media\s*\(forced-colors:\s*active\)/);
  for (const file of readdirSync(teamsDir).filter(f => f.endsWith('.tsx'))) {
    const src = readFileSync(new URL(file, teamsDir), 'utf8');
    assert.doesNotMatch(src, /#[0-9a-f]{6}\b/i, `${file}: sin colores hexadecimales`);
    assert.doesNotMatch(src, /\b(?:draggable|onDrag\w*)\b/, `${file}: nada depende solo de arrastrar`);
    for (const tag of src.match(/<button\b[^>]*?>/g) ?? []) assert.match(tag, /\btype="(?:button|submit)"/, `${file}: botón sin type`);
  }
});
