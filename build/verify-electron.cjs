const { createHash } = require('node:crypto');
const { closeSync, fstatSync, lstatSync, openSync, readSync } = require('node:fs');
const { copyFile, mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { getRawHeader } = require('@electron/asar');
const { flipFuses, FuseV1Options, FuseVersion, getCurrentFuseWire } = require('@electron/fuses');
const { AppInfo } = require('app-builder-lib/out/appInfo');
const { addWinAsarIntegrity } = require('app-builder-lib/out/electron/electronWin');
const { editWindowsResources } = require('app-builder-lib/out/util/resEdit');
const { hashFile } = require('./after-pack.cjs');
const metadata = require('../package.json');
const lock = require('../package-lock.json');

// Independiente del YAML: quitar un fuse allí debe hacer fallar la verificación.
// `RunAsNode: false` (ADR 0014): un ARCONTE.exe firmado no debe ejecutar scripts ajenos.
const releaseFuses = {
  version: FuseVersion.V1,
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableCookieEncryption]: false,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
  [FuseV1Options.LoadBrowserProcessSpecificV8Snapshot]: false,
  [FuseV1Options.GrantFileProtocolExtraPrivileges]: true,
};

function hashFileRange(fd, hash, start, end, chunkBuf) {
  let offset = start;
  while (offset < end) {
    const toRead = Math.min(chunkBuf.length, end - offset);
    const bytesRead = readSync(fd, chunkBuf, 0, toRead, offset);
    if (bytesRead <= 0) {
      throw new Error(`Lectura inesperada al calcular digest PE en offset ${offset}.`);
    }
    hash.update(chunkBuf.subarray(0, bytesRead));
    offset += bytesRead;
  }
}

/**
 * Calcula el digest Authenticode SHA-256 de un binario PE/COFF (excluyendo
 * únicamente CheckSum, Security Directory entry y tabla de certificados anexada).
 */
