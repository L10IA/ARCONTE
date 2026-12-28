// Prepares what the harness compiles against, using the real generator in
// build/after-pack.cjs:
//   synthetic-manifest.nsh  a small packaged-file manifest
//   packaged-manifest.nsh   the real one, when a packaged build is given
//   nsis-templates/         the patched copy of electron-builder's templates
//   messages.nsh            the templates' messages, for the complete script
// It also checks that unsafe packaged names are refused, and prints the paths
// of the original and the patched templates as JSON.
const { readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');

const [, , afterPackPath, outputDirectory, unpackedDirectory] = process.argv;
const afterPack = require(afterPackPath);

(async () => {
  const synthetic = {
    files: ['ARCONTE.exe', 'locales/en-US.pak', 'locales/es.pak', 'resources.pak', 'resources/app.asar', 'zz-last.dat'],
    directories: ['locales', 'resources'],
  };
  writeFileSync(path.join(outputDirectory, 'synthetic-manifest.nsh'), afterPack.renderManifest(synthetic));
  if (unpackedDirectory) {
    const packaged = await afterPack.collectPackagedEntries(unpackedDirectory);
    writeFileSync(path.join(outputDirectory, 'packaged-manifest.nsh'), afterPack.renderManifest(packaged));
  }
  // Manifests of the synthetic payloads the update cases install: name=directory.
  for (const argument of process.argv.slice(5)) {
    const [name, directory] = argument.split('=');
    writeFileSync(path.join(outputDirectory, `${name}-manifest.nsh`), afterPack.renderManifest(await afterPack.collectPackagedEntries(directory)));
  }
  for (const name of ['a"b', 'a$b', 'a`b', 'a\nb']) {
    let refused = false;
    try { afterPack.renderManifest({ files: [name], directories: [] }); } catch { refused = true; }
    if (!refused) throw new Error(`Unsafe packaged name accepted: ${JSON.stringify(name)}`);
  }

  const library = afterPack.locateBuilderLibrary();
  const patched = await afterPack.prepareNsisTemplates(library.templates, outputDirectory, library.version);

  // The same LangString lines electron-builder derives from its message files,
  // for the two languages the harness declares.
  const yaml = require(require.resolve('js-yaml', { paths: [library.directory] }));
  const { lcid, toLangWithRegion } = require(path.join(library.directory, 'out', 'util', 'langs.js'));
  const languages = ['en_US', 'es_ES'];
  const lines = [];
  for (const file of ['messages.yml', 'assistedMessages.yml']) {
    const messages = yaml.load(readFileSync(path.join(library.templates, file), 'utf8'));
    for (const [id, translations] of Object.entries(messages)) {
      const missing = new Set(languages);
      for (const [language, value] of Object.entries(translations)) {
        const withRegion = toLangWithRegion(language);
        if (!languages.includes(withRegion)) continue;
        lines.push(`LangString ${id} ${lcid[withRegion]} "${value.replace(/\n/g, '$\\r$\\n')}"`);
        missing.delete(withRegion);
      }
      for (const language of missing) lines.push(`LangString ${id} ${lcid[language]} "${translations.en.replace(/\n/g, '$\\r$\\n')}"`);
    }
  }
  writeFileSync(path.join(outputDirectory, 'messages.nsh'), `${lines.join('\n')}\n`);

  console.log(JSON.stringify({ originalTemplates: library.templates, patchedTemplates: patched.directory, appBuilderLibVersion: library.version }));
})().catch((error) => { console.error(error.message); process.exit(1); });
