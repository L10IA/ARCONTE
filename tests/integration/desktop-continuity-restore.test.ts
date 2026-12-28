import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmdirSync, symlinkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { reportStartupError } from '../../apps/desktop/src/main/startup-error.ts';
import { ContinuityBackupService, DesktopRestoreGate } from '../../packages/core/src/continuity-backup-service.ts';
import { providerAccount } from '../../packages/agents/src/provider-account.ts';
import { AcpWorkspaceService, type WorkspaceAgent } from '../../packages/core/src/acp-workspace-service.ts';
import { ProjectDispatchBroker } from '../../packages/core/src/project-dispatch-broker.ts';
import { PolicyBrokerService } from '../../packages/core/src/policy-broker-service.ts';
import { localPackageEvidence } from '../../packages/core/src/forge-local-evidence.ts';
import { buildForgePackage } from '../../packages/core/src/forge-package-builder.ts';
import { signedForgeFixture } from '../fixtures/forge-signature.ts';
import { AcpWorkspaceStore } from '../../packages/storage/src/acp-workspace-store.ts';
import { TaskService } from '../../packages/core/src/task-service.ts';

const source = new URL('../../packages/core/src/continuity-backup-service.ts', import.meta.url).href;
const crashProgram = `
  import fs from 'node:fs';
  import {join, basename} from 'node:path';
  import {syncBuiltinESMExports} from 'node:module';
  const [root, trigger, source] = process.argv.slice(1);
  const rename = fs.renameSync;
  let isPublishing = false, moved = 0, retries = 0, failed = false;
  fs.renameSync = (from, to) => {
    if (trigger === 'retry' && isPublishing && from === join(root, 'arconte.sqlite') && retries < 2) {
      const code = ['EBUSY','EPERM'][retries++];
      throw Object.assign(new Error(code),{code});
    }
    if ((trigger === 'catch' || trigger === 'rollback') && !failed && isPublishing && to === join(root, 'forge','forge-state-v1.json')) {
      failed = true;
      throw Object.assign(new Error('publicación interrumpida'),{code:'EIO'});
    }
    rename(from, to);
    if (trigger === 'rollback' && failed && basename(to).startsWith('uncommitted-')) process.exit(86);
    if (basename(to) === '.restore-publication-v1.json') {
      isPublishing = JSON.parse(fs.readFileSync(to, 'utf8')).value.phase === 'prepared';
    } else if (isPublishing && ['arconte.sqlite','forge-state-v1.json','snapshots'].includes(basename(to))) {
      if (trigger === 'step-' + ++moved) process.exit(85);
    }
    if (trigger === 'original' && from === join(root, 'arconte.sqlite') && to.includes('originals')) process.exit(82);
    if (trigger === 'new' && to === join(root, 'deliverables', 'snapshots')) process.exit(83);
    if (trigger === 'commit' && basename(to) === '.restore-publication-v1.json' &&
        JSON.parse(fs.readFileSync(to, 'utf8')).value.phase === 'committed') process.exit(84);
  };
  syncBuiltinESMExports();
  const { ContinuityBackupService } = await import(source);
  await new ContinuityBackupService(root).resumeDesktopRestore();
  if (trigger === 'retry' && retries !== 2) process.exit(87);
`;

