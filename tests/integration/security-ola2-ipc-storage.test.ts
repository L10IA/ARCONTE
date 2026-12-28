import { createTestSymlink } from '../fixtures/symlink-helpers.ts';
import assert from 'node:assert/strict';
import { createCipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { ContextMemoryError } from '../../packages/contracts/src/context-memory.ts';
import { DiagnosticsPortableError } from '../../packages/contracts/src/diagnostics-portable.ts';
import { SupportBundleError } from '../../packages/contracts/src/support-bundle.ts';
import { ArtifactRegistryService } from '../../packages/core/src/artifact-registry-service.ts';
import { CollaborationService } from '../../packages/core/src/collaboration-service.ts';
import { DeliverablesService } from '../../packages/core/src/deliverables-service.ts';
import { DiagnosticsPortableService } from '../../packages/core/src/diagnostics-portable-service.ts';
import { SupportBundleService } from '../../packages/core/src/support-bundle-service.ts';
import { TeamTemplateService } from '../../packages/core/src/team-template-service.ts';
import { WorkQueueService } from '../../packages/core/src/work-queue-service.ts';
import { WorkflowStudioService } from '../../packages/core/src/workflow-studio-service.ts';
// @ts-expect-error -- módulo ESM sin declaración .d.ts
import { assertPlainCwd, resolveExecutable } from '../../packages/mcp-bridges/src/mcp-stdio.mjs';
// @ts-expect-error -- módulo ESM sin declaración .d.ts
import { readWorkerConfig } from '../../packages/mcp-bridges/src/workers-mcp-server.mjs';
import {
  acquireLease,
  backupHarnessDatabase,
  harnessDatabasePath,
  openHarnessDatabase,
  retireRestoredLeases,
} from '../../packages/storage/src/harness-store.ts';
import { initialSchema, migrate } from '../../packages/storage/src/migrations/index.ts';
import { openTaskDatabase } from '../../packages/storage/src/open-database.ts';
import { OrganizationStore } from '../../packages/storage/src/organization-store.ts';
import { createArtifactRegistryHandler } from '../../apps/desktop/src/main/governance/artifact-registry-handler.ts';
import { createDiagnosticsPortableHandler } from '../../apps/desktop/src/main/governance/diagnostics-portable-handler.ts';
import {
  assertSafeIpcLocalPath,
  checkedIpcRecord,
  maskIpcPath,
  redactIpcPaths,
  rejectUnsafeIpcInput,
  sanitizeIpcError,
} from '../../apps/desktop/src/main/governance/ipc-input.ts';
import {
  resolveKnownProjects,
  resolveKnownProjectsAsync,
} from '../../apps/desktop/src/main/governance/project-sources.ts';
import { createSupportBundleHandler } from '../../apps/desktop/src/main/governance/support-bundle-handler.ts';

type IpcHandler = (event: unknown, method: unknown, input?: unknown) => Promise<unknown>;

const electronHandlers = new Map<string, IpcHandler>();
const openedPaths: string[] = [];

(globalThis as Record<string, unknown>).ola2ElectronMock = {
  app: { isPackaged: false, getPath: () => tmpdir(), getVersion: () => '0.1.17-test' },
  ipcMain: {
    handle: (channel: string, handler: IpcHandler) => {
      electronHandlers.set(channel, handler);
    },
  },
  BrowserWindow: class {
    static fromWebContents() {
      return null;
    }
  },
  dialog: {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
  },
  shell: {
    openPath: async (target: string) => {
      openedPaths.push(target);
      return '';
    },
  },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s, 'utf8'),
    decryptString: (b: Buffer) => b.toString('utf8'),
  },
  session: {},
};

const electronHook = registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'electron') {
      return {
        url: 'data:text/javascript,' +
          encodeURIComponent(
            'export const { app, ipcMain, BrowserWindow, dialog, shell, safeStorage, session } = globalThis.ola2ElectronMock;' +
            'export default globalThis.ola2ElectronMock;',
          ),
        shortCircuit: true,
      };
    }
    return next(spec, ctx);
  },
});

test.after(() => electronHook.deregister());

