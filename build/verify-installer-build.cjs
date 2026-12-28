const { existsSync } = require('node:fs');
const { readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');
const asar = require('@electron/asar');
const { TEMPLATE_STATE, collectPackagedEntries, renderManifest, hashFile, locateBuilderLibrary, sha256, verifyNativeProgress } = require('./after-pack.cjs');
const { verifyDistPrivacy, scanSingleArtifactPrivacy } = require('./verify-dist-privacy.cjs');

const SETUP = 'ARCONTE-Setup-x64.exe';
const RECEIPT = 'installer-verification.json';

function verifyVersion(pkg, lock, bundled) {
  if (!pkg.version || !pkg.name || [lock, lock.packages?.[''], bundled].some(other =>
    other?.version !== pkg.version || other.name !== pkg.name)) {
    throw new Error('Nombre o versión incoherente entre package.json, package-lock.json y app.asar.');
  }
  return pkg.version;
}

async function verifyPayload(appOutDir, packaged, buildDir = __dirname) {
  const notice = 'resources/THIRD-PARTY-NOTICES.md';
  if (packaged.hashes[notice] !== await hashFile(path.join(__dirname, '..', 'THIRD-PARTY-NOTICES.md'))) {
    throw new Error(`Falta o difiere el aviso de terceros: ${notice}`);
  }
  const manifest = await readFile(path.join(buildDir, 'generated/remove-files.nsh'), 'utf8');
  if (manifest !== renderManifest(packaged)) throw new Error('El manifiesto NSIS difiere del contenido de win-unpacked.');
  const nativeDir = path.join(buildDir, 'generated/native-progress');
  const nativeDll = path.join(nativeDir, 'x86-unicode/ArconteProgress.dll');
  let nativeProgressSha256;
  if (buildDir === __dirname || existsSync(nativeDir)) {
    if (!existsSync(nativeDll)) {
      throw new Error('Falta ArconteProgress.dll para auditar privacidad en generated/native-progress/x86-unicode/ArconteProgress.dll.');
    }
    scanSingleArtifactPrivacy(nativeDll, 'ArconteProgress.dll');
    nativeProgressSha256 = (await verifyNativeProgress(buildDir)).dllSha256;
  }
  const privacy = await verifyDistPrivacy(appOutDir, { requireRuntime: true });
  if (!privacy.identifiersChecked) throw new Error('Falta la verificación de identificadores privados.');
  if (!privacy.electron?.hardened) throw new Error('El runtime empaquetado carece de los fuses de release.');
  const bundled = JSON.parse(asar.extractFile(path.join(appOutDir, 'resources/app.asar'), 'package.json'));
  const version = verifyVersion(require('../package.json'), require('../package-lock.json'), bundled);
  return { privacy, version, manifestSha256: sha256(manifest), nativeProgressSha256 };
}

async function installerRecord(outDir, payload) {
  if (!/^[A-F0-9]{64}$/.test(payload.nativeProgressSha256 ?? '')) {
    throw new Error('Se requiere la huella verificada de ArconteProgress.dll.');
  }
  const setupPath = path.join(outDir, SETUP);
  // La excepción de correos del contenedor NSIS no se extiende a la lista privada.
  scanSingleArtifactPrivacy(setupPath, SETUP, { skipGenericEmails: true });
  return { installer: SETUP, sha256: await hashFile(setupPath),
    version: payload.version, manifestSha256: payload.manifestSha256, nativeProgressSha256: payload.nativeProgressSha256 };
}

async function verifyInstaller(outDir) {
  const appOutDir = path.join(outDir, 'win-unpacked');
  const payload = await verifyPayload(appOutDir, await collectPackagedEntries(appOutDir));
  return verifyInstallerRecord(outDir, payload);
}

async function verifyInstallerRecord(outDir, payload) {
  const file = path.join(outDir, RECEIPT);
  scanSingleArtifactPrivacy(file, RECEIPT);
  const record = JSON.parse(await readFile(file, 'utf8'));
  const expected = await installerRecord(outDir, payload);
  if (!record || Object.keys(record).length !== Object.keys(expected).length ||
      Object.entries(expected).some(([key, value]) => !Object.hasOwn(record, key) || record[key] !== value)) {
    throw new Error('El instalador, la versión, el complemento o el manifiesto difieren del registro del hook NSIS.');
  }
  return expected;
}

// afterAllArtifactBuild hook: stops the build unless the installer is what the
// other build files assume it is.
module.exports = async ({ artifactPaths, outDir }) => {
  const installers = artifactPaths.filter((artifact) => artifact.toLowerCase().endsWith('.exe'));
  if (installers.length === 0) throw new Error('Falta el instalador ejecutable para verificar su privacidad.');

  // after-pack.cjs points electron-builder at a patched copy of its NSIS
  // templates through an internal property. If a future version stopped
  // honouring it, the installer would silently be built from the original
  // templates again.
  const state = globalThis[TEMPLATE_STATE];
  if (!state) throw new Error('The NSIS templates were not prepared by build/after-pack.cjs.');
  if (JSON.stringify(await verifyNativeProgress()) !== JSON.stringify(state.nativeProgress)) {
    throw new Error('Native progress inputs or binary changed during the NSIS build.');
  }
  const library = locateBuilderLibrary();
  const nsisUtil = require(path.join(library.directory, 'out', 'targets', 'nsis', 'nsisUtil.js'));
  const reads = state.reads;
  if (reads === 0 || nsisUtil.nsisTemplatesDir !== state.directory) {
    throw new Error('electron-builder did not build the installer from the patched NSIS templates. Review build/after-pack.cjs.');
  }
  for (const patch of state.patches) {
    const current = sha256(await readFile(path.join(state.directory, patch.file), 'utf8'));
    if (current !== patch.patchedSha256) throw new Error(`${patch.file} changed during the build.`);
  }

  // The installer checks every extracted file against the SHA-256 recorded in
  // the manifest. If the packaged files changed after the manifest was written
  // (signing does that), or a file was added that the manifest does not list,
  // the installer would refuse its own payload or leave a file unchecked.
  const packaged = await collectPackagedEntries(state.appOutDir);
  const expected = state.manifest;
  const differences = [...new Set([...packaged.files, ...expected.files])]
    .filter((name) => packaged.hashes[name] !== expected.hashes[name]);
  if (differences.length > 0) {
    throw new Error(`The packaged files no longer match the installer's manifest: ${differences.length} entries. The manifest must be written after the last step that changes them.`);
  }

  const payload = await verifyPayload(state.appOutDir, packaged);
  if (payload.nativeProgressSha256 !== state.nativeProgress.dllSha256) {
    throw new Error('ArconteProgress.dll changed during verification.');
  }
  const privacyReport = payload.privacy;

  // Fault injection exists for QA fixtures only, and a fixture must never be
  // mistaken for the installer that is shipped.
  const faults = process.env.ARCONTE_INSTALLER_FAULTS === '1';
  const named = installers.filter((artifact) => path.basename(artifact).includes('FAULTS'));
  if (faults && (named.length !== installers.length || path.resolve(outDir) === path.resolve(__dirname, '..', 'dist'))) {
    throw new Error('An installer compiled with ARCONTE_INSTALLER_FAULTS=1 must have FAULTS in its file name and be written outside dist.');
  }
  if (!faults && named.length > 0) throw new Error('Only an installer compiled with ARCONTE_INSTALLER_FAULTS=1 may be named FAULTS.');

  if (!faults && !installers.includes(path.join(outDir, SETUP))) {
    throw new Error('Falta el instalador de distribución esperado para verificar su privacidad.');
  }
  for (const installer of installers) {
    if (faults || installer !== path.join(outDir, SETUP)) {
      scanSingleArtifactPrivacy(installer, path.basename(installer), { skipGenericEmails: true });
    }
  }
  if (!faults) {
    await writeFile(path.join(outDir, RECEIPT), JSON.stringify(await installerRecord(outDir, payload), null, 2) + '\n');
  }

  console.log(`  • NSIS templates  patched copy used (${reads} reads) from app-builder-lib ${library.version}: ${state.patches.map((patch) => patch.file).join(', ')}`);
  console.log(`  • payload         ${packaged.files.length} files match the manifest${faults ? '; FAULT INJECTION ENABLED (QA fixture)' : ''}`);
  console.log(`  • privacy gate    ${privacyReport.filesScanned} packaged artifacts verified clean (${privacyReport.asarFilesScanned} inside app.asar)`);
  console.log(`  • native progress ${state.nativeProgress.dllSha256} matches its source and build record`);
  return [];
};

module.exports.verifyInstaller = verifyInstaller;
module.exports.verifyVersion = verifyVersion;
module.exports.verifyPayload = verifyPayload;
module.exports.verifyInstallerRecord = verifyInstallerRecord;

if (require.main === module) {
  verifyInstaller(path.resolve(process.argv[2] || 'dist')).then(record => console.log(record)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