function peAuthenticodeDigest(filePath, { padTrailingZeros = 0 } = {}) {
  if (!Number.isInteger(padTrailingZeros) || padTrailingZeros < 0 || padTrailingZeros >= 8) {
    throw new Error('padTrailingZeros debe estar entre 0 y 7.');
  }
  const resolved = path.resolve(filePath);
  const preStat = lstatSync(resolved, { throwIfNoEntry: false });
  if (!preStat || preStat.isSymbolicLink() || !preStat.isFile()) {
    throw new Error(`Archivo PE inválido o symlink rechazado: ${filePath}`);
  }
  const fd = openSync(resolved, 'r');
  try {
    const stat = fstatSync(fd);
    const fileSize = stat.size;
    if (!stat.isFile() || fileSize < 64) {
      throw new Error(`Archivo demasiado pequeño para ser PE: ${filePath}`);
    }
    const dos = Buffer.allocUnsafe(64);
    if (readSync(fd, dos, 0, 64, 0) !== 64 || dos.readUInt16LE(0) !== 0x5a4d) {
      throw new Error(`Cabecera MZ inválida en PE: ${filePath}`);
    }
    const eLfanew = dos.readUInt32LE(0x3c);
    if (eLfanew < 64 || eLfanew + 24 > fileSize) {
      throw new Error(`Offset PE fuera de rango en ${filePath}`);
    }
    const coff = Buffer.allocUnsafe(24);
    if (readSync(fd, coff, 0, 24, eLfanew) !== 24 || coff.readUInt32LE(0) !== 0x00004550) {
      throw new Error(`Firma PE\\0\\0 inválida en ${filePath}`);
    }
    const numberOfSections = coff.readUInt16LE(6);
    const sizeOfOptionalHeader = coff.readUInt16LE(20);
    const optHeaderOffset = eLfanew + 24;
    if (sizeOfOptionalHeader < 136 || optHeaderOffset + sizeOfOptionalHeader > fileSize) {
      throw new Error(`Optional Header inválido o truncado en ${filePath}`);
    }
    const opt = Buffer.allocUnsafe(sizeOfOptionalHeader);
    if (readSync(fd, opt, 0, sizeOfOptionalHeader, optHeaderOffset) !== sizeOfOptionalHeader) {
      throw new Error(`No se pudo leer Optional Header completo en ${filePath}`);
    }
    const magic = opt.readUInt16LE(0);
    let certDirRel;
    let rvaCountOffset;
    if (magic === 0x10b) {
      rvaCountOffset = 92;
      certDirRel = 128;
    } else if (magic === 0x20b) {
      rvaCountOffset = 108;
      certDirRel = 144;
    } else {
      throw new Error(`Formato Optional Header PE desconocido (0x${magic.toString(16)}) en ${filePath}`);
    }
    if (sizeOfOptionalHeader < certDirRel + 8 || opt.readUInt32LE(rvaCountOffset) < 5) {
      throw new Error(`El binario PE carece de entrada Security Directory en ${filePath}`);
    }
    const checksumOffset = optHeaderOffset + 64;
    const certDirOffset = optHeaderOffset + certDirRel;
    const certTableOffset = opt.readUInt32LE(certDirRel);
    const certTableSize = opt.readUInt32LE(certDirRel + 4);
    const headerEnd = optHeaderOffset + sizeOfOptionalHeader;
    const sectionTableSize = numberOfSections * 40;
    if (headerEnd + sectionTableSize > fileSize) {
      throw new Error(`Tabla de secciones PE truncada en ${filePath}`);
    }
    let maxSectionEnd = headerEnd + sectionTableSize;
    if (numberOfSections > 0) {
      const secBuf = Buffer.allocUnsafe(sectionTableSize);
      if (readSync(fd, secBuf, 0, sectionTableSize, headerEnd) !== sectionTableSize) {
        throw new Error(`No se pudo leer la tabla de secciones PE en ${filePath}`);
      }
      for (let i = 0; i < numberOfSections; i++) {
        const rawSize = secBuf.readUInt32LE(i * 40 + 16);
        const rawPtr = secBuf.readUInt32LE(i * 40 + 20);
        if (rawSize > 0) {
          if (rawPtr < maxSectionEnd || rawPtr + rawSize > fileSize) {
            throw new Error(`Sección PE fuera de rango en ${filePath}`);
          }
          maxSectionEnd = Math.max(maxSectionEnd, rawPtr + rawSize);
        }
      }
    }

    const signed = certTableSize > 0;
    let payloadEnd = fileSize;
    if (signed) {
      if (certTableOffset < maxSectionEnd || certTableOffset + certTableSize !== fileSize || certTableSize < 8) {
        throw new Error(`Tabla de certificados Authenticode inválida o con bytes anexados en ${filePath}`);
      }
      const winCertHdr = Buffer.allocUnsafe(8);
      if (readSync(fd, winCertHdr, 0, 8, certTableOffset) !== 8) {
        throw new Error(`No se pudo leer WIN_CERTIFICATE en ${filePath}`);
      }
      const dwLength = winCertHdr.readUInt32LE(0);
      if (dwLength < 8 || dwLength > certTableSize) {
        throw new Error(`Longitud WIN_CERTIFICATE inválida en ${filePath}`);
      }
      payloadEnd = certTableOffset;
    }

    const hash = createHash('sha256');
    const chunkBuf = Buffer.allocUnsafe(Math.min(1024 * 1024, Math.max(fileSize, 4096)));
    hashFileRange(fd, hash, 0, checksumOffset, chunkBuf);
    hashFileRange(fd, hash, checksumOffset + 4, certDirOffset, chunkBuf);
    hashFileRange(fd, hash, certDirOffset + 8, payloadEnd, chunkBuf);
    if (padTrailingZeros > 0) {
      hash.update(Buffer.alloc(padTrailingZeros, 0));
    }
    return {
      digest: hash.digest('hex').toUpperCase(),
      signed,
      certTableOffset,
      certTableSize,
      fileSize,
    };
  } finally {
    closeSync(fd);
  }
}

