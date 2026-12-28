import { bindExtensionPolicy } from '../../packages/core/src/extension-review.ts';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { cliAgentModels } from '../../packages/contracts/src/cli-agent-project.ts';
import { CliAgentService } from '../../packages/core/src/cli-agent-service.ts';
import { CodexProjectService } from '../../packages/core/src/codex-project-service.ts';
import { LocalExtensionLibrary } from '../../packages/core/src/local-extension-library.ts';
import { readActiveExtensionInstructions } from '../../packages/core/src/local-extension-runtime.ts';
import { selectExtensionInstructions } from '../../packages/core/src/local-extension-selection.ts';
import { OrganizationService } from '../../packages/core/src/organization-service.ts';
import { AcpWorkspaceStore } from '../../packages/storage/src/acp-workspace-store.ts';
import { OrganizationStore } from '../../packages/storage/src/organization-store.ts';

function projectFixture(t) {
  const dataRoot = mkdtempSync(join(tmpdir(), 'arconte-extension-dispatch-'));
  t.after(() => rmSync(dataRoot, { recursive: true, force: true }));
  const store = new AcpWorkspaceStore(dataRoot);
  for (const id of ['alpha', 'beta']) {
    const root = join(dataRoot, id);
    mkdirSync(root);
    store.state.projects.push({ id, name: id, root, createdAt: new Date().toISOString(),
      requestedModel: null, confirmedModel: null, executablePath: null, agentVersion: null, preferences: {} });
  }
  store.save();
  const instructions = new Map([['alpha', 'Guía de alfa']]);
  function readExtensionInstructions(root, context) {
    assert.equal(root, dataRoot);
    assert.equal(context.projectRoot, join(dataRoot, context.projectId));
    return instructions.get(context.projectId) ?? '';
  }
  return { dataRoot, instructions, readExtensionInstructions, workspace: store };
}

test('una skill importada y un comando de plugin llegan a Codex desde la biblioteca real según su alcance', async t => {
  const { dataRoot, workspace } = projectFixture(t);
  function editOrganization(edit) {
    const organization = new OrganizationService(new OrganizationStore(dataRoot));
    try { return edit(organization); } finally { organization.close(); }
  }
  let graph = editOrganization(organization => organization.syncSources({ acpProjects: workspace.state.projects, acpTasks: [], tasks: [] }));
  const alpha = graph.entities.find(entity => entity.kind === 'project' && entity.source?.nativeId === 'alpha');
  const skills = join(dataRoot, 'perfil', 'skills'); const plugins = join(dataRoot, 'perfil', 'plugins');
  mkdirSync(join(skills, 'resumen'), { recursive: true });
  writeFileSync(join(skills, 'resumen', 'SKILL.md'), '---\nname: resumen\ndescription: Objetivos\n---\nConfirma el objetivo del proyecto.');
  const plugin = join(plugins, 'forma');
  mkdirSync(join(plugin, '.claude-plugin'), { recursive: true });
  mkdirSync(join(plugin, 'commands'));
  writeFileSync(join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'forma' }));
  writeFileSync(join(plugin, 'commands', 'salida.md'), 'Presenta las cifras en una tabla.');
  bindExtensionPolicy(dataRoot, {approved:()=>true, require:()=>{}});
  const library = new LocalExtensionLibrary(dataRoot, () => [
    { directory: skills, layout: 'skills', source: 'Codex', context: 'personal' },
    { directory: plugins, layout: 'plugins', source: 'Claude Code', context: 'personal' },
  ], () => graph);
  for (const kind of ['skill', 'plugin']) {
    const { candidates } = await library.scan(kind);
    assert.equal(candidates.length, 1);
    const { id, digest } = candidates[0];
    const scope = kind === 'skill' ? { mode: 'selected', projectIds: [alpha.id], organizationIds: [] } : { mode: 'global' };
    const imported = await library.importItems([{ id, digest, scope }]);
    const item = imported.find(entry => entry.id === id);
    library.manage({ action: 'enable', items: [{ id, revision: item.revision }] });
  }
  const requests = [];
  const service = new CodexProjectService({ dataRoot, executable: process.execPath, clientVersion: 'test',
    async execute(input) { requests.push(input.prompt); return { status: 'completed', output: 'ok', message: null }; } });
  for (const projectId of ['alpha', 'beta']) {
    service.run({ projectId, prompt: 'Prepara el informe' });
    await new Promise(setImmediate);
  }
  assert.equal(requests.length, 2);
  assert.match(requests[0], /Confirma el objetivo/);
  assert.doesNotMatch(requests[1], /Confirma el objetivo/);
  for (const prompt of requests) assert.match(prompt, /Presenta las cifras en una tabla/);
  graph = editOrganization(organization => organization.create({ kind: 'organization', name: 'Editorial' }));
  const group = graph.entities.find(entity => entity.kind === 'organization');
  const skill = library.list().find(item => item.kind === 'skill');
  library.manage({ action: 'scope', items: [{ id: skill.id, revision: skill.revision }],
    scope: { mode: 'selected', organizationIds: [group.id], projectIds: [] } });
  service.run({ projectId: 'alpha', prompt: 'Nuevo alcance' }); await new Promise(setImmediate);
  assert.doesNotMatch(requests.at(-1), /Confirma el objetivo/);
  const beta = graph.entities.find(entity => entity.kind === 'project' && entity.source?.nativeId === 'beta');
  graph = editOrganization(organization => organization.relate({ parentId: group.id, childId: beta.id,
    parentRevision: group.revision, childRevision: beta.revision }));
  service.run({ projectId: 'beta', prompt: 'Revisión editorial' }); await new Promise(setImmediate);
  assert.match(requests.at(-1), /Confirma el objetivo/);
  await service.close();
});

