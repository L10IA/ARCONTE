import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test, type TestContext } from 'node:test';
import { AcpWorkspaceStore, readAcpWorkspaceSources, readRemovedProjectRoots } from '../../packages/storage/src/acp-workspace-store.ts';
import { AcpWorkspaceService, type WorkspaceAgent, type WorkspaceAgentOptions } from '../../packages/core/src/acp-workspace-service.ts';
import type { AuthorizeProjectDispatch, ProjectDispatchRequest } from '../../packages/core/src/project-dispatch-broker.ts';
import type { ProjectExtensionReader } from '../../packages/core/src/project-extension-context.ts';
import type { AcpHistoryEntry } from '../../packages/contracts/src/acp-workspace.ts';

const allowAcp: AuthorizeProjectDispatch = async () => () => {};

const config = (value: string) => [
  { id: 'provider-model', category: 'model', name: 'Model', currentValue: value, options: [{ group: 'google', options: [{ value: 'argon', name: 'Orchestrator (Argon)' }, { value: 'hydrogen', name: 'Hydrogen' }] }] },
  { id: 'mode', category: 'mode', name: 'Mode', currentValue: 'default', options: [{ value: 'default', name: 'Default' }] },
  ...(value === 'hydrogen' ? [{ id: 'thinking', category: 'thought_level', name: 'Thinking', currentValue: 'high', options: [{ value: 'high', name: 'High' }] }] : []),
];
class FakeAgent implements WorkspaceAgent {
  sessions = new Map<string, { sessionId: string; configOptions: ReturnType<typeof config>; interrupted: boolean }>();
  requests: string[] = []; turns = new Map<string, ReturnType<typeof Promise.withResolvers<{ stopReason: string }>>>();
  permissions = new Map<string, AbortController>();
  readonly options: WorkspaceAgentOptions;
  constructor(options: WorkspaceAgentOptions) { this.options = options; }
  async start() { return { agentInfo: { version: 'fixture-1' } }; }
  async newSession() {
    const id = `session-${this.sessions.size}`; this.requests.push('new');
    const session = { sessionId: id, configOptions: config('hydrogen'), interrupted: false };
    this.sessions.set(id, session); return structuredClone(session);
  }
  async resumeSession(id: string) {
    this.requests.push('resume');
    const session = { sessionId: id, configOptions: config('argon'), interrupted: false };
    this.sessions.set(id, session); return structuredClone(session);
  }
  getSession(id: string) { const value = this.sessions.get(id); if (!value) throw new Error('missing'); return structuredClone(value); }
  async setConfigOption(id: string, key: string, value: string) {
    const session = this.sessions.get(id)!;
    this.requests.push(`config:${id}:${key}:${value}`);
    if (key === 'provider-model') {
      if (!['argon', 'hydrogen'].includes(value)) throw new Error('unknown model');
      session.configOptions = config(value);
    } else if (key === 'mode') {
      if (value !== 'default') throw new Error('unsafe mode');
      session.configOptions.find(option => option.id === 'mode')!.currentValue = value;
    }
    return this.getSession(id);
  }
  selectModel(id: string, value: string) { return this.setConfigOption(id, 'provider-model', value); }
  prompt(id: string, text: string) {
    this.requests.push(`prompt:${text}`); const turn = Promise.withResolvers<{ stopReason: string }>(); this.turns.set(id, turn); return turn.promise;
  }
  async permission(id: string, tool?: Record<string, unknown>, allowKind = 'allow_once') {
    const controller = new AbortController(); this.permissions.set(id, controller);
    const Path = join(this.options.cwd, 'report.md');
    return this.options.onPermission({ sessionId: id, toolCall: tool ?? { toolCallId: 'read-1', name: 'read_file', kind: 'read', args: { Path }, rawInput: { Path }, locations: [{ path: Path }] }, options: [{ optionId: 'allow-once-1', name: 'Allow', kind: allowKind }, { optionId: 'deny-1', name: 'Deny', kind: 'reject_once' }] }, controller.signal);
  }
  cancel(id: string) { this.requests.push('cancel'); this.permissions.get(id)?.abort(); }
  async dispose() { this.requests.push('dispose'); }
}
async function fixture(t: TestContext, authorize: AuthorizeProjectDispatch = allowAcp, readExtensions?: ProjectExtensionReader) {
  const root = mkdtempSync(join(tmpdir(), 'arconte-acp-state-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  const projectRoot = join(root, 'project'); mkdirSync(projectRoot);
  writeFileSync(join(projectRoot, 'report.md'), 'Synthetic report');
  const agents: FakeAgent[] = [];
  const store = new AcpWorkspaceStore(root);
  const create = () => new AcpWorkspaceService(store, () => 'fixture.exe', options => { const agent = new FakeAgent(options); agents.push(agent); return agent; }, authorize, readExtensions);
  const service = create(); const project = service.createProject('Project', projectRoot);
  await service.connect(project.id); await service.configure(project.id, 'provider-model', 'argon');
  return { root, projectRoot, store, service, project, agents, create };
}
const tick = () => new Promise<void>(resolve => setImmediate(resolve));

function deferredReads() {
  const decisions: ((allow: boolean) => void)[] = [];
  const authorize: AuthorizeProjectDispatch = async request => {
    if (request.operation !== 'acp-read') return () => {};
    return new Promise(resolve => {
      decisions.push(allow => resolve(allow ? () => {} : null));
      request.signal.addEventListener('abort', () => resolve(null), { once: true });
    });
  };
  return { authorize, decisions };
}

test('ACP denies connection, prompt, and recovery before exposing a new workspace, instruction or session id', async t => {
  let denied: ProjectDispatchRequest['operation'];
  const requests: ProjectDispatchRequest[] = [];
  const f = await fixture(t, async input => {
    requests.push(input);
    return denied === input.operation ? null : () => {};
  });
  assert.equal(requests[0]!.operation, 'acp-session');
  const task = f.service.createTask(f.project.id, 'Conversation');
  const agent = f.agents[0]!;
  denied = 'acp-prompt';
  const before = [...agent.requests];
  await assert.rejects(f.service.send(task.id, 'private'), /denegó/);
  assert.deepEqual(agent.requests, before);
  assert.equal(f.service.snapshot().tasks[0]!.history.length, 0);
  assert.equal(f.service.snapshot().connections[0]!.state, 'connected');
  denied = undefined;
  await f.service.send(task.id, 'one permitted turn');
  const sessionId = f.service.snapshot().tasks[0]!.sessionId!;
  agent.turns.get(sessionId)!.resolve({ stopReason: 'end_turn' }); await tick();
  const reopened = f.create();
  denied = 'acp-resume';
  await assert.rejects(reopened.recover(task.id), /denegó/);
  assert.equal(f.agents.length, 1);
  denied = 'acp-session';
  await assert.rejects(reopened.connect(f.project.id), /denegó/);
  assert.equal(f.agents.length, 1);
  assert.equal(requests.every(r => r.account === null && r.agentId === 'antigravity' && r.projectId === f.project.id && r.projectRoot === f.projectRoot && r.file === ''), true);
});

test('closing ACP or cancelling a prompt aborts its pending dialog and discards a late grant', async t => {
  for (const action of ['cancel', 'dispose']) {
    const answer = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<AbortSignal>();
    const f = await fixture(t, async input => {
      if (input.operation === 'acp-prompt') { entered.resolve(input.signal); await answer.promise; }
      return () => {};
    });
    const task = f.service.createTask(f.project.id, 'Pending');
    const pending = f.service.send(task.id, 'Do not deliver');
    const signal = await entered.promise;
    await assert.rejects(f.service.send(task.id, 'Second'), /Conecta/);
    if (action === 'cancel') await f.service.cancel(task.id); else await f.service.dispose();
    assert.equal(signal.aborted, true);
    answer.resolve();
    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(f.agents[0]!.requests.some(r => r.startsWith('prompt:')), false);
    assert.deepEqual(f.service.snapshot().tasks[0]!.history, []);
  }
});

test('ACP grants only an exact read_file with one allow_once choice matching all provider arguments', async t => {
  const requests: ProjectDispatchRequest[] = [];
  const f = await fixture(t, async r => { requests.push(r); return () => {}; });
  const task = f.service.createTask(f.project.id, 'Exact read');
  await f.service.send(task.id, 'Read report');
  const id = f.service.snapshot().tasks[0]!.sessionId!;
  const agent = f.agents[0]!;
  const Path = join(f.projectRoot, 'report.md');
  const other = join(f.projectRoot, 'other.md'); writeFileSync(other, 'second file');
  const outside = join(f.root, 'outside.md'); writeFileSync(outside, 'outside');
  const safe = { name: 'read_file', kind: 'read', toolCallId: 'read-1', rawInput: { Path }, args: { Path }, locations: [{ path: Path }] };
  for (const tool of [
    { ...safe, name: 'run_command' }, { ...safe, kind: 'edit' },
    { ...safe, args: { Path, command: 'unexpected' } }, { ...safe, rawInput: { Path: other } },
    { ...safe, locations: [{ path: other }] }, { ...safe, locations: [{ path: Path }, { path: other }] },
    { ...safe, rawInput: { Path: outside }, args: { Path: outside }, locations: [{ path: outside }] },
    { ...safe, content: [{ type: 'diff', path: Path }] },
  ]) assert.equal(await agent.permission(id, tool), null);
  assert.equal(await agent.permission(id, safe, 'allow_always'), null);
  assert.equal(requests.some(r => r.operation === 'acp-read'), false);
  const granted = await agent.permission(id, safe);
  assert.ok(granted && typeof granted === 'object'); granted.verify();
  assert.equal(requests.at(-1)!.operation, 'acp-read');
  assert.equal(requests.at(-1)!.file, 'report.md');
  await f.service.cancel(task.id);
  assert.throws(() => granted.verify());
  agent.turns.get(id)!.resolve({ stopReason: 'cancelled' }); await tick();
});

const interactiveForm = { version: 1, id: 'priority', title: 'Prioridades', fields: [{ id: 'features', type: 'multiple', label: 'Elige', required: true, options: [{ id: 'code', label: 'Código' }, { id: 'forms', label: 'Formularios' }] }] };
async function questionFixture(t: TestContext) {
  const f = await fixture(t); const task = f.service.createTask(f.project.id, 'Conversación estructurada');
  await f.service.send(task.id, 'Pregunta por prioridades.');
  const agent = f.agents[0]!; const sessionId = f.service.snapshot().tasks[0]!.sessionId!;
  const text = '## El siguiente paso\n\n```arconte-form\n' + JSON.stringify(interactiveForm) + '\n```';
  agent.options.onUpdate({ sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } });
  const entry = f.service.snapshot().tasks[0]!.history.find(e => e.kind === 'assistant')!;
  return { ...f, task, agent, sessionId, entry };
}
test('forms become actionable only after a completed turn and invalid responses preserve connection', async t => {
  const f = await questionFixture(t);
  assert.equal(f.entry.data?.forms, undefined);
  await assert.rejects(f.service.respondToForm(f.task.id, f.entry.id, 'priority', { values: { features: ['code'] }, comment: '' }), /activa/);
  f.agent.turns.get(f.sessionId)!.resolve({ stopReason: 'end_turn' }); await tick();
  assert.equal((f.service.snapshot().tasks[0]!.history.find(e => e.id === f.entry.id)!.data!.forms as unknown[]).length, 1);
  await assert.rejects(f.service.respondToForm(f.task.id, f.entry.id, 'priority', { values: { features: ['unknown'] }, comment: '' }), /opciones/);
  assert.equal(f.service.snapshot().connections[0]!.state, 'connected');
  const results = await Promise.allSettled([0, 1].map(() => f.service.respondToForm(f.task.id, f.entry.id, 'priority', { values: { features: ['code', 'forms'] }, comment: 'Ambas' })));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(f.agent.requests.filter(r => r.startsWith('prompt:')).length, 2);
  f.agent.turns.get(f.sessionId)!.resolve({ stopReason: 'end_turn' }); await tick();
  await assert.rejects(f.service.respondToForm(f.task.id, f.entry.id, 'priority', { values: { features: ['code'] }, comment: '' }), /registrada/);
  assert.equal(new AcpWorkspaceStore(f.root).state.tasks[0]!.history.filter(e => e.data?.formResponse).length, 1);
});

test('one ACP submission reserves one user entry, including concurrent retries before authorization', async t => {
  const entered = Promise.withResolvers<void>();
  const permission = Promise.withResolvers<void>();
  let asked = 0;
  const f = await fixture(t, async request => {
    if (request.operation === 'acp-prompt') { ++asked; entered.resolve(); await permission.promise; }
    return () => {};
  });
  const task = f.service.createTask(f.project.id, 'Original');
  const other = f.service.createTask(f.project.id, 'Otra tarea');
  const id = randomUUID();
  const first = f.service.send(task.id, 'Consulta', id);
  await entered.promise;
  const duplicate = f.service.send(task.id, 'Consulta', id.toUpperCase());
  await assert.rejects(f.service.send(task.id, 'Distinta', id), /otra instrucción/);
  await assert.rejects(f.service.send(other.id, 'Consulta', id), /otra instrucción/);
  assert.equal(asked, 1);
  permission.resolve(); await Promise.all([first, duplicate]);
  const agent = f.agents[0]!;
  const stored = JSON.parse(readFileSync(f.store.path, 'utf8')).tasks[0];
  const [entry] = stored.history;
  assert.equal(entry.data.dispatchId, id);
  assert.equal(entry.turnId, id); assert.match(entry.data.dispatchSha256, /^[a-f0-9]{64}$/);
  const users = () => f.service.snapshot().tasks[0]!.history.filter(e => e.kind === 'user');
  assert.equal(users().length, 1);
  await f.service.send(task.id, 'Consulta', id);
  agent.turns.get(stored.sessionId)!.resolve({ stopReason: 'end_turn' }); await tick();
  await f.service.send(task.id, 'Consulta', id);
  assert.equal(asked, 1); assert.equal(users().length, 1);
  assert.equal(agent.requests.filter(r => r.startsWith('prompt:')).length, 1);
  const folder = join(f.root, 'another-project'); mkdirSync(folder);
  const project = f.service.createProject('Otra carpeta', folder);
  await assert.rejects(f.service.send(f.service.createTask(project.id, 'Otro proyecto').id, 'Consulta', id), /otra instrucción/);
  await assert.rejects(f.service.send(task.id, 'Consulta', 'invalid-id'), /inválido/);
});

test('reopening after an uncertain ACP turn acknowledges its existing intent without reconnecting or replaying', async t => {
  const f = await fixture(t);
  const task = f.service.createTask(f.project.id, 'Incierta');
  const id = randomUUID();
  await f.service.send(task.id, 'Consulta', id);
  const agents: FakeAgent[] = [];
  const reopened = new AcpWorkspaceService(new AcpWorkspaceStore(f.root), () => 'fixture.exe', options => {
    const agent = new FakeAgent(options); agents.push(agent); return agent;
  }, allowAcp);
  await reopened.send(task.id, 'Consulta', id);
  assert.equal(agents.length, 0);
  const [saved] = reopened.snapshot().tasks;
  assert.equal(saved!.state, 'interrupted');
  assert.equal(saved!.history.filter(e => e.kind === 'user').length, 1);
  await assert.rejects(reopened.send(task.id, 'Otro contenido', id), /otra instrucción/);
  await assert.rejects(reopened.send(task.id, 'Consulta', randomUUID()), /Conecta/);
  await reopened.recover(task.id);
  await reopened.send(task.id, 'Consulta', randomUUID());
  const agent = agents[0]!;
  assert.equal(agent.requests.filter(r => r.startsWith('prompt:')).length, 1);
  agent.turns.get(saved!.sessionId!)!.resolve({ stopReason: 'end_turn' }); await tick();
  assert.equal(reopened.snapshot().tasks[0]!.history.filter(e => e.kind === 'user').length, 2);
});

test('a corrupt or duplicated ACP receipt is preserved and never reopened for execution', async t => {
  const f = await fixture(t);
  const task = f.service.createTask(f.project.id, 'Integridad');
  await f.service.send(task.id, 'Consulta', randomUUID());
  const saved = JSON.parse(readFileSync(f.store.path, 'utf8'));
  for (const corrupt of [
    (entry: AcpHistoryEntry) => { delete entry.data!.dispatchSha256; },
    (entry: AcpHistoryEntry) => { entry.turnId = randomUUID(); },
    (entry: AcpHistoryEntry, history: AcpHistoryEntry[]) => { history.push({ ...entry, id: randomUUID() }); },
  ]) {
    const copy = structuredClone(saved); const history = copy.tasks[0].history;
    corrupt(history[0], history);
    const bytes = JSON.stringify(copy);
    writeFileSync(f.store.path, bytes);
    assert.throws(() => new AcpWorkspaceStore(f.root), /despacho ACP inválido/);
    assert.equal(readFileSync(f.store.path, 'utf8'), bytes);
  }
});

test('form response receipts bind the form and validated answers and survive a lost acknowledgement', async t => {
  const f = await questionFixture(t);
  f.agent.turns.get(f.sessionId)!.resolve({ stopReason: 'end_turn' }); await tick();
  const id = randomUUID();
  const answers = { values: { features: ['code'] }, comment: 'Una respuesta' };
  const respond = () => f.service.respondToForm(f.task.id, f.entry.id, 'priority', answers, id);
  await Promise.all([respond(), respond()]);
  const posted = f.service.snapshot().tasks[0]!.history.filter(e => e.kind === 'user' && e.data?.dispatchId === id);
  assert.equal(posted.length, 1);
  await assert.rejects(f.service.send(f.task.id, posted[0]!.text, id), /otra instrucción/);
  await assert.rejects(f.service.respondToForm(f.task.id, f.entry.id, 'priority', { ...answers, comment: 'Distinta' }, id), /otra instrucción/);
  await assert.rejects(f.service.respondToForm(f.task.id, f.entry.id, 'priority', answers, randomUUID()), /registrada/);
  f.agent.turns.get(f.sessionId)!.resolve({ stopReason: 'end_turn' }); await tick();
  const reopened = new AcpWorkspaceService(new AcpWorkspaceStore(f.root), () => 'fixture.exe', () => { throw new Error('Unexpected connection'); }, allowAcp);
  await reopened.respondToForm(f.task.id, f.entry.id, 'priority', answers, id);
  assert.equal(reopened.snapshot().tasks[0]!.history.filter(e => e.kind === 'user').length, 2);
  assert.equal(f.agent.requests.filter(r => r.startsWith('prompt:')).length, 2);
});
test('cancelled turns, stale questions and failed persistence never dispatch a form response', async t => {
  const cancelled = await questionFixture(t);
  cancelled.agent.turns.get(cancelled.sessionId)!.resolve({ stopReason: 'cancelled' }); await tick();
  assert.equal(cancelled.service.snapshot().tasks[0]!.history.find(e => e.kind === 'assistant')!.data?.forms, undefined);
  const f = await questionFixture(t);
  f.agent.turns.get(f.sessionId)!.resolve({ stopReason: 'end_turn' }); await tick();
  const original = readFileSync(f.store.path); const save = f.store.save.bind(f.store);
  f.store.save = () => { throw new Error('Synthetic form disk failure'); };
  await assert.rejects(f.service.respondToForm(f.task.id, f.entry.id, 'priority', { values: { features: ['code'] }, comment: '' }), /disk failure/);
  assert.equal(f.agent.requests.filter(r => r.startsWith('prompt:')).length, 1);
  assert.equal(f.service.snapshot().tasks[0]!.history.some(e => e.data?.formResponse), false);
  assert.deepEqual(readFileSync(f.store.path), original); f.store.save = save;
  const stale = await questionFixture(t); stale.agent.turns.get(stale.sessionId)!.resolve({ stopReason: 'end_turn' }); await tick();
  await stale.service.send(stale.task.id, 'Una instrucción nueva'); stale.agent.turns.get(stale.sessionId)!.resolve({ stopReason: 'end_turn' }); await tick();
  await assert.rejects(stale.service.respondToForm(stale.task.id, stale.entry.id, 'priority', { values: { features: ['code'] }, comment: '' }), /activa/);
});

test('project preference is distinct from confirmation and missing models never send prompts', async t => {
  const f = await fixture(t); const task = f.service.createTask(f.project.id, 'CSV');
  assert.equal(f.service.snapshot().connections[0]!.configOptions.some(option => option.id === 'thinking'), false);
  await assert.rejects(f.service.configure(f.project.id, 'provider-model', 'missing'), /unknown model/);
  const saved = f.service.snapshot().projects[0]!;
  assert.equal(saved.requestedModel, 'missing'); assert.equal(saved.confirmedModel, 'argon');
  assert.equal(saved.confirmedModelName, 'Orchestrator (Argon)');
  await assert.rejects(f.service.send(task.id, 'Do it'), /confirma/);
  assert.equal(f.agents[0]!.requests.some(request => request.startsWith('prompt:')), false);
});

test('model changes keep the client catalogue name on each response after reopen', async t => {
  const f = await fixture(t);
  const task = f.service.createTask(f.project.id, 'Model history');
  await f.service.send(task.id, 'First turn');
  const id = f.service.snapshot().tasks[0]!.sessionId!;
  const agent = f.agents[0]!;
  const chunk = (text: string) => agent.options.onUpdate({ sessionId: id, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } });
  chunk('First'); chunk(' answer');
  await agent.setConfigOption(id, 'provider-model', 'hydrogen');
  agent.options.onUpdate({ sessionId: id, update: { sessionUpdate: 'config_option_update' } });
  chunk('Second'); chunk(' answer');
  agent.turns.get(id)!.resolve({ stopReason: 'end_turn' }); await tick();
  const reopened = new AcpWorkspaceStore(f.root).state;
  assert.equal(reopened.projects[0]!.confirmedModelName, 'Orchestrator (Argon)');
  assert.equal(reopened.tasks[0]!.confirmedModelName, 'Hydrogen');
  assert.deepEqual(reopened.tasks[0]!.history.filter(entry => entry.kind === 'assistant').map(entry => [entry.text, entry.data]), [
    ['First answer', { confirmedModel: 'argon', confirmedModelName: 'Orchestrator (Argon)' }],
    ['Second answer', { confirmedModel: 'hydrogen', confirmedModelName: 'Hydrogen' }],
  ]);
});

