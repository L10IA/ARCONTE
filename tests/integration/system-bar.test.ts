import { usePrivacyFixture } from './privacy-fixture.ts';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync, rmdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  buildSystemBarLaunchEnv,
  resolveSystemBarExecutable,
} from '../../packages/core/src/system-bar-paths.ts';

const require = createRequire(import.meta.url);
const asar = require('@electron/asar') as {
  createPackage: (src: string, dest: string) => Promise<void>;
};
const { verifyDistPrivacy } = require('../../build/verify-dist-privacy.cjs') as {
  verifyDistPrivacy: (appOutDir: string) => Promise<{
    identifiersChecked: boolean;
    filesScanned: number;
    asarFilesScanned: number;
    findings: Array<{ file: string; pattern: string; encoding: string }>;
    passed: boolean;
  }>;
};

test('resolveSystemBarExecutable y buildSystemBarLaunchEnv validan rutas dev/empaquetado, UNC, symlinks y aislamiento de datos', () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-sysbar-test-'));
  const junctions: string[] = [];
  try {
    const devRepo = join(root, 'repo');
    const devBinDir = join(devRepo, 'packages', 'arconte-bar', 'bin');
    const devExe = join(devBinDir, 'ArconteBar.exe');
    mkdirSync(devBinDir, { recursive: true });
    writeFileSync(devExe, 'MZ-stub', 'utf8');

    assert.equal(resolveSystemBarExecutable({ packaged: false, repoRoot: devRepo }), devExe);
    assert.equal(
      resolveSystemBarExecutable({ packaged: false, repoRoot: join(root, 'sin-bar') }),
      null,
    );
    assert.equal(
      resolveSystemBarExecutable({ packaged: false, repoRoot: '\\\\server\\share\\repo' }),
      null,
    );

    const resDir = join(root, 'resources');
    const pkgBarDir = join(resDir, 'arconte-bar');
    const pkgExe = join(pkgBarDir, 'ArconteBar.exe');
    mkdirSync(pkgBarDir, { recursive: true });
    writeFileSync(pkgExe, 'MZ-pkg', 'utf8');

    assert.equal(resolveSystemBarExecutable({ packaged: true, resourcesPath: resDir }), pkgExe);

    // Rechaza junction en ancestro
    const linkedRes = join(root, 'linked-resources');
    symlinkSync(resDir, linkedRes, process.platform === 'win32' ? 'junction' : 'dir');
    junctions.push(linkedRes);
    assert.equal(resolveSystemBarExecutable({ packaged: true, resourcesPath: linkedRes }), null);

    // Entorno limpio sin dataDirOverride; inyecta ARCONTE_BAR_DATA_DIR solo con override activo
    const dataRoot = join(root, 'data-root');
    const envWithoutOverride = buildSystemBarLaunchEnv({
      baseEnv: { PATH: 'C:\\Windows', ARCONTE_BAR_DATA_DIR: 'stale', ARCONTE_HUB_ENDPOINT: 'stale' },
      dataRoot,
    });
    assert.equal(envWithoutOverride.ARCONTE_BAR_DATA_DIR, undefined);
    assert.equal(envWithoutOverride.ARCONTE_HUB_ENDPOINT, undefined);

    const envWithOverride = buildSystemBarLaunchEnv({
      baseEnv: { PATH: 'C:\\Windows' },
      dataRoot,
      dataDirOverride: dataRoot,
    });
    assert.equal(envWithOverride.ARCONTE_BAR_DATA_DIR, join(dataRoot, 'bar'));
    assert.equal(envWithOverride.ARCONTE_HUB_ENDPOINT, join(dataRoot, 'local-bridge', 'endpoint-v1.json'));
    const second = join(root, 'second-profile');
    const other = buildSystemBarLaunchEnv({ baseEnv: envWithOverride, dataRoot: second, dataDirOverride: second });
    assert.equal(other.ARCONTE_BAR_DATA_DIR, join(second, 'bar'));
    assert.equal(other.ARCONTE_HUB_ENDPOINT, join(second, 'local-bridge', 'endpoint-v1.json'));
    assert.notEqual(other.ARCONTE_HUB_ENDPOINT, envWithOverride.ARCONTE_HUB_ENDPOINT);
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

test('verifyDistPrivacy aprueba un appOutDir limpio y falla ante fugas UTF-8 o UTF-16LE', async t => {
  usePrivacyFixture(t);
  const root = mkdtempSync(join(tmpdir(), 'arconte-dist-privacy-'));
  try {
    const cleanDir = join(root, 'clean-out');
    const cleanAsarSrc = join(root, 'clean-asar-src');
    mkdirSync(join(cleanAsarSrc, 'nested', 'deep'), { recursive: true });
    writeFileSync(join(cleanAsarSrc, 'main.cjs'), 'console.log("ARCONTE clean bundle");\n', 'utf8');
    writeFileSync(join(cleanAsarSrc, 'nested', 'deep', 'renderer.js'), 'export const brand = "ARCONTE";\n', 'utf8');
    mkdirSync(join(cleanDir, 'resources', 'mcp-bridges', 'src'), { recursive: true });
    mkdirSync(join(cleanDir, 'resources', 'arconte-bar'), { recursive: true });
    mkdirSync(join(cleanDir, 'resources', 'arconte-mcp'));
    writeFileSync(join(cleanDir, 'resources', 'arconte-mcp', 'ArconteMcp.exe'), 'ARCONTE MCP');
    mkdirSync(join(cleanDir, 'locales'), { recursive: true });
    await asar.createPackage(cleanAsarSrc, join(cleanDir, 'resources', 'app.asar'));
    for (const module of ['mcp-stdio', 'bridge-policy', 'antigravity-mcp-server', 'claude-code-mcp-server', 'codex-mcp-server']) {
      writeFileSync(join(cleanDir, 'resources', 'mcp-bridges', 'src', module + '.mjs'), 'export const ok = true;\n');
    }
    mkdirSync(join(cleanDir, 'resources', 'egm'));
    for (const name of ['LICENSE', 'NOTICE']) writeFileSync(join(cleanDir, 'resources', 'egm', name), name + ' de prueba\n');
    writeFileSync(
      join(cleanDir, 'resources', 'arconte-bar', 'ArconteBar.exe'),
      Buffer.from('ARCONTE Bar native binary', 'utf16le'),
    );

    const cleanReport = await verifyDistPrivacy(cleanDir);
    assert.equal(cleanReport.passed, true);
    assert.equal(cleanReport.identifiersChecked, true);
    assert.ok(!JSON.stringify(cleanReport).includes(JSON.stringify(root).slice(1, -1)));
    assert.equal(cleanReport.asarFilesScanned, 2);
    assert.ok(cleanReport.filesScanned >= 4);

    // Fuga sintética anidada dentro de app.asar con escape Unicode JS
    const leakAsarDir = join(root, 'leak-asar-out');
    const leakAsarSrc = join(root, 'leak-asar-src');
    mkdirSync(join(leakAsarSrc, 'out', 'renderer'), { recursive: true });
    mkdirSync(join(leakAsarDir, 'resources'), { recursive: true });
    writeFileSync(join(leakAsarSrc, 'package.json'), '{"name":"arconte"}\n', 'utf8');
    writeFileSync(
      join(leakAsarSrc, 'out', 'renderer', 'main.js'),
      'const msg = "Error en N\\u00e9bula_HuB local";\n',
      'utf8',
    );
    await asar.createPackage(leakAsarSrc, join(leakAsarDir, 'resources', 'app.asar'));
    await assert.rejects(() => verifyDistPrivacy(leakAsarDir), /private-identifier/);

    // Fuga sintética UTF-8
    const leakUtf8Dir = join(root, 'leak-utf8');
    mkdirSync(join(leakUtf8Dir, 'resources', 'mcp-bridges'), { recursive: true });
    writeFileSync(
      join(leakUtf8Dir, 'resources', 'mcp-bridges', 'README.md'),
      'Rutas de perfil_sintetico',
      'utf8',
    );
    await assert.rejects(() => verifyDistPrivacy(leakUtf8Dir), /Gate de privacidad/);

    // Fuga sintética UTF-16LE en binario
    const leakUtf16Dir = join(root, 'leak-utf16');
    mkdirSync(join(leakUtf16Dir, 'resources', 'arconte-bar'), { recursive: true });
    writeFileSync(
      join(leakUtf16Dir, 'resources', 'arconte-bar', 'ArconteBar.exe'),
      Buffer.from(`C:\\Users\\usuario_demo\\AppData`, 'utf16le'),
    );
    await assert.rejects(() => verifyDistPrivacy(leakUtf16Dir), /utf16le/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