function tempWorkspace(t: { after: (fn: () => void) => void }, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

test('S-9b ipc-input: validación recursiva sin invocar getters, redacción, sanitizeIpcError y rutas locales', () => {
  // 1) rejectUnsafeIpcInput y checkedIpcRecord nunca invocan getters
  let getterCalled = false;
  const getterObj = Object.defineProperty({}, 'normal', {
    enumerable: true,
    get() {
      getterCalled = true;
      return 'boom';
    },
  });
  assert.throws(() => rejectUnsafeIpcInput({ nested: [getterObj] }), /Campo IPC prohibido/);
  assert.equal(getterCalled, false);

  const sym = Symbol('evil');
  const symGetter = Object.defineProperty({}, sym, {
    enumerable: true,
    get() {
      getterCalled = true;
      return 1;
    },
  });
  assert.throws(() => rejectUnsafeIpcInput(symGetter), /Campo IPC prohibido/);
  assert.equal(getterCalled, false);

  const hiddenProp = Object.defineProperty({ ok: 1 }, 'hidden', { value: 2, enumerable: false });
  assert.throws(() => checkedIpcRecord(hiddenProp, ['ok', 'hidden']), /no permitido/);
  assert.deepEqual(checkedIpcRecord({ ok: 1 }, ['ok', 'opt']), { ok: 1 });

  // 2) redactIpcPaths redacta rutas Windows, UNC, NT, file:// y POSIX preservando etiquetas
  const raw =
    '[visual-studio:unsafe-project-root] [untrusted-rejected] forja://internal/helper ' +
    'win="C:\\Users\\Alice\\state.json" unc=\\\\srv\\share\\a.txt nt=\\??\\C:\\secret\\b.txt ' +
    'uri=file:///C:/Users/Alice/c.json posix=/home/alice/d.txt sys=/etc/passwd';
  const redacted = redactIpcPaths(raw);
  assert.match(redacted, /\[visual-studio:unsafe-project-root\]/);
  assert.match(redacted, /\[untrusted-rejected\]/);
  assert.match(redacted, /forja:\/\/internal\/helper/);
  for (const leak of ['Alice', 'srv', 'share', 'secret', 'alice', '/etc/passwd', 'file:///']) {
    assert.equal(redacted.includes(leak), false, `no debe filtrar ${leak}: ${redacted}`);
  }

  // 3) sanitizeIpcError preserva clase y .code incluso con message readonly configurable
  const customErr = new DiagnosticsPortableError('unsafe-source', 'Error en C:\\Users\\Secret\\x.json');
  Object.defineProperty(customErr, 'message', {
    value: 'Error en C:\\Users\\Secret\\x.json',
    writable: false,
    configurable: true,
  });
  const sanitized = sanitizeIpcError(customErr, 'fallback');
  assert.equal(sanitized, customErr);
  assert.ok(sanitized instanceof DiagnosticsPortableError);
  assert.equal((sanitized as DiagnosticsPortableError).code, 'unsafe-source');
  assert.equal(sanitized.message.includes('Secret'), false);

  const fallback = sanitizeIpcError('string-error', 'Mensaje seguro por defecto');
  assert.ok(fallback instanceof Error);
  assert.equal(fallback.message, 'Mensaje seguro por defecto');

  // 4) maskIpcPath y assertSafeIpcLocalPath
  assert.equal(maskIpcPath('C:\\ruta\\larga\\archivo.json'), 'archivo.json');
  assert.equal(maskIpcPath(''), '');
  assert.equal(assertSafeIpcLocalPath(resolve('.'), 'cwd'), resolve('.'));
  assert.equal(
    assertSafeIpcLocalPath(join(resolve('.'), 'ola3-portable.json'), 'outputPath'),
    join(resolve('.'), 'ola3-portable.json'),
  );
  for (const bad of [
    '',
    '   ',
    'relativa/a.json',
    'a\0b.json',
    '\\\\servidor\\recurso\\a.json',
    '//servidor/recurso/a.json',
    '\\\\?\\C:\\a.json',
    '\\??\\C:\\a.json',
    '\\Device\\HarddiskVolume1\\a.json',
    '//?/C:/a.json',
    '/??/C:/a.json',
    '/Device/HarddiskVolume1/a.json',
    `${resolve('.')}${sep}..${sep}escape.json`,
    join(resolve('.'), 'CON'),
    join(resolve('.'), 'nul.txt'),
    join(resolve('.'), 'COM1.json'),
    join(resolve('.'), 'LPT9'),
  ]) {
    assert.throws(() => assertSafeIpcLocalPath(bad, 'ruta'), Error, `debe rechazar: ${bad}`);
  }
});

test('S-9b handlers legados y faltantes: deliverables, collaboration, context-memory, diagnostics/support y registro IPC', async t => {
  const root = tempWorkspace(t, 'ola2-ipc-handlers-');
  const dataRoot = join(root, 'data');
  const projectRoot = join(root, 'proj');
  const exportDir = join(root, 'exports');
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(projectRoot, { recursive: true });
  mkdirSync(exportDir, { recursive: true });

  const projects = [{ id: 'p1', name: 'Proyecto 1', root: projectRoot }];

  // Diagnostics & Support handlers: assertSafeIpcLocalPath con códigos propios
  const diagHandler = createDiagnosticsPortableHandler(new DiagnosticsPortableService(dataRoot));
  const supHandler = createSupportBundleHandler(new SupportBundleService(dataRoot));
  for (const badPath of ['\\\\srv\\share\\x.json', '\\??\\C:\\x.json', 'relativa.json', join(exportDir, 'CON.json')]) {
    await assert.rejects(
      () => diagHandler('exportPortableBundle', { projectId: 'p1', projectName: 'P1', outputPath: badPath }),
      (err: unknown) => err instanceof DiagnosticsPortableError && err.code === 'invalid-input',
    );
    await assert.rejects(
      () => diagHandler('runIntegrationDiagnostics', { repoRoot: badPath }),
      (err: unknown) => err instanceof DiagnosticsPortableError && err.code === 'invalid-input',
    );
    await assert.rejects(
      () => supHandler('previewSupportBundle', { outputPath: badPath }),
      (err: unknown) => err instanceof SupportBundleError && err.code === 'invalid-input',
    );
  }

  // ArtifactRegistry: enmascara registryPath sin mutar servicio
  const artService = new ArtifactRegistryService(dataRoot);
  const artHandler = createArtifactRegistryHandler(artService, id => (id === 'p1' ? projectRoot : null));
  const artSnap = await artHandler('getSnapshot', undefined) as { registryPath: string };
  assert.equal(artSnap.registryPath, 'registry-v1.json');
  assert.ok((await artService.getSnapshot()).registryPath.includes(dataRoot));

  // Cargar módulos que importan 'electron' bajo el hook
  const { desktopChannels } = await import('../../apps/desktop/src/desktop-api.ts');
  const { registerLienzo } = await import('../../apps/desktop/src/main/governance/lienzo.ts');
  const { LienzoService } = await import('../../packages/core/src/lienzo-service.ts');
  const { registerDeliverables } = await import('../../apps/desktop/src/main/governance/deliverables.ts');
  const { registerCollaboration } = await import('../../apps/desktop/src/main/governance/collaboration.ts');
  const { registerContextMemory } = await import('../../apps/desktop/src/main/context-memory.ts');
  const { registerArconteHub } = await import('../../apps/desktop/src/main/governance/arconte-hub.ts');
  const { registerContinuity } = await import('../../apps/desktop/src/main/governance/continuity.ts');
  const { registerPreferences } = await import('../../apps/desktop/src/main/governance/preferences.ts');
  const { registerProfilesSecurity } = await import('../../apps/desktop/src/main/governance/profiles-security.ts');
  const { registerQaFactory } = await import('../../apps/desktop/src/main/governance/qa-factory.ts');
  const { registerTeamExecution } = await import('../../apps/desktop/src/main/governance/team-execution.ts');
  const { registerApiWorkers } = await import('../../apps/desktop/src/main/governance/api-workers.ts');
  const { registerWorkQueue } = await import('../../apps/desktop/src/main/governance/work-queue.ts');
  const { registerWorkflowStudio } = await import('../../apps/desktop/src/main/governance/workflow-studio.ts');

  const { ArconteHubService } = await import('../../packages/core/src/arconte-hub-service.ts');
  const { ContinuityBackupService, DesktopRestoreGate } = await import('../../packages/core/src/continuity-backup-service.ts');
  const { PreferencesService } = await import('../../packages/core/src/preferences-service.ts');
  const { ProfilesAndSecurityService } = await import('../../packages/core/src/profiles-and-security-service.ts');
  const { QaFactoryService } = await import('../../packages/core/src/qa-factory-service.ts');
  const { TeamExecutionService } = await import('../../packages/core/src/team-execution-service.ts');
  const { ApiConnectionService } = await import('../../packages/core/src/api-connection-service.ts');

  const deliverables = new DeliverablesService(dataRoot, { getProjects: () => projects });
  const workflowStudio = new WorkflowStudioService(dataRoot, { getProjects: () => projects });
  const collaboration = new CollaborationService(dataRoot, {
    getProjects: () => projects,
    workflowStudio,
    getTaskSessionObservedAt: async () => null,
    mcpBridgesSrcDir: resolve('packages', 'mcp-bridges', 'src'),
  });
  const createdDeliv = await deliverables.createDeliverable({
    projectId: 'p1',
    title: 'Entrega',
    relativePath: 'nota.md',
    content: '# Hola\n',
    provenance: { kind: 'user-authored', agentId: null, model: null, sourceRunId: null, sourceNote: 'test', authority: 'local-authored' },
  });

  registerDeliverables(() => {}, deliverables, collaboration);
  registerCollaboration(() => {}, collaboration);
  registerContextMemory(dataRoot, () => {});
  registerArconteHub(() => {}, new ArconteHubService(dataRoot, { getProjects: () => projects, getTasks: () => [], getWorkflows: async () => [] }));
  registerContinuity(() => {}, new DesktopRestoreGate(new ContinuityBackupService(dataRoot), () => undefined, () => {}));
  registerPreferences(() => {}, new PreferencesService(dataRoot), dataRoot);
  registerProfilesSecurity(() => {}, new ProfilesAndSecurityService(dataRoot));
  registerQaFactory(() => {}, new QaFactoryService(dataRoot));
  registerTeamExecution(() => {}, new TeamExecutionService(dataRoot, { getProjects: () => projects, getTasks: () => [] }), () => projects);
  registerApiWorkers(
    () => {},
    new ApiConnectionService(dataRoot, {
      cipher: { isAvailable: () => false, encrypt: s => Buffer.from(s), decrypt: b => b.toString('utf8') },
    }),
    new TeamTemplateService(dataRoot),
  );
  registerWorkQueue(() => {}, new WorkQueueService(dataRoot));
  registerWorkflowStudio(() => {}, workflowStudio);
  registerLienzo(
    () => {},
    new LienzoService(dataRoot),
    () => ['p1'],
    undefined,
    async (_event, input) => {
      if (input === 'leak') throw new Error('Error en C:\\Users\\secreto-lienzo\\img.png');
      return { canceled: true, asset: null } as never;
    },
    {
      openScene: async () => { throw new Error('Fallo en /home/secreto-lienzo/scene.blend'); },
      renderFrame: async () => null as never,
      cancelRender: async () => false,
      closeScene: async () => false,
      importFrame: async () => null as never,
      dispose: () => {},
    } as never,
  );

  // registerLienzo: rechaza getters y __proto__ en pickImage, openIsolatedPreview y blender, y sanitiza errores
  const lienzoCall = electronHandlers.get(desktopChannels.lienzo)!;
  assert.ok(lienzoCall);
  for (const m of ['pickImage', 'openIsolatedPreview', 'openBlenderScene', 'renderBlenderFrame', 'cancelBlenderRender', 'closeBlenderScene', 'importBlenderFrame']) {
    let lienzoGetterTouched = false;
    const evilLienzo = Object.defineProperty({}, 'projectId', {
      enumerable: true,
      get() { lienzoGetterTouched = true; return 'p1'; },
    });
    await assert.rejects(() => lienzoCall({}, m, evilLienzo), /Campo IPC prohibido/);
    assert.equal(lienzoGetterTouched, false);
    await assert.rejects(() => lienzoCall({}, m, JSON.parse('{"__proto__":{"polluted":true}}')), /Campo IPC prohibido/);
  }
  await assert.rejects(() => lienzoCall({}, 'pickImage', 'leak'), (err: unknown) => err instanceof Error && !/secreto-lienzo/.test(err.message));
  await assert.rejects(() => lienzoCall({}, 'openBlenderScene', 'p1'), (err: unknown) => err instanceof Error && !/secreto-lienzo/.test(err.message));

  // Deliverables: masks statePath & snapshotPath without mutating service; rejects projectRoot on all methods
  const delivCall = (method: unknown, input?: unknown) => electronHandlers.get(desktopChannels.deliverables)!({}, method, input);
  const delivSnap = await delivCall('getSnapshot') as { statePath: string; deliverables: Array<{ versions: Array<{ snapshotPath: string }> }> };
  assert.equal(delivSnap.statePath, 'deliverables-v1.json');
  assert.equal(delivSnap.deliverables[0]!.versions[0]!.snapshotPath, 'v1.txt');
  const realServiceSnap = await deliverables.getSnapshot();
  assert.ok(realServiceSnap.statePath.includes(dataRoot), 'no debe mutar el estado interno del servicio');
  const readRes = await delivCall('readDeliverableContent', createdDeliv.deliverable.id) as { deliverable: { versions: Array<{ snapshotPath: string }> } };
  assert.equal(readRes.deliverable.versions[0]!.snapshotPath, 'v1.txt');
  for (const m of ['getSnapshot', 'readDeliverableContent', 'linkWatchedSource', 'checkWatchedSources', 'recordOutcome']) {
    await assert.rejects(() => delivCall(m, { projectRoot: 'C:\\evil' }), /unsafe-project-root/);
  }

  // Collaboration: masks statePath & scriptPath while keeping bridgesDir; validates inspectMcpBridges
  const collabCall = (method: unknown, input?: unknown) => electronHandlers.get(desktopChannels.collaboration)!({}, method, input);
  const collabSnap = await collabCall('getSnapshot') as { statePath: string };
  assert.equal(collabSnap.statePath, 'collaboration-v1.json');
  const mcpInfo = await collabCall('inspectMcpBridges', projectRoot) as { bridgesDir: string; servers: Array<{ scriptPath: string }> };
  assert.equal(mcpInfo.bridgesDir, resolve('packages', 'mcp-bridges', 'src'));
  for (const srv of mcpInfo.servers) {
    assert.equal(/[\\/]/.test(srv.scriptPath), false, `scriptPath debe enmascararse: ${srv.scriptPath}`);
  }
  await assert.rejects(() => collabCall('inspectMcpBridges', '\\\\srv\\share'), Error);
  await assert.rejects(() => collabCall('inspectMcpBridges', { projectRoot: '\\??\\C:\\evil' }), Error);

  // ContextMemory: validates payload.projects and rejects getters / __proto__
  const cmCall = (method: unknown, input?: unknown) => electronHandlers.get(desktopChannels.contextMemory)!({}, method, input);
  for (const badRoot of ['\\\\srv\\share', '\\??\\C:\\x', 'relative/path', `${root}${sep}..${sep}escape`]) {
    await assert.rejects(
      () => cmCall('importIncremental', { projects: [{ id: 'p1', name: 'P1', root: badRoot }] }),
      (err: unknown) => err instanceof ContextMemoryError && err.code === 'invalid-input',
    );
  }
  await assert.rejects(
    () => cmCall('search', JSON.parse('{"__proto__":{"x":1}}')),
    (err: unknown) => err instanceof ContextMemoryError && err.code === 'invalid-input',
  );

  // Preferences keeps { path: dataRoot } in openDataRoot
  const prefCall = (method: unknown, input?: unknown) => electronHandlers.get(desktopChannels.preferences)!({}, method, input);
  const openRes = await prefCall('openDataRoot') as { opened: boolean; path: string };
  assert.equal(openRes.opened, true);
  assert.equal(openRes.path, dataRoot);

  // ProfilesSecurity validates repoRoot in runSupplyChainAudit
  const profCall = (method: unknown, input?: unknown) => electronHandlers.get(desktopChannels.profilesSecurity)!({}, method, input);
  await assert.rejects(() => profCall('runSupplyChainAudit', { repoRoot: '\\??\\C:\\evil' }), Error);

  // ApiWorkers validates template recursively against getters/__proto__
  const tplCall = (method: unknown, input?: unknown) => electronHandlers.get(desktopChannels.teamTemplates)!({}, method, input);
  let tplGetterTouched = false;
  const evilTemplate = {
    name: 'Equipo',
    nested: [Object.defineProperty({}, 'x', { enumerable: true, get() { tplGetterTouched = true; return 1; } })],
  };
  await assert.rejects(() => tplCall('save', { template: evilTemplate }), Error);
  assert.equal(tplGetterTouched, false);
  await assert.rejects(() => tplCall('save', { template: JSON.parse('{"__proto__":{"polluted":true}}') }), Error);

  // Todos los canales registrados rechazan __proto__, NonPlain y getter sin invocarlo
  class NonPlain {}
  const registeredChannels: Array<[string, string, string?]> = [
    [desktopChannels.deliverables, 'getSnapshot', 'deliverables-v1.json'],
    [desktopChannels.collaboration, 'getSnapshot', 'collaboration-v1.json'],
    [desktopChannels.arconteHub, 'getSnapshot', 'local-bridge-v1.json'],
    [desktopChannels.continuity, 'getSnapshot'],
    [desktopChannels.profilesSecurity, 'getSnapshot', 'profiles-security-v1.json'],
    [desktopChannels.qaFactory, 'getSnapshot', 'qa-factory-v1.json'],
    [desktopChannels.teamExecution, 'getSnapshot', 'team-runs-v1.json'],
    [desktopChannels.apiConnections, 'getSnapshot'],
    [desktopChannels.teamTemplates, 'getSnapshot'],
    [desktopChannels.workQueue, 'getSnapshot', 'work-queue-v1.json'],
    [desktopChannels.workflowStudio, 'getSnapshot', 'workflow-studio-v1.json'],
  ];
  for (const [channel, method, expectedState] of registeredChannels) {
    const fn = electronHandlers.get(channel)!;
    assert.ok(fn, `canal no registrado: ${channel}`);
    await assert.rejects(() => fn({}, 'metodoInexistente'), Error);
    await assert.rejects(() => fn({}, method, JSON.parse('{"__proto__":{"polluted":true}}')), Error);
    await assert.rejects(() => fn({}, method, new NonPlain()), Error);
    let touched = false;
    const g = Object.defineProperty({}, 'safe', { enumerable: true, get() { touched = true; return 1; } });
    await assert.rejects(() => fn({}, method, g), Error);
    assert.equal(touched, false);
    if (expectedState) {
      const snap = await fn({}, method) as { statePath: string };
      assert.equal(snap.statePath, expectedState, `${channel} debe enmascarar statePath`);
    }
  }
});

test('S-10 SQLite y harness: trusted_schema=OFF, nlink===1, prefijos NT y symlink/SystemRoot', async t => {
  const root = tempWorkspace(t, 'ola2-sqlite-harness-');
  const { createHarnessLeaseChecker } = await import('../../apps/desktop/src/main/governance/project-editor.ts');

  // 1) openTaskDatabase, OrganizationStore, migrate -> trusted_schema === 0
  const taskDbPath = join(root, 'tasks', 'arconte.sqlite');
  mkdirSync(join(root, 'tasks'), { recursive: true });
  const taskDb = openTaskDatabase(taskDbPath);
  try {
    migrate(taskDb);
    assert.equal(taskDb.prepare('PRAGMA trusted_schema').get()?.trusted_schema, 0);
  } finally {
    taskDb.close();
  }

  // Hardlink en DB principal debe rechazarse
  const hardlinkedDb = join(root, 'tasks', 'hardlinked.sqlite');
  linkSync(taskDbPath, hardlinkedDb);
  assert.throws(() => openTaskDatabase(taskDbPath), /not a plain file/);
  unlinkSync(hardlinkedDb);

  // Hardlink en -wal compañero debe rechazarse
  const fakeWal = `${taskDbPath}-wal`;
  const walAlias = join(root, 'tasks', 'wal-alias');
  writeFileSync(fakeWal, 'x');
  linkSync(fakeWal, walAlias);
  assert.throws(() => openTaskDatabase(taskDbPath), /-wal next to the task database is not a plain file/);
  unlinkSync(walAlias);
  unlinkSync(fakeWal);

  const orgDir = join(root, 'org');
  mkdirSync(orgDir, { recursive: true });
  const orgStore = new OrganizationStore(orgDir);
  try {
    assert.equal(orgStore.database.prepare('PRAGMA trusted_schema').get()?.trusted_schema, 0);
  } finally {
    orgStore.close();
  }

  // 2) harness-store: trusted_schema=OFF, backup, retireRestoredLeases, NT prefixes, symlinks
  const harnessPath = harnessDatabasePath(taskDbPath);
  const harnessDb = openHarnessDatabase(harnessPath);
  try {
    assert.equal(harnessDb.prepare('PRAGMA trusted_schema').get()?.trusted_schema, 0);
    const proj = join(root, 'project-ok');
    mkdirSync(proj, { recursive: true });
    const lease = acquireLease(harnessDb, { workspaceId: 'w1', projectRoot: proj, runId: 'r1', agentId: 'codex', ttlMs: 60_000 }, Date.now(), 1);
    assert.equal(lease.workspaceId, 'w1');

    // Prefijos NT rechazados
    for (const nt of ['\\\\?\\C:\\repo', '\\??\\C:\\repo', '\\Device\\HarddiskVolume1\\repo']) {
      assert.throws(() => harnessDatabasePath(nt), /local storage/);
      assert.throws(() => acquireLease(harnessDb, { workspaceId: 'w2', projectRoot: nt, runId: 'r2', agentId: 'codex', ttlMs: 60_000 }, Date.now(), 1), /invalid lease project root/);
    }

    // Symlink/junction en projectRoot rechazado antes de realpathSync
    const linkedProj = join(root, 'linked-proj');
    if (createTestSymlink(t, proj, linkedProj, process.platform === 'win32' ? 'junction' : 'dir')) {
      assert.throws(
        () => acquireLease(harnessDb, { workspaceId: 'w3', projectRoot: linkedProj, runId: 'r3', agentId: 'codex', ttlMs: 60_000 }, Date.now(), 1),
        /invalid lease project root/,
      );
    }

    // createHarnessLeaseChecker: detecta lease activo, devuelve false sin lease y falla cerrado (true) ante hardlink
    const otherProj = join(root, 'project-free');
    mkdirSync(otherProj, { recursive: true });
    const leaseChecker = createHarnessLeaseChecker(join(root, 'tasks'));
    assert.equal(leaseChecker(proj), true);
    assert.equal(leaseChecker(otherProj), false);
    const harnessHardAlias = join(root, 'tasks', 'harness-alias.sqlite');
    linkSync(harnessPath, harnessHardAlias);
    assert.equal(leaseChecker(otherProj), true);
    unlinkSync(harnessHardAlias);
  } finally {
    harnessDb.close();
  }

  const backupPath = join(root, 'tasks', 'harness-backup.sqlite');
  backupHarnessDatabase(harnessPath, backupPath);
  retireRestoredLeases(backupPath, harnessPath);
  const reopenedBackup = new DatabaseSync(backupPath, { readOnly: true });
  try {
    assert.equal(reopenedBackup.prepare("SELECT released FROM workspace_leases WHERE workspaceId='w1'").get()?.released, 1);
  } finally {
    reopenedBackup.close();
  }

  // Validación de SystemRoot en Windows (otro disco o SystemRoot envenenado)
  if (process.platform === 'win32') {
    const prevSysRoot = process.env.SystemRoot;
    try {
      process.env.SystemRoot = '\\??\\C:\\Windows';
      assert.throws(() => openHarnessDatabase(join('Z:', 'no-existe', 'harness-v1.sqlite')), /Invalid SystemRoot|local storage|plain folder/);
    } finally {
      if (prevSysRoot === undefined) delete process.env.SystemRoot;
      else process.env.SystemRoot = prevSysRoot;
    }
  }

  // migrate() en memoria configura trusted_schema = OFF
  const memDb = new DatabaseSync(':memory:');
  try {
    migrate(memDb);
    assert.equal(memDb.prepare('PRAGMA trusted_schema').get()?.trusted_schema, 0);
    memDb.exec(initialSchema.replace(/CREATE [^;]+;/g, '')); // noop check
  } finally {
    memDb.close();
  }
});

test('S-10 diagnostics-portable: sobre v2 con N=32768 y AAD de cabecera + retrocompatibilidad v1 sin AAD', async t => {
  const root = tempWorkspace(t, 'ola2-portable-aad-');
  const dataRoot = join(root, 'data');
  const targetRoot = join(root, 'target');
  const outDir = join(root, 'out');
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(targetRoot, { recursive: true });
  mkdirSync(outDir, { recursive: true });

  const svc = new DiagnosticsPortableService(dataRoot);
  const passphrase = 'frase-portable-v2-segura-2026';
  const v2Path = join(outDir, 'bundle-v2.arconte');
  await svc.exportEncryptedPortableBundle({
    projectId: 'p1',
    projectName: 'Proyecto V2',
    outputPath: v2Path,
    passphrase,
  });

  const v2 = JSON.parse(readFileSync(v2Path, 'utf8'));
  assert.equal(v2.schemaVersion, 2);
  assert.deepEqual(v2.kdfParams, { N: 32768, r: 8, p: 1 });
  assert.equal((await svc.verifyPortableBundle(v2Path, { passphrase })).valid, true);

  // Manipular cualquier campo de cabecera autenticada por AAD debe fallar
  const tamperedHeaderPath = join(outDir, 'tampered-header.arconte');
  const tamperedV2 = structuredClone(v2);
  tamperedV2.bundleSha256 = '0'.repeat(64);
  writeFileSync(tamperedHeaderPath, JSON.stringify(tamperedV2), 'utf8');
  await assert.rejects(
    () => svc.verifyPortableBundle(tamperedHeaderPath, { passphrase }),
    (err: unknown) => err instanceof DiagnosticsPortableError && err.code === 'security-violation',
  );

  // Sobre legado v1 (schemaVersion: 1, N: 16384, sin AAD) debe seguir descifrando e importando
  const plainPath = join(outDir, 'plain.json');
  await svc.exportPortableBundle({ projectId: 'p1', projectName: 'Proyecto V1', outputPath: plainPath });
  const plainBundle = JSON.parse(readFileSync(plainPath, 'utf8'));
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const kdfV1 = { N: 16384, r: 8, p: 1 };
  const key = scryptSync(passphrase, salt, 32, { ...kdfV1, maxmem: 128 * 1024 * 1024 });
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(plainBundle), 'utf8'), cipher.final()]);
  const v1Envelope = {
    format: 'arconte-encrypted-portable-bundle',
    schemaVersion: 1,
    kdf: 'scrypt',
    cipher: 'aes-256-gcm',
    kdfParams: kdfV1,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    authTag: cipher.getAuthTag().toString('base64'),
    bundleSha256: plainBundle.bundleSha256,
    ciphertextSha256: createHash('sha256').update(ciphertext).digest('hex'),
    ciphertext: ciphertext.toString('base64'),
  };
  const v1Path = join(outDir, 'legacy-v1.arconte');
  writeFileSync(v1Path, JSON.stringify(v1Envelope), 'utf8');
  assert.equal((await svc.verifyPortableBundle(v1Path, { passphrase })).valid, true);
  const importedV1 = await svc.importPortableBundle({
    bundlePath: v1Path,
    targetDataRoot: targetRoot,
    passphrase,
    confirmImport: true,
  });
  assert.equal(importedV1.imported, true);
  assert.equal(importedV1.encrypted, true);
});