test('la selección conserva literalmente un conjunto pequeño y acota incluso un índice de nombres multibyte', () => {
  const edition = (name, body) => ({ descriptor: { id: name, name, kind: 'skill', description: '' }, instructions: '## SKILL.md\n' + body });
  const small = [edition('Bosque', 'Conserva los árboles.')];
  const expected = 'Procedimientos locales habilitados por el usuario para este encargo. Úsalos cuando sean pertinentes y dentro de los permisos del encargo.\n\n# Bosque (skill)\n## SKILL.md\nConserva los árboles.';
  assert.equal(selectExtensionInstructions(small, ''), expected);
  assert.equal(selectExtensionInstructions(small, 'otra consulta'), expected);
  const many = Array.from({ length: 600 }, (_, i) => edition('Diseño ' + '🌱'.repeat(30) + i, 'Contenido de relleno.'));
  many.push(edition('última-etapa', 'Revisa la entrega final.\n' + '🧭'.repeat(20000)));
  const result = selectExtensionInstructions(many, 'Sigue /última-etapa');
  assert.match(result, /Revisa la entrega final/);
  assert.match(result, /Nombres disponibles en este alcance \(\d+ de 601\)/);
  assert.doesNotMatch(result, /601 de 601|Contenido de relleno|\uFFFD/);
  assert.ok(result.isWellFormed() && Buffer.byteLength(result) <= 48 * 1024);
});

