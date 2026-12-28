// Checks that build/after-pack.cjs replaces only a template copy it generated
// itself. Every case works inside the directory given as the second argument.
// Prints one JSON array of { case, ok, note }.
const { existsSync, mkdirSync, readFileSync, rmdirSync, symlinkSync, writeFileSync } = require('node:fs');
const path = require('node:path');

const [, , afterPackPath, workDirectory] = process.argv;
const afterPack = require(afterPackPath);
const library = afterPack.locateBuilderLibrary();
const results = [];
const record = 'ARCONTE-PROVENANCE.json';

async function refuses(root) {
  try { await afterPack.prepareNsisTemplates(library.templates, root, library.version); return null; } catch (error) { return error.message; }
}
function scenario(name) {
  const root = path.join(workDirectory, name);
  mkdirSync(root, { recursive: true });
  return { root, target: path.join(root, 'nsis-templates') };
}
const add = (name, ok, note = '') => results.push({ case: name, ok: Boolean(ok), note: String(note ?? '') });

(async () => {
  // A folder of the user's with that name, without any record.
  let { root, target } = scenario('ajena');
  mkdirSync(target); writeFileSync(path.join(target, 'mi-archivo.txt'), 'del usuario');
  let message = await refuses(root);
  add('carpeta sin registro de procedencia: no se borra', message && readFileSync(path.join(target, 'mi-archivo.txt'), 'utf8') === 'del usuario', message);

  // A record that merely exists, or that names another generator.
  ({ root, target } = scenario('registro-vacio'));
  mkdirSync(target); writeFileSync(path.join(target, record), '{}'); writeFileSync(path.join(target, 'mi-archivo.txt'), 'del usuario');
  message = await refuses(root);
  add('registro presente pero vacío: no se borra', message && existsSync(path.join(target, 'mi-archivo.txt')), message);

  ({ root, target } = scenario('registro-ilegible'));
  mkdirSync(target); writeFileSync(path.join(target, record), 'esto no es JSON'); writeFileSync(path.join(target, 'mi-archivo.txt'), 'del usuario');
  message = await refuses(root);
  add('registro ilegible: no se borra', message && existsSync(path.join(target, 'mi-archivo.txt')), message);

  // A genuine copy is replaced; one whose patched file was altered is not.
  ({ root, target } = scenario('propia'));
  const first = await afterPack.prepareNsisTemplates(library.templates, root, library.version);
  writeFileSync(path.join(target, 'sobrante.txt'), 'de una generación anterior');
  message = await refuses(root);
  add('copia propia: se sustituye', message === null && !existsSync(path.join(target, 'sobrante.txt')) && existsSync(path.join(target, record)), message);
  add('la copia regenerada es idéntica', JSON.stringify(first.patches) === JSON.stringify(JSON.parse(readFileSync(path.join(target, record), 'utf8')).patches));

  writeFileSync(path.join(target, 'installer.nsi'), 'contenido cambiado');
  message = await refuses(root);
  add('archivo parcheado alterado: no se borra', message && readFileSync(path.join(target, 'installer.nsi'), 'utf8') === 'contenido cambiado', message);

  // Links: the copy itself, something inside it, and the generation directory.
  ({ root, target } = scenario('copia-enlace'));
  const elsewhere = path.join(root, 'otro-lugar'); mkdirSync(elsewhere); writeFileSync(path.join(elsewhere, 'mi-archivo.txt'), 'del usuario');
  symlinkSync(elsewhere, target, 'junction');
  message = await refuses(root);
  add('la copia es un enlace: no se borra ni se sigue', message && existsSync(path.join(elsewhere, 'mi-archivo.txt')), message);
  rmdirSync(target);

  ({ root, target } = scenario('enlace-dentro'));
  await afterPack.prepareNsisTemplates(library.templates, root, library.version);
  const outside = path.join(root, 'fuera'); mkdirSync(outside); writeFileSync(path.join(outside, 'mi-archivo.txt'), 'del usuario');
  symlinkSync(outside, path.join(target, 'enlace'), 'junction');
  message = await refuses(root);
  add('enlace dentro de la copia: no se borra', message && existsSync(path.join(outside, 'mi-archivo.txt')) && existsSync(path.join(target, 'installer.nsi')), message);
  rmdirSync(path.join(target, 'enlace'));

  ({ root } = scenario('padre-enlace'));
  const real = path.join(root, 'real'); mkdirSync(real);
  await afterPack.prepareNsisTemplates(library.templates, real, library.version);
  const redirected = path.join(root, 'redirigido');
  symlinkSync(real, redirected, 'junction');
  message = await refuses(redirected);
  add('directorio de generación redirigido: no se borra', message && existsSync(path.join(real, 'nsis-templates', record)), message);
  rmdirSync(redirected);

  ({ root } = scenario('padre-enlace-vacio'));
  const empty = path.join(root, 'real'); mkdirSync(empty);
  symlinkSync(empty, path.join(root, 'redirigido'), 'junction');
  message = await refuses(path.join(root, 'redirigido'));
  add('directorio de generación redirigido y vacío: no se genera a través del enlace', message && !existsSync(path.join(empty, 'nsis-templates')), message);
  rmdirSync(path.join(root, 'redirigido'));

  message = await refuses('generated');
  add('ruta relativa: se rechaza', message, message);

  // A patched template below a subfolder is under the same rule.
  const nestedName = 'include/installer.nsh';
  ({ root, target } = scenario('anidado'));
  const nested = await afterPack.prepareNsisTemplates(library.templates, root, library.version);
  add('la copia registra el archivo parcheado de la subcarpeta', nested.patches.some((patch) => patch.file === nestedName), nested.patches.map((patch) => patch.file).join(', '));
  writeFileSync(path.join(target, 'include', 'installer.nsh'), 'contenido cambiado');
  message = await refuses(root);
  add('archivo parcheado de una subcarpeta alterado: no se borra', message && message.includes(nestedName) && readFileSync(path.join(target, 'include', 'installer.nsh'), 'utf8') === 'contenido cambiado' &&
    existsSync(path.join(target, 'installer.nsi')), message);

  // A record that names a file outside the copy is not a record of ours,
  // even if that file exists and has the content the record says.
  const outsideText = 'archivo del usuario fuera de la copia';
  for (const [name, describe] of [
    ['ruta con ..', (base) => '../fuera.txt'],
    ['ruta con .. tras una subcarpeta', (base) => 'include/../../fuera.txt'],
    ['ruta absoluta', (base) => path.join(base, 'fuera.txt')],
    ['ruta absoluta con barras', (base) => path.join(base, 'fuera.txt').replaceAll('\\', '/')],
    ['ruta de red', (base) => '//servidor/recurso/fuera.txt'],
    ['subcarpeta con barra invertida', (base) => 'include\\installer.nsh'],
    ['nombre vacío entre barras', (base) => 'include//installer.nsh'],
    ['nombre que empieza por punto', (base) => 'include/.oculto'],
  ]) {
    ({ root, target } = scenario(`registro-${results.length}`));
    await afterPack.prepareNsisTemplates(library.templates, root, library.version);
    writeFileSync(path.join(root, 'fuera.txt'), outsideText);
    const tampered = JSON.parse(readFileSync(path.join(target, record), 'utf8'));
    tampered.patches.push({ file: describe(root), sourceSha256: afterPack.sha256(outsideText), patchedSha256: afterPack.sha256(outsideText) });
    writeFileSync(path.join(target, record), JSON.stringify(tampered));
    message = await refuses(root);
    add(`registro con ${name}: no se borra nada`, message && readFileSync(path.join(root, 'fuera.txt'), 'utf8') === outsideText && existsSync(path.join(target, 'installer.nsi')) &&
      existsSync(path.join(target, 'include', 'installer.nsh')), `${describe(root)} -> ${message}`);
  }

  // The seam of the test harness cannot be in what the installer is built from.
  const seams = async (name, text) => {
    const directory = path.join(scenario(`costura-${results.length}`).root, 'build');
    mkdirSync(directory);
    writeFileSync(path.join(directory, name), text);
    try { await afterPack.assertNoHarnessSeams(directory); return null; } catch (error) { return error.message; }
  };
  message = await seams('installer.nsh', '!macro ArconteOtra\n!macroend\n!ifmacrodef ArconteDataBeforePurge\n  !insertmacro ArconteDataBeforePurge\n!endif\n!ifndef ARCONTE_TEST_HARNESS\n!endif\n');
  add('fuentes que solo mencionan la costura: se aceptan', message === null, message);
  message = await seams('installer.nsh', 'Var x\n  !macro ArconteDataBeforePurge\n  !macroend\n');
  add('una fuente define la costura de prueba: el build se rechaza', message && message.includes('installer.nsh'), message);
  message = await seams('otro.nsh', '!define ARCONTE_TEST_HARNESS\n');
  add('una fuente se declara arnés de pruebas: el build se rechaza', message && message.includes('otro.nsh'), message);
  message = await seams('otro.NSH', '!DEFINE /ifndef ARCONTE_TEST_HARNESS 1\n');
  add('la declaración con otra forma también se rechaza', message && message.includes('otro.NSH'), message);
  try { await afterPack.assertNoHarnessSeams(path.dirname(afterPackPath)); add('las fuentes de build de esta copia no llevan la costura', true); }
  catch (error) { add('las fuentes de build de esta copia no llevan la costura', false, error.message); }

  console.log(JSON.stringify(results));
})().catch((error) => { console.error(error.stack); process.exit(1); });