test('opening a legacy profile preserves ACP bytes and never fabricates historical model names', async t => {
  const f = await fixture(t);
  const task = f.service.createTask(f.project.id, 'Legacy');
  await f.service.send(task.id, 'Legacy request');
  const id = f.service.snapshot().tasks[0]!.sessionId!;
  const agent = f.agents[0]!;
  agent.options.onUpdate({ sessionId: id, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Existing conversation' } } });
  agent.turns.get(id)!.resolve({ stopReason: 'end_turn' }); await tick();
  const legacy = structuredClone(f.store.state);
  delete legacy.projects[0]!.confirmedModelName;
  delete legacy.tasks[0]!.confirmedModelName;
  delete legacy.tasks[0]!.history.find(entry => entry.kind === 'assistant')!.data;
  const legacyUser = legacy.tasks[0]!.history.find(entry => entry.kind === 'user')!;
  delete legacyUser.data!.dispatchId; delete legacyUser.data!.dispatchSha256;
  const bytes = Buffer.from(JSON.stringify(legacy, null, 2));
  writeFileSync(f.store.path, bytes);
  const reopened = new AcpWorkspaceStore(f.root);
  assert.deepEqual(reopened.state, legacy);
  assert.deepEqual(readFileSync(reopened.path), bytes);
});

test('tool updates merge, permission requires exact response, cancellation waits for agent confirmation', async t => {
  const f = await fixture(t, deferredReads().authorize); const task = f.service.createTask(f.project.id, 'CSV');
  await f.service.send(task.id, 'Read CSV');
  const saved = f.service.snapshot().tasks[0]!; const agent = f.agents[0]!; const sessionId = saved.sessionId!;
  const permission = agent.permission(sessionId);
  const approvalId = f.service.snapshot().tasks[0]!.history.at(-1)!.data!.approvalId as string;
  assert.equal(f.service.snapshot().tasks[0]!.state, 'waiting-permission');
  assert.throws(() => f.service.respondPermission(approvalId, 'allow-once-1'), /diálogo de permisos/);
  assert.equal(f.service.snapshot().approvals.length, 0);
  agent.options.onUpdate({ sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 'read-1', title: 'Read CSV', status: 'pending', kind: 'read' } });
  agent.options.onUpdate({ sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'read-1', status: 'completed' } });
  const tools = f.service.snapshot().tasks[0]!.history.filter(entry => entry.kind === 'tool');
  assert.equal(tools.length, 1); assert.equal(tools[0]!.data?.kind, 'read'); assert.equal(tools[0]!.data?.status, 'completed');
  await f.service.cancel(task.id); assert.equal(await permission, null);
  assert.equal(f.service.snapshot().tasks[0]!.state, 'cancelling');
  agent.turns.get(sessionId)!.resolve({ stopReason: 'cancelled' }); await tick();
  assert.equal(f.service.snapshot().tasks[0]!.state, 'cancelled');
  assert.equal(f.service.snapshot().approvals.length, 0);
});

