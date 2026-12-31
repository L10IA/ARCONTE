import { bindExtensionPolicy } from '../../packages/core/src/extension-review.ts';
import assert from 'node:assert/strict';
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { LocalExtensionLibrary } from '../../packages/core/src/local-extension-library.ts';
import { extensionLocations, type DiscoveryLocation } from '../../packages/core/src/local-extension-discovery.ts';
import { readActiveExtensionInstructions } from '../../packages/core/src/local-extension-runtime.ts';
import { OrganizationService } from '../../packages/core/src/organization-service.ts';
import { OrganizationStore } from '../../packages/storage/src/organization-store.ts';

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'arconte-ext-library-'));
  const home = join(root, 'perfil');
  const data = join(root, 'estado');
  mkdirSync(data);
  const organization = new OrganizationService(new OrganizationStore(data));
  t.after(() => { organization.close(); rmSync(root, { recursive: true, force: true, maxRetries: 4 }); });
  const locations: DiscoveryLocation[] = extensionLocations([], home, {});
  bindExtensionPolicy(data, {approved:()=>true, require:()=>{}});
  const library = new LocalExtensionLibrary(data, () => locations, () => organization.snapshot());
  function write(file: string, value: string) {
    const path = join(home, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, value);
    return path;
  }
  const skill = (name: string, body: string) => write('.codex/skills/' + name + '/SKILL.md',
    '---\nname: ' + name + '\ndescription: >-\n  Preparar un informe\n  para el equipo\n---\n' + body);
  return { home, data, library, organization, locations, skill, write };
}

test('las skills que trae un cliente se ofrecen, pero se distinguen de las de la persona', async t => {
  const f = fixture(t);
  f.skill('resumen', 'Prepara el resumen.');
  f.skill('.system/crear', 'Crea otra skill.');
  const { candidates } = await f.library.scan('skill');
  assert.deepEqual(candidates.map(({ name, bundled }) => [name, bundled]).sort(), [['.system/crear', true], ['resumen', undefined]]);
});

test('descubre copias locales, versiones de caché y plugins nativos sin ejecutar componentes ni copiar llaves', async t => {
  const f = fixture(t);
  const text = 'Prepara el resumen.';
  const skillPath = f.skill('resumen', text);
  f.write('.agents/skills/resumen/SKILL.md', readFileSync(skillPath, 'utf8'));
  const plugin = '.codex/plugins/cache/mercado/tablas/';
  for (const version of ['1.9.0', '1.10.0']) {
    f.write(plugin + version + '/.codex-plugin/plugin.json', JSON.stringify({ name: 'tablas', version, mcpServers: './.mcp.json' }));
    f.write(plugin + version + '/skills/filas/SKILL.md', 'Exporta las filas ' + version + '.');
  }
  const token = ['ghp', 'A'.repeat(24)].join('_');
  f.write(plugin + '1.10.0/.mcp.json', JSON.stringify({ privateValue: token }));
  f.write('.config/opencode/plugins/empleo.ts', 'throw new Error("no debe cargarse");');
  f.write('.gemini/config/plugins/nota/plugin.json', JSON.stringify({ name: 'nota' }));
  f.write('.gemini/config/plugins/nota/commands/nota.md', 'Prepara un borrador.');
  f.write('.claude/skills/reservado/SKILL.md', '---\nname: reservado\n---\nEl ejemplo contiene ' + token + '.');
  f.write('.config/opencode/skills/boletin.md', 'Convierte los acuerdos en un boletín.');
  const s = await f.library.scan('skill');
  assert.equal(s.candidates.filter(x => x.name === 'resumen').length, 1);
  assert.equal(s.candidates.find(x => x.name === 'resumen')?.description, 'Preparar un informe para el equipo');
  assert.equal(s.candidates.find(x => x.name === 'boletin')?.source, 'OpenCode');
  const p = await f.library.scan('plugin');
  assert.deepEqual(p.candidates.map(x => x.name), ['empleo', 'nota', 'tablas']);
  const native = p.candidates.find(x => x.name === 'empleo')!;
  const tables = p.candidates.find(x => x.name === 'tablas')!;
  assert.equal(native.capability, 'catalog');
  assert.equal(tables.capability, 'instructions');
  assert.equal(tables.version, '1.10.0');
  assert.match(tables.notice, /origen/);
  const all = await f.library.importItems([...s.candidates, ...p.candidates].map(({ id, digest }) => ({ id, digest, scope: { mode: 'global' } })));
  assert.ok(all.every(x => !x.enabled));
  const n = all.find(x => x.id === native.id)!;
  assert.throws(() => f.library.manage({ items: [n], action: 'enable' }), /origen/);
  const saved = f.library.read({ ...tables, source: 'library' });
  assert.match(await saved, /Exporta las filas 1\.10\.0/);
  assert.ok(!readFileSync(join(f.data, 'local-extensions/catalog-v1.json'), 'utf8').includes(token));
  assert.ok(readFileSync(join(f.home, plugin + '1.10.0/.mcp.json'), 'utf8').includes(token));
});

