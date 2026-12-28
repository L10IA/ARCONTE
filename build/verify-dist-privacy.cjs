const { closeSync, existsSync, fstatSync, lstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync } = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { hashFile } = require('./after-pack.cjs');
const { verifyElectronProvenance } = require('./verify-electron.cjs');

const MAX_SCAN_FILE_BYTES = 60 * 1024 * 1024;
const MAX_RUNTIME_BINARY_BYTES = 35 * 1024 * 1024;
const STREAM_CHUNK_BYTES = 4 * 1024 * 1024;
const STREAM_OVERLAP_BYTES = 512;

const REQUIRED_ARTIFACTS = [
  'resources/app.asar',
  // El relevo y los puentes que se usan desde el paquete: si falta uno,
  // la función que lo usa falla en el equipo del usuario, no en la compilación.
  'resources/arconte-mcp/ArconteMcp.exe',
  ...['mcp-stdio', 'bridge-policy', 'antigravity-mcp-server', 'claude-code-mcp-server', 'codex-mcp-server']
    .map(name => 'resources/mcp-bridges/src/' + name + '.mjs'),
  'resources/arconte-bar/ArconteBar.exe',
  'resources/egm/LICENSE',
  'resources/egm/NOTICE',
];

const PRIVATE_KEY_SENTINEL = '-----begin ' + '(?:[a-z0-9 ]+ )?private key' + '-----';

function loadAsar() {
  try {
    return require('@electron/asar');
  } catch {
    return null;
  }
}