test('cancellation signals and closes an active agent even when audit persistence fails without pending permissions', async t => {
  const f = await fixture(t); const task = f.service.createTask(f.project.id, 'Cancel during disk failure');
  await f.service.send(task.id, 'Running synthetic task');
  const agent = f.agents[0]!; const sessionId = f.service.snapshot().tasks[0]!.sessionId!;
  assert.equal(f.service.snapshot().approvals.length, 0);
  const original = readFileSync(f.store.path); const save = f.store.save.bind(f.store);
  const diskFailure = new Error('Synthetic persistent audit failure');
  f.store.save = () => { throw diskFailure; };
  agent.dispose = async () => { agent.requests.push('dispose'); agent.turns.get(sessionId)!.reject(new Error('Synthetic process stopped')); };
  await assert.rejects(f.service.cancel(task.id), error => error === diskFailure);
  await tick();
  const snapshot = f.service.snapshot();
  assert.equal(agent.requests.filter(request => request === 'cancel').length, 1);
  assert.equal(agent.requests.indexOf('cancel') < agent.requests.indexOf('dispose'), true);
  assert.equal(snapshot.connections[0]!.state, 'error');
  assert.match(snapshot.connections[0]!.error!, /Synthetic persistent audit failure/);
  assert.equal(snapshot.tasks[0]!.state, 'interrupted');
  assert.equal(snapshot.tasks[0]!.stopReason, null);
  assert.equal(snapshot.tasks[0]!.history.some(entry => entry.text === 'Cancelación confirmada por el agente.'), false);
  assert.equal(agent.requests.filter(request => request.startsWith('prompt:')).length, 1);
  assert.deepEqual(readFileSync(f.store.path), original);
  f.store.save = save;
  assert.equal(new AcpWorkspaceStore(f.root).state.tasks[0]!.state, 'interrupted');
});

