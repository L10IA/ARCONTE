import { createTestSymlink } from '../fixtures/symlink-helpers.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { devNull, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  ContextMemoryError,
  importedMemoryAuthority,
  type ContextMemoryApi,
} from '../../packages/contracts/src/context-memory.ts';
import { ContextMemoryService } from '../../packages/core/src/context-memory-service.ts';
import { desktopChannels } from '../../apps/desktop/src/desktop-api.ts';

const at = (minute: number): string => new Date(Date.UTC(2026, 10, 20, 12, minute, 0)).toISOString();
const jsonl = (rows: unknown[]): string => rows.map(row => JSON.stringify(row) + '\n').join('');

function cleanGitEnv(homeDir: string): NodeJS.ProcessEnv {
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))),
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : devNull,
    GIT_CONFIG_NOSYSTEM: '1',
    HOME: homeDir,
    XDG_CONFIG_HOME: homeDir,
  };
}

function runGit(repoDir: string, homeDir: string, args: string[]): string {
  return execFileSync('git', ['-C', repoDir, ...args], {
    cwd: dirname(repoDir),
    env: cleanGitEnv(homeDir),
    shell: false,
    windowsHide: true,
    encoding: 'utf8',
  }).trim();
}

function initGitRepo(repoDir: string, homeDir: string, files: Record<string, string>, message = 'Commit inicial'): string {
  mkdirSync(repoDir, { recursive: true });
  runGit(repoDir, homeDir, ['init', '-q']);
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = join(repoDir, relPath);
    mkdirSync(dirname(absPath), { recursive: true });
    writeFileSync(absPath, content, 'utf8');
  }
  runGit(repoDir, homeDir, ['add', '--', ...Object.keys(files)]);
  runGit(repoDir, homeDir, [
    '-c', 'user.name=Prueba',
    '-c', 'user.email=prueba@localhost',
    '-c', 'commit.gpgsign=false',
    '-c', `core.hooksPath=${join(homeDir, 'no-hooks')}`,
    'commit', '-qm', message,
  ]);
  return runGit(repoDir, homeDir, ['rev-parse', 'HEAD']);
}

