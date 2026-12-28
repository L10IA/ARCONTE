import { createTestSymlink } from '../fixtures/symlink-helpers.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DiagnosticsPortableError } from '../../packages/contracts/src/diagnostics-portable.ts';
import { DiagnosticsPortableService } from '../../packages/core/src/diagnostics-portable-service.ts';
import { ProfilesAndSecurityService } from '../../packages/core/src/profiles-and-security-service.ts';

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

test('Diferenciador G: runIntegrationDiagnostics inspecciona herramientas y almacenes en solo lectura con repairSteps concretos', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-diag-g-'));
  const junctions: string[] = [];
  try {
    const dataRoot = join(root, 'data');
    const binDir = join(root, 'bin');
    const homeDir = join(root, 'home');
    const localAppData = join(root, 'localappdata');
    const appData = join(root, 'appdata');
    mkdirSync(dataRoot, { recursive: true });
    mkdirSync(binDir, { recursive: true });
    mkdirSync(join(homeDir, '.local', 'bin'), { recursive: true });
    mkdirSync(localAppData, { recursive: true });
    mkdirSync(appData, { recursive: true });

    // Ejecutables sinteticos en rutas controladas
    const codexBin = join(binDir, 'codex.exe');
    const claudeBin = join(homeDir, '.local', 'bin', 'claude.exe');
    const nodeBin = join(binDir, 'node.exe');
    writeFileSync(codexBin, 'stub-codex', 'utf8');
    writeFileSync(claudeBin, 'stub-claude', 'utf8');
    writeFileSync(nodeBin, 'stub-node', 'utf8');
    const codexHashBefore = sha256(readFileSync(codexBin));

    // Almacenes validos y un almacen degradado
    const validSqlite = Buffer.concat([Buffer.from('SQLite format 3\0', 'utf8'), Buffer.alloc(32, 0)]);
    writeFileSync(join(dataRoot, 'arconte.sqlite'), validSqlite);
    writeFileSync(join(dataRoot, 'organization.sqlite'), Buffer.from('corrupto', 'utf8'));
    mkdirSync(join(dataRoot, 'context-memory'), { recursive: true });
    writeFileSync(
      join(dataRoot, 'context-memory', 'context-memory-v1.json'),
      JSON.stringify({ format: 'arconte-context-memory', version: 1 }),
      'utf8',
    );
    mkdirSync(join(dataRoot, 'policy'), { recursive: true });
    writeFileSync(
      join(dataRoot, 'policy', 'policy-broker-v1.json'),
      JSON.stringify({ version: 1, grants: [] }),
      'utf8',
    );
    mkdirSync(join(dataRoot, 'forge'), { recursive: true });
    writeFileSync(
      join(dataRoot, 'forge', 'forge-state-v1.json'),
      JSON.stringify({ version: 1, capabilities: [] }),
      'utf8',
    );
    mkdirSync(join(dataRoot, 'workflows'), { recursive: true });
    writeFileSync(
      join(dataRoot, 'workflows', 'workflow-studio-v1.json'),
      JSON.stringify({ format: 'arconte-workflow-studio', version: 1 }),
      'utf8',
    );
    // Junction para simular un almacen inseguro en deliverables
    const outsideDir = join(root, 'outside');
    mkdirSync(outsideDir, { recursive: true });
    const deliverablesLink = join(dataRoot, 'deliverables');
    symlinkSync(outsideDir, deliverablesLink, process.platform === 'win32' ? 'junction' : 'dir');
    junctions.push(deliverablesLink);
    writeFileSync(join(outsideDir, 'deliverables-v1.json'), '{}', 'utf8');

    const service = new DiagnosticsPortableService(dataRoot, {
      pathEnv: binDir,
      homeDir,
      localAppData,
      appData,
      getGlobalShortcutStatus: () => ({
        accelerator: 'CommandOrControl+Shift+A',
        registered: false,
        detail: 'Ocupado por otra aplicación en prueba',
      }),
      probeTool: toolId => {
        if (toolId === 'claude.exe') {
          return {
            status: 'needs-user-login',
            detail: 'Sesión pendiente de login en Claude Code.',
            repairSteps: ['Ejecuta el inicio de sesión oficial de Claude Code.'],
          };
        }
        return null;
      },
    });

    const report = await service.runIntegrationDiagnostics();
    assert.equal(report.readOnly, true);
    assert.equal(report.overallStatus, 'degraded');
    assert.equal(sha256(readFileSync(codexBin)), codexHashBefore, 'Nunca modifica ejecutables');

    const codexTool = report.tools.find(t => t.id === 'codex.exe')!;
    assert.equal(codexTool.status, 'available-unverified');
    assert.equal(codexTool.executablePath, codexBin);

    const claudeTool = report.tools.find(t => t.id === 'claude.exe')!;
    assert.equal(claudeTool.status, 'needs-user-login');

    const gitTool = report.tools.find(t => t.id === 'git')!;
    assert.equal(gitTool.status, 'unavailable');
    assert.ok(gitTool.repairSteps.length > 0);

    const nodeTool = report.tools.find(t => t.id === 'node')!;
    assert.equal(nodeTool.status, 'available-unverified');

    const tasksStore = report.stores.find(s => s.id === 'tasks-db')!;
    assert.equal(tasksStore.status, 'verified');
    const orgStore = report.stores.find(s => s.id === 'organization-db')!;
    assert.equal(orgStore.status, 'degraded');
    const policyStore = report.stores.find(s => s.id === 'policy-broker')!;
    assert.equal(policyStore.status, 'verified');
    const forgeStore = report.stores.find(s => s.id === 'forge')!;
    assert.equal(forgeStore.status, 'verified');
    const deliverablesStore = report.stores.find(s => s.id === 'deliverables')!;
    assert.equal(deliverablesStore.status, 'degraded');

    assert.equal(report.globalShortcut?.accelerator, 'CommandOrControl+Shift+A');
    assert.equal(report.globalShortcut?.registered, false);
    assert.ok(report.repairSteps.some(step => step.target.includes('global-shortcut')));

    const snap = await service.getSnapshot();
    assert.ok(snap.lastDiagnostics);
    assert.equal(snap.lastDiagnostics.overallStatus, 'degraded');
  } finally {
    for (const j of junctions) {
      try {
        rmdirSync(j);
      } catch {
        /* ignore cleanup errors */
      }
    }
    rmSync(root, { recursive: true, force: true });
  }
});

