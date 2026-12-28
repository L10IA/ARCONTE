// Distribution derivatives of the approved private v7 artwork. No logo changes.
// Run with the pinned Electron: electron build/generate-renderer-visual.cjs <v7-folder> <new-output-folder>
const { app, nativeImage } = require('electron');
const { createHash } = require('node:crypto');
const { existsSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { isAbsolute, join, resolve } = require('node:path');

const hash = data => createHash('sha256').update(data).digest('hex').toUpperCase();
try {
  const [source, output] = process.argv.slice(2);
  if (!source || !output || !isAbsolute(source) || !isAbsolute(output)) throw new Error('Supply absolute source and new output folders');
  if (existsSync(output)) throw new Error('The output folder already exists; preserve earlier derivatives');
  const records = [];
  const files = [
    ['02-ubicacion.png', 'welcome.png', 1024, 'B813579A4E279A4B23ABE7DF69972CBEACF93270FA8C32DA321B2402F1C7E908'],
    ['07-conservar.png', 'recovery.png', 320, 'C70BDA91B8FA4CCD3358CADF688B1518AF6B861520B5AE784F8C35BF1AC2E985'],
  ];
  // Validate all inputs before writing. Resize proportionally; no crop, recoloring or new content.
  const derivatives = files.map(([name, target, width, expected]) => {
    const relative = '09-instalador-cuentas-importacion/assets/instalador/' + name;
    const bytes = readFileSync(join(source, relative));
    if (hash(bytes) !== expected) throw new Error('Approved artwork identity mismatch: ' + name);
    const original = nativeImage.createFromBuffer(bytes);
    if (original.isEmpty()) throw new Error('Cannot decode approved artwork: ' + name);
    const dimensions = original.getSize();
    const resized = original.resize({ width: Math.min(width, dimensions.width), quality: 'best' });
    const png = resized.toPNG();
    records.push({ source: relative, sourceSha256: expected, sourceBytes: bytes.length, sourceDimensions: dimensions,
      output: target, outputSha256: hash(png), bytes: png.length, dimensions: resized.getSize(),
      transform: 'Proportional resize with pinned Electron nativeImage quality=best; PNG, no crop or recoloring. Layout alone uses object-fit.' });
    return [target, png];
  });
  mkdirSync(output, { recursive: true });
  for (const [name, bytes] of derivatives) writeFileSync(join(output, name), bytes, { flag: 'wx' });
  writeFileSync(join(output, 'derivatives.json'), JSON.stringify({ generator: 'build/generate-renderer-visual.cjs',
    generatorSha256: hash(readFileSync(__filename)), runtime: process.versions.electron, records }, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ output: resolve(output), records }));
  app.exit(0);
} catch (error) {
  console.error(error);
  app.exit(1);
}
