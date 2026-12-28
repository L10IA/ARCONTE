import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { PolicyBrokerService } from '../../packages/core/src/policy-broker-service.ts';
import { reviewDocumentHtml, reviewOverlayHtml, reviewToolbarHtml } from '../../apps/desktop/src/main/screen-review-html.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');

test('S-9a: screen-review-html usa script-src none en visor/overlay y valida logoDataUrl en toolbar', () => {
  const docHtml = reviewDocumentHtml('Titulo', 'Contenido');
  const overlayHtml = reviewOverlayHtml('Proyecto');
  assert.match(docHtml, /script-src 'none'/);
  assert.doesNotMatch(docHtml, /script-src 'unsafe-inline'/);
  assert.match(overlayHtml, /script-src 'none'/);
  assert.doesNotMatch(overlayHtml, /script-src 'unsafe-inline'/);

  const validLogo = 'data:image/png;base64,AA==';
  const goodToolbar = reviewToolbarHtml(validLogo);
  assert.match(goodToolbar, /script-src 'unsafe-inline'/);
  assert.ok(goodToolbar.includes(`src="${validLogo}"`));

  for (const badLogo of [
    'javascript:alert(1)',
    'https://attacker.invalid/logo.png',
    'data:text/html;base64,PHNjcmlwdD4=',
    'data:image/png;base64,AA==" onerror="alert(1)',
  ]) {
    const toolbar = reviewToolbarHtml(badLogo);
    assert.ok(!toolbar.includes(badLogo), `No debe interpolar logo inseguro: ${badLogo}`);
    assert.ok(!toolbar.includes('<img class="logo"'), `Debe omitir <img> ante logo inválido: ${badLogo}`);
  }
});

test('S-9a: screen-control usa preload-toolbar dedicado, bloquea redirecciones y forge/system-bar endurecidos', () => {
  const preloadToolbar = readFileSync(join(REPO_ROOT, 'apps/desktop/src/main/preload-toolbar.ts'), 'utf8');
  assert.match(preloadToolbar, /screenControl\s*:/);
  assert.doesNotMatch(preloadToolbar, /\bforge\b|\barconteHub\b|\borganization\b|\bgovernance\b|\bapiConnections\b/);

  const screenControlSrc = readFileSync(join(REPO_ROOT, 'apps/desktop/src/main/screen-control.ts'), 'utf8');
  assert.match(screenControlSrc, /preload-toolbar\.cjs/);
  assert.doesNotMatch(screenControlSrc, /'preload\.cjs'/);
  assert.match(screenControlSrc, /will-redirect/);
  assert.match(screenControlSrc, /will-frame-navigate/);
  assert.match(screenControlSrc, /!bar\.isDestroyed\(\)\s*&&\s*barUrl\s*!==\s*''/);

  const mainIndexSrc = readFileSync(join(REPO_ROOT, 'apps/desktop/src/main/index.ts'), 'utf8');
  assert.match(mainIndexSrc, /resolveKnownProjects\(dataRoot\b/);

  const buildSrc = readFileSync(join(REPO_ROOT, 'build/build.mjs'), 'utf8');
  assert.match(buildSrc, /'preload-toolbar'\s*:\s*'apps\/desktop\/src\/main\/preload-toolbar\.ts'/);

  const forgeSrc = readFileSync(join(REPO_ROOT, 'apps/desktop/src/main/forge.ts'), 'utf8');
  assert.match(forgeSrc, /partition:\s*FORGE_CANVAS_PARTITION/);
  assert.match(forgeSrc, /arconte-forge-canvas/);
  assert.match(forgeSrc, /markSessionHardened/);
  assert.match(forgeSrc, /script-src \\?'none\\?'/);

  const sysBarSrc = readFileSync(join(REPO_ROOT, 'apps/desktop/src/main/system-bar.ts'), 'utf8');
  const barSession = readFileSync(join(REPO_ROOT, 'apps/desktop/src/main/system-bar-session.ts'), 'utf8');
  assert.doesNotMatch(sysBarSrc, /--exit|--sync-theme/);
  assert.match(sysBarSrc, /if \(connection\?\.session\.connected\) connection\.session\.close\(\)/);
  assert.match(barSession, /timeoutMs = 5000/);
  assert.match(barSession, /child\.stdin\.destroy\(\)/);
  assert.match(barSession, /child\.stdout\.destroy\(\)/);
  assert.match(sysBarSrc, /sanitizeSystemBarIpcError/);
});

test('S-10: PolicyBrokerService falla cerrado con JSON corrupto o version distinta sin sobrescribir el disco', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-policy-corrupt-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const policyDir = join(root, 'policy');
  mkdirSync(policyDir, { recursive: true });
  const statePath = join(policyDir, 'policy-broker-v1.json');

  writeFileSync(statePath, '{corrupt json!!!', 'utf8');
  const broker = new PolicyBrokerService(root);
  await assert.rejects(() => broker.getSnapshot(), /policy:corrupt-state/);
  assert.equal(readFileSync(statePath, 'utf8'), '{corrupt json!!!');

  const wrongVersion = JSON.stringify({ version: 99, grants: [] });
  writeFileSync(statePath, wrongVersion, 'utf8');
  await assert.rejects(() => broker.getSnapshot(), /policy:corrupt-state/);
  assert.equal(readFileSync(statePath, 'utf8'), wrongVersion);

  const badGrants = JSON.stringify({ version: 1, grants: 'invalid' });
  writeFileSync(statePath, badGrants, 'utf8');
  await assert.rejects(() => broker.grantPermission({ projectId: 'p', agentId: 'codex', capability: 'file-read' }), /policy:corrupt-state/);
  assert.equal(readFileSync(statePath, 'utf8'), badGrants);
});