for (const [trigger, code] of [['original',82],['new',83],['commit',84], ['commit-changed',84], ['commit-receipt-locked',84], ['commit-journal-locked',84], ['commit-intent-locked',84], ['rollback-missing',82], ['retry',0], ['catch',0], ['rollback',86], ...Array.from({length:6},(_,i)=>['step-'+(i+1),85] as const)] as const) {
  test('La publicación con ' + trigger + ' se resuelve antes de abrir servicios y es idempotente', async t => {
    const root = mkdtempSync(join(tmpdir(), 'arconte-desktop-restore-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const sqlite = join(root, 'arconte.sqlite'), doc = join(root, 'forge', 'forge-state-v1.json');
    const assetDir = join(root,'deliverables','snapshots','new'), asset = join(assetDir,'v1.txt');
    mkdirSync(join(root,'forge')); mkdirSync(assetDir,{recursive:true});
    let tasks = new TaskService(sqlite);
    tasks.createTask({workspaceId:'local', title:'snapshot'});
    tasks.close();
    writeFileSync(doc, '{"marker":"snapshot"}'); writeFileSync(asset, 'work');
    const service = new ContinuityBackupService(root);
    const {manifest} = await service.createBackup();
    tasks = new TaskService(sqlite);
    tasks.createTask({workspaceId:'local', title:'later'});
    tasks.close();
    writeFileSync(doc, '{"marker":"later"}'); rmSync(asset);
    service.requestDesktopRestore(manifest.backupId);
    const crashAt = trigger.startsWith('commit-') ? 'commit' : trigger === 'rollback-missing' ? 'original' : trigger;
    const child = spawnSync(process.execPath, ['--input-type=module','-e',crashProgram,root,crashAt,source],
      {encoding:'utf8', windowsHide:true,timeout:30_000});
    assert.equal(child.status,code,child.stderr);
    const restarted = new ContinuityBackupService(root);
    if (trigger === 'commit-journal-locked' || trigger === 'commit-intent-locked') {
      const blocked = join(service.backupsRoot, trigger === 'commit-journal-locked' ? '.restore-publication-v1.json' : '.desktop-restore-intent-v1.json');
      const remove = fs.rmSync;
      const fault = t.mock.method(fs, 'rmSync', (...args: Parameters<typeof remove>) => {
        if (args[0] === blocked) throw Object.assign(new Error('archivo en uso'), { code: 'EBUSY' });
        return remove(...args);
      });
      syncBuiltinESMExports();
      try {
        const done = await restarted.resumeDesktopRestore();
        assert.equal(done?.status, 'restored');
        assert.ok(done.detail.includes(blocked));
        assert.deepEqual(restarted.lastRestoreReceipt(), done);
        assert.ok(existsSync(blocked));
        assert.throws(() => restarted.requestDesktopRestore(manifest.backupId), /pendiente/);
      } finally { fault.mock.restore(); syncBuiltinESMExports(); }
      writeFileSync(doc, '{"marker":"posterior"}');
      const next = new ContinuityBackupService(root);
      assert.equal((await next.resumeDesktopRestore())?.status, 'restored');
      assert.ok(!existsSync(blocked));
      assert.equal(JSON.parse(readFileSync(doc, 'utf8')).marker, 'posterior');
      return;
    }
    if (trigger === 'commit-receipt-locked') {
      const path = join(service.backupsRoot, '.restore-receipt-v1.json');
      mkdirSync(path); // A durable receipt cannot replace a directory.
      const done = await restarted.resumeDesktopRestore();
      assert.equal(done?.status, 'restored');
      assert.match(done.detail, /sigue en el diario/);
      assert.deepEqual(restarted.lastRestoreReceipt(), done);
      assert.ok(existsSync(join(service.backupsRoot, '.restore-publication-v1.json')));
      assert.throws(() => restarted.requestDesktopRestore(manifest.backupId), /pendiente/);
      rmdirSync(path);
      writeFileSync(doc, '{"marker":"posterior"}');
      const next = new ContinuityBackupService(root);
      assert.equal((await next.resumeDesktopRestore())?.status, 'restored');
      assert.ok(!existsSync(join(service.backupsRoot, '.restore-publication-v1.json')));
      assert.equal(JSON.parse(readFileSync(doc, 'utf8')).marker, 'posterior');
      return;
    }
    if (trigger === 'commit-changed' || trigger === 'rollback-missing') {
      const journalPath = join(service.backupsRoot, '.restore-publication-v1.json');
      const journal = JSON.parse(readFileSync(journalPath, 'utf8')).value;
      const originals = join(service.backupsRoot, journal.result.preRestoreBackupId, 'originals');
      if (trigger === 'rollback-missing') {
        rmSync(join(originals, 'arconte.sqlite'));
        await assert.rejects(restarted.resumeDesktopRestore(), asyncError => {
          assert.ok(asyncError instanceof Error);
          let notice = '';
          void reportStartupError(asyncError, { box: text => { notice = text; }, window: async () => assert.fail(), log: () => {} });
          assert.match(notice, /versión anterior de arconte\.sqlite/);
          assert.ok(notice.includes(journalPath) && notice.includes(originals));
          return true;
        });
        assert.ok(existsSync(journalPath));
        assert.ok(existsSync(join(service.backupsRoot, journal.stage)));
        assert.ok(!existsSync(sqlite));
        return;
      }
      rmSync(asset);
      assert.match(journal.stage, /^\.restore-[A-Za-z0-9]{6}$/);
      rmSync(join(service.backupsRoot, journal.stage), { recursive: true });
      const done = await restarted.resumeDesktopRestore();
      assert.equal(done?.status, 'restored');
      assert.match(done.detail, /Advertencia.*deliverables\/snapshots/);
      assert.ok(done.detail.includes(originals));
      assert.deepEqual(restarted.lastRestoreReceipt(), done);
      assert.ok(!existsSync(journalPath));
      assert.equal(await restarted.resumeDesktopRestore(), null);
      return;
    }
    const receipt = await restarted.resumeDesktopRestore() ?? restarted.lastRestoreReceipt();
    const committed = trigger === 'commit' || trigger === 'retry';
    assert.equal(receipt?.status,committed ? 'restored' : 'failed');
    const expected = committed ? 'snapshot' : 'later';
    assert.equal(JSON.parse(readFileSync(doc,'utf8')).marker,expected);
    assert.equal(existsSync(asset),committed);
    tasks = new TaskService(sqlite);
    try { assert.equal(tasks.listTasks('local').some(row => row.title==='later'),!committed); } finally { tasks.close(); }
    const db = new DatabaseSync(sqlite,{readOnly:true});
    try { assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check,'ok'); } finally {db.close();}
    assert.equal(await restarted.resumeDesktopRestore(),null);
    assert.deepEqual(restarted.lastRestoreReceipt(),receipt);
  });
}

test('El turno ACP sigue activo tras responder al IPC; la solicitud bloquea nuevos trabajos y reinicia las autorizaciones de sesión', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-restore-turn-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'project'); mkdirSync(project);
  const turn = Promise.withResolvers<{ stopReason: string }>();
  const sessions: { sessionId: string; configOptions: unknown[] }[] = [];
  const agent: WorkspaceAgent = {
    start: async () => ({}), newSession: async () => {
      const session = { sessionId: 's-' + sessions.length, configOptions: [{ id: 'mode', name: 'Modo', category: 'mode', currentValue: 'default', options: [] },
        { id: 'model', name: 'Modelo', category: 'model', currentValue: 'local', options: [{ value: 'local', name: 'Local' }] }] };
      sessions.push(session); return session;
    },
    getSession: id => sessions.find(s => s.sessionId === id), resumeSession: async () => assert.fail(),
    setConfigOption: async id => sessions.find(s => s.sessionId === id)!, selectModel: async id => sessions.find(s => s.sessionId === id)!,
    prompt: () => turn.promise, cancel() {}, dispose() {},
  };
  const acp = new AcpWorkspaceService(new AcpWorkspaceStore(root), () => process.execPath, () => agent, async () => () => {});
  t.after(() => acp.dispose());
  const record = acp.createProject('Prueba', project);
  await acp.connect(record.id);
  await acp.configure(record.id, 'model', 'local');
  const task = acp.createTask(record.id, 'Turno local');
  const svc = new ContinuityBackupService(root);
  const { manifest } = await svc.createBackup();
  const request = { agentId: 'codex' as const, projectId: record.id, file: '', projectRoot: project, model: 'test-model',
    account: providerAccount('codex', 'test@arconte.invalid')!, signal: new AbortController().signal };
  let asked = 0;
  const prior = new ProjectDispatchBroker(new PolicyBrokerService(root), async () => { asked++; return 'allow-session'; });
  assert.ok(await prior.authorize(request)); assert.ok(await prior.authorize(request)); assert.equal(asked, 1);
  let quits = 0;
  const gate = new DesktopRestoreGate(svc, () => acp.hasActiveWork ? 'turno ACP' : undefined, () => quits++);
  await acp.send(task.id, 'Prueba sin proveedor externo.');
  assert.throws(() => gate.schedule(manifest.backupId), /trabajo en curso.*ACP/);
  assert.equal(gate.pending, false);
  assert.equal(quits, 0);
  turn.resolve({ stopReason: 'end_turn' });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(acp.hasActiveWork, false);
  assert.equal(gate.schedule(manifest.backupId).status, 'scheduled');
  assert.throws(() => gate.assertAccepting(), /reinicio/);
  assert.throws(() => gate.schedule(manifest.backupId), /reinicio/);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(quits, 1);
  const receipt = await new ContinuityBackupService(root).resumeDesktopRestore();
  assert.equal(receipt?.result?.mode, 'complete');
  const reopened = new ProjectDispatchBroker(new PolicyBrokerService(root), async () => { asked++; return 'deny'; });
  assert.equal(await reopened.authorize(request), null);
  assert.equal(asked, 2);
});

