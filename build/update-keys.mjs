// Crea las claves que firman las versiones de ARCONTE. Lo ejecuta la persona responsable, una sola
// vez, en su terminal:   node build/update-keys.mjs <carpeta fuera del repositorio y de la nube>
// Las privadas quedan cifradas con su frase y nunca entran al repositorio ni a la CI.
import { createPublicKey, generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';

const NAMES = ['principal', 'reserva'];
const root = resolve(import.meta.dirname, '..');

function assertPhrase(value) {
  if (typeof value !== 'string' || value.trim().length < 12) throw new Error('La frase necesita al menos 12 caracteres.');
}

export function createUpdateKeys(folder, phrases) {
  for (const name of NAMES) assertPhrase(phrases[name]);
  const target = name => join(folder, name + '.pem');
  if (NAMES.some(name => existsSync(target(name)))) throw new Error('Las claves ya existen en esa carpeta. No se cambió nada.');
  const publicKeys = {};
  const files = NAMES.map(name => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: phrases[name] },
    });
    // Antes de escribirla: la frase abre la clave y la pareja coincide.
    if (createPublicKey({ key: privateKey, passphrase: phrases[name] }).export({ type: 'spki', format: 'pem' }) !== publicKey) {
      throw new Error('No se pudo comprobar la clave recién creada.');
    }
    publicKeys[name] = publicKey;
    return [target(name), privateKey];
  });
  mkdirSync(folder, { recursive: true });
  for (const [path, text] of files) writeFileSync(path, text, { flag: 'wx', mode: 0o600 });
  writeFileSync(join(folder, 'publicas.json'), JSON.stringify(publicKeys, null, 2) + '\n');
  return publicKeys;
}

/** Pide una frase sin mostrarla. Solo admite un terminal: nunca una tubería ni un argumento. */
export function askPhrase(question) {
  const { stdin, stdout } = process;
  if (!stdin.isTTY) throw new Error('Ejecuta esta orden en un terminal para escribir la frase.');
  stdout.write(question);
  return new Promise((done, cancel) => {
    let text = '';
    const finish = action => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener('data', read);
      stdout.write('\n');
      action();
    };
    const read = chunk => {
      for (const char of chunk) {
        if (char === '\r' || char === '\n') return finish(() => done(text));
        if (char === '\u0003') return finish(() => cancel(new Error('Cancelado.')));
        if (char === '\u007f' || char === '\b') text = text.slice(0, -1);
        else if (char >= ' ') text += char;
      }
    };
    stdin.setEncoding('utf8');
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on('data', read);
  });
}

export function assertPrivateFolder(folder) {
  if (!folder || !isAbsolute(folder)) throw new Error('Indica una carpeta con su ruta completa.');
  const inside = relative(root, folder);
  if (!inside || (!inside.startsWith('..') && !isAbsolute(inside))) throw new Error('Las claves no pueden guardarse en el repositorio.');
  if (/onedrive|dropbox|google drive|icloud/i.test(folder)) throw new Error('Elige una carpeta que no se sincronice con la nube.');
  return folder;
}

async function main() {
  const folder = assertPrivateFolder(process.argv[2]);
  if (NAMES.some(name => existsSync(join(folder, name + '.pem')))) throw new Error('Las claves ya existen en esa carpeta. No se cambió nada.');
  const phrases = {};
  for (const name of NAMES) {
    phrases[name] = await askPhrase(`Frase para la clave ${name} (12 caracteres o más, no se verá al escribir): `);
    assertPhrase(phrases[name]);
    if (await askPhrase('Repítela: ') !== phrases[name]) throw new Error('Las dos frases no coinciden. No se creó nada.');
  }
  createUpdateKeys(folder, phrases);
  console.log(`\nClaves creadas en ${folder}`);
  console.log('Copia reserva.pem a una memoria USB o a otro lugar seguro y guarda las dos frases en tu gestor de contraseñas.');
  console.log('Sin una clave y su frase no se podrá publicar ninguna actualización.');
  console.log(readFileSync(join(folder, 'publicas.json'), 'utf8'));
}

if (import.meta.main) {
  try { await main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