function unescapeJsLiterals(text) {
  if (!text.includes('\\')) return text;
  return text
    .replace(/\\u\{([0-9a-fA-F]{1,6})\}/g, (_, hex) => {
      try {
        return String.fromCodePoint(parseInt(hex, 16));
      } catch {
        return '';
      }
    })
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function foldAccents(text) {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

// La lista de X-11 pertenece a quien califica la distribución (build/PRIVACY.md).
// Nunca se incluye su ruta, contenido ni expresiones en los informes.
function inside(root, file) {
  const rel = path.relative(root, file);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

function privateIdentifiers(artifactDir) {
  const filename = process.env.ARCONTE_PRIVACY_IDENTIFIERS;
  if (!filename || !path.isAbsolute(filename)) {
    throw new Error('Se requiere ARCONTE_PRIVACY_IDENTIFIERS con una ruta absoluta a la lista privada externa.');
  }
  let parsed;
  try {
    const stat = lstatSync(filename);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 65536) throw new Error();
    const resolved = realpathSync.native(filename);
    for (const root of [path.resolve(__dirname, '..'), artifactDir]) {
      if (inside(root, filename) || inside(realpathSync.native(root), resolved)) throw new Error();
    }
    parsed = JSON.parse(readFileSync(resolved, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('ARCONTE_PRIVACY_IDENTIFIERS debe indicar un JSON legible, sin enlaces y fuera del repositorio y del paquete.');
  }
  const terms = parsed?.terms;
  if (parsed?.version !== 1 || !Array.isArray(terms) || !terms.length || terms.length > 256 ||
      terms.some(term => typeof term !== 'string' || term.length > 96 ||
        foldAccents(term).replace(/\s/g, '').length < 3 || /[\x00-\x1f]/.test(term))) {
    throw new Error('Formato inválido en ARCONTE_PRIVACY_IDENTIFIERS. Se requiere versión 1 y términos válidos.');
  }
  // Los términos cortos también aparecen dentro de palabras comunes en las traducciones.
  // Exigir una palabra completa en ese caso, salvo las marcas retiradas, incluso concatenadas.
  const patterns = terms.map(term => {
    const plain = foldAccents(term.trim());
    // El resto de frases son literales. Un guion en un formato persistido no es un espacio.
    const escaped = plain.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&').replace(/ (?=hub$|bar$|clipboard$)/i, '[-_ ]?');
    if (plain.length > 4) return escaped;
    return '(?<![\\p{L}\\p{N}])' + escaped + '(?![\\p{L}\\p{N}])|' + escaped + '[-_ ]?(?:hub|bar|clipboard)';
  });
  return new RegExp(patterns.join('|'), 'iu');
}

function checkPrivateName(name, identifiers) {
  if (identifiers.test(foldAccents(unescapeJsLiterals(name)))) {
    const findings = [{ file: '[oculto]', pattern: 'private-identifier', encoding: 'path' }];
    throw Object.assign(new Error('Gate de privacidad: private-identifier en nombre de archivo o carpeta.'), { findings });
  }
}

const PRIVACY_RULES = [
  { id: 'onedrive-repo-path', pattern: new RegExp('onedrive\\\\documents\\\\' + 'arconte', 'i') },
  { id: 'private-key-pem', pattern: new RegExp(PRIVATE_KEY_SENTINEL, 'i') },
  { id: 'github-token', pattern: new RegExp('\\bgh[pousr]' + '_[A-Za-z0-9_]{10,}') },
  { id: 'github-fine-grained-token', pattern: /\bgithub_pat_[A-Za-z0-9_]+/ },
  { id: 'bearer-token', pattern: /\bBearer[ \t]+[A-Za-z0-9._~+/-]{16,}=*/i },
  { id: 'windows-user-profile', pattern: /\b[A-Z]:\\{1,2}Users\\{1,2}[A-Z0-9._-]+/i },
  { id: 'google-api-key', pattern: new RegExp('\\bAI' + 'za[A-Za-z0-9_-]{10,}') },
  { id: 'provider-sk-token', pattern: new RegExp('\\bsk-(?:proj-|ant-|live-|test-|or-v1-)?[A-Za-z0-9_-]{16,}') },
  { id: 'nvidia-api-key', pattern: new RegExp('\\bnv' + 'api-[A-Za-z0-9_-]{20,}') },
  { id: 'openrouter-api-key', pattern: new RegExp('\\bsk-' + 'or-v1-[A-Za-z0-9]{20,}') },
  {
    id: 'provider-extended-token',
    pattern: new RegExp(
      '\\b(?:' +
      ['hf', 'gsk', 'r8'].join('_[A-Za-z0-9_-]{12,}|') + '_[A-Za-z0-9_-]{12,}' +
      '|' + ['np' + 'm'].join('') + '_(?!config_|package_|lifecycle_|execpath|node_execpath)[A-Za-z0-9]{20,}' +
      '|' + ['xai', 'pplx', 'glpat'].join('-[A-Za-z0-9_-]{12,}|') + '-[A-Za-z0-9_-]{12,}' +
      '|' + 'ya' + '29\\.[A-Za-z0-9._-]{12,}' +
      '|' + 'sk' + '_(?:live|test)_[A-Za-z0-9_-]{12,}' +
      '|' + '(?:AK' + 'IA|AS' + 'IA)[0-9A-Z]{16}\\b' +
      '|' + 'xo' + 'x[baprs]-[A-Za-z0-9-]{10,}' +
      ')',
    ),
  },
  { id: 'jwt-token', pattern: /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/ },
  { id: 'posix-personal-path', pattern: /(?:^|[\s"'(=])\/(?:Users|home)\/[A-Za-z0-9_-][A-Za-z0-9._-]*/i },
  { id: 'local-file-url', pattern: /\bfile:\/\/\/?(?:[A-Za-z]:[\\/]|(?:Users|home)\/)/i },
];

const emailPattern = /\b[A-Z0-9._%+-]{1,64}@([A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,63})\b/gi;
const reservedDomain = /(?:^|\.)(?:example\.(?:com|org|net)|example|invalid|test|localhost)$/i;
const ALLOWED_LICENSE_EMAIL_FILES = new Set([
  'license',
  'license.electron.txt',
  'licenses.chromium.html',
  'resources/third-party-notices.md',
  'resources/egm/license',
  'resources/egm/notice',
  'resources/mcp-bridges/license',
]);
const bundledScripts = new Set(['resources/app.asar!/out/main.cjs', 'resources/app.asar!/out/renderer/main.js']);
const bundledExamples = [
  // LinkifyIt documenta el reconocimiento de correos en el comentario de su constructor.
  ['foo@bar.com', '"fuzzy" emails (', ').'],
  // entities/dist/generated/decode-data-html.js contiene esta secuencia en su tabla comprimida.
  ['z@aPeb95Si.ebcpputyvjB', "eb@Wl'", ')!,&a+0a'],
];

function isAllowedLicenseEmailFile(file) {
  const lower = String(file || '').replace(/\\/g, '/').toLowerCase();
  return ALLOWED_LICENSE_EMAIL_FILES.has(lower) || lower.startsWith('resources/arconte-bar/licenses/');
}

function containsPrivateEmail(file, text) {
  if (isAllowedLicenseEmailFile(file)) return false;
  for (const match of text.matchAll(emailPattern)) {
    if (reservedDomain.test(match[1])) continue;
    if (bundledScripts.has(file) && bundledExamples.some(([address, before, after]) =>
      match[0] === address && text.startsWith(before, match.index - before.length) &&
      text.startsWith(after, match.index + address.length))) continue;
    return true;
  }
  return false;
}

function isPriorityArtifact(relPosix) {
  const lower = relPosix.toLowerCase();
  if (lower === 'resources/app.asar') return true;
  if (lower.startsWith('resources/mcp-bridges/')) return true;
  if (lower.startsWith('resources/arconte-mcp/')) return true;
  if (lower.startsWith('resources/arconte-bar/')) return true;
  if (lower.startsWith('resources/egm/')) return true;
  if (lower.startsWith('locales/')) return true;
  if (/^resources\/[^/]+\.json$/i.test(lower)) return true;
  return false;
}

function shouldScanFile(relPosix, sizeBytes) {
  if (sizeBytes === 0) return false;
  if (isPriorityArtifact(relPosix)) {
    if (sizeBytes > MAX_SCAN_FILE_BYTES && relPosix.toLowerCase() !== 'resources/app.asar') {
      throw new Error(`Artefacto prioritario excede el límite de auditoría (${relPosix}: ${sizeBytes} bytes).`);
    }
    return true;
  }
  if (sizeBytes > MAX_SCAN_FILE_BYTES) return false;
  const lower = relPosix.toLowerCase();
  const isUpstreamLargeRuntime =
    sizeBytes > MAX_RUNTIME_BINARY_BYTES &&
    (lower.endsWith('.dll') || lower.endsWith('.bin') || lower.endsWith('.pak'));
  if (isUpstreamLargeRuntime) return false;
  return true;
}

function collectFiles(appOutDir, identifiers) {
  const found = [];
  const walk = relDir => {
    const absDir = relDir ? path.join(appOutDir, relDir) : appOutDir;
    for (const entryName of readdirSync(absDir)) {
      const relPosix = relDir ? `${relDir}/${entryName}` : entryName;
      checkPrivateName(relPosix, identifiers);
      const absPath = path.join(appOutDir, relPosix);
      const stat = lstatSync(absPath);
      if (stat.isSymbolicLink()) {
        throw new Error(`Se rechazó enlace simbólico en artefacto empaquetado: ${relPosix}`);
      }
      if (stat.isDirectory()) {
        walk(relPosix);
      } else if (stat.isFile()) {
        found.push({ relPosix, absPath, sizeBytes: stat.size });
      }
    }
  };
  walk('');
  return found.sort((a, b) => a.relPosix.localeCompare(b.relPosix));
}

function scanBuffer(relPosix, buffer, identifiers, { skipGenericEmails = false } = {}) {
  const hits = [];
  const utf8Raw = buffer.toString('utf8');
  const utf16Raw = buffer.toString('utf16le');
  const isTextLike = /\.(?:js|cjs|mjs|ts|tsx|json|txt|md|html|css|svg|yml|yaml|ics|nsh)$/i.test(relPosix);
  const candidates = [
    { name: 'utf8', text: utf8Raw },
    { name: 'utf16le', text: utf16Raw },
    ...(isTextLike ? [
      { name: 'utf8-decoded', text: foldAccents(unescapeJsLiterals(utf8Raw)) },
    ] : []),
  ];
  // Las cadenas anchas de un ejecutable también pueden empezar en un byte impar.
  const personal = candidates.find(enc => identifiers.test(foldAccents(enc.text)));
  if (personal || identifiers.test(foldAccents(buffer.toString('utf16le', 1)))) {
    hits.push({ file: relPosix, pattern: 'private-identifier', encoding: personal?.name ?? 'utf16le-odd' });
  }
  for (const rule of PRIVACY_RULES) {
    for (const enc of candidates) {
      rule.pattern.lastIndex = 0;
      if (rule.pattern.test(enc.text)) {
        hits.push({ file: relPosix, pattern: rule.id, encoding: enc.name });
        break;
      }
    }
  }
  if (!skipGenericEmails) {
    const email = candidates.find(enc => containsPrivateEmail(relPosix, enc.text));
    if (email) hits.push({ file: relPosix, pattern: 'email-address', encoding: email.name });
  }
  return hits;
}

function scanAsarArchive(relPosix, asarPath, identifiers) {
  const asar = loadAsar();
  if (!asar) {
    throw new Error(`No está disponible @electron/asar para auditar ${relPosix}.`);
  }
  asar.uncache(asarPath);
  const entries = asar.listPackage(asarPath, { isPack: false });
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error(`El archivo ASAR no contiene entradas verificables: ${relPosix}.`);
  }
  let dirsSeen = 0;
  let scannedInside = 0;
  const findings = [];
  for (const rawEntry of entries) {
    const cleanEntry = rawEntry.replace(/^[/\\]+/, '');
    if (!cleanEntry) {
      throw new Error(`Entrada vacía o inválida en ${relPosix}.`);
    }
    checkPrivateName(cleanEntry, identifiers);
    const stat = asar.statFile(asarPath, cleanEntry, false);
    if (!stat) {
      throw new Error(`No se pudo inspeccionar entrada en ${relPosix}: ${cleanEntry}`);
    }
    if (stat.files) {
      dirsSeen += 1;
      continue;
    }
    if (stat.link) {
      throw new Error(`Se rechazó enlace simbólico dentro de ${relPosix}: ${cleanEntry}`);
    }
    const buf = asar.extractFile(asarPath, cleanEntry);
    if (stat.integrity?.algorithm !== 'SHA256' ||
        stat.integrity.hash !== createHash('sha256').update(buf).digest('hex')) {
      throw new Error(`Integridad ASAR incorrecta: ${cleanEntry}`);
    }
    scannedInside += 1;
    findings.push(...scanBuffer(`${relPosix}!/${cleanEntry.split('\\').join('/')}`, buf, identifiers));
  }
  if (scannedInside === 0 || dirsSeen + scannedInside !== entries.length) {
    throw new Error(
      `Cobertura incompleta en ${relPosix}: ${scannedInside} archivos y ${dirsSeen} carpetas de ${entries.length} entradas.`,
    );
  }
  return { scannedInside, findings };
}

function defaultElectronDistDir() {
  try {
    return path.join(path.dirname(require.resolve('electron/package.json')), 'dist');
  } catch {
    return null;
  }
}

async function verifyLargeRuntimeFileAgainstUpstream(entry, electronDistDir) {
  if (!electronDistDir) {
    throw new Error(`No existe directorio upstream de Electron para verificar archivo grande: ${entry.relPosix}`);
  }
  const resolvedDist = path.resolve(electronDistDir);
  const candidate = path.resolve(resolvedDist, entry.relPosix);
  const relToDist = path.relative(resolvedDist, candidate);
  if (!relToDist || relToDist === '..' || relToDist.startsWith('..' + path.sep) || path.isAbsolute(relToDist)) {
    throw new Error(`Ruta inválida al verificar binario upstream: ${entry.relPosix}`);
  }
  const stat = lstatSync(candidate, { throwIfNoEntry: false });
  if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`Archivo grande no verificado contra el runtime upstream de Electron (${entry.relPosix}).`);
  }
  const [actualSha256, upstreamSha256] = await Promise.all([hashFile(entry.absPath), hashFile(candidate)]);
  if (actualSha256 !== upstreamSha256) {
    throw new Error(`Archivo grande difiere del runtime upstream de Electron (${entry.relPosix}).`);
  }
  return upstreamSha256;
}

function scanSingleArtifactPrivacy(filePath, label = path.basename(filePath), options = {}) {
  if (typeof filePath !== 'string' || !filePath.trim()) {
    throw new Error('scanSingleArtifactPrivacy requiere una ruta de archivo.');
  }
  const resolved = path.resolve(filePath);
  const identifiers = privateIdentifiers(path.dirname(resolved));
  checkPrivateName(path.basename(resolved), identifiers);
  checkPrivateName(label, identifiers);
  const preStat = lstatSync(resolved, { throwIfNoEntry: false });
  if (!preStat || preStat.isSymbolicLink() || !preStat.isFile()) {
    throw new Error(`Artefacto inválido o enlace simbólico rechazado en auditoría de privacidad: ${label}`);
  }
  const fd = openSync(resolved, 'r');
  const seen = new Set();
  const findings = [];
  let fileSize = 0;
  try {
    const fdStat = fstatSync(fd);
    if (!fdStat.isFile()) {
      throw new Error(`Artefacto no regular rechazado en auditoría de privacidad: ${label}`);
    }
    fileSize = fdStat.size;
    if (fileSize === 0) {
      throw new Error('Artefacto vacío en la auditoría de privacidad.');
    }
    const step = STREAM_CHUNK_BYTES - STREAM_OVERLAP_BYTES;
    const chunkBuf = Buffer.allocUnsafe(Math.min(STREAM_CHUNK_BYTES, fileSize));
    for (let offset = 0; offset < fileSize; offset += step) {
      const toRead = Math.min(chunkBuf.length, fileSize - offset);
      let readTotal = 0;
      while (readTotal < toRead) {
        const n = readSync(fd, chunkBuf, readTotal, toRead - readTotal, offset + readTotal);
        if (n <= 0) break;
        readTotal += n;
      }
      if (readTotal !== toRead) throw new Error('Lectura incompleta durante la auditoría de privacidad.');
      for (const hit of scanBuffer(label, chunkBuf.subarray(0, readTotal), identifiers, options)) {
        const key = `${hit.pattern}|${hit.encoding}`;
        if (!seen.has(key)) {
          seen.add(key);
          findings.push(hit);
        }
      }
      if (offset + readTotal >= fileSize) break;
    }
  } finally {
    closeSync(fd);
  }
  if (findings.length > 0) {
    const details = findings.slice(0, 20).map(hit => `${hit.file} [${hit.pattern} · ${hit.encoding}]`).join('; ');
    throw Object.assign(new Error(`Gate de privacidad de artefacto falló. ${findings.length} hallazgo(s): ${details}`), { findings });
  }
  return { file: label, scannedBytes: fileSize, findings: [], identifiersChecked: true, passed: true };
}

async function verifyDistPrivacy(appOutDir, { requireRuntime = false, electronDistDir = defaultElectronDistDir() } = {}) {
  if (typeof appOutDir !== 'string' || !appOutDir.trim()) {
    throw new Error('verifyDistPrivacy requiere la ruta de appOutDir.');
  }
  const resolved = path.resolve(appOutDir);
  if (!existsSync(resolved)) {
    throw new Error('No existe appOutDir para auditar privacidad.');
  }
  const rootStat = lstatSync(resolved);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error('appOutDir debe ser un directorio real sin enlaces simbólicos.');
  }

  const identifiers = privateIdentifiers(resolved);
  const entries = collectFiles(resolved, identifiers);
  const present = new Set(entries.filter(entry => entry.sizeBytes > 0).map(entry => entry.relPosix));
  const missing = REQUIRED_ARTIFACTS.filter(file => !present.has(file));
  if (requireRuntime && !present.has('ARCONTE.exe')) missing.push('ARCONTE.exe');
  let electron = null;
  const skippedBySize = [];
  const verifiedUpstreamBinaries = [];
  let filesScanned = 0;
  let asarFilesScanned = 0;
  const findings = [];

  for (const entry of entries) {
    if (entry.relPosix === 'ARCONTE.exe') {
      electron = await verifyElectronProvenance(resolved);
      continue;
    }
    if (entry.sizeBytes === 0) continue;
    if (!shouldScanFile(entry.relPosix, entry.sizeBytes)) {
      const upstreamSha256 = await verifyLargeRuntimeFileAgainstUpstream(entry, electronDistDir);
      verifiedUpstreamBinaries.push({ file: entry.relPosix, bytes: entry.sizeBytes, upstreamSha256 });
      skippedBySize.push({ file: entry.relPosix, bytes: entry.sizeBytes, upstreamSha256 });
      continue;
    }
    if (entry.relPosix.toLowerCase() === 'resources/app.asar') {
      const asarReport = scanAsarArchive(entry.relPosix, entry.absPath, identifiers);
      asarFilesScanned += asarReport.scannedInside;
      filesScanned += asarReport.scannedInside;
      findings.push(...asarReport.findings);
      continue;
    }
    filesScanned += 1;
    const buffer = readFileSync(entry.absPath);
    findings.push(...scanBuffer(entry.relPosix, buffer, identifiers));
  }

  if (findings.length > 0 || missing.length > 0) {
    const details = findings
      .slice(0, 20)
      .map(hit => `${hit.file} [${hit.pattern} · ${hit.encoding}]`)
      .join('; ');
    const reasons = [];
    if (missing.length) reasons.push('Faltan archivos obligatorios o están vacíos: ' + missing.join(', '));
    if (findings.length) reasons.push(findings.length + ' hallazgo(s): ' + details);
    throw Object.assign(new Error('Gate de privacidad de distribución falló. ' + reasons.join('. ')), { missing, findings });
  }

  return {
    filesScanned,
    asarFilesScanned,
    electron,
    skippedBySize,
    verifiedUpstreamBinaries,
    findings: [],
    identifiersChecked: true,
    passed: true,
  };
}

if (require.main === module) {
  const targetDir = process.argv[2];
  verifyDistPrivacy(targetDir, { requireRuntime: true })
    .then(report => {
      console.log(`verify-dist-privacy OK: ${report.filesScanned} archivos verificados (${report.asarFilesScanned} dentro de app.asar)`);
    })
    .catch(err => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}

module.exports = { verifyDistPrivacy, scanSingleArtifactPrivacy };