test('failed cancellation attempts cleanup, preserves the original error, and never reports an acknowledgement', async t => {
  const f = await fixture(t); const task = f.service.createTask(f.project.id, 'Failed cancel transport');
  await f.service.send(task.id, 'Running synthetic task');
  const agent = f.agents[0]!; const sessionId = f.service.snapshot().tasks[0]!.sessionId!;
  const cancellationFailure = new Error('Synthetic cancellation transport failure');
  agent.cancel = () => { agent.requests.push('cancel'); throw cancellationFailure; };
  agent.dispose = async () => { agent.requests.push('dispose'); throw new Error('Synthetic cleanup unconfirmed'); };
  await assert.rejects(f.service.cancel(task.id), error => error === cancellationFailure);
  const snapshot = f.service.snapshot();
  assert.equal(agent.requests.includes('dispose'), true);
  assert.equal(snapshot.connections[0]!.state, 'error');
  assert.match(snapshot.connections[0]!.error!, /Synthetic cancellation transport failure/);
  assert.match(snapshot.connections[0]!.error!, /Synthetic cleanup unconfirmed/);
  assert.equal(snapshot.connections[0]!.activeTaskIds.includes(task.id), false);
  assert.equal(snapshot.tasks[0]!.state, 'interrupted');
  assert.equal(snapshot.tasks[0]!.stopReason, null);
  assert.equal(snapshot.tasks[0]!.history.some(entry => entry.text === 'Cancelación confirmada por el agente.'), false);
  assert.equal(new AcpWorkspaceStore(f.root).state.tasks[0]!.state, 'interrupted');
  agent.turns.get(sessionId)!.reject(new Error('Synthetic unknown remote outcome')); await tick();
});

test('connection cleanup always runs when both its successful state save and diagnostic save fail', async t => {
  const f = await fixture(t); const service = f.create();
  const save = f.store.save.bind(f.store); const original = readFileSync(f.store.path);
  const diskFailure = new Error('Synthetic persistent connection storage failure');
  f.store.save = () => { throw diskFailure; };
  await assert.rejects(service.connect(f.project.id), error => error === diskFailure);
  const agent = f.agents[1]!; const connection = service.snapshot().connections[0]!;
  assert.equal(agent.requests.includes('dispose'), true);
  assert.equal(agent.requests.some(request => request.startsWith('prompt:')), false);
  assert.equal(connection.state, 'error');
  assert.match(connection.error!, /Synthetic persistent connection storage failure/);
  assert.deepEqual(readFileSync(f.store.path), original);
  f.store.save = save;
});

test('connection failure remains primary even when saving its diagnostic and disposing also fail', async t => {
  const f = await fixture(t); const agents: FakeAgent[] = [];
  const primary = new Error('Synthetic initialize failure');
  const save = f.store.save.bind(f.store);
  const service = new AcpWorkspaceService(f.store, () => 'fixture.exe', options => {
    const agent = new FakeAgent(options); agents.push(agent);
    agent.start = async () => { throw primary; };
    agent.dispose = async () => { agent.requests.push('dispose'); throw new Error('Synthetic close failure'); };
    return agent;
  }, allowAcp);
  f.store.save = () => { throw new Error('Synthetic diagnostic storage failure'); };
  await assert.rejects(service.connect(f.project.id), error => error === primary);
  const connection = service.snapshot().connections[0]!;
  assert.equal(agents[0]!.requests.includes('dispose'), true);
  assert.equal(agents[0]!.requests.some(request => request.startsWith('prompt:')), false);
  assert.equal(connection.state, 'error');
  assert.match(connection.error!, /Synthetic initialize failure/);
  assert.match(connection.error!, /Synthetic diagnostic storage failure/);
  assert.match(connection.error!, /Synthetic close failure/);
  f.store.save = save;
});