test('S-10: PolicyBrokerService serializa mutaciones concurrentes sin perder permisos ni revocaciones', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-policy-mutex-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const broker = new PolicyBrokerService(root);
  const first = await broker.grantPermission({ projectId: 'p1', agentId: 'codex', capability: 'file-read' });
  const g1 = first.grants[0]!.id;

  await Promise.all([
    broker.revokePermission({ grantId: g1, reason: 'concurrent revoke' }),
    broker.grantPermission({ projectId: 'p1', agentId: 'claude-code', capability: 'file-write' }),
    broker.grantPermission({ projectId: 'p1', agentId: 'antigravity', capability: 'network' }),
  ]);

  const snap = await broker.getSnapshot();
  assert.equal(snap.grants.length, 3);
  assert.equal(snap.grants.find(g => g.id === g1)?.status, 'revoked');
  assert.equal(snap.grants.filter(g => g.status === 'active').length, 2);
});

test('S-10: recordImplementation rechaza rutas fuera del proyecto, sensibles, UNC, symlinks, hardlinks y >16 MiB', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-policy-tracked-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataRoot = join(root, 'data');
  const projectRoot = join(root, 'project');
  const outsideFile = join(root, 'outside.ts');
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(join(projectRoot, '.git'), { recursive: true });
  mkdirSync(join(projectRoot, 'src'), { recursive: true });

  const safeFile = join(projectRoot, 'src', 'app.ts');
  const envFile = join(projectRoot, '.env');
  const gitConfig = join(projectRoot, '.git', 'config');
  const hardlinkTarget = join(projectRoot, 'src', 'hardlink.ts');
  const hugeFile = join(projectRoot, 'src', 'huge.bin');
  writeFileSync(safeFile, 'export const ok = true;\n', 'utf8');
  writeFileSync(outsideFile, 'export const outside = true;\n', 'utf8');
  writeFileSync(envFile, 'PORT=3000\n', 'utf8');
  writeFileSync(gitConfig, '[core]\n', 'utf8');
  linkSync(safeFile, hardlinkTarget);
  writeFileSync(hugeFile, Buffer.alloc(16 * 1024 * 1024 + 16));

  const symlinkFile = join(projectRoot, 'src', 'link.ts');
  let hasSymlink = false;
  try {
    symlinkSync(safeFile, symlinkFile, 'file');
    hasSymlink = existsSync(symlinkFile);
  } catch {
    hasSymlink = false;
  }

  const broker = new PolicyBrokerService(dataRoot, {
    resolveProjectRoot: projectId => (projectId === 'proj-1' ? projectRoot : null),
  });
  const created = await broker.createWorkflow({
    projectId: 'proj-1',
    title: 'Validar alcance',
    plannerAgent: 'antigravity',
    implementerAgent: 'codex',
    reviewerAgent: 'claude-code',
  });
  const wfId = created.workflows[0]!.id;

  await assert.rejects(() => broker.recordImplementation({ workflowId: wfId, trackedFilePaths: [outsideFile] }));
  await assert.rejects(() => broker.recordImplementation({ workflowId: wfId, trackedFilePaths: [envFile] }));
  await assert.rejects(() => broker.recordImplementation({ workflowId: wfId, trackedFilePaths: [gitConfig] }));
  await assert.rejects(() => broker.recordImplementation({ workflowId: wfId, trackedFilePaths: ['\\\\fileserver\\share\\a.ts'] }));
  await assert.rejects(() => broker.recordImplementation({ workflowId: wfId, trackedFilePaths: [hardlinkTarget] }));
  await assert.rejects(() => broker.recordImplementation({ workflowId: wfId, trackedFilePaths: [hugeFile] }));
  if (hasSymlink) {
    await assert.rejects(() => broker.recordImplementation({ workflowId: wfId, trackedFilePaths: [symlinkFile] }));
  }

  // El archivo único legítimo sí pasa
  unlinkSyncSafe(hardlinkTarget);
  const okSnap = await broker.recordImplementation({ workflowId: wfId, trackedFilePaths: [safeFile] });
  assert.equal(okSnap.workflows[0]!.stage, 'review');
  assert.equal(okSnap.workflows[0]!.trackedFiles.length, 1);
});

function unlinkSyncSafe(filePath: string): void {
  rmSync(filePath, { force: true });
}