function readTrailingSlice(filePath, start, end) {
  const fd = openSync(path.resolve(filePath), 'r');
  try {
    const out = Buffer.allocUnsafe(end - start);
    if (readSync(fd, out, 0, out.length, start) !== out.length) {
      throw new Error(`No se pudo leer padding previo al certificado en ${filePath}`);
    }
    return out;
  } finally {
    closeSync(fd);
  }
}

async function verifyElectronProvenance(appOutDir, options = {}) {
  const version = require('electron/package.json').version;
  if (lock.packages['node_modules/electron'].version !== version || metadata.devDependencies.electron !== version) {
    throw new Error('La versión de Electron instalada difiere del lockfile o de package.json.');
  }
  const upstream = path.join(path.dirname(require.resolve('electron/package.json')), 'dist', 'electron.exe');
  const actual = path.join(appOutDir, 'ARCONTE.exe');
  const upstreamSha256 = await hashFile(upstream);
  const packagedSha256 = await hashFile(actual);
  if (upstreamSha256 === packagedSha256) return { version, upstreamSha256, packagedSha256, hardened: false, signedPeVerified: false };

  const wire = await getCurrentFuseWire(actual);
  const hardened = wire[FuseV1Options.EnableEmbeddedAsarIntegrityValidation] === 0x31;
  const allowSignedPe = Boolean(options.allowSignedPe || process.env.ARCONTE_VERIFY_SIGNED_PE === '1');
  const root = await mkdtemp(path.join(tmpdir(), 'arconte-electron-'));
  try {
    const reference = path.join(root, 'reference.exe');
    await copyFile(upstream, reference);
    const { headerString } = getRawHeader(path.join(appOutDir, 'resources/app.asar'));
    await addWinAsarIntegrity(reference, {
      'resources/app.asar': { algorithm: 'SHA256', hash: createHash('sha256').update(headerString).digest('hex') },
    });
    if (hardened) await flipFuses(reference, releaseFuses);
    const info = new AppInfo({ metadata, config: { productName: 'ARCONTE', copyright: 'Copyright © 2026 ARCONTE' } });
    await editWindowsResources({
      file: reference, iconPath: path.join(__dirname, 'assets/arconte.ico'),
      fileVersion: info.buildVersion, productVersion: info.getVersionInWeirdWindowsForm(),
      versionStrings: { FileDescription: info.productName, ProductName: info.productName,
        LegalCopyright: info.copyright, InternalName: info.productName, OriginalFilename: '' },
    });
    await require('./windows-version.cjs').setWindowsVersion(reference);
    const referenceSha256 = await hashFile(reference);
    if (referenceSha256 === packagedSha256) {
      return { version, upstreamSha256, packagedSha256, hardened, signedPeVerified: false };
    }
    if (allowSignedPe) {
      const actualPe = peAuthenticodeDigest(actual);
      const referenceSize = lstatSync(reference).size;
      let padTrailingZeros = 0;
      if (actualPe.signed && actualPe.certTableOffset > referenceSize && actualPe.certTableOffset - referenceSize < 8) {
        const padding = readTrailingSlice(actual, referenceSize, actualPe.certTableOffset);
        if (padding.every(byte => byte === 0)) {
          padTrailingZeros = padding.length;
        }
      }
      const referencePe = peAuthenticodeDigest(reference, { padTrailingZeros });
      if (actualPe.signed && actualPe.digest === referencePe.digest) {
        return {
          version,
          upstreamSha256,
          packagedSha256,
          hardened,
          signedPeVerified: true,
          peAuthenticodeDigest: actualPe.digest,
        };
      }
      if (!actualPe.signed) {
        throw new Error('ARCONTE_VERIFY_SIGNED_PE está activo, pero ARCONTE.exe no contiene firma Authenticode ni coincide con la referencia.');
      }
      throw new Error('El digest Authenticode PE de ARCONTE.exe difiere de la referencia de Electron instalada.');
    }
    throw new Error('La huella SHA-256 completa de ARCONTE.exe difiere de la referencia de Electron instalada.');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

module.exports = { verifyElectronProvenance, peAuthenticodeDigest };