test('una edición personal y su alcance sobreviven al reescaneo, recarga, actualización y reversión', async t => {
  const f = fixture(t);
  const path = f.skill('inventario', 'Versión inicial.');
  const { id, digest } = (await f.library.scan('skill')).candidates[0]!;
  const [original] = await f.library.importItems([{ id, digest }]);
  assert.throws(() => f.library.manage({ action: 'enable', items: [original!] }), /Asigna/);
  const [enabled] = f.library.manage({ action: 'enable', items: [original!], scope: { mode: 'global' } });
  assert.deepEqual(f.library.manage({ action: 'scope', items: [enabled!], scope: { mode: 'global' } }), [enabled]);
  assert.deepEqual(f.library.manage({ action: 'enable', items: [enabled!] }), [enabled]);
  assert.deepEqual(f.library.manage({ action: 'rollback', items: [enabled!], digest }), [enabled]);
  const [edited] = f.library.saveCopy({ id, revision: enabled!.revision, instructions: 'Mi procedimiento local.' });
  assert.equal(edited!.versions.length, 2);
  assert.equal((await f.library.scan('skill')).candidates[0]?.status, 'current');
  assert.equal((await f.library.importItems([{ id, digest }]))[0]?.digest, edited!.digest);
  assert.equal(edited!.enabled,false);
  assert.equal(readActiveExtensionInstructions(f.data, {}),'');
  f.library.manage({action:'enable',items:[edited!]});
  assert.match(readActiveExtensionInstructions(f.data, {}), /Mi procedimiento local/);
  assert.match(readFileSync(path, 'utf8'), /Versión inicial/);
  f.skill('inventario', 'Segunda versión.');
  const change = (await f.library.scan('skill')).candidates[0]!;
  assert.equal(change.status, 'update');
  const [updated] = await f.library.importItems([{ ...change, scope: { mode: 'pending' } }]);
  assert.equal(updated!.enabled,false);
  assert.equal(updated!.scope.mode, 'global');
  const reopened = new LocalExtensionLibrary(f.data, () => f.locations, () => f.organization.snapshot());
  const [reverted] = reopened.manage({ action: 'rollback', items: [updated!], digest: edited!.digest });
  assert.match(await reopened.read({ id, digest: reverted!.digest, source: 'library' }), /Mi procedimiento local/);
  assert.deepEqual(reopened.manage({ items: [reverted!], action: 'remove' }), []);
  assert.match(readFileSync(path, 'utf8'), /Segunda versión/);
});