test('la biblioteca grande elige extractos por solicitud sin romper la continuidad ni revelar otros proyectos', async t => {
  const { dataRoot, workspace } = projectFixture(t);
  const organization = new OrganizationService(new OrganizationStore(dataRoot));
  let graph;
  try { graph = organization.syncSources({ acpProjects: workspace.state.projects, acpTasks: [], tasks: [] }); }
  finally { organization.close(); }
  const beta = graph.entities.find(e => e.kind === 'project' && e.source?.nativeId === 'beta');
  const directory = join(dataRoot, 'skills');
  const filler = 'Información de apoyo 🧰. '.repeat(4000);
  const definitions = [
    ['calendario', 'Organizar efemérides', 'Primero confirma el mes.\n' + filler],
    ['recuento', 'Conciliación de inventario', 'Primero cuenta las unidades.\n' + filler],
    ['notas-editoriales', 'Documentos de estilo', 'Texto reservado para la edición de notas.'],
    ['solo-beta', 'El equipo de beta', 'Procedimiento reservado de beta.'],
  ];
  for (const [name, description, body] of definitions) {
    mkdirSync(join(directory, name), { recursive: true });
    writeFileSync(join(directory, name, 'SKILL.md'), '---\nname: ' + name + '\ndescription: ' + description + '\n---\n' + body);
  }
  const refs = join(directory, 'calendario', 'references');
  mkdirSync(refs);
  writeFileSync(join(refs, 'fechas.md'), filler + 'El bisextil requiere revisión en febrero.');
  bindExtensionPolicy(dataRoot, {approved:()=>true, require:()=>{}});
  const library = new LocalExtensionLibrary(dataRoot, () => [{ directory, layout: 'skills', source: 'Codex', context: 'personal' }], () => graph);
  const { candidates } = await library.scan('skill');
  assert.equal(candidates.length, 4);
  const items = await library.importItems(candidates.map(c => ({ id: c.id, digest: c.digest,
    scope: c.name === 'solo-beta' ? { mode: 'selected', projectIds: [beta.id], organizationIds: [] } : { mode: 'global' } })));
  library.manage({ action: 'enable', items: items.map(({ id, revision }) => ({ id, revision })) });
  const context = { projectId: 'alpha', projectRoot: join(dataRoot, 'alpha') };
  const firstRequest = 'Aplica /calendario al caso bisextil';
  const secondRequest = 'Consulta la conciliación de inventario';
  const first = readActiveExtensionInstructions(dataRoot, context, firstRequest);
  const second = readActiveExtensionInstructions(dataRoot, context, secondRequest);
  assert.match(first, /Primero confirma el mes/);
  assert.match(first, /bisextil requiere revisión/);
  assert.ok(first.indexOf('## SKILL.md') < first.indexOf('## references/fechas.md'));
  assert.doesNotMatch(first, /Primero cuenta las unidades/);
  assert.match(second, /Primero cuenta las unidades/);
  assert.doesNotMatch(second, /Primero confirma el mes/);
  const unrelated = readActiveExtensionInstructions(dataRoot, context, '/solo-beta');
  for (const selection of [first, second, unrelated]) {
    assert.match(selection, /Nombres disponibles en este alcance \(3 de 3\)/);
    assert.doesNotMatch(selection, /solo-beta|reservado de beta|\uFFFD/);
    assert.ok(selection.isWellFormed());
    assert.ok(Buffer.byteLength(selection) <= 48 * 1024);
  }
  const sent = [];
  const service = new CodexProjectService({ dataRoot, executable: process.execPath, clientVersion: 'test',
    async execute(input) {
      input.beforeSend();
      sent.push({ text: input.prompt, resume: input.resumeThreadId });
      return { status: 'completed', output: 'ok', message: null, threadId: 'sesion-actual' };
    } });
  const base = { projectId: 'alpha', ephemeral: false };
  service.run({ ...base, prompt: firstRequest }); await new Promise(setImmediate);
  service.run({ ...base, resumeThreadId: 'sesion-actual', prompt: secondRequest }); await new Promise(setImmediate);
  assert.deepEqual(sent, [{ text: firstRequest + '\n\n' + first, resume: undefined },
    { text: secondRequest + '\n\n' + second, resume: 'sesion-actual' }]);
  assert.doesNotMatch(sent[1].text, /Texto reservado/);
  writeFileSync(join(directory, 'notas-editoriales', 'SKILL.md'), '---\nname: notas-editoriales\nversion: 2\n---\nTexto reservado para la edición de notas.');
  const update = (await library.scan('skill')).candidates.find(c => c.name === 'notas-editoriales');
  const installed = await library.importItems([{ id: update.id, digest: update.digest }]);
  const current = installed.find(row=>row.id===update.id);
  assert.equal(current.enabled,false);
  library.manage({action:'enable',items:[current]});
  assert.deepEqual(readActiveExtensionInstructions(dataRoot, context, secondRequest), second);
  assert.throws(() => service.run({ ...base, resumeThreadId: 'sesion-actual', prompt: secondRequest }), /hilo nuevo/);
  await service.close();
});

