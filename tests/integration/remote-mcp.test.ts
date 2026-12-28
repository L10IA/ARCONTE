import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { ExtensionGuard, type ReviewBackend } from '../../packages/core/src/extension-review.ts';
import { ContinuityBackupService } from '../../packages/core/src/continuity-backup-service.ts';
import { RemoteRegistry, type ConfirmRemote } from '../../packages/core/src/remote-mcp.ts';
import type { RemoteTool, RemoteMcpTransport } from '../../packages/core/src/remote-mcp-transport.ts';

const cipher = {
  isAvailable: () => true,
  encrypt: (s: string) => Buffer.from(Buffer.from(s).map(n => 255 - n)),
  decrypt: (b: Buffer) => Buffer.from(b.map(n => 255 - n)).toString(),
};
const endpoint = 'https://tools.example.org/mcp';
const query: RemoteTool = {
  server:{name:'demo',version:'1.0.0',protocol:'2025-06-18'},
  name: 'consulta', description: 'Consulta el catálogo de libros.',
  inputSchema: {
    type: 'object', properties: { titulo: { type: 'string', minLength: 2 } },
    required: ['titulo'], additionalProperties: false,
  },
};
const unselected = { ...query, name: 'detalle', description: 'Información de una edición.' };
const args = { titulo: 'Sol' };
const input = JSON.stringify(args);
const valid = () => {};

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'arconte-remote-mcp-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const catalog = join(root, 'remote-tools-v1.json');
  const receipts = join(root, 'extension-reviews-v1.json');
  const ledger = join(root, 'remote-permissions-v1.json');
  const events: string[] = [];
  const reviews: { prompt: string; names: string[]; batch: string }[] = [];
  const confirmations: { title: string; detail: string; action: string; always?:true }[] = [];
  const sent: { url: string; tool: RemoteTool; args: Record<string, unknown> }[] = [];
  const state = {
    live: [query, unselected], agent: true, install: true, consent: true, remember:false,
    beforeSend: valid, afterSend: valid, onConfirm: valid, onAccept: valid,
  };
  const backend: ReviewBackend = {
    async ask(prompt, names, verify) {
      verify();
      const batch = prompt.match(/batch "([0-9a-f]{64})"/)?.[1];
      assert.ok(batch);
      reviews.push({ prompt, names, batch });
      events.push('ask');
      const verdict = state.agent
        ? { batch, decision: 'approve', risk: 'low', issues: [] }
        : { batch, decision: 'reject', risk: 'high', issues: ['Revisar'] };
      return { agent: 'codex', output: JSON.stringify(verdict) };
    },
    async accept(agent, names, batch) {
      assert.equal(agent, 'codex');
      assert.equal(batch, reviews.at(-1)?.batch);
      assert.deepEqual(names, reviews.at(-1)?.names);
      events.push('accept');
      state.onAccept();
      return state.install;
    },
  };
  const confirm: ConfirmRemote = async (title, detail, action, always) => {
    confirmations.push({ title, detail, action, always });
    events.push('confirm');
    state.onConfirm();
    return state.consent && state.remember && always ? 'always' : state.consent;
  };
  const transport: Pick<RemoteMcpTransport, 'list' | 'call'> = {
    async list(url) {
      assert.equal(url, endpoint);
      events.push('list');
      return structuredClone(state.live);
    },
    async call(url, tool, values, _signal, verify) {
      assert.ok(verify);
      events.push('prepare');
      state.beforeSend();
      verify();
      assert.deepEqual(state.live.find(row=>row.name===tool.name),tool);
      sent.push({ url, tool, args: values });
      events.push('send');
      state.afterSend();
      return 'Respuesta de prueba';
    },
  };
  const reopen = () => new RemoteRegistry(root, cipher, new ExtensionGuard(root, cipher, backend), confirm, transport);
  const service = reopen();
  async function install() {
    const listing = await service.discover(endpoint, valid);
    await service.install(listing.revision, [query.name], valid);
    const entry = service.list()[0];
    assert.ok(entry);
    return entry;
  }
  return { root, ledger, catalog, receipts, service, reopen, state, events, reviews, confirmations, sent, install };
}

test('MCP de terceros · cancelar el contacto impide consultar el catálogo y descarta la selección anterior', async t => {
  const { service, events, state, confirmations } = setup(t);
  state.consent = false;
  await assert.rejects(service.discover(endpoint, valid), /cancelada/i);
  assert.deepEqual(events, ['confirm']);
  assert.ok(confirmations[0]?.detail.includes(endpoint));
  state.consent = true;
  const listing = await service.discover(endpoint, valid);
  state.consent = false;
  await assert.rejects(service.discover(endpoint, valid));
  await assert.rejects(service.install(listing.revision, [query.name], valid));
  assert.deepEqual(events, ['confirm', 'confirm', 'list', 'confirm']);
  assert.deepEqual(service.list(), []);
});