test('a preparation error remains primary if closing the agent also fails before any prompt', async t => {
  const f = await fixture(t); const task = f.service.createTask(f.project.id, 'Failed preparation');
  const agent = f.agents[0]!; const primary = new Error('Synthetic model preparation failure');
  agent.selectModel = async () => { throw primary; };
  agent.dispose = async () => { agent.requests.push('dispose'); throw new Error('Synthetic preparation cleanup failure'); };
  await assert.rejects(f.service.send(task.id, 'Must not be sent'), error => error === primary);
  assert.equal(agent.requests.some(request => request.startsWith('prompt:')), false);
  assert.equal(agent.requests.includes('dispose'), true);
  const connection = f.service.snapshot().connections[0]!;
  assert.equal(connection.state, 'error');
  assert.match(connection.error!, /Synthetic model preparation failure/);
  assert.match(connection.error!, /Synthetic preparation cleanup failure/);
});

test('failed disposal while switching projects exposes the failure and releases the connection lock', async t => {
  const f = await fixture(t); const secondRoot = join(f.root, 'second'); mkdirSync(secondRoot);
  const second = f.service.createProject('Second', secondRoot);
  let attempts = 0;
  f.agents[0]!.dispose = async () => { if (++attempts === 1) throw new Error('Synthetic previous agent still present'); };
  await assert.rejects(f.service.connect(second.id), /Synthetic previous agent still present/);
  const failed = f.service.snapshot().connections[0]!;
  assert.equal(failed.state, 'error'); assert.match(failed.error!, /Synthetic previous agent still present/);
  assert.equal(f.agents.length, 1);
  await f.service.connect(second.id);
  assert.equal(attempts, 2);
  assert.equal(f.service.snapshot().connections[0]!.projectId, second.id);
  assert.equal(f.service.snapshot().connections[0]!.state, 'connected');
});

test('ACP aplica las extensiones del proyecto y separa la sesión al editar o revocar su alcance', async t => {
  let instructions = 'Skill del equipo';
  const f = await fixture(t, allowAcp, () => instructions);
  const task = f.service.createTask(f.project.id, 'Extensiones');
  const agent = f.agents[0]!;
  await f.service.send(task.id, 'Primer mensaje');
  const first = f.service.snapshot().tasks[0]!.sessionId!;
  assert.ok(agent.requests.includes('prompt:Primer mensaje\n\nSkill del equipo'));
  agent.turns.get(first)!.resolve({ stopReason: 'end_turn' }); await tick();
  await f.service.send(task.id, 'Segundo mensaje');
  assert.equal(f.service.snapshot().tasks[0]!.sessionId, first);
  agent.turns.get(first)!.resolve({ stopReason: 'end_turn' }); await tick();
  instructions = 'Plugin de proyecto';
  await f.service.send(task.id, 'Tercer mensaje');
  const next = f.service.snapshot().tasks[0]!.sessionId!;
  assert.notEqual(next, first);
  assert.ok(agent.requests.includes('prompt:Tercer mensaje\n\nPlugin de proyecto'));
  agent.turns.get(next)!.resolve({ stopReason: 'end_turn' }); await tick();
  assert.deepEqual(f.service.snapshot().tasks[0]!.history.filter(e => e.kind === 'user').map(e => e.text),
    ['Primer mensaje', 'Segundo mensaje', 'Tercer mensaje']);
  instructions = '';
  const reopened = f.create();
  await reopened.recover(task.id);
  assert.equal(reopened.snapshot().tasks[0]!.sessionId, null);
  assert.ok(!f.agents[1]!.requests.includes('resume'));
  await reopened.send(task.id, 'Continuar');
  assert.ok(f.agents[1]!.requests.includes('prompt:Continuar'));
  const current = reopened.snapshot().tasks[0]!.sessionId!;
  f.agents[1]!.turns.get(current)!.resolve({ stopReason: 'end_turn' }); await tick();
  await reopened.dispose(); await f.service.dispose();
});

