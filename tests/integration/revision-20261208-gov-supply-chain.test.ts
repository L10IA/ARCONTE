import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ProfilesAndSecurityService } from '../../packages/core/src/profiles-and-security-service.ts';

const cleanBuilderYaml = [
  'publish: null',
  'afterPack: build/after-pack.cjs',
  'afterSign: build/after-pack.cjs',
  'afterAllArtifactBuild: build/verify-installer-build.cjs',
  'win:',
  '  target: nsis',
  '  signExecutable: true',
  'nsis:',
  '  perMachine: false',
  '  allowElevation: false',
  '  packElevateHelper: false',
];

const cleanLock = JSON.stringify({
  lockfileVersion: 3,
  packages: {
    '': { name: 'app', version: '1.0.0' },
    'node_modules/foo': {
      version: '1.2.3',
      resolved: 'https://registry.npmjs.org/foo/-/foo-1.2.3.tgz',
      integrity: 'sha512-cleanhash==',
      license: 'MIT',
    },
  },
});

function makeRepo(root: string, name: string, lock: string | null, yaml: readonly string[]): string {
  const repo = join(root, name);
  mkdirSync(join(repo, 'build'), { recursive: true });
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'app', version: '1.0.0' }), 'utf8');
  if (lock !== null) writeFileSync(join(repo, 'package-lock.json'), lock, 'utf8');
  writeFileSync(join(repo, 'build', 'electron-builder.yml'), yaml.join('\n'), 'utf8');
  writeFileSync(join(repo, 'LICENSE'), 'MIT License\n', 'utf8');
  writeFileSync(join(repo, 'SECURITY.md'), '# Security\n', 'utf8');
  writeFileSync(join(repo, 'README.md'), '# App\n', 'utf8');
  writeFileSync(join(repo, 'THIRD-PARTY-NOTICES.md'), '# Notices\n', 'utf8');
  return repo;
}

test('revisión 2026-12-08 · la auditoría de dependencias falla cerrada si no leyó ningún paquete', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-rev-gov-supply-'));
  try {
    const dataRoot = join(root, 'data');
    mkdirSync(dataRoot, { recursive: true });
    const service = new ProfilesAndSecurityService(dataRoot);

    const control = await service.runSupplyChainAudit({ repoRoot: makeRepo(root, 'control', cleanLock, cleanBuilderYaml) });
    assert.equal(control.passed, true);
    assert.equal(control.nsisReadiness.readyForPublicRelease, true);

    const cases: Array<[string, string]> = [
      ['ilegible', '{ "lockfileVersion": 3, "packages": '],
      ['formato-v1', JSON.stringify({ lockfileVersion: 1, dependencies: { foo: { version: '1.2.3' } } })],
      ['sin-paquetes', JSON.stringify({ lockfileVersion: 3, packages: { '': { name: 'app', version: '1.0.0' } } })],
    ];
    for (const [name, lock] of cases) {
      const audit = await service.runSupplyChainAudit({ repoRoot: makeRepo(root, name, lock, cleanBuilderYaml) });
      assert.equal(audit.dependencies.totalPackages, 0, name);
      assert.equal(audit.passed, false, `${name}: no debe darse por aprobada`);
      assert.equal(audit.nsisReadiness.readyForPublicRelease, false, name);
      assert.ok(audit.nsisReadiness.blockers.some(b => /no se auditó ninguna dependencia/.test(b)), name);
      assert.match(audit.summary, /Auditoría con incidencias/, name);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('revisión 2026-12-08 · publish como bloque YAML no pasa por null en la puerta de release', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-rev-gov-publish-'));
  try {
    const dataRoot = join(root, 'data');
    mkdirSync(dataRoot, { recursive: true });
    const service = new ProfilesAndSecurityService(dataRoot);
    const rest = cleanBuilderYaml.slice(1);
    const variants: Array<[string, string[]]> = [
      ['mapa', ['publish:', '  provider: github', '  token: valor-que-no-debe-aparecer']],
      ['lista', ['publish:', '  - provider: generic', '    url: https://updates.example.com']],
      ['lista-sin-sangria', ['publish:', '- provider: github']],
    ];
    for (const [name, publishLines] of variants) {
      const audit = await service.runSupplyChainAudit({
        repoRoot: makeRepo(root, name, cleanLock, [...publishLines, ...rest]),
      });
      assert.notEqual(audit.nsisReadiness.publish, null, name);
      assert.notEqual(audit.nsisReadiness.publish, 'null', name);
      assert.match(String(audit.nsisReadiness.publish), /provider/, name);
      assert.doesNotMatch(JSON.stringify(audit), /valor-que-no-debe-aparecer/, `${name}: solo se anotan claves`);
      assert.equal(audit.passed, false, name);
      assert.equal(audit.nsisReadiness.readyForPublicRelease, false, name);
      assert.ok(audit.nsisReadiness.blockers.some(b => /publish debe permanecer en null/.test(b)), name);
      // El resto de secciones se sigue leyendo después del bloque.
      assert.equal(audit.nsisReadiness.signExecutable, true, name);
      assert.equal(audit.nsisReadiness.allowElevation, false, name);
      assert.equal(audit.nsisReadiness.hasAfterPackHook, true, name);
    }

    // `publish:` vacío sigue siendo null en YAML.
    const empty = await service.runSupplyChainAudit({ repoRoot: makeRepo(root, 'vacio', cleanLock, ['publish:', ...rest]) });
    assert.equal(empty.nsisReadiness.publish, null);
    assert.equal(empty.passed, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