test('MCP de terceros · solo se revisa e instala la seleccionada, sin ejecutarla al guardar ni reabrir', async t => {
  const { service, reopen, events, reviews, catalog, receipts, sent } = setup(t);
  const listing = await service.discover(endpoint, valid);
  for (const names of [[], ['inventada'], [query.name, query.name]]) {
    await assert.rejects(service.install(listing.revision, names, valid));
  }
  assert.deepEqual(events, ['confirm', 'list']);
  listing.tools[0]!.description = 'Modificada en la vista';
  await service.install(listing.revision, [query.name], valid);
  assert.deepEqual(events, ['confirm', 'list', 'ask', 'accept', 'list']);
  const review = reviews[0]!;
  assert.equal(review.names.length, 1);
  assert.ok(review.prompt.includes(endpoint) && review.prompt.includes(query.description));
  assert.ok(!review.prompt.includes(unselected.description));
  const rows = service.list();
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.kind, 'remote');
  assert.equal(rows[0]!.name, query.name);
  assert.equal(rows[0]!.description, query.description);
  assert.deepEqual(rows[0]!.inputSchema, query.inputSchema);
  assert.deepEqual(reopen().list(), rows);
  for (const path of [catalog, receipts]) {
    const raw = readFileSync(path, 'utf8');
    assert.equal(JSON.parse(raw).encoding, 'enc:v1');
    assert.ok(!raw.includes(endpoint) && !raw.includes(review.batch));
  }
  await assert.rejects(service.install(listing.revision, [query.name], valid));
  assert.equal(reviews.length, 1);
  assert.deepEqual(sent, []);
});

test('MCP de terceros · el rechazo del agente o del usuario impide guardar y ejecutar', async t => {
  const { state, service, events, install, receipts, catalog } = setup(t);
  state.agent = false;
  await assert.rejects(install(), /riesgo bajo/i);
  assert.deepEqual(events, ['confirm', 'list', 'ask']);
  state.agent = true;
  state.install = false;
  await assert.rejects(install(), /cancel/i);
  assert.deepEqual(events.slice(3), ['confirm', 'list', 'ask', 'accept']);
  assert.equal(existsSync(receipts), false);
  assert.equal(existsSync(catalog), false);
  assert.deepEqual(service.list(), []);
});

test('MCP de terceros · una modificación entre aprobación y segunda consulta impide emitir el recibo', async t => {
  const { state, service, events, install, receipts, catalog } = setup(t);
  state.onAccept = () => { state.live = [{ ...query, description: 'Otra operación.' }, unselected]; };
  await assert.rejects(install(), /cambi/i);
  assert.deepEqual(events, ['confirm', 'list', 'ask', 'accept', 'list']);
  assert.equal(existsSync(receipts), false);
  assert.equal(existsSync(catalog), false);
  assert.deepEqual(service.list(), []);
});

test('MCP de terceros · caducidad de la selección y pérdida de la sesión original detienen la instalación', async t => {
  const { service, reviews, state, catalog } = setup(t);
  const listing = await service.discover(endpoint, valid);
  const later = Date.now() + 601_000;
  const clock = t.mock.method(Date, 'now', () => later);
  try { await assert.rejects(service.install(listing.revision, [query.name], valid)); }
  finally { clock.mock.restore(); }
  assert.equal(reviews.length, 0);
  let active = true;
  const next = await service.discover(endpoint, () => { if (!active) throw Error('sesión cerrada'); });
  state.onAccept = () => { active = false; };
  await assert.rejects(service.install(next.revision, [query.name], valid));
  assert.equal(existsSync(catalog), false);
  assert.deepEqual(service.list(), []);
});

test('MCP de terceros · por defecto cada consulta exige argumentos validados y un permiso nuevo', async t => {
  const { service, state, sent, confirmations, install, events } = setup(t);
  const { id, revision } = await install();
  const run = (value: string) => service.invoke(id, revision, value, valid);
  for (const value of ['{', '{}', '{"titulo":2}', '{"titulo":"un","otro":0}', ' '.repeat(1501),
    JSON.stringify({ titulo: ['demo', 'example.invalid'].join('@') })]) {
    await assert.rejects(run(value), /JSON/);
  }
  assert.equal(confirmations.length, 1);
  assert.equal(await run(input), 'Respuesta de prueba');
  assert.deepEqual(sent, [{ url: endpoint, tool: query, args }]);
  state.consent = false;
  await assert.rejects(run(input), /cancel/i);
  assert.equal(sent.length, 1);
  assert.equal(confirmations.length, 3);
  assert.equal(confirmations[0]?.always,undefined);
  for (const { detail, action } of confirmations.slice(1)) {
    assert.ok(detail.includes(endpoint) && detail.includes(query.name) && detail.includes(input));
    assert.match(action, /una vez/i);
  }
  assert.deepEqual(events.slice(-4), ['confirm', 'prepare', 'send', 'confirm']);
});