test('Diferenciador H: exportPortableBundle redacta secretos y rutas privadas, sella SHA-256 y preview/verify validan integridad y symlinks', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-portable-h-'));
  const junctions: string[] = [];
  try {
    const dataRoot = join(root, 'data');
    mkdirSync(join(dataRoot, 'acp'), { recursive: true });
    mkdirSync(join(dataRoot, 'context-memory'), { recursive: true });
    mkdirSync(join(dataRoot, 'deliverables'), { recursive: true });

    // Secretos sinteticos armados dinamicamente (nunca literales en codigo fuente)
    const fakeAws = 'AKIA' + 'IOSFODNN7EXAMPLE';
    const fakeSlack = 'xox' + 's-' + 'a'.repeat(10);
    const fakeGhp = 'ghp_' + 'AbCdEfGhIjKlMnOpQrStUvWxYz123456';
    const fakeGhPat = 'github_' + 'pat_11ABCDEFG0123456789_XYZ';
    const fakeSk = 'sk-' + 'ant-api03-secretvalue1234567890';
    const fakePem = '-----BEGIN ' + 'PRIVATE KEY-----\nMIIBVQIBADANBgkqhkiG9w0BAQEF\n-----END ' + 'PRIVATE KEY-----';
    const fakeBearer = 'Bearer ' + 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.token';
    const fakeUserPathWin = 'C:\\Users\\' + 'ejemplo_privado\\Documentos\\ARCONTE\\notas.md';
    const fakeUserPathSlash = 'C:/Users/' + 'ejemplo_privado/proyecto/src/app.ts';

    const acpPayload = {
      format: 'arconte-acp-workspace',
      version: 1,
      projects: [
        { id: 'proj-port', name: 'Proyecto Portable', root: 'C:\\Users\\' + 'ejemplo_privado\\repo' },
        { id: 'proj-other', name: 'Otro Proyecto', root: 'C:\\Proyectos\\Otro' },
      ],
      tasks: [
        {
          id: 'task-1',
          projectId: 'proj-port',
          title: 'Revisar config',
          history: [
            {
              id: 'h1',
              text: `AWS=${fakeAws} GHP=${fakeGhp} PAT=${fakeGhPat} SK=${fakeSk} AUTH=${fakeBearer} SLACK=${fakeSlack} WIN=${fakeUserPathWin} UNIX=${fakeUserPathSlash}`,
            },
            {
              id: 'h2',
              text: fakePem,
            },
          ],
        },
        { id: 'task-other', projectId: 'proj-other', title: 'No debe exportarse', history: [] },
      ],
    };
    const acpPath = join(dataRoot, 'acp', 'workspace-v1.json');
    writeFileSync(acpPath, JSON.stringify(acpPayload, null, 2), 'utf8');
    const acpShaBefore = sha256(readFileSync(acpPath));

    writeFileSync(
      join(dataRoot, 'context-memory', 'context-memory-v1.json'),
      JSON.stringify({
        format: 'arconte-context-memory',
        version: 1,
        conversations: [
          {
            key: 'conv-1',
            classification: { projectId: 'proj-port' },
            title: 'Conversación con ruta C:\\Users\\' + 'ejemplo_privado\\workspace',
          },
        ],
      }),
      'utf8',
    );

    const service = new DiagnosticsPortableService(dataRoot);
    const outPath = join(root, 'exports', 'proj-port-bundle.json');
    const exported = await service.exportPortableBundle({
      projectId: 'proj-port',
      projectName: 'Proyecto Portable',
      outputPath: outPath,
    });

    assert.equal(sha256(readFileSync(acpPath)), acpShaBefore, 'Exportar no modifica los datos originales');
    assert.equal(existsSync(outPath), true);
    assert.equal(exported.authority, 'imported-untrusted');
    assert.ok(exported.redactionCount >= 8, `Se esperaban >= 8 redacciones, obtuvo ${exported.redactionCount}`);
    assert.equal(exported.itemCounts.acpProjects, 1);
    assert.equal(exported.itemCounts.acpTasks, 1);
    assert.equal(exported.itemCounts.contextConversations, 1);

    const rawBundleText = readFileSync(outPath, 'utf8');
    assert.equal(rawBundleText.includes(fakeAws), false);
    assert.equal(rawBundleText.includes(fakeSlack), false);
    assert.equal(rawBundleText.includes(fakeGhp), false);
    assert.equal(rawBundleText.includes(fakeGhPat), false);
    assert.equal(rawBundleText.includes(fakeSk), false);
    assert.equal(rawBundleText.includes('MIIBVQIBADANBgkqhkiG9w0BAQEF'), false);
    assert.equal(rawBundleText.includes('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9'), false);
    assert.equal(rawBundleText.includes('ejemplo_privado'), false);
    assert.equal(rawBundleText.includes('<PRIVATE_PATH>'), true);

    // Verificacion y vista previa de importacion limpia
    const verified = await service.verifyPortableBundle(outPath);
    assert.equal(verified.valid, true);
    assert.equal(verified.schemaValid, true);
    assert.equal(verified.integrityValid, true);
    assert.equal(verified.secretsClean, true);
    assert.equal(verified.authority, 'imported-untrusted');
    assert.equal(verified.actualSha256, exported.bundleSha256);

    const preview = await service.previewPortableImport(outPath);
    assert.equal(preview.valid, true);
    assert.equal(preview.canImport, true);
    assert.equal(preview.authority, 'imported-untrusted');
    assert.equal(preview.canAuthorizeActions, false);
    assert.equal(preview.agentTriggered, false);
    assert.equal(preview.counts.acpTasks, 1);

    // Alteracion sin recalcular hash -> falla integridad
    const tamperedPath = join(root, 'exports', 'tampered-hash.json');
    const tamperedObj = JSON.parse(rawBundleText) as Record<string, unknown>;
    tamperedObj.projectName = 'Alterado';
    writeFileSync(tamperedPath, JSON.stringify(tamperedObj, null, 2), 'utf8');
    const tamperedVer = await service.verifyPortableBundle(tamperedPath);
    assert.equal(tamperedVer.valid, false);
    assert.equal(tamperedVer.integrityValid, false);

    // Paquete con hash valido pero con un secreto inyectado -> falla secretsClean
    const leakedObj = JSON.parse(rawBundleText) as {
      format: string;
      schemaVersion: number;
      exportedAt: string;
      projectId: string;
      projectName: string;
      authority: string;
      redactionCount: number;
      redactionSummary: Record<string, number>;
      sections: { acpTasks: unknown[] };
      inventory: { included: Array<{ section: string; itemCount: number; byteSize: number; sha256: string }> };
      bundleSha256: string;
    };
    leakedObj.sections.acpTasks.push({ id: 'injected', note: [fakeAws, fakeSlack] });
    const sectionJson = JSON.stringify(leakedObj.sections.acpTasks);
    const inventoryEntry = leakedObj.inventory.included.find(entry => entry.section === 'acpTasks')!;
    inventoryEntry.itemCount = leakedObj.sections.acpTasks.length;
    inventoryEntry.byteSize = Buffer.byteLength(sectionJson, 'utf8');
    inventoryEntry.sha256 = sha256(sectionJson);
    const canonicalForLeak = {
      format: leakedObj.format,
      schemaVersion: leakedObj.schemaVersion,
      exportedAt: leakedObj.exportedAt,
      projectId: leakedObj.projectId,
      projectName: leakedObj.projectName,
      authority: leakedObj.authority,
      redactionCount: leakedObj.redactionCount,
      redactionSummary: leakedObj.redactionSummary,
      sections: leakedObj.sections,
      inventory: leakedObj.inventory,
    };
    leakedObj.bundleSha256 = sha256(JSON.stringify(canonicalForLeak));
    const leakedPath = join(root, 'exports', 'leaked-secret.json');
    writeFileSync(leakedPath, JSON.stringify(leakedObj, null, 2), 'utf8');
    const leakedVer = await service.verifyPortableBundle(leakedPath);
    assert.equal(leakedVer.valid, false);
    assert.equal(leakedVer.integrityValid, true);
    assert.equal(leakedVer.secretsClean, false);
    assert.ok(leakedVer.secretHits.length > 0);
    const leakedPreview = await service.previewPortableImport(leakedPath);
    assert.equal(leakedPreview.canImport, false);

    // Rechazo de junction en outputPath y bundlePath
    const realTargetDir = join(root, 'real-dir');
    mkdirSync(realTargetDir, { recursive: true });
    const linkedExportDir = join(root, 'linked-exports');
    symlinkSync(realTargetDir, linkedExportDir, process.platform === 'win32' ? 'junction' : 'dir');
    junctions.push(linkedExportDir);

    await assert.rejects(
      () =>
        service.exportPortableBundle({
          projectId: 'proj-port',
          projectName: 'Proyecto Portable',
          outputPath: join(linkedExportDir, 'no.json'),
        }),
      (err: unknown) => err instanceof DiagnosticsPortableError && err.code === 'unsafe-source',
    );
    await assert.rejects(
      () => service.verifyPortableBundle(join(linkedExportDir, 'no.json')),
      (err: unknown) => err instanceof DiagnosticsPortableError && err.code === 'unsafe-source',
    );
  } finally {
    for (const j of junctions) {
      try {
        rmdirSync(j);
      } catch {
        /* ignore cleanup errors */
      }
    }
    rmSync(root, { recursive: true, force: true });
  }
});