test('crea una skill de texto sin descubrir carpetas, la instala inactiva y exige alcance para usarla', async t => {
  const f = fixture(t);
  const library = new LocalExtensionLibrary(f.data, () => assert.fail('Crear no debe explorar el equipo'), () => f.organization.snapshot());
  const draft = { kind: 'skill' as const, name: '  Actas breves  ', description: 'Resume las reuniones.',
    instructions: 'Enumera los acuerdos y quién los asumió.', scope: { mode: 'pending' as const } };
  const { id, items } = library.create(draft);
  const row = items[0]!;
  assert.equal(id, row.id);
  assert.equal(row.name, 'Actas breves');
  assert.equal(row.enabled, false);
  assert.equal(row.authored, true);
  assert.equal(row.capability, 'instructions');
  assert.equal(row.scope.mode, 'pending');
  assert.equal(readActiveExtensionInstructions(f.data, {}), '');
  assert.throws(() => library.manage({ action: 'enable', items }), /Asigna/);
  assert.throws(() => library.create({ ...draft, name: 'ACTAS   breves' }), /nombre/);
  assert.deepEqual(f.library.list(), items);
  const [live] = library.manage({ action: 'enable', items, scope: { mode: 'global' } });
  assert.ok(live!.enabled);
  assert.match(readActiveExtensionInstructions(f.data, {}, row.name), /Enumera los acuerdos/);
  assert.deepEqual(f.library.manage({ action: 'remove', items: [live!] }), []);
});

test('un plugin creado en ARCONTE respeta el proyecto y admite edición y restauración sin ejecutar recursos de origen', async t => {
  const f = fixture(t);
  const project = f.organization.create({ kind: 'project', name: 'Edición' }).entities.find(e => e.kind === 'project')!;
  const scope = { mode: 'selected' as const, organizationIds: [], projectIds: [project.id] };
  const ctx = { projectId: project.id };
  const draft = { kind: 'plugin' as const, name: 'Guía editorial', description: 'Para revisar artículos.',
    instructions: 'Señala las afirmaciones sin respaldo.', scope };
  const { id, items } = f.library.create(draft);
  const original = items[0]!;
  assert.deepEqual(original.scope, scope);
  assert.equal(original.enabled, false);
  assert.equal(readActiveExtensionInstructions(f.data, ctx, draft.name), '');
  const [live] = f.library.manage({ action: 'enable', items });
  assert.match(readActiveExtensionInstructions(f.data, ctx, draft.name), /sin respaldo/);
  assert.equal(readActiveExtensionInstructions(f.data, { projectId: 'otro' }, draft.name), '');
  assert.equal(readActiveExtensionInstructions(f.data, {}, draft.name), '');
  assert.throws(() => f.library.saveCopy({ id, revision: original.revision, instructions: 'Otra' }), /cambió/);
  const edited = f.library.saveCopy({ id, revision: live!.revision, instructions: 'Revisa los pies de foto.' });
  assert.equal(edited[0]!.enabled, false);
  assert.equal(edited[0]!.versions.length, 2);
  assert.equal(readActiveExtensionInstructions(f.data, ctx, draft.name), '');
  const reopened = new LocalExtensionLibrary(f.data, () => f.locations, () => f.organization.snapshot());
  assert.equal(await reopened.read({ id, digest: edited[0]!.digest, source: 'library' }), 'Revisa los pies de foto.');
  const [restored] = reopened.manage({ action: 'rollback', items: edited, digest: original.digest });
  assert.equal(restored!.enabled, false);
  assert.equal(await reopened.read({ id, digest: restored!.digest, source: 'library' }), draft.instructions);
  f.write('.gemini/config/plugins/citas/plugin.json', JSON.stringify({ name: 'Citas' }));
  f.write('.gemini/config/plugins/citas/commands/citas.md', 'Revisa las citas.');
  const [candidate] = (await reopened.scan('plugin')).candidates;
  const imported = (await reopened.importItems([candidate!])).find(x => x.id === candidate!.id)!;
  assert.equal(imported.authored, undefined);
  assert.throws(() => reopened.saveCopy({ id: imported.id, revision: imported.revision, instructions: 'Otra' }), /ARCONTE/);
});