test('MCP de terceros · el permiso explícito sobrevive al reinicio, se cifra y se revoca sin desinstalar',async t=>{
  const {service,state,confirmations,sent,ledger,root,reopen,install}=setup(t);
  state.remember=true;
  const {id,revision}=await install();
  assert.equal(existsSync(ledger),false);
  assert.equal(service.management()[0]?.alwaysAllowed,false);
  await service.invoke(id,revision,input,valid);
  assert.equal(confirmations[1]?.always,true);
  assert.match(confirmations[1]!.detail,/1\.0\.0[\s\S]*chats y proyectos de este perfil/);
  const next=reopen();
  assert.equal(next.management()[0]?.alwaysAllowed,true);
  state.consent=false;
  for (const bad of ['{}','{"titulo":42}',JSON.stringify({titulo:['prueba','example.org'].join('@')})]) {
    await assert.rejects(next.invoke(id,revision,bad,valid),/JSON/);
  }
  await next.invoke(id,revision,'{"titulo":"Luna"}',valid);
  assert.equal(confirmations.length,2);
  assert.deepEqual(sent.map(row=>row.args),[args,{titulo:'Luna'}]);
  const raw=readFileSync(ledger,'utf8');
  assert.equal(JSON.parse(raw).encoding,'enc:v1');
  assert.ok(!raw.includes(endpoint) && !raw.includes(id));
  assert.throws(()=>next.revoke(id,'incorrecta'));
  assert.equal(next.list()[0]?.alwaysAllowed,true);
  next.revoke(id,revision);
  await assert.rejects(service.invoke(id,revision,input,valid),/cancelada/);
  assert.equal(reopen().management()[0]?.alwaysAllowed,false);
  assert.equal(sent.length,2);
  assert.deepEqual(readdirSync(root).filter(name=>name.startsWith('remote-permissions')),['remote-permissions-v1.json']);
});

test('MCP de terceros · el permiso no se copia de otro perfil ni cubre otra herramienta',async t=>{
  const origin=setup(t), other=setup(t);
  const {service,state}=origin;
  const listing=await service.discover(endpoint,valid);
  await service.install(listing.revision,[query.name,unselected.name],valid);
  const [a,b]=service.list();
  state.remember=true;
  await service.invoke(a!.id,a!.revision,input,valid);
  state.consent=false;
  await assert.rejects(service.invoke(b!.id,b!.revision,input,valid),/cancelada/);
  for (const file of ['catalog','receipts','ledger'] as const) copyFileSync(origin[file],other[file]);
  other.state.consent=false;
  await assert.rejects(other.service.invoke(a!.id,a!.revision,input,valid),/cancelada/);
  assert.equal(other.sent.length,0);
  assert.equal(origin.sent.length,1);
});

test('MCP de terceros · la copia de seguridad no incluye ni recupera permisos retirados',async t=>{
  const {service,state,root,install}=setup(t);
  const {id,revision}=await install();
  state.remember=true;
  await service.invoke(id,revision,input,valid);
  const backups=new ContinuityBackupService(root,'1.0.0');
  const {manifest}=await backups.createBackup({label:'Consultas'});
  assert.equal(manifest.files.some(item=>/remote-(?:permissions|tools)|extension-reviews/.test(item.relativePath)),false);
  service.revoke(id,revision);
  await backups.restoreBackup(manifest.backupId);
  state.consent=false;
  await assert.rejects(service.invoke(id,revision,input,valid),/cancelada/);
});

test('MCP de terceros · retirar y reponer la misma revisión no reactiva el permiso observado como inválido',async t=>{
  const {service,state,receipts,install}=setup(t);
  const {id,revision}=await install();
  state.remember=true;
  await service.invoke(id,revision,input,valid);
  const old=readFileSync(receipts);
  rmSync(receipts);
  assert.deepEqual(service.list(),[]);
  writeFileSync(receipts,old);
  state.consent=false;
  await assert.rejects(service.invoke(id,revision,input,valid),/cancelada/);
});