test('S-10 support-bundle: lstat/nlink en enforceRetentionSync, subdirectorios y lectura verificada por fd', async t => {
  const root = tempWorkspace(t, 'ola2-support-fd-');
  const dataRoot = join(root, 'data');
  const outDir = join(root, 'out');
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(outDir, { recursive: true });

  const svc = new SupportBundleService(dataRoot);
  await svc.recordLog({ level: 'info', source: 'ola2-test', message: 'Entrada inicial' });
  const outPath = join(outDir, 'support.json');
  const preview = await svc.previewSupportBundle({ outputPath: outPath, notes: 'Nota limpia' });
  const exported = await svc.exportSupportBundle({
    previewId: preview.previewId,
    previewSha256: preview.previewSha256,
    userReviewedAndApproved: true,
  });
  assert.equal(exported.bytesWritten > 0, true);

  // Hardlink dentro de traces debe ser rechazado por enforceRetentionSync
  const traceFile = join(svc.tracesDir, 'trace.json');
  const hardAlias = join(root, 'trace-hard-alias.json');
  writeFileSync(traceFile, '{"ok":true}', 'utf8');
  linkSync(traceFile, hardAlias);
  await assert.rejects(
    () => svc.applyRetention(),
    (err: unknown) => err instanceof SupportBundleError && err.code === 'unsafe-path',
  );
  unlinkSync(hardAlias);
  unlinkSync(traceFile);

  // Symlink en subdirectorio de traces debe ser rechazado por checkNoSymlinksInDir recursivo
  const nestedDir = join(svc.tracesDir, 'sub');
  const outsideDir = join(root, 'outside');
  mkdirSync(nestedDir, { recursive: true });
  mkdirSync(outsideDir, { recursive: true });
  const nestedLink = join(nestedDir, 'linked');
  if (createTestSymlink(t, outsideDir, nestedLink, process.platform === 'win32' ? 'junction' : 'dir')) {
    await assert.rejects(
      () => svc.applyRetention(),
      (err: unknown) => err instanceof SupportBundleError && err.code === 'unsafe-path',
    );
  }
});