test('crear instrucciones rechaza datos sensibles, metadatos ejecutables y alcances obsoletos sin cambiar la biblioteca', t => {
  const f = fixture(t);
  const draft = { kind: 'plugin' as const, name: 'Diario', description: 'Para el cierre de jornada.',
    instructions: 'Apunta el resultado.', scope: { mode: 'global' as const } };
  const token = ['ghp', 'A'.repeat(24)].join('_');
  const { id, items } = f.library.create(draft);
  const path = join(f.data, 'local-extensions/catalog-v1.json');
  const before = readFileSync(path);
  for (const patch of [
    { name: '' }, { name: 'a'.repeat(161) }, { description: 'a'.repeat(801) }, { description: 'a\nb' },
    { instructions: 'a\0b' }, { instructions: '\u202eabc' }, { instructions: '\ud800' }, { instructions: ' ' },
    { instructions: 'á'.repeat(1024 * 1024 + 1) }, { kind: 'otro' }, { enabled: true }, { hooks: [] },
    { scope: { mode: 'global', path: f.home } }, { scope: { mode: 'selected', organizationIds: [], projectIds: ['ausente'] } },
  ]) {
    assert.throws(() => f.library.create({ ...draft, name: 'Otra', ...patch } as typeof draft));
  }
  for (const key of ['name', 'description', 'instructions']) {
    assert.throws(() => f.library.create({ ...draft, name: 'Otra', [key]: token }), /sensibles/);
  }
  assert.throws(() => f.library.saveCopy({ id, revision: items[0]!.revision, instructions: token }), /sensibles/);
  assert.deepEqual(readFileSync(path), before);
  assert.deepEqual(f.library.list(), items);
});

test('un lote fallido, una revisión caducada o una ruta del renderer nunca sobrescriben la biblioteca', async t => {
  const f = fixture(t);
  f.skill('alfa', 'Primera.');
  f.skill('beta', 'Segunda.');
  const [a, b] = (await f.library.scan('skill')).candidates;
  f.skill('beta', 'Origen cambiado.');
  await assert.rejects(f.library.importItems([a!, b!]), /cambió/);
  assert.deepEqual(f.library.list(), []);
  await assert.rejects(f.library.importItems([{ id: join(f.home, 'datos.txt'), digest: '0'.repeat(64) }]), /válidos/);
  const fresh = (await f.library.scan('skill')).candidates;
  const rows = await f.library.importItems(fresh);
  assert.throws(() => f.library.manage({ items: rows, action: 'enable', scope: { mode: 'selected', projectIds: ['ausente'], organizationIds: [] } }), /disponible/);
  const [first] = f.library.manage({ items: [rows[0]!], action: 'scope', scope: { mode: 'global' } });
  assert.throws(() => f.library.manage({ items: [rows[1]!, rows[0]!], action: 'remove' }), /cambió/);
  assert.equal(f.library.list().length, 2);
  assert.equal(f.library.list()[0]?.revision, first!.revision);
  const stored = join(f.data, 'local-extensions/catalog-v1.json');
  writeFileSync(stored, '{"schemaVersion":999}');
  assert.throws(() => f.library.list(), /conservó/);
  assert.equal(readFileSync(stored, 'utf8'), '{"schemaVersion":999}');
});