test('restart preserves history, marks uncertain work interrupted, and recovery never replays a prompt', async t => {
  const f = await fixture(t); const task = f.service.createTask(f.project.id, 'CSV');
  await f.service.send(task.id, 'Read CSV'); const sessionId = f.service.snapshot().tasks[0]!.sessionId!;
  f.agents[0]!.options.onUpdate({ sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Partial answer' } } });
  const reopenedStore = new AcpWorkspaceStore(f.root); const newAgents: FakeAgent[] = [];
  const permissions: ProjectDispatchRequest[] = [];
  const reopened = new AcpWorkspaceService(reopenedStore, () => 'fixture.exe', options => { const a = new FakeAgent(options); newAgents.push(a); return a; },
    async scope => { permissions.push(scope); return () => {}; });
  assert.equal(reopened.snapshot().tasks[0]!.state, 'interrupted');
  await reopened.recover(task.id);
  assert.deepEqual(permissions.map(p => [p.operation, p.sessionId, p.model, p.projectId, p.projectRoot]),
    [['acp-resume', sessionId, 'argon', f.project.id, f.projectRoot]]);
  assert.equal(newAgents.length, 1);
  assert.equal(newAgents[0]!.requests.filter(request => request === 'new').length, 0);
  assert.equal(newAgents[0]!.requests.filter(request => request === 'resume').length, 1);
  assert.equal(newAgents[0]!.requests.some(request => request.startsWith('prompt:')), false);
  assert.equal(reopened.snapshot().connections[0]!.sessionId, sessionId);
  assert.deepEqual([...newAgents[0]!.sessions.keys()], [sessionId]);
  assert.equal(reopened.snapshot().tasks[0]!.history.filter(entry => entry.kind === 'user').length, 1);
  assert.equal(reopened.snapshot().tasks[0]!.history.filter(entry => entry.kind === 'assistant')[0]!.text, 'Partial answer');
});

test('a missing native session preserves a completed task and its pending form across a recovery retry', async t => {
  const f = await questionFixture(t);
  const { task, sessionId, entry } = f;
  f.agent.turns.get(sessionId)!.resolve({ stopReason: 'end_turn' }); await tick();
  assert.equal(f.service.snapshot().tasks[0]!.state, 'completed');
  class MissingSessionAgent extends FakeAgent {
    override async resumeSession(id: string): Promise<never> {
      this.requests.push(`resume:${id}`); throw new Error('Synthetic saved session not found');
    }
  }
  const agents: FakeAgent[] = [];
  const reopened = new AcpWorkspaceService(new AcpWorkspaceStore(f.root), () => 'fixture.exe', options => {
    const agent = agents.length === 0 ? new MissingSessionAgent(options) : new FakeAgent(options);
    agents.push(agent); return agent;
  }, allowAcp);
  await assert.rejects(reopened.recover(task.id), /saved session not found/);
  assert.deepEqual(agents[0]!.requests, [`resume:${sessionId}`, 'dispose']);
  assert.equal(reopened.snapshot().connections[0]!.state, 'error');
  assert.match(reopened.snapshot().connections[0]!.error!, /saved session not found/);
  const saved = new AcpWorkspaceStore(f.root).state.tasks[0]!;
  assert.equal(saved.state, 'completed');
  assert.equal(saved.sessionId, sessionId);
  assert.equal(saved.history.filter(entry => entry.kind === 'user').length, 1);
  assert.equal(saved.history.at(-1)!.data?.phase, 'session-recovery-failed');
  assert.match(saved.history.at(-1)!.text!, /saved session not found/);

  await reopened.recover(task.id);
  const recovered = reopened.snapshot().tasks[0]!;
  assert.equal(recovered.state, 'completed');
  assert.equal(recovered.sessionId, sessionId);
  assert.deepEqual(recovered.history.slice(0, saved.history.length), saved.history);
  assert.equal(recovered.history.at(-1)!.data?.phase, 'session-recovered');
  const retried = agents[1]!;
  assert.deepEqual([...retried.sessions.keys()], [sessionId]);
  assert.equal(retried.requests.filter(request => request === 'resume').length, 1);
  assert.equal(retried.requests.includes('new'), false);
  assert.equal(retried.requests.some(request => request.startsWith('prompt:')), false);

  await reopened.respondToForm(task.id, entry.id, 'priority', { values: { features: ['code'] }, comment: '' });
  assert.equal(retried.requests.filter(request => request.startsWith('prompt:')).length, 1);
  retried.turns.get(sessionId)!.resolve({ stopReason: 'end_turn' }); await tick();
  const turns = new AcpWorkspaceStore(f.root).state.tasks[0]!.history.filter(item => item.kind === 'user');
  assert.equal(turns.length, 2);
  assert.equal((turns[1]!.data?.formResponse as { entryId: string }).entryId, entry.id);
});

test('recovery reapplies the requested model and review mode when resume resets the provider configuration', async t => {
  const f = await fixture(t); const task = f.service.createTask(f.project.id, 'Recover selected model');
  await f.service.send(task.id, 'Original instruction');
  const sessionId = f.service.snapshot().tasks[0]!.sessionId!;
  f.agents[0]!.turns.get(sessionId)!.reject(new Error('Synthetic interrupted turn')); await tick();
  const previousHistory = f.service.snapshot().tasks[0]!.history;
  class ResettingAgent extends FakeAgent {
    override async resumeSession(id: string) {
      const session = await super.resumeSession(id);
      session.configOptions = config('hydrogen');
      session.configOptions.find(option => option.id === 'mode')!.currentValue = 'auto';
      this.sessions.set(id, session); return structuredClone(session);
    }
  }
  const agents: ResettingAgent[] = [];
  const reopened = new AcpWorkspaceService(new AcpWorkspaceStore(f.root), () => 'fixture.exe', options => { const a = new ResettingAgent(options); agents.push(a); return a; }, allowAcp);
  await reopened.recover(task.id);
  const snapshot = reopened.snapshot(); const restored = agents[0]!.getSession(sessionId);
  assert.equal(restored.configOptions.find(option => option.category === 'model')!.currentValue, 'argon');
  assert.equal(restored.configOptions.find(option => option.category === 'mode')!.currentValue, 'default');
  assert.equal(restored.configOptions.some(option => option.category === 'thought_level'), false);
  const configuration = agents[0]!.requests.filter(request => request.startsWith(`config:${sessionId}:`));
  assert.deepEqual(configuration, [`config:${sessionId}:mode:default`, `config:${sessionId}:provider-model:argon`]);
  assert.equal(agents[0]!.requests.some(request => request.startsWith('prompt:')), false);
  assert.equal(snapshot.tasks[0]!.state, 'interrupted');
  assert.equal(snapshot.tasks[0]!.requestedModel, 'argon');
  assert.equal(snapshot.tasks[0]!.confirmedModel, 'argon');
  assert.deepEqual(snapshot.tasks[0]!.history.slice(0, previousHistory.length), previousHistory);
  assert.equal(snapshot.tasks[0]!.history.at(-1)!.data?.phase, 'session-recovered');
  assert.equal(snapshot.connections[0]!.activeTaskIds.includes(task.id), true);
  assert.equal(new AcpWorkspaceStore(f.root).state.tasks[0]!.confirmedModel, 'argon');
});

test('recovery uses the current project preference while retaining the old turn model in history', async t => {
  const f = await fixture(t); const task = f.service.createTask(f.project.id, 'Project preference after interruption');
  await f.service.send(task.id, 'Original Argon instruction');
  const sessionId = f.service.snapshot().tasks[0]!.sessionId!;
  f.agents[0]!.turns.get(sessionId)!.reject(new Error('Synthetic interrupted turn')); await tick();
  const previousHistory = f.service.snapshot().tasks[0]!.history;
  await f.service.configure(f.project.id, 'provider-model', 'hydrogen');
  await f.service.configure(f.project.id, 'thinking', 'high');
  const agents: FakeAgent[] = [];
  const reopened = new AcpWorkspaceService(new AcpWorkspaceStore(f.root), () => 'fixture.exe', options => { const a = new FakeAgent(options); agents.push(a); return a; }, allowAcp);
  await reopened.recover(task.id);
  const recovered = reopened.snapshot().tasks[0]!;
  assert.equal(recovered.state, 'interrupted');
  assert.equal(recovered.requestedModel, 'hydrogen'); assert.equal(recovered.confirmedModel, 'hydrogen');
  assert.deepEqual(recovered.history.slice(0, previousHistory.length), previousHistory);
  assert.equal(recovered.history.find(entry => entry.kind === 'user')!.data?.requestedModel, 'argon');
  assert.equal(recovered.history.at(-1)!.data?.previousRequestedModel, 'argon');
  assert.equal(recovered.history.at(-1)!.data?.requestedModel, 'hydrogen');
  assert.equal(agents[0]!.requests.includes(`config:${sessionId}:thinking:high`), true);
  assert.equal(agents[0]!.requests.some(request => request.startsWith('prompt:')), false);

  const agent = agents[0]!;
  const requestCount = agent.requests.length;
  await reopened.configure(f.project.id, 'provider-model', 'argon');
  assert.deepEqual(agent.requests.slice(requestCount), [`config:${sessionId}:provider-model:argon`]);
  assert.equal(agent.getSession(sessionId).configOptions.find(option => option.category === 'model')!.currentValue, 'argon');
  const updated = reopened.snapshot();
  assert.equal(updated.projects[0]!.requestedModel, 'argon');
  assert.deepEqual(updated.tasks[0]!.history, recovered.history);
});

test('a refused recovered model closes the connection, exposes an error, and sends no prompt', async t => {
  const f = await fixture(t); const task = f.service.createTask(f.project.id, 'Refused recovery model');
  await f.service.send(task.id, 'Original instruction');
  const sessionId = f.service.snapshot().tasks[0]!.sessionId!;
  f.agents[0]!.turns.get(sessionId)!.reject(new Error('Synthetic interrupted turn')); await tick();
  class RefusingAgent extends FakeAgent {
    restoredId?: string;
    override async resumeSession(id: string) {
      const session = await super.resumeSession(id); session.configOptions = config('hydrogen');
      this.sessions.set(id, session); this.restoredId = id; return structuredClone(session);
    }
    override async setConfigOption(id: string, key: string, value: string) {
      if (id === this.restoredId && key === 'provider-model') throw new Error('Synthetic restored model rejected');
      return super.setConfigOption(id, key, value);
    }
  }
  const agents: RefusingAgent[] = [];
  const reopened = new AcpWorkspaceService(new AcpWorkspaceStore(f.root), () => 'fixture.exe', options => { const a = new RefusingAgent(options); agents.push(a); return a; }, allowAcp);
  await assert.rejects(reopened.recover(task.id), /Synthetic restored model rejected/);
  const snapshot = reopened.snapshot();
  assert.equal(snapshot.connections[0]!.state, 'error');
  assert.match(snapshot.connections[0]!.error!, /Synthetic restored model rejected/);
  assert.equal(snapshot.connections[0]!.activeTaskIds.includes(task.id), false);
  assert.equal(snapshot.tasks[0]!.state, 'interrupted');
  assert.equal(snapshot.tasks[0]!.history.at(-1)!.data?.phase, 'session-recovery-failed');
  assert.equal(snapshot.tasks[0]!.history.some(entry => entry.data?.phase === 'session-recovered'), false);
  assert.equal(agents[0]!.requests.includes('dispose'), true);
  assert.equal(agents[0]!.requests.some(request => request.startsWith('prompt:')), false);
  await assert.rejects(reopened.send(task.id, 'Do not silently retry'), /Conecta/);
  assert.equal(agents[0]!.requests.some(request => request.startsWith('prompt:')), false);
});

test('unknown state files are refused without replacing them', t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-acp-foreign-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'acp')); const path = join(root, 'acp', 'workspace-v1.json');
  const original = '{"format":"another app","version":1,"projects":[],"tasks":[]}'; writeFileSync(path, original);
  assert.throws(() => new AcpWorkspaceStore(root), /incompatible/); assert.equal(readFileSync(path, 'utf8'), original);
});