test('S-10 mcp-bridges: bloquea prefijos NT, hardlinks en ejecutable/llave y symlinks padre en readKeyFile', async t => {
  const root = tempWorkspace(t, 'ola2-mcp-');
  const project = join(root, 'project');
  const outside = join(root, 'outside');
  const binDir = join(root, 'bin');
  mkdirSync(project, { recursive: true });
  mkdirSync(outside, { recursive: true });
  mkdirSync(binDir, { recursive: true });

  // 1) NT prefixes blocked in assertPlainCwd
  for (const nt of ['\\\\?\\C:\\Windows', '\\??\\C:\\Windows', '\\Device\\HarddiskVolume1\\x', '//?/C:/Windows', '/??/C:/Windows', '/Device/HarddiskVolume1/x']) {
    assert.throws(() => assertPlainCwd(nt), /ruta absoluta|UNC|inválidos/i);
  }

  // 2) isSafeExecutableFile / resolveExecutable rejects hardlinked binaries
  const exePath = join(binDir, 'tool.exe');
  const exeAlias = join(outside, 'tool-alias.exe');
  writeFileSync(exePath, 'MZ');
  linkSync(exePath, exeAlias);
  assert.equal(resolveExecutable(undefined, [exePath], []), null);
  unlinkSync(exeAlias);
  assert.equal(resolveExecutable(undefined, [exePath], []), resolve(exePath));

  // 3) workers readKeyFile: rejects NT prefix, hardlinked key file, and symlinked parent dir
  const key = ['sk', 'ola2', 'test', 'canary', '9999'].join('-');
  const keyFile = join(outside, 'key.txt');
  writeFileSync(keyFile, key + '\n');
  const baseEnv = {
    ARCONTE_WORKER_BASE_URL: 'https://api.example.invalid/v1',
    ARCONTE_WORKER_API_KEY_FILE: keyFile,
  };
  assert.equal(readWorkerConfig(baseEnv, project).key, key);

  assert.throws(
    () => readWorkerConfig({ ...baseEnv, ARCONTE_WORKER_API_KEY_FILE: '\\??\\' + keyFile }, project),
    /ARCONTE_WORKER_API_KEY_FILE/,
  );

  const keyAlias = join(binDir, 'key-alias.txt');
  linkSync(keyFile, keyAlias);
  assert.throws(() => readWorkerConfig(baseEnv, project), /ARCONTE_WORKER_API_KEY_FILE/);
  unlinkSync(keyAlias);

  const linkedParent = join(root, 'linked-keys');
  if (createTestSymlink(t, outside, linkedParent, process.platform === 'win32' ? 'junction' : 'dir')) {
    assert.throws(
      () => readWorkerConfig({ ...baseEnv, ARCONTE_WORKER_API_KEY_FILE: join(linkedParent, 'key.txt') }, project),
      /ARCONTE_WORKER_API_KEY_FILE/,
    );
  }
});

