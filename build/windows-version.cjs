const { readFile, writeFile } = require('node:fs/promises');
const { createRequire } = require('node:module');
const { join } = require('node:path');
const { NtExecutable, NtExecutableResource, Resource } = createRequire(require.resolve('app-builder-lib'))('resedit');

// The Windows editor expands the text as well as the fixed fields. Only the text
// should use the same three components as NSIS, the relay, the bar and the DLL.
function normalizeVersionText(info, version) {
  const languages = info.getAllLanguagesForStringValues();
  if (!languages.length) throw new Error('Missing Windows version strings.');
  // Some inputs keep ProductName in the US English table and ProductVersion
  // in the neutral table. Validate every existing value before writing either.
  const tables = languages.map(lang => info.getStringValues(lang));
  const names = tables.filter(v => v.ProductName !== undefined);
  const versions = tables.filter(v => v.ProductVersion !== undefined);
  const fixed = info.fixedInfo;
  const numeric = [fixed.productVersionMS >>> 16, fixed.productVersionMS & 65535,
    fixed.productVersionLS >>> 16, fixed.productVersionLS & 65535].join('.');
  if (!names.length || names.some(v => v.ProductName !== 'ARCONTE') || !versions.length ||
      versions.some(v => ![version, version + '.0'].includes(v.ProductVersion)) || numeric !== version + '.0') {
    throw new Error('Windows product version does not match package.json.');
  }
  for (const lang of languages) {
    // The Electron runtime ships with its own vendor as CompanyName. Desktop must
    // name the holder of its copyright line, never the runtime's vendor.
    info.setStringValues(lang, { ProductName: 'ARCONTE', ProductVersion: version, CompanyName: 'ARCONTE' });
  }
}

async function setWindowsVersion(file) {
  // NtExecutable rejects a signed input. Never remove or replace a signature.
  const image = NtExecutable.from(await readFile(file));
  const resources = NtExecutableResource.from(image);
  const entries = Resource.VersionInfo.fromEntries(resources.entries);
  if (entries.length !== 1) throw new Error('Expected one Desktop version resource.');
  const info = entries[0];
  normalizeVersionText(info, require('../package.json').version);
  info.outputToResourceEntries(resources.entries);
  resources.outputResource(image);
  await writeFile(file, Buffer.from(image.generate()));
}

module.exports = async context => {
  if (context.electronPlatformName !== 'win32') return;
  if (context.packager.platformSpecificBuildOptions.signExecutable !== false) {
    throw new Error('Desktop version must be prepared before signing.');
  }
  await setWindowsVersion(join(context.appOutDir, 'ARCONTE.exe'));
  return require('./after-pack.cjs')(context);
};
module.exports.setWindowsVersion = setWindowsVersion;
module.exports.normalizeVersionText = normalizeVersionText;