test('El arranque rechaza la intención alterada, el manifiesto sustituido o una base abierta y conserva los datos actuales', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-restore-failed-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const db = new TaskService(join(root, 'arconte.sqlite'));
  try {
    db.createTask({ title: 'antes', workspaceId: 'w' });
    const svc = new ContinuityBackupService(root);
    const { manifest } = await svc.createBackup();
    db.createTask({ title: 'después', workspaceId: 'w' });
    const intent = join(root, 'backups', '.desktop-restore-intent-v1.json');
    svc.requestDesktopRestore(manifest.backupId);
    writeFileSync(intent, '{');
    assert.match((await svc.resumeDesktopRestore())!.detail, /verificar la solicitud/);
    assert.equal(existsSync(intent), false);
    svc.requestDesktopRestore(manifest.backupId);
    assert.match((await svc.resumeDesktopRestore())!.detail, /Cierra las conexiones/);
    assert.ok(db.listTasks('w').some(row => row.title === 'después'));
    assert.equal((await svc.getSnapshot()).backups.length, 1);
    svc.requestDesktopRestore(manifest.backupId);
    const manifestPath = join(root, 'backups', manifest.backupId, 'manifest.json');
    const old = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const { manifestSha256: _, ...substitute } = old;
    substitute.label = 'sustituido';
    substitute.files.sort((a: { relativePath: string }, b: { relativePath: string }) => a.relativePath.localeCompare(b.relativePath));
    const seal = createHash('sha256').update(JSON.stringify(substitute)).digest('hex');
    writeFileSync(manifestPath, JSON.stringify({ ...substitute, manifestSha256: seal }));
    assert.equal((await svc.verifyBackup(manifest.backupId)).valid, true);
    assert.match((await svc.resumeDesktopRestore())!.detail, /el manifiesto cambió desde la solicitud/);
    assert.equal(existsSync(intent), false);
    assert.ok(db.listTasks('w').some(row => row.title === 'después'));
  } finally { db.close(); }
});