test('la selección no confunde proyectos de nombres o rutas parecidos y revoca la herencia tras desvincular o archivar', async t => {
  const f = fixture(t);
  const org = f.organization;
  const make = (kind: 'project' | 'organization', name: string, path?: string) => {
    const item = org.create({ kind, name }).entities.find(e => e.name === name)!;
    if (path) {
      const folder = org.create({ kind: 'workspace', name: name + ' carpeta', location: { kind: 'local-path', value: path } }).entities.find(e => e.name === name + ' carpeta')!;
      org.relate({ parentId: item.id, childId: folder.id, parentRevision: item.revision, childRevision: folder.revision });
    }
    return org.snapshot().entities.find(e => e.id === item.id)!;
  };
  const parent = make('organization', 'Diseño');
  const a = make('project', 'Portal', join(f.home, 'web'));
  const b = make('project', 'Portal externo', join(f.home, 'web-otro'));
  const c = make('project', 'Tercero', join(f.home, 'catalogo'));
  function relation(method: 'relate' | 'unrelate') {
    const current = org.snapshot().entities;
    org[method]({ parentId: parent.id, childId: a.id, parentRevision: current.find(e => e.id === parent.id)!.revision,
      childRevision: current.find(e => e.id === a.id)!.revision });
  }
  f.skill('ajustar', 'MATERIAL PRIVADO DE PRUEBA.');
  const candidate = (await f.library.scan('skill')).candidates[0]!;
  const [item] = await f.library.importItems([{ ...candidate, scope: { mode: 'selected', organizationIds: [parent.id], projectIds: [c.id] } }]);
  f.library.manage({ action: 'enable', items: [item!] });
  const ctx = (id: string, path?: string) => readActiveExtensionInstructions(f.data, { projectId: id, projectRoot: path });
  assert.equal(ctx(a.id), '');
  assert.match(ctx(c.id), /MATERIAL PRIVADO/);
  relation('relate');
  assert.match(ctx(a.id, join(f.home, 'web')), /MATERIAL PRIVADO/);
  assert.equal(ctx(b.id), '');
  assert.equal(ctx(a.id, join(f.home, 'web-otro')), '');
  assert.equal(ctx('desconocido', join(f.home, 'web')), '');
  assert.equal(readActiveExtensionInstructions(f.data, {}), '');
  relation('unrelate');
  assert.equal(ctx(a.id), '');
  relation('relate');
  org.setArchived({ id: parent.id, expectedRevision: org.snapshot().entities.find(e => e.id === parent.id)!.revision, archived: true });
  assert.equal(ctx(a.id), '');
  assert.match(ctx(c.id), /MATERIAL PRIVADO/);
  org.setArchived({ id: c.id, expectedRevision: c.revision, archived: true });
  assert.equal(ctx(c.id), '');
});

test('omite archivos enlazados y rechaza sustituciones entre revisión e importación', async t => {
  const f = fixture(t);
  const path = f.skill('ficha', 'Copia legítima.');
  const [review] = (await f.library.scan('skill')).candidates;
  const privatePath = f.write('privado.txt', 'Documento fuera del inventario.');
  rmSync(path);
  linkSync(privatePath, path);
  await assert.rejects(f.library.importItems([review!]), /fuente|Fuente/);
  assert.deepEqual(f.library.list(), []);
  const rescan = await f.library.scan('skill');
  assert.equal(rescan.candidates.length, 0);
  assert.ok(rescan.warnings.length);
});

test('una copia duplicada conserva visible la actualización de su instalación registrada', async t => {
  const f = fixture(t);
  const path = '.claude/skills/cierre/SKILL.md';
  const body = '---\nname: cierre\ndescription: Revisar un cierre\n---\nInicial.';
  f.write(path, body);
  const tracked = (await f.library.scan('skill')).candidates[0]!;
  await f.library.importItems([tracked]);
  f.write('.codex/skills/cierre/SKILL.md', body);
  f.write(path, body.replace('Inicial.', 'Actualizada.'));
  const results = (await f.library.scan('skill')).candidates;
  assert.equal(results.find(x => x.id === tracked.id)?.status, 'update');
  assert.equal(results.find(x => x.source === 'Codex')?.status, 'new');
  assert.match(await f.library.read({ ...results.find(x => x.id === tracked.id)!, source: 'scan' }), /Actualizada/);
});

test('el selector añade una skill individual o un plugin individual conservando el inventario anterior', async t => {
  const f = fixture(t);
  f.skill('primera', 'Prepara las cifras.');
  const [first] = (await f.library.scan('skill')).candidates;
  const explicit = dirname(f.write('movida/personal/SKILL.md', '---\nname: otra\n---\nRevisa las cifras.'));
  const next = await f.library.addFolder('skill', explicit);
  assert.equal(next.candidates.length, 2);
  assert.equal(next.candidates.find(x => x.name === 'primera')?.id, first?.id);
  await f.library.importItems(next.candidates);
  const pkg = dirname(f.write('movida/paquete/plugin.json', '{"name":"importador"}'));
  f.write('movida/paquete/commands/lista.md', 'Construye una lista.');
  const plugins = await f.library.addFolder('plugin', pkg);
  assert.equal(plugins.candidates[0]?.capability, 'instructions');
  assert.equal((await f.library.importItems(plugins.candidates)).length, 3);
  const restarted = new LocalExtensionLibrary(f.data, () => [], () => f.organization.snapshot());
  assert.deepEqual((await restarted.scan('skill')).candidates, []);
  assert.equal(restarted.list().length, 3);
});