test('connection switching has one owner across projects, including while disposal is pending', async t => {
  const f = await fixture(t);
  const secondRoot = join(f.root, 'second-project'); mkdirSync(secondRoot);
  const second = f.service.createProject('Second', secondRoot);
  const disposal = Promise.withResolvers<void>();
  f.agents[0]!.dispose = () => disposal.promise;
  const switching = f.service.connect(second.id);
  await assert.rejects(f.service.connect(f.project.id), /conexión actual/);
  assert.equal(f.agents.length, 1);
  disposal.resolve(); await switching;
  assert.equal(f.agents.length, 2);
  assert.deepEqual(f.service.snapshot().connections.map(connection => connection.projectId), [second.id]);
  assert.equal(f.service.snapshot().connections[0]!.state, 'connected');
});

test('parallel permissions keep the task waiting until the last decision is resolved', async t => {
  const broker = deferredReads();
  const f = await fixture(t, broker.authorize); const task = f.service.createTask(f.project.id, 'Parallel tools');
  await f.service.send(task.id, 'Synthetic tools');
  const sessionId = f.service.snapshot().tasks[0]!.sessionId!;
  const first = f.agents[0]!.permission(sessionId);
  const second = f.agents[0]!.permission(sessionId);
  assert.equal(broker.decisions.length, 2);
  broker.decisions[0]!(true);
  const result = await first;
  assert.ok(result && typeof result === 'object');
  assert.equal(result.optionId, 'allow-once-1'); result.verify();
  assert.equal(f.service.snapshot().tasks[0]!.state, 'waiting-permission');
  broker.decisions[1]!(false);
  assert.equal(await second, null);
  assert.equal(f.service.snapshot().tasks[0]!.state, 'running');
  assert.equal(f.service.snapshot().approvals.length, 0);
  f.agents[0]!.turns.get(sessionId)!.resolve({ stopReason: 'end_turn' }); await tick();
});

test('permission persistence failure denies the operation and records no approval as sent', async t => {
  const broker = deferredReads();
  const f = await fixture(t, broker.authorize); const task = f.service.createTask(f.project.id, 'Permission durability');
  await f.service.send(task.id, 'Synthetic tools');
  const sessionId = f.service.snapshot().tasks[0]!.sessionId!;
  const permission = f.agents[0]!.permission(sessionId);
  const save = f.store.save.bind(f.store);
  f.store.save = () => { throw new Error('Synthetic disk full'); };
  broker.decisions[0]!(true);
  assert.equal(await permission, null);
  const snapshot = f.service.snapshot();
  assert.equal(snapshot.tasks[0]!.state, 'interrupted');
  assert.equal(snapshot.connections[0]!.state, 'error');
  assert.equal(f.agents[0]!.requests.includes('dispose'), true);
  assert.equal(snapshot.approvals.length, 0);
  f.store.save = save;
  f.agents[0]!.turns.get(sessionId)!.reject(new Error('Synthetic stopped after failed permission storage'));
  await tick();
  const history = f.service.snapshot().tasks[0]!.history;
  assert.equal(history.some(entry => entry.kind === 'permission' && entry.data?.phase === 'resolved' && entry.data?.optionId === 'allow-once-1'), false);
  const reopened = new AcpWorkspaceStore(f.root);
  assert.equal(reopened.state.tasks[0]!.history.some(entry => entry.kind === 'permission' && entry.data?.phase === 'resolved' && entry.data?.optionId === 'allow-once-1'), false);
});

test('malformed known-format state is preserved byte for byte instead of partially recovered', async t => {
  const f = await fixture(t); const task = f.service.createTask(f.project.id, 'Saved');
  const valid = JSON.parse(readFileSync(f.store.path, 'utf8'));
  for (const mutate of [
    (state: typeof valid) => { state.projects[0].root = 'relative-folder'; },
    (state: typeof valid) => { state.projects[0].preferences = []; },
    (state: typeof valid) => { state.tasks[0].state = 'invented'; },
    (state: typeof valid) => { state.tasks[0].state = ['running']; },
    (state: typeof valid) => { state.tasks[0].history = [{ id: 'bad', at: 'not-a-date', kind: 'user', text: 'x', turnId: 't' }]; },
    (state: typeof valid) => { state.tasks[0].history = [{ id: 'bad-kind', at: '2026-01-01T00:00:00.000Z', kind: ['user'], text: 'x', turnId: 't' }]; },
    (state: typeof valid) => { state.tasks.push({ ...state.tasks[0], id: task.id }); },
  ]) {
    const state = structuredClone(valid); mutate(state);
    const original = JSON.stringify(state, null, 1) + '\n';
    writeFileSync(f.store.path, original);
    assert.throws(() => new AcpWorkspaceStore(f.root), /inválid/);
    assert.equal(readFileSync(f.store.path, 'utf8'), original);
  }
});

test('new provider model ids are selected, confirmed, and persisted without a hard-coded model list', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-acp-dynamic-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  const projectRoot = join(root, 'project'); mkdirSync(projectRoot);
  const choiceId = 'fresh-provider-selector'; const value = 'future-orchestrator-42';
  class DynamicAgent extends FakeAgent {
    override async newSession() {
      const session = await super.newSession();
      session.configOptions = [{ id: choiceId, name: 'Fresh model', category: 'model', currentValue: 'fresh-default', options: [{ value: 'fresh-default', name: 'Default' }, { value, name: 'Future Orchestrator' }] }, config('argon')[1]!];
      this.sessions.set(session.sessionId, session); return structuredClone(session);
    }
    override async setConfigOption(id: string, key: string, selected: string) {
      const session = this.sessions.get(id)!;
      if (key === choiceId) {
        if (!['fresh-default', value].includes(selected)) throw new Error('unknown model');
        session.configOptions[0]!.currentValue = selected;
      } else if (key !== 'mode' || selected !== 'default') throw new Error('unknown config');
      return this.getSession(id);
    }
    override selectModel(id: string, selected: string) { return this.setConfigOption(id, choiceId, selected); }
  }
  const store = new AcpWorkspaceStore(root); const agents: DynamicAgent[] = [];
  const service = new AcpWorkspaceService(store, () => 'fixture.exe', options => { const agent = new DynamicAgent(options); agents.push(agent); return agent; }, allowAcp);
  const project = service.createProject('Dynamic', projectRoot);
  await service.connect(project.id); await service.configure(project.id, choiceId, value);
  const task = service.createTask(project.id, 'Dynamic model task');
  await service.send(task.id, 'Use this explicitly selected model');
  const running = service.snapshot().tasks[0]!;
  assert.equal(running.requestedModel, value); assert.equal(running.confirmedModel, value);
  assert.equal(agents[0]!.requests.filter(request => request.startsWith('prompt:')).length, 1);
  agents[0]!.turns.get(running.sessionId!)!.resolve({ stopReason: 'end_turn' }); await tick();
  const reopened = new AcpWorkspaceStore(root);
  assert.equal(reopened.state.projects[0]!.requestedModel, value);
  assert.equal(reopened.state.projects[0]!.confirmedModel, value);
  assert.equal(reopened.state.tasks[0]!.state, 'completed');
});