test('FORJA pide resolver el selector pendiente antes de permitir una restauración', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-restore-forja-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'p'); mkdirSync(project);
  const store = new AcpWorkspaceStore(root);
  store.state.projects.push({ id: 'p', name: 'Proyecto', root: project, createdAt: new Date().toISOString(),
    requestedModel: null, confirmedModel: null, executablePath: null, agentVersion: null, preferences: {} });
  store.save();
  const selection = Promise.withResolvers<{ canceled: boolean; filePaths: string[] }>();
  const globals = globalThis as unknown as Record<string, unknown>;
  const packagePath = join(project, 'paquete.json');
  const bytes = buildForgePackage('csv-json', '1.0.0', null);
  writeFileSync(packagePath, bytes);
  const policy = new PolicyBrokerService(root);
  await policy.grantPermission({ projectId: 'p', agentId: 'forja', capability: 'file-read', pathScope: project });
  const fixture = signedForgeFixture(root);
  await fixture.sign(localPackageEvidence('isolated-json', {
    packageId: 'csv-json', version: '1.0.0', packageSha256: createHash('sha256').update(bytes).digest('hex'), sources: [],
  }));
  let inputPickers = 0;
  globals.restoreForgeDialog = {
    window: Object.assign(new EventEmitter(), { isDestroyed: () => false }),
    async showOpenDialog(_owner: unknown, options: { filters: { extensions: string[] }[] }) {
      const ext = options.filters[0]?.extensions[0];
      if (ext === 'json') return { canceled: false, filePaths: [packagePath] };
      assert.equal(ext, 'csv');
      inputPickers++;
      return selection.promise;
    },
  };
  t.after(() => { delete globals.restoreForgeDialog; });
  const owner = new URL('../../apps/desktop/src/main/forge-isolation.ts', import.meta.url);
  const hook = registerHooks({ resolve(specifier, context, next) {
    if (context.parentURL !== owner.href) return next(specifier, context);
    if (specifier !== 'electron') return next(specifier, context);
    const code = 'export const BrowserWindow={fromWebContents:()=>globalThis.restoreForgeDialog.window}; export const dialog=globalThis.restoreForgeDialog;';
    return { url: 'data:text/javascript,' + encodeURIComponent(code), shortCircuit: true };
  } });
  t.after(() => hook.deregister());
  const { createForgeIsolation } = await import('../../apps/desktop/src/main/forge-isolation.ts');
  const isolation = createForgeIsolation(root, fixture.getTrustedKeys);
  const event = { sender: { id: 1, isDestroyed: () => false } } as Parameters<typeof isolation.run>[0];
  const review = await isolation.prepare(event, { projectId: 'p', action: 'inspect' }, () => {});
  assert.ok(review?.receiptId);
  const run = () => isolation.run(event, { projectId: 'p', receiptId: review.receiptId, includeInput: true }, () => {});
  await assert.rejects(run(), /forge:permission/);
  assert.equal(inputPickers, 0);
  assert.equal(isolation.hasActiveWork, false);
  await policy.grantPermission({ projectId: 'p', agentId: 'forja', capability: 'child-process' });
  const svc = new ContinuityBackupService(root);
  const { manifest } = await svc.createBackup();
  const gate = new DesktopRestoreGate(svc, () => isolation.hasActiveWork ? 'FORJA' : undefined, () => {});
  const running = run();
  assert.equal(inputPickers, 1);
  assert.throws(() => gate.schedule(manifest.backupId), /trabajo en curso.*FORJA/);
  selection.resolve({ canceled: true, filePaths: [] });
  assert.equal(await running, null);
  assert.equal(gate.schedule(manifest.backupId).status, 'scheduled');
});