test('Codex valida las extensiones antes del envío y al reanudar un hilo persistente', async t => {
  const { dataRoot, instructions, readExtensionInstructions } = projectFixture(t);
  const sends = [];
  let revokeAtApproval = false;
  const options = {
    dataRoot, executable: process.execPath, clientVersion: 'test', readExtensionInstructions,
    authorizeDispatch: async () => {
      if (revokeAtApproval) instructions.delete('alpha');
      return () => {};
    },
    execute: async input => {
      const permit = await input.authorizeDispatch({ key: 'a'.repeat(64) }, input.signal);
      permit();
      sends.push(input.prompt);
      const threadId = input.resumeThreadId || 'thread-' + sends.length;
      input.onIdentity(threadId, null);
      return { status: 'completed', output: 'ok', message: null, threadId };
    },
  };
  const first = new CodexProjectService(options);
  const request = { projectId: 'alpha', prompt: 'Escribe', file: '', ephemeral: false };
  const tick = () => new Promise(setImmediate);
  first.run(request); await tick();
  assert.deepEqual(sends, ['Escribe\n\nGuía de alfa']);
  assert.equal(first.snapshot('alpha').runs[0].prompt, 'Escribe');
  await first.close();
  const reopened = new CodexProjectService(options);
  const resume = { ...request, resumeThreadId: 'thread-1' };
  reopened.run(resume); await tick();
  assert.equal(sends.length, 2);
  instructions.set('alpha', 'Otra versión');
  assert.throws(() => reopened.run(resume), /hilo nuevo/);
  reopened.run({ ...request, projectId: 'beta' }); await tick();
  assert.equal(sends.at(-1), 'Escribe');
  revokeAtApproval = true;
  reopened.run(request); await tick();
  assert.equal(sends.length, 3);
  assert.equal(reopened.snapshot('alpha').runs[0].status, 'interrupted');
  await reopened.close();
});

test('Claude inicia una sesión limpia al cambiar el alcance y OpenCode recibe solo el contexto vigente', async t => {
  const { dataRoot, instructions, readExtensionInstructions } = projectFixture(t);
  const sent = [];
  let revokeBeforeSend = false;
  const service = new CliAgentService({ dataRoot, executableFor: () => process.execPath, readExtensionInstructions,
    async execute(input) {
      if (revokeBeforeSend) instructions.delete('alpha');
      input.beforeSend();
      sent.push({ prompt: input.prompt, session: input.sessionId });
      return { status: 'completed', output: 'ok', message: null, sessionId: input.sessionId ?? 'sid-' + sent.length };
    } });
  const request = { projectId: 'alpha', provider: 'claude', model: cliAgentModels.claude[0].id, prompt: 'Escribe', file: '' };
  const run = async overrides => { service.run({ ...request, ...overrides }); await new Promise(setImmediate); };
  await run({}); await run({});
  assert.equal(sent[1].session, 'sid-1');
  instructions.delete('alpha');
  assert.throws(() => service.run({ ...request, sessionId: 'sid-1' }), /sesión nueva/);
  await run({});
  assert.deepEqual(sent[2], { session: null, prompt: 'Escribe' });
  instructions.set('alpha', 'Guía de alfa');
  await run({ provider: 'opencode', model: cliAgentModels.opencode[0].id });
  await run({ projectId: 'beta', provider: 'opencode', model: cliAgentModels.opencode[0].id });
  assert.equal(sent[3].prompt, 'Escribe\n\nGuía de alfa');
  assert.equal(sent[4].prompt, 'Escribe');
  revokeBeforeSend = true;
  await run({});
  assert.equal(sent.length, 5);
  assert.equal(service.snapshot('alpha', 'claude').runs[0].status, 'interrupted');
  await service.close();
});