test('concurrent recovery cannot delete the replacement connection or leave an orphan client', async t => {
  const f = await fixture(t); const task = f.service.createTask(f.project.id, 'Recovery concurrency');
  await f.service.send(task.id, 'Synthetic task');
  const sessionId = f.service.snapshot().tasks[0]!.sessionId!;
  f.agents[0]!.sessions.get(sessionId)!.interrupted = true;
  f.agents[0]!.turns.get(sessionId)!.reject(new Error('Synthetic interruption')); await tick();
  const disposal = Promise.withResolvers<void>();
  f.agents[0]!.dispose = () => disposal.promise;
  const first = f.service.recover(task.id);
  const second = f.service.recover(task.id);
  const outcomes = Promise.allSettled([first, second]);
  disposal.resolve();
  const results = await outcomes;
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.filter(result => result.status === 'rejected').length, 1);
  assert.equal(f.service.snapshot().connections.length, 1);
  assert.equal(f.service.snapshot().connections[0]!.state, 'connected');
  assert.equal(f.agents.length, 2);
  assert.equal(f.agents[1]!.requests.filter(request => request === 'resume').length, 1);
  assert.equal(f.agents[1]!.requests.some(request => request.startsWith('prompt:')), false);
});

test('a transient Windows replacement lock preserves the original until the retry commits atomically', t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-acp-rename-transient-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const projectRoot = join(root, 'project'); mkdirSync(projectRoot);
  let armed = false; let attempts = 0;
  let original: Buffer;
  const temporaryPaths: string[] = [];
  const store = new AcpWorkspaceStore(root, { replaceFile: (source, target) => {
    if (armed) {
      attempts += 1; temporaryPaths.push(String(source));
      assert.deepEqual(readFileSync(target), original);
      assert.equal(existsSync(source), true);
      if (attempts <= 2) throw Object.assign(new Error('Synthetic transient rename lock'), { code: 'EPERM' });
    }
    renameSync(source, target);
  } });
  const service = new AcpWorkspaceService(store, () => 'fixture.exe', options => new FakeAgent(options), allowAcp);
  const project = service.createProject('Before lock', projectRoot);
  original = readFileSync(store.path);
  store.state.projects[0]!.name = 'After transient lock';
  armed = true;
  store.save();
  assert.equal(attempts, 3);
  assert.equal(new Set(temporaryPaths).size, 1);
  assert.equal(readdirSync(join(root, 'acp')).some(name => name.endsWith('.tmp')), false);
  const reopened = new AcpWorkspaceStore(root);
  assert.equal(reopened.state.projects[0]!.id, project.id);
  assert.equal(reopened.state.projects[0]!.name, 'After transient lock');
});

test('a persistent Windows replacement lock is bounded, preserves original bytes, and removes its temporary', t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-acp-rename-permanent-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const projectRoot = join(root, 'project'); mkdirSync(projectRoot);
  let armed = false; let attempts = 0;
  let original: Buffer;
  const store = new AcpWorkspaceStore(root, { replaceFile: (source, target) => {
    if (armed) {
      attempts += 1;
      assert.deepEqual(readFileSync(target), original);
      assert.equal(existsSync(source), true);
      throw Object.assign(new Error('Synthetic persistent rename lock'), { code: 'EPERM' });
    }
    renameSync(source, target);
  } });
  const service = new AcpWorkspaceService(store, () => 'fixture.exe', options => new FakeAgent(options), allowAcp);
  service.createProject('Persisted original', projectRoot);
  original = readFileSync(store.path);
  store.state.projects[0]!.name = 'Must not appear after reopen';
  armed = true;
  assert.throws(() => store.save(), /Synthetic persistent rename lock/);
  assert.equal(attempts, 50);
  assert.deepEqual(readFileSync(store.path), original);
  assert.equal(readdirSync(join(root, 'acp')).some(name => name.endsWith('.tmp')), false);
  const reopened = new AcpWorkspaceStore(root);
  assert.equal(reopened.state.projects[0]!.name, 'Persisted original');
});

test('Checkpoint ACP espera el acuse del turno, conserva su sesión y permite una acción nueva', async t => {
  const { service, project, agents, root } = await fixture(t);
  const task = service.createTask(project.id, 'Prueba de cuota');
  await service.send(task.id, 'Primera instrucción sintética');
  const session = service.snapshot().tasks.find(row => row.id === task.id)!.sessionId!;
  const before = service.collectQuotaWork();
  assert.equal(before[0]?.sessionId, session);
  const stop = service.stopQuotaWork();
  await tick();
  assert.ok(agents[0]!.requests.includes('cancel'));
  assert.equal(service.snapshot().tasks[0]!.state, 'cancelling');
  agents[0]!.turns.get(session)!.resolve({ stopReason: 'cancelled' });
  assert.equal((await stop)[0]?.outcome, 'saved');
  const saved = new AcpWorkspaceStore(root).state.tasks[0]!;
  assert.equal(saved.state, 'cancelled');
  assert.equal(saved.sessionId, session);
  assert.ok(saved.history.some(row => row.text === 'Primera instrucción sintética'));
  await service.send(task.id, 'Continuación explícita');
  assert.equal(agents[0]!.requests.filter(value => value.startsWith('prompt:')).length, 2);
  agents[0]!.turns.get(session)!.resolve({ stopReason: 'end_turn' });
  await tick();
});

test('removing a project hides it without touching its folder, and adding the folder back recovers its conversations', async t => {
  const f = await fixture(t);
  const agent = f.agents[0]!;
  const task = f.service.createTask(f.project.id, 'Conversación');
  await f.service.send(task.id, 'Encargo');
  await assert.rejects(f.service.removeProject(f.project.id), /trabajo en curso/);
  assert.equal(f.service.snapshot().projects.length, 1);
  const { sessionId } = f.service.snapshot().tasks[0]!;
  agent.turns.get(sessionId!)!.resolve({ stopReason: 'end_turn' }); await tick();
  const history = f.service.snapshot().tasks[0]!.history;

  t.mock.method(f.store, 'saveAsync', async () => { throw new Error('disk full'); }, { times: 1 });
  await assert.rejects(f.service.removeProject(f.project.id), /disk full/);
  assert.equal(f.service.snapshot().projects.length, 1);

  await f.service.removeProject(f.project.id);
  assert.equal(agent.requests.at(-1), 'dispose');
  assert.equal(readFileSync(join(f.projectRoot, 'report.md'), 'utf8'), 'Synthetic report');
  const { projects, tasks, connections } = f.service.snapshot();
  assert.deepEqual([projects, tasks, connections], [[], [], []]);
  assert.deepEqual(readAcpWorkspaceSources(f.root), { projects: [], tasks: [] });
  assert.deepEqual(readRemovedProjectRoots(f.root), [f.projectRoot]);
  await assert.rejects(f.service.removeProject(f.project.id), /Proyecto desconocido/);
  await assert.rejects(f.service.connect(f.project.id), /Proyecto desconocido/);
  await assert.rejects(f.service.send(task.id, 'otro'), /Tarea desconocida/);

  const reopened = new AcpWorkspaceService(new AcpWorkspaceStore(f.root), () => 'fixture.exe', () => { throw new Error('unexpected agent'); }, allowAcp);
  assert.equal(reopened.snapshot().projects.length, 0);
  assert.equal(reopened.wasRemoved(f.projectRoot), true);
  const restored = reopened.createProject('Otro nombre', f.projectRoot);
  assert.equal(restored.id, f.project.id);
  assert.equal(restored.name, 'Otro nombre');
  assert.equal(reopened.wasRemoved(f.projectRoot), false);
  assert.deepEqual(reopened.snapshot().tasks.map(row => [row.id, row.history]), [[task.id, history]]);
  assert.throws(() => reopened.createProject('Otro nombre', f.projectRoot), /ya pertenece a un proyecto/);
});