test('Claude respeta su registro y los paquetes npm solo exponen metadatos aunque declaren carpetas con Markdown', async t => {
  const f = fixture(t);
  const prefix = '.claude/plugins/cache/taller/ayuda/';
  const active = join(f.home, prefix, '1.0.0');
  for (const version of ['1.0.0', '2.0.0']) f.write(prefix + version + '/commands/guia.md', 'Instrucción ' + version);
  f.write('.claude/plugins/installed_plugins.json', JSON.stringify({ version: 2,
    plugins: { 'ayuda@taller': [{ scope: 'user', version: '1.0.0', installPath: active }] } }));
  f.write('.config/opencode/opencode.jsonc', '{ "plugin": ["nota"], }');
  f.write('.cache/opencode/node_modules/nota/package.json', JSON.stringify({ name: 'nota', version: '1.0.0', commands: './extra' }));
  f.write('.cache/opencode/node_modules/nota/extra/apuntes.md', 'Texto incidental del paquete.');
  const { candidates } = await f.library.scan('plugin');
  const claude = candidates.find(x => x.source === 'Claude Code')!;
  const npm = candidates.find(x => x.source === 'OpenCode')!;
  assert.equal(claude.version, '1.0.0');
  assert.match(await f.library.read({ ...claude, source: 'scan' }), /Instrucción 1/);
  assert.equal(npm.capability, 'catalog');
  assert.equal(await f.library.read({ ...npm, source: 'scan' }), '');
  f.write('.claude/plugins/installed_plugins.json', '{"version":2,"plugins":{}}');
  await assert.rejects(f.library.importItems([claude]), /disponible/);
  assert.ok(!(await f.library.scan('plugin')).candidates.some(x => x.source === 'Claude Code'));
});

test('revocar la carpeta de un proyecto impide previsualizar o copiar un resultado anterior', async t => {
  const f = fixture(t);
  f.skill('inventario', 'Un procedimiento del proyecto.');
  const [entry] = (await f.library.scan('skill')).candidates;
  f.locations.length = 0;
  await assert.rejects(f.library.read({ ...entry!, source: 'scan' }), /disponible/);
  await assert.rejects(f.library.importItems([entry!]), /disponible/);
  assert.deepEqual(f.library.list(), []);
});

test('los paquetes multicliente respetan el manifiesto y el nombre visible de cada proveedor', async t => {
  const f = fixture(t);
  for (const [base, overlay, displayName] of [
    ['.gemini/config/plugins/multi', '.antigravity-plugin', 'Nombre de Antigravity'],
    ['.claude/plugins/multi', '.claude-plugin', 'Nombre de Claude'],
    ['.codex/plugins/multi', '.codex-plugin', 'Nombre de Codex'],
  ]) {
    f.write(base + '/plugin.json', JSON.stringify({ name: 'portable', version: '1.0.0' }));
    f.write(base + '/' + overlay + '/plugin.json', JSON.stringify({ name: 'nativo', displayName, interface: { displayName }, version: '2.1.0' }));
    f.write(base + '/skills/uso/SKILL.md', 'Usa el flujo compartido.');
  }
  f.write('.gemini/config/plugins/solo/.antigravity-plugin/plugin.json', JSON.stringify({ name: 'solo', displayName: 'Solo Antigravity' }));
  const items = (await f.library.scan('plugin')).candidates;
  assert.equal(items.find(e => e.name === 'Nombre de Antigravity')?.version, '2.1.0');
  assert.equal(items.find(e => e.name === 'Nombre de Claude')?.version, '2.1.0');
  assert.equal(items.find(e => e.name === 'Nombre de Codex')?.version, '1.0.0');
  assert.equal(items.find(e => e.name === 'Solo Antigravity')?.source, 'Antigravity');
});