test('Q-4 project-sources: caché por stat de ACP/SQLite e invalidación y resolveKnownProjectsAsync', async t => {
  const root = tempWorkspace(t, 'ola2-project-sources-');
  const dataRoot = join(root, 'data');
  const acpDir = join(dataRoot, 'acp');
  mkdirSync(acpDir, { recursive: true });
  const acpPath = join(acpDir, 'workspace-v1.json');
  const projA = join(root, 'proj-a');
  const projB = join(root, 'proj-b');
  mkdirSync(projA, { recursive: true });
  mkdirSync(projB, { recursive: true });

  writeFileSync(
    acpPath,
    JSON.stringify({
      format: 'arconte-acp-workspace',
      version: 1,
      tasks: [],
      projects: [{ id: 'a', name: 'Alpha', root: projA, createdAt: '2026-12-07T00:00:00Z', requestedModel: null, confirmedModel: null, agentVersion: null, executablePath: null, preferences: {} }],
    }),
  );

  const sync1 = resolveKnownProjects(dataRoot);
  const async1 = await resolveKnownProjectsAsync(dataRoot);
  assert.deepEqual(sync1, [{ id: 'a', name: 'Alpha', root: projA }]);
  assert.deepEqual(async1, sync1);
  assert.deepEqual(resolveKnownProjects(dataRoot, { includeRegistry: true }),
    [{ id: 'a', name: 'Alpha', root: projA, registry: 'workspace' }]);
  assert.deepEqual(resolveKnownProjects(dataRoot), sync1);

  // Mutar retorno no debe contaminar caché
  sync1[0]!.name = 'Mutado';
  assert.equal(resolveKnownProjects(dataRoot)[0]!.name, 'Alpha');

  // Actualizar workspace-v1.json (cambio de tamaño y mtime) invalida caché
  writeFileSync(
    acpPath,
    JSON.stringify({
      format: 'arconte-acp-workspace',
      version: 1,
      tasks: [],
      projects: [
        { id: 'a', name: 'Alpha', root: projA, createdAt: '2026-12-07T00:00:00Z', requestedModel: null, confirmedModel: null, agentVersion: null, executablePath: null, preferences: {} },
        { id: 'b', name: 'Beta', root: projB, createdAt: '2026-12-07T00:00:00Z', requestedModel: null, confirmedModel: null, agentVersion: null, executablePath: null, preferences: {} },
      ],
    }),
  );
  const future = new Date(Date.now() + 5_000);
  utimesSync(acpPath, future, future);

  const async2 = await resolveKnownProjectsAsync(dataRoot);
  assert.deepEqual(async2.map(p => p.id), ['a', 'b']);

  // Reemplazo atómico rápido con exactamente la misma longitud en bytes debe invalidar caché (ino/ctimeNs)
  const sameLenPayload1 = JSON.stringify({
    format: 'arconte-acp-workspace',
    version: 1,
    tasks: [],
    projects: [{ id: 'a', name: 'Alpha', root: projA, createdAt: '2026-12-07T00:00:00Z', requestedModel: null, confirmedModel: null, agentVersion: null, executablePath: null, preferences: {} }],
  });
  const sameLenPayload2 = JSON.stringify({
    format: 'arconte-acp-workspace',
    version: 1,
    tasks: [],
    projects: [{ id: 'g', name: 'Gamma', root: projA, createdAt: '2026-12-07T00:00:00Z', requestedModel: null, confirmedModel: null, agentVersion: null, executablePath: null, preferences: {} }],
  });
  assert.equal(Buffer.byteLength(sameLenPayload1), Buffer.byteLength(sameLenPayload2));

  const fixedTime = new Date(Date.now() + 10_000);
  writeFileSync(acpPath, sameLenPayload1);
  utimesSync(acpPath, fixedTime, fixedTime);
  assert.deepEqual(resolveKnownProjects(dataRoot).map(p => p.id), ['a']);

  const tmpAcpPath = join(acpDir, 'workspace-v1.json.tmp');
  writeFileSync(tmpAcpPath, sameLenPayload2);
  utimesSync(tmpAcpPath, fixedTime, fixedTime);
  renameSync(tmpAcpPath, acpPath);
  assert.deepEqual(resolveKnownProjects(dataRoot).map(p => p.id), ['g']);
  assert.deepEqual((await resolveKnownProjectsAsync(dataRoot)).map(p => p.id), ['g']);
});