test('E11: artefactos publicos (LICENSE, THIRD-PARTY-NOTICES.md, README.md, ci.yml) existen y pasan auditoria sin secretos ni rutas privadas', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-e11-repo-artifacts-'));
  try {
    const repoRoot = process.cwd();
    assert.equal(existsSync(join(repoRoot, 'LICENSE')), true);
    assert.equal(existsSync(join(repoRoot, 'THIRD-PARTY-NOTICES.md')), true);
    assert.equal(existsSync(join(repoRoot, 'README.md')), true);
    assert.equal(existsSync(join(repoRoot, '.github', 'workflows', 'ci.yml')), true);

    const licenseText = readFileSync(join(repoRoot, 'LICENSE'), 'utf8');
    assert.match(licenseText, /MIT License/);

    const noticesText = readFileSync(join(repoRoot, 'THIRD-PARTY-NOTICES.md'), 'utf8');
    assert.match(noticesText, /package-lock\.json/);
    assert.match(noticesText, /`electron`/);
    assert.match(noticesText, /`react`/);

    const readmeText = readFileSync(join(repoRoot, 'README.md'), 'utf8');
    assert.match(readmeText, /npm run check/);
    assert.doesNotMatch(readmeText, /(?:[A-Z]:[\\/]+Users[\\/]+|\/(?:Users|home)\/)[^\s<>`"'\\/]+/i);

    const ciText = readFileSync(join(repoRoot, '.github', 'workflows', 'ci.yml'), 'utf8');
    assert.match(ciText, /npm run check/);
    assert.match(ciText, /npm run test:integration/);
    assert.match(ciText, /npm audit --audit-level=high/);

    const dataRoot = join(root, 'data');
    mkdirSync(dataRoot, { recursive: true });
    const securityAudit = await new ProfilesAndSecurityService(dataRoot).runSupplyChainAudit({ repoRoot });
    assert.equal(securityAudit.passed, true);
    assert.equal(securityAudit.secrets.clean, true);
    assert.deepEqual(securityAudit.secrets.hits, []);
    assert.equal(securityAudit.nsisReadiness.hasLicenseFile, true);
    assert.equal(securityAudit.nsisReadiness.hasThirdPartyNotices, true);
    assert.equal(securityAudit.nsisReadiness.hasReadme, true);
    assert.equal(securityAudit.nsisReadiness.hasSecurityMd, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('inspectTools no marca herramientas ausentes como degraded si PATH contiene una carpeta junction vacía, pero sí degrada binarios reales bajo junction', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-diag-path-junction-'));
  const linkDir = join(root, 'linked-path');
  t.after(() => {
    try { rmdirSync(linkDir); } catch { /* ignore */ }
    rmSync(root, { recursive: true, force: true });
  });

  const dataRoot = join(root, 'data');
  const homeDir = join(root, 'home');
  const localAppData = join(root, 'local');
  const appData = join(root, 'roaming');
  const realDir = join(root, 'real-empty');
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(localAppData, { recursive: true });
  mkdirSync(appData, { recursive: true });
  mkdirSync(realDir, { recursive: true });

  if (!createTestSymlink(t, realDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir')) return;

  const svc = new DiagnosticsPortableService(dataRoot, {
    pathEnv: linkDir,
    homeDir,
    localAppData,
    appData,
  });

  // 1) Carpeta junction vacía en PATH: ninguna herramienta ausente debe marcarse degraded.
  const emptyReport = await svc.runIntegrationDiagnostics();
  assert.notEqual(emptyReport.overallStatus, 'degraded');
  for (const tool of emptyReport.tools) {
    assert.equal(tool.status, 'unavailable', `${tool.id} debe ser unavailable con junction vacía en PATH`);
  }

  // 2) Binario real presente tras la carpeta junction: solo esa herramienta debe degradarse.
  const gitName = process.platform === 'win32' ? 'git.exe' : 'git';
  writeFileSync(join(realDir, gitName), 'stub-git');
  const linkedReport = await svc.runIntegrationDiagnostics();
  const gitTool = linkedReport.tools.find(item => item.id === 'git');
  assert.equal(gitTool?.status, 'degraded');
  assert.match(gitTool?.detail ?? '', /enlace simbólico|no verificable/i);
  const nodeTool = linkedReport.tools.find(item => item.id === 'node');
  assert.equal(nodeTool?.status, 'unavailable');
});