function createWorkspace(t: TestContext) {
  const root = resolve(tmpdir());
  const base = mkdtempSync(join(root, 'arconte-e23-e26-'));
  t.after(() => {
    assert.equal(dirname(resolve(base)), root);
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const dataRoot = join(base, 'data');
  const homeDir = join(base, 'home');
  const repoDir = join(base, 'repo');
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(repoDir, { recursive: true });
  return { base, dataRoot, homeDir, repoDir };
}

test('E2-3: verifies implemented-verified vs proposed-unverified vs unverified against real Git repository', async t => {
  const { base, dataRoot, homeDir, repoDir } = createWorkspace(t);
  const head = initGitRepo(repoDir, homeDir, {
    'src/engine.ts': 'export function syncEntries() { return "estado-local"; }\n',
  });
  writeFileSync(join(repoDir, 'src', 'uncommitted.ts'), 'export const draftFlag = true;\n', 'utf8');

  const claudeSource = join(base, 'claude-e23.jsonl');
  writeFileSync(
    claudeSource,
    jsonl([
      {
        type: 'assistant',
        uuid: 'm1',
        sessionId: 'sess-e23',
        cwd: repoDir,
        timestamp: at(1),
        message: { role: 'assistant', content: 'Se implementó `syncEntries` en `src/engine.ts`.' },
      },
      {
        type: 'assistant',
        uuid: 'm2',
        sessionId: 'sess-e23',
        cwd: repoDir,
        timestamp: at(2),
        message: { role: 'assistant', content: 'Se implementó `draftFlag` en `src/uncommitted.ts`.' },
      },
      {
        type: 'assistant',
        uuid: 'm3',
        sessionId: 'sess-e23',
        cwd: repoDir,
        timestamp: at(3),
        message: { role: 'assistant', content: 'Se implementó `missingFn` en `src/missing.ts`.' },
      },
      {
        type: 'assistant',
        uuid: 'm4',
        sessionId: 'sess-e23',
        cwd: repoDir,
        timestamp: at(4),
        message: { role: 'assistant', content: 'Propongo agregar métricas en `src/engine.ts` en una siguiente etapa.' },
      },
      {
        type: 'assistant',
        uuid: 'm5',
        sessionId: 'sess-e23',
        cwd: repoDir,
        timestamp: at(5),
        message: { role: 'assistant', content: 'No se implementó `syncEntries` en `src/engine.ts` todavía.' },
      },
    ]),
    'utf8',
  );

  const service = new ContextMemoryService(dataRoot, {
    claudeRoot: null,
    codexRoot: null,
    antigravityRoot: null,
    projects: [{ id: 'proj-e23', name: 'Repo', root: repoDir }],
  });
  service.importIncremental({ sources: [{ provider: 'claude-code', filePath: claudeSource }] });

  const summary = await service.getVerifiedResumeSummary('proj-e23');
  const byLine = new Map(summary.implementedFacts.map(item => [item.citation.lineNumber, item]));

  const verified = byLine.get(1);
  assert.ok(verified);
  assert.equal(verified.claimStatus, 'implemented-verified');
  assert.equal(verified.verification?.status, 'supported');
  assert.deepEqual(verified.verification?.files, [
    { path: 'src/engine.ts', exists: true, literals: ['syncEntries'], matched: ['syncEntries'], commit: head },
  ]);

  const uncommitted = byLine.get(2);
  assert.ok(uncommitted);
  assert.equal(uncommitted.claimStatus, 'unverified');
  assert.equal(uncommitted.verification?.status, 'unsupported');
  assert.equal(uncommitted.verification?.files[0]?.exists, true);
  assert.equal(uncommitted.verification?.files[0]?.commit, null);

  const missing = byLine.get(3);
  assert.ok(missing);
  assert.equal(missing.claimStatus, 'unverified');
  assert.equal(missing.verification?.status, 'unsupported');
  assert.equal(missing.verification?.files[0]?.exists, false);

  assert.equal(summary.proposals.length, 1);
  assert.equal(summary.proposals[0]?.claimStatus, 'proposed-unverified');
  assert.equal(summary.openItems.length, 1);
  assert.equal(summary.openItems[0]?.kind, 'proposal');
  assert.equal(summary.openItems[0]?.claimStatus, 'proposed-unverified');

  const searchSupported = await service.searchWithEvidence({ projectId: 'proj-e23', query: 'syncEntries' });
  const verifiedHit = searchSupported.hits.find(hit => hit.lineNumber === 1);
  const negatedHit = searchSupported.hits.find(hit => hit.lineNumber === 5);
  assert.equal(verifiedHit?.claimStatus, 'implemented-verified');
  assert.equal(verifiedHit?.verification?.status, 'supported');
  assert.equal(negatedHit?.claimStatus, 'proposed-unverified');

  const searchProposal = await service.searchWithEvidence({ projectId: 'proj-e23', query: 'métricas' });
  assert.equal(searchProposal.hits[0]?.claimStatus, 'proposed-unverified');
});

test('E2-3: rejects path traversal, 8.3 aliases, device/UNC paths, sensitive paths, symlinks, and non-toplevel repos', async t => {
  const { base, dataRoot, homeDir, repoDir } = createWorkspace(t);
  initGitRepo(repoDir, homeDir, { 'src/safe.ts': 'export const ok = true;\n' });

  const outsideDir = join(base, 'outside');
  mkdirSync(outsideDir, { recursive: true });
  writeFileSync(join(outsideDir, 'secret.ts'), 'export const ok = true;\n', 'utf8');
  writeFileSync(join(repoDir, '.env'), 'API_KEY=dummy\n', 'utf8');
  mkdirSync(join(repoDir, 'secrets'), { recursive: true });
  writeFileSync(join(repoDir, 'secrets', 'cert.pem'), 'PUBLIC\n', 'utf8');
  mkdirSync(join(repoDir, '.ssh'), { recursive: true });
  writeFileSync(join(repoDir, '.ssh', 'id_rsa'), 'KEY\n', 'utf8');

  const unsafeClaims = [
    'Se implementó `ok` en `../outside/secret.ts`.',
    'Se implementó `ok` en `src/../../outside/secret.ts`.',
    'Se implementó `ok` en `GIT~1/config`.',
    'Se implementó `ok` en `SRC~1/safe.ts`.',
    'Se implementó `ok` en `\\\\.\\C:\\outside\\secret.ts`.',
    'Se implementó `ok` en `//server/share/secret.ts`.',
    'Se implementó `ok` en `\\??\\C:\\outside\\secret.ts`.',
    'Se implementó `ok` en `/Device/HarddiskVolume1/secret.ts`.',
    'Se implementó `ok` en `CON.ts`.',
    'Se implementó `ok` en `src/safe.ts:stream`.',
    'Se implementó `ok` en `.git/config`.',
    'Se implementó `API_KEY` en `./.env`.',
    'Se implementó `PUBLIC` en `secrets/cert.pem`.',
    'Se implementó `KEY` en `.ssh/id_rsa`.',
  ];

  const source = join(base, 'unsafe-paths.jsonl');
  writeFileSync(
    source,
    jsonl(
      unsafeClaims.map((claim, idx) => ({
        type: 'assistant',
        uuid: `u-${idx}`,
        sessionId: 'sess-unsafe',
        cwd: repoDir,
        timestamp: at(idx),
        message: { role: 'assistant', content: claim },
      })),
    ),
    'utf8',
  );

  const service = new ContextMemoryService(dataRoot, {
    claudeRoot: null,
    codexRoot: null,
    antigravityRoot: null,
    projects: [
      { id: 'proj-unsafe', name: 'Unsafe', root: repoDir },
      { id: 'proj-sub', name: 'Subdir', root: join(repoDir, 'src') },
    ],
  });
  service.importIncremental({ sources: [{ provider: 'claude-code', filePath: source }] });

  const summary = await service.getVerifiedResumeSummary('proj-unsafe');
  assert.equal(summary.implementedFacts.length, unsafeClaims.length);
  for (const item of summary.implementedFacts) {
    assert.equal(item.verification?.status, 'unverifiable', `Expected unverifiable for: ${item.text}`);
    assert.equal(item.claimStatus, 'unverified');
  }

  // Symlink / junction escape inside the repo must also remain unverifiable.
  const linkedSource = join(base, 'linked-claim.jsonl');
  writeFileSync(
    linkedSource,
    jsonl([
      {
        type: 'assistant',
        uuid: 'link-1',
        sessionId: 'sess-link',
        cwd: repoDir,
        timestamp: at(30),
        message: { role: 'assistant', content: 'Se implementó `ok` en `linked-out/secret.ts`.' },
      },
    ]),
    'utf8',
  );
  await t.test('rejects symlink/junction inside repository', linkTest => {
    const linkPath = join(repoDir, 'linked-out');
    if (!createTestSymlink(linkTest, outsideDir, linkPath, 'junction')) return;
    service.importIncremental({ sources: [{ provider: 'claude-code', filePath: linkedSource }] });
  });
  const afterLink = await service.getVerifiedResumeSummary('proj-unsafe');
  const linkedItem = afterLink.implementedFacts.find(item => item.text.includes('linked-out/secret.ts'));
  if (linkedItem) {
    assert.equal(linkedItem.verification?.status, 'unverifiable');
    assert.equal(linkedItem.claimStatus, 'unverified');
  }

  // Subdirectory project root that is not git toplevel is rejected cleanly.
  const subSource = join(base, 'sub-claim.jsonl');
  writeFileSync(
    subSource,
    jsonl([
      {
        type: 'assistant',
        uuid: 'sub-1',
        sessionId: 'sess-sub',
        cwd: join(repoDir, 'src'),
        timestamp: at(31),
        message: { role: 'assistant', content: 'Se implementó `ok` en `safe.ts`.' },
      },
    ]),
    'utf8',
  );
  service.importIncremental({ sources: [{ provider: 'claude-code', filePath: subSource }] });
  const subSummary = await service.getVerifiedResumeSummary('proj-sub');
  assert.equal(subSummary.implementedFacts[0]?.verification?.status, 'unverifiable');

  // Static safety check on context-memory-verifier.ts
  const verifierSrc = readFileSync(
    resolve(import.meta.dirname, '../../packages/core/src/context-memory-verifier.ts'),
    'utf8',
  );
  assert.match(verifierSrc, /realpathSync\.native/);
  assert.match(verifierSrc, /execFile/);
  assert.match(verifierSrc, /shell:\s*false/);
  assert.match(verifierSrc, /--no-pager/);
  assert.match(verifierSrc, /timeout:\s*5000/);
  assert.match(verifierSrc, /maxBuffer:\s*8192/);
  assert.doesNotMatch(verifierSrc, /\bexecSync\b|\bexec\s*\(/);
  assert.doesNotMatch(verifierSrc, /shell:\s*true/);
});

test('E2-6: listProjectDecisions builds chronological timeline with citations, source IDs, and verification statuses', async t => {
  const { base, dataRoot, homeDir, repoDir } = createWorkspace(t);
  const commit = initGitRepo(repoDir, homeDir, {
    'src/storage.ts': 'export function writeAtomicState() { return true; }\n',
  });

  const claudeSource = join(base, 'claude-decisions.jsonl');
  writeFileSync(
    claudeSource,
    jsonl([
      {
        type: 'assistant',
        uuid: 'c-dec-1',
        sessionId: 'sess-c-dec',
        cwd: repoDir,
        timestamp: at(10),
        message: { role: 'assistant', content: 'Decidimos conservar `writeAtomicState` en `src/storage.ts`.' },
      },
      {
        type: 'assistant',
        uuid: 'c-dec-2',
        sessionId: 'sess-c-dec',
        cwd: repoDir,
        timestamp: at(25),
        message: { role: 'assistant', content: 'Decidimos proponer compresión gzip más adelante.' },
      },
    ]),
    'utf8',
  );

  const codexSource = join(base, 'codex-decisions.jsonl');
  writeFileSync(
    codexSource,
    jsonl([
      {
        type: 'session_meta',
        payload: { id: 'sess-x-dec', cwd: repoDir, timestamp: at(15) },
      },
      {
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          id: 'x-dec-1',
          timestamp: at(18),
          content: [{ type: 'output_text', text: 'We agreed to use local JSON stores without external DB.' }],
        },
      },
    ]),
    'utf8',
  );

  const service = new ContextMemoryService(dataRoot, {
    claudeRoot: null,
    codexRoot: null,
    antigravityRoot: null,
    projects: [{ id: 'proj-dec', name: 'Decisions', root: repoDir }],
  });
  service.importIncremental({
    sources: [
      { provider: 'claude-code', filePath: claudeSource },
      { provider: 'codex', filePath: codexSource },
    ],
  });

  const history = await service.listProjectDecisions('proj-dec');
  assert.equal(history.projectId, 'proj-dec');
  assert.equal(history.authority, importedMemoryAuthority);
  assert.deepEqual(
    history.decisions.map(item => item.citation.timestamp),
    [at(25), at(18), at(10)],
  );

  const [newest, middle, oldest] = history.decisions;
  assert.equal(newest?.verificationStatus, 'proposed-unverified');
  assert.equal(newest?.citation.conversationKey, 'claude-code:sess-c-dec');
  assert.equal(newest?.citation.messageKey, 'claude-code:sess-c-dec:id:c-dec-2');
  assert.equal(newest?.citation.lineNumber, 2);

  assert.equal(middle?.verificationStatus, 'unverified');
  assert.equal(middle?.citation.conversationKey, 'codex:sess-x-dec');
  assert.equal(middle?.citation.messageKey, 'codex:sess-x-dec:id:x-dec-1');

  assert.equal(oldest?.verificationStatus, 'implemented-verified');
  assert.equal(oldest?.verification?.status, 'supported');
  assert.equal(oldest?.verification?.files[0]?.commit, commit);

  // Optional verify: false omits Git evidence checks while preserving chronology & citations.
  const unverifiedOnly = await service.listProjectDecisions('proj-dec', { verify: false });
  assert.equal(unverifiedOnly.decisions.length, 3);
  assert.ok(unverifiedOnly.decisions.every(item => item.verification === undefined));
  assert.equal(unverifiedOnly.decisions[0]?.verificationStatus, 'proposed-unverified');
  assert.equal(unverifiedOnly.decisions[2]?.verificationStatus, 'unverified');

  // Contract check + invalid input rejection.
  const api: ContextMemoryApi = {
    getSnapshot: async () => service.getSnapshot(),
    importIncremental: async input => service.importIncremental(input),
    search: query => service.searchWithEvidence(query),
    reassignConversation: async input => service.reassignConversation(input),
    getResumeSummary: projectId => service.getVerifiedResumeSummary(projectId),
    listProjectDecisions: (projectId, options) => service.listProjectDecisions(projectId, options),
  };
  assert.equal((await api.listProjectDecisions('proj-dec')).decisions.length, 3);
  await assert.rejects(
    () => service.listProjectDecisions('   '),
    (err: unknown) => err instanceof ContextMemoryError && err.code === 'invalid-input',
  );
});

test('E2-6 IPC & UI: assertSender guards listProjectDecisions and React timeline renders accessible decision statuses', async t => {
  const { base, dataRoot, homeDir, repoDir } = createWorkspace(t);
  initGitRepo(repoDir, homeDir, { 'src/app.ts': 'export const ready = true;\n' });

  const prevClaudeRoot = process.env.ARCONTE_CLAUDE_MEMORY_ROOT;
  const prevCodexRoot = process.env.ARCONTE_CODEX_MEMORY_ROOT;
  process.env.ARCONTE_CLAUDE_MEMORY_ROOT = 'none';
  process.env.ARCONTE_CODEX_MEMORY_ROOT = 'none';
  t.after(() => {
    if (prevClaudeRoot === undefined) delete process.env.ARCONTE_CLAUDE_MEMORY_ROOT;
    else process.env.ARCONTE_CLAUDE_MEMORY_ROOT = prevClaudeRoot;
    if (prevCodexRoot === undefined) delete process.env.ARCONTE_CODEX_MEMORY_ROOT;
    else process.env.ARCONTE_CODEX_MEMORY_ROOT = prevCodexRoot;
  });

  const handlers = new Map<string, (event: unknown, method: unknown, input?: unknown) => Promise<unknown>>();
  (globalThis as Record<string, unknown>).e23E26ElectronMock = {
    app: { isPackaged: false, getPath: () => tmpdir(), getVersion: () => '0.1.17-test' },
    ipcMain: {
      handle: (channel: string, handler: (event: unknown, method: unknown, input?: unknown) => Promise<unknown>) => {
        handlers.set(channel, handler);
      },
    },
    safeStorage: {
      isEncryptionAvailable: () => false,
      encryptString: (s: string) => Buffer.from(s, 'utf8'),
      decryptString: (b: Buffer) => b.toString('utf8'),
    },
  };

  const electronHook = registerHooks({
    resolve(spec, ctx, next) {
      if (spec === 'electron') {
        return {
          url:
            'data:text/javascript,' +
            encodeURIComponent(
              'export const { app, ipcMain, safeStorage } = globalThis.e23E26ElectronMock;' +
                'export default globalThis.e23E26ElectronMock;',
            ),
          shortCircuit: true,
        };
      }
      return next(spec, ctx);
    },
  });
  t.after(() => {
    electronHook.deregister();
    delete (globalThis as Record<string, unknown>).e23E26ElectronMock;
  });

  const { registerContextMemory } = await import('../../apps/desktop/src/main/context-memory.ts');
  let senderCalls = 0;
  const trustedEvent = { sender: 'trusted' };
  const untrustedEvent = { sender: 'untrusted' };

  const registration = registerContextMemory(
    dataRoot,
    event => {
      senderCalls++;
      if ((event as unknown as { sender?: string }).sender !== 'trusted') {
        throw new Error('Untrusted IPC sender');
      }
    },
    () => [{ id: 'proj-ipc', name: 'IPC', root: repoDir }],
  );
  t.after(() => registration.close());

  const ipcHandler = handlers.get(desktopChannels.contextMemory);
  assert.ok(ipcHandler, 'contextMemory IPC handler must be registered');

  // assertSender runs before touching service or validating payloads
  await assert.rejects(
    () => ipcHandler(untrustedEvent, 'listProjectDecisions', { projectId: 'proj-ipc' }),
    /Untrusted IPC sender/,
  );
  assert.equal(senderCalls, 1);

  const source = join(base, 'ipc-decisions.jsonl');
  writeFileSync(
    source,
    jsonl([
      {
        type: 'assistant',
        uuid: 'ipc-1',
        sessionId: 'sess-ipc',
        cwd: repoDir,
        timestamp: at(40),
        message: { role: 'assistant', content: 'Decidimos activar `ready` en `src/app.ts`.' },
      },
      {
        type: 'assistant',
        uuid: 'ipc-2',
        sessionId: 'sess-ipc',
        cwd: repoDir,
        timestamp: at(41),
        message: { role: 'assistant', content: 'Decidimos proponer <script>x</script> en el futuro.' },
      },
    ]),
    'utf8',
  );
  registration.service.importIncremental({ sources: [{ provider: 'claude-code', filePath: source }] });

  // Input validation rejects prototype pollution, extra keys, empty projectId, and non-boolean verify
  await assert.rejects(
    () => ipcHandler(trustedEvent, 'listProjectDecisions', JSON.parse('{"__proto__":{"polluted":true},"projectId":"proj-ipc"}')),
    /Campo IPC prohibido/,
  );
  await assert.rejects(
    () => ipcHandler(trustedEvent, 'listProjectDecisions', { projectId: 'proj-ipc', extra: 1 }),
    /campo no permitido/,
  );
  await assert.rejects(
    () => ipcHandler(trustedEvent, 'listProjectDecisions', { projectId: '   ' }),
    /projectId debe ser texto válido/,
  );
  await assert.rejects(
    () => ipcHandler(trustedEvent, 'listProjectDecisions', { projectId: 'proj-ipc', verify: 'yes' }),
    /verify debe ser booleano/,
  );

  const ipcHistory = (await ipcHandler(trustedEvent, 'listProjectDecisions', { projectId: 'proj-ipc' })) as Awaited<
    ReturnType<ContextMemoryService['listProjectDecisions']>
  >;
  assert.equal(ipcHistory.decisions.length, 2);
  assert.equal(ipcHistory.decisions[0]?.verificationStatus, 'proposed-unverified');
  assert.equal(ipcHistory.decisions[1]?.verificationStatus, 'implemented-verified');

  const resume = await registration.service.getVerifiedResumeSummary('proj-ipc');

  // Accessible React UI rendering check
  const { transformSync } = await import('esbuild');
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const panelUrl = new URL('../../apps/desktop/src/renderer/context-memory-panel.tsx', import.meta.url);
  const renderer = new URL('.', panelUrl).href;
  const tsxHook = registerHooks({
    load(url, ctx, next) {
      if (!url.startsWith(renderer) || !url.endsWith('.tsx')) return next(url, ctx);
      const { code } = transformSync(readFileSync(new URL(url), 'utf8'), {
        loader: 'tsx',
        format: 'esm',
        jsx: 'automatic',
      });
      return { format: 'module', source: code, shortCircuit: true };
    },
  });
  t.after(() => tsxHook.deregister());

  const { ProjectMemorySummary } = await import('../../apps/desktop/src/renderer/context-memory-panel.tsx');
  const html = renderToStaticMarkup(
    createElement(ProjectMemorySummary, {
      resume,
      decisions: ipcHistory,
      onOpen: () => assert.fail('onOpen should not fire during static render'),
    }),
  );

  assert.match(html, /<section[^>]*aria-labelledby="memory-resume-decisions-heading"[^>]*data-testid="memory-resume-decisions"/);
  assert.match(html, /<h4 id="memory-resume-decisions-heading">Historial de decisiones del proyecto<\/h4>/);
  assert.ok(html.includes('Implementación verificada'));
  assert.ok(html.includes('Propuesta sin verificar'));
  assert.ok(html.includes('&lt;script&gt;x&lt;/script&gt;') && !html.includes('<script>x</script>'));
});