test('MCP de terceros · revocar durante una consulta bloquea el envío o descarta su respuesta',async t=>{
  for (const phase of ['beforeSend','afterSend'] as const) {
    const {service,state,sent,install}=setup(t);
    const {id,revision}=await install();
    state.remember=true;
    await service.invoke(id,revision,input,valid);
    state[phase]=()=>service.revoke(id,revision);
    await assert.rejects(service.invoke(id,revision,input,valid));
    assert.equal(service.management()[0]?.alwaysAllowed,false);
    assert.equal(sent.length,phase==='beforeSend' ? 1 : 2);
  }
});

test('MCP de terceros · cambio del contrato, reinstalación y retirada invalidan el permiso',async t=>{
  for (const mode of ['catalog','call','reinstall','remove','review'] as const) {
    const {service,state,sent,install,ledger,catalog}=setup(t);
    let {id,revision}=await install();
    state.remember=true;
    await service.invoke(id,revision,input,valid);
    const old=readFileSync(ledger);
    if (mode==='catalog'||mode==='call') {
      state.live=[{...query,server:{...query.server,version:'2'}}];
      if (mode==='catalog') await service.discover(endpoint,valid);
      else await assert.rejects(service.invoke(id,revision,input,valid));
      state.live=[query];
    } else if (mode==='review') {
      // Restore both old files to isolate the new review batch as the only difference.
      const before=readFileSync(catalog);
      await install();
      writeFileSync(catalog,before);
      writeFileSync(ledger,old);
    } else {
      if (mode==='remove') service.remove(id,revision);
      ({revision}=await install());
      assert.notDeepEqual(readFileSync(ledger),old);
    }
    state.consent=false;
    assert.equal(service.management()[0]?.alwaysAllowed,false,mode);
    await assert.rejects(service.invoke(id,revision,input,valid),/cancelada/);
    assert.equal(sent.length,1);
  }
});

test('MCP de terceros · no persiste si no se confirma el envío o el ledger no está cifrado',async t=>{
  const {service,state,install,ledger,sent}=setup(t);
  const {id,revision}=await install();
  state.remember=true;
  state.beforeSend=()=>{throw Error('interrumpida');};
  await assert.rejects(service.invoke(id,revision,input,valid));
  assert.equal(existsSync(ledger),false);
  state.beforeSend=valid;
  writeFileSync(ledger,'[]');
  await assert.rejects(service.invoke(id,revision,input,valid));
  assert.equal(sent.length,0);
});

test('MCP de terceros · reinstalar exige revisión nueva e invalida la versión anterior incluso si el nombre coincide', async t => {
  const { service, reviews, confirmations, install, sent } = setup(t);
  const first = await install();
  const second = await install();
  assert.equal(reviews.length, 2);
  assert.notEqual(reviews[0]!.batch, reviews[1]!.batch);
  assert.equal(first.id, second.id);
  assert.notEqual(first.revision, second.revision);
  assert.throws(() => service.remove(first.id, first.revision));
  await assert.rejects(service.invoke(first.id, first.revision, input, valid));
  assert.deepEqual(service.list(), [second]);
  service.remove(second.id, second.revision);
  await assert.rejects(service.invoke(second.id, second.revision, input, valid));
  assert.deepEqual(service.list(), []);
  assert.equal(confirmations.length, 2);
  assert.deepEqual(sent, []);
});

test('MCP de terceros · comprueba autorización y existencia justo antes de transmitir los datos', async t => {
  const { service, state, install, sent, events } = setup(t);
  const { id, revision } = await install();
  let active = true;
  const run = () => service.invoke(id, revision, input, () => { if (!active) throw Error('sesión cerrada'); });
  state.onConfirm = () => { active = false; };
  await assert.rejects(run());
  assert.equal(events.at(-1), 'confirm');
  active = true;
  state.onConfirm = valid;
  state.beforeSend = () => { service.remove(id, revision); };
  await assert.rejects(run());
  assert.equal(events.at(-1), 'prepare');
  assert.deepEqual(sent, []);
  assert.deepEqual(service.list(), []);
});

test('MCP de terceros · una revisión retirada oculta la herramienta y descarta la respuesta en curso sin reintentar', async t => {
  const { service, state, install, sent, receipts, confirmations } = setup(t);
  const { id, revision } = await install();
  state.afterSend = () => { rmSync(receipts); };
  await assert.rejects(service.invoke(id, revision, input, valid));
  assert.deepEqual(service.list(), []);
  await assert.rejects(service.invoke(id, revision, input, valid));
  assert.equal(sent.length, 1);
  assert.equal(confirmations.length, 2);
});