test('La intención v1 deja disponible el recibo parcial tras reabrir, con la referencia histórica exacta', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-desktop-partial-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const backupId = 'bkp-anterior', digest = 'b'.repeat(64), index = 'workflows/workflow-studio-v1.json';
  const backup = join(root, 'backups', backupId);
  mkdirSync(join(backup, 'files', 'workflows'), { recursive: true });
  const bytes = JSON.stringify({ runs: [{ id: 'old', steps: [{ gateRequiresApproval: true,
    trackedFiles: [{ path: 'unused', sha256AtImplementation: digest }] }] }] });
  writeFileSync(join(backup, 'files', index), bytes);
  const sha = (value: string) => createHash('sha256').update(value).digest('hex');
  const manifest = { backupId, schemaVersion: 1, appVersion: 'old', createdAt: new Date().toISOString(), label: 'Antiguo',
    files: [{ relativePath: index, sha256: sha(bytes), sizeBytes: Buffer.byteLength(bytes) }] };
  writeFileSync(join(backup, 'manifest.json'), JSON.stringify({ ...manifest, manifestSha256: sha(JSON.stringify(manifest)) }));
  new ContinuityBackupService(root).requestDesktopRestore(backupId);
  const report = await new ContinuityBackupService(root).resumeDesktopRestore();
  assert.equal(report?.status, 'restored');
  assert.equal(report.result?.mode, 'partial');
  assert.deepEqual(report.result.missingFiles, ['workflows/evidence/' + digest + '.json']);
  assert.match(report.detail, /Restauración parcial/);
  assert.ok(report.detail.includes(report.result.missingFiles[0]!));
  assert.deepEqual(new ContinuityBackupService(root).lastRestoreReceipt(), report);
});

test('El arranque limpia únicamente directorios privados de preparación huérfanos', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-restore-orphan-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const service = new ContinuityBackupService(root);
  const base = service.backupsRoot;
  mkdirSync(base);
  const orphan = mkdtempSync(join(base, '.restore-'));
  const sentinel = join(root, 'externo');
  mkdirSync(sentinel);
  writeFileSync(join(sentinel, 'nota'), 'íntegro');
  const link = join(base, '.restore-aB1234');
  symlinkSync(sentinel, link, 'junction');
  symlinkSync(sentinel, join(orphan, 'enlace'), 'junction');
  const untouched = ['raw-reserva', 'bkp-anterior', '.restore-personal', '.restore-abcdefg'];
  for (const name of untouched) mkdirSync(join(base, name));
  writeFileSync(join(base, '.restore-file01'), 'archivo');
  assert.equal(await service.resumeDesktopRestore(), null);
  assert.equal(existsSync(orphan), false);
  assert.ok(existsSync(link));
  for (const name of untouched) assert.ok(existsSync(join(base, name)));
  assert.equal(readFileSync(join(base, '.restore-file01'), 'utf8'), 'archivo');
  assert.equal(readFileSync(join(sentinel, 'nota'), 'utf8'), 'íntegro');
});
