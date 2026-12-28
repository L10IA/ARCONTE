import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { scan } from './security-scan.mjs';

const root = resolve(import.meta.dirname, '..');
const unpacked = join(root, 'dist/win-unpacked');

function npm(args, capture = false) {
  const cli = process.env.npm_execpath || (process.platform === 'win32'
    ? join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js') : null);
  return execFileSync(cli ? process.execPath : 'npm', cli ? [cli, ...args] : args,
    { cwd: root, encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit', maxBuffer: 32 * 1024 * 1024 });
}

function embeddedSbomComponents(appVersion) {
  return [
    { name: 'ArconteBar', version: appVersion, type: 'application', license: 'MIT' },
    { name: 'ArconteMcp', version: appVersion, type: 'application', license: 'MIT' },
    { name: 'ArconteProgress', version: appVersion, type: 'library', license: 'MIT' },
    { name: 'nlohmann/json', version: '3.12.0', type: 'library', license: 'MIT' },
    { name: 'zxing-cpp', version: '2.3.0', type: 'library', license: 'Apache-2.0' },
    { name: 'libzueci', version: 'embedded', type: 'library', license: 'BSD-3-Clause' },
    { name: 'libical', version: '3.0.20', type: 'library', license: 'MPL-2.0' },
    { name: 'egm', version: '0.1.1', type: 'library', license: 'Apache-2.0' },
    { name: 'crc32.js', version: '1.2.0', type: 'library', license: 'Apache-2.0' },
  ];
}

export function generateSbom(output = join(root, 'dist/arconte.cdx.json')) {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
  const bom = JSON.parse(npm(['sbom', '--package-lock-only', '--offline', '--include=dev', '--include=optional',
    '--include=peer', '--sbom-format=cyclonedx', '--sbom-type=application'], true));
  if (bom.bomFormat !== 'CycloneDX' || bom.metadata.component.version !== lock.version || pkg.version !== lock.version) {
    throw new Error('SBOM incoherente.');
  }
  // npm usa el nombre de la carpeta de checkout como display name del proyecto.
  bom.metadata.component.name = lock.name;
  const components = new Set(bom.components.map(c => c.name + '@' + c.version));
  for (const [location, pkgEntry] of Object.entries(lock.packages)) {
    if (!location) continue;
    const id = (pkgEntry.name ?? location.split('node_modules/').at(-1)) + '@' + pkgEntry.version;
    if (!components.has(id)) throw new Error(`Falta ${id} del lockfile en CycloneDX.`);
  }
  const rootRef = bom.metadata?.component?.['bom-ref'];
  const rootDepEdge = Array.isArray(bom.dependencies) && rootRef
    ? bom.dependencies.find(edge => edge.ref === rootRef)
    : null;
  for (const embedded of embeddedSbomComponents(pkg.version)) {
    const id = `${embedded.name}@${embedded.version}`;
    if (components.has(id)) continue;
    const bomRef = `embedded:${id}`;
    bom.components.push({
      'bom-ref': bomRef,
      type: embedded.type,
      name: embedded.name,
      version: embedded.version,
      licenses: [{ license: { id: embedded.license } }],
    });
    components.add(id);
    if (rootDepEdge && Array.isArray(rootDepEdge.dependsOn) && !rootDepEdge.dependsOn.includes(bomRef)) {
      rootDepEdge.dependsOn.push(bomRef);
    }
  }
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(bom, null, 2) + '\n');
  console.log(`CycloneDX: ${components.size} componentes (npm + nativos/embebidos) en ${output}`);
  return bom;
}

async function main(command) {
  switch (command) {
    case 'smoke':
      npm(['run', 'check']);
      execFileSync(process.execPath, ['--test', '--test-concurrency=1',
        'tests/integration/system-bar.test.ts', 'tests/integration/profiles-and-security.test.ts'], { cwd: root, stdio: 'inherit' });
      break;
    case 'security': {
      const failures = [];
      for (const mode of ['osv', 'tree']) {
        try { scan(mode, root); } catch (error) { failures.push(error.message); }
      }
      if (existsSync(unpacked) || existsSync(join(root, 'dist/ARCONTE-Setup-x64.exe'))) {
        const { verifyDistPrivacy } = await import('./verify-dist-privacy.cjs');
        try {
          const privacy = await verifyDistPrivacy(unpacked, { requireRuntime: true });
          if (!privacy.identifiersChecked) throw new Error('Falta la verificación de identificadores privados.');
          if (!privacy.electron?.hardened) {
            throw new Error('El runtime empaquetado carece de los fuses de release.');
          }
        } catch (error) { failures.push(error.message); }
      } else if (process.env.ARCONTE_REQUIRE_DIST === '1') {
        // Para una versión candidata no basta con las dependencias: sin paquete no se
        // comprobó ni la privacidad de lo distribuido ni los fuses de Electron.
        failures.push('Falta dist/win-unpacked: no se verificó el paquete (ARCONTE_REQUIRE_DIST=1).');
      } else {
        console.warn('AVISO: verificación PARCIAL. No existe dist/win-unpacked, así que NO se comprobó la privacidad ' +
          'del paquete ni los fuses de Electron. Empaqueta y repite, o usa ARCONTE_REQUIRE_DIST=1 para exigirlo.');
      }
      if (failures.length) throw new Error(failures.join('\n'));
      break;
    }
    case 'verify': {
      npm(['run', 'check']);
      npm(['run', 'test:integration']);
      const { verifyInstaller } = await import('./verify-installer-build.cjs');
      const record = await verifyInstaller(join(root, 'dist'));
      const { scanSingleArtifactPrivacy } = await import('./verify-dist-privacy.cjs');
      const sbom = join(root, 'dist/arconte.cdx.json');
      generateSbom(sbom);
      scanSingleArtifactPrivacy(sbom);
      console.log(`${record.installer} ${record.version} verificado, SHA-256 ${record.sha256}.`);
      break;
    }
    case 'sbom':
      generateSbom(process.argv[3]);
      break;
    default: throw new Error('Comando de verificación desconocido.');
  }
}

if (import.meta.main) {
  try { await main(process.argv[2]); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
