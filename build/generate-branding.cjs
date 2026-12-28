// Approved local artwork, rasterized with the pinned Electron runtime.
const { app, BrowserWindow } = require('electron');
const { readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');

const directory = path.join(__dirname, 'assets');
// The fallback MUI pictures are used when the wider panel does not fit (for
// example, 200% on 1280x900). Rasterize their unchanged SVGs at 2x so Windows
// does not enlarge the 1x text/logo. MUI FitControl keeps the same layout.
// --installer-only refreshes those four files without rewriting either icon.
const installerOnly = process.argv.includes('--installer-only');
const arconte = 'arconte.svg';
const forja = '../../design/forja.svg';
const references = [
  [arconte, 'image/svg+xml'],
  [forja, 'image/svg+xml'],
  ['../../design/forja-wordmark.svg', 'image/svg+xml'],
  ['../../design/futurismo-industrial.webp', 'image/webp'],
];

function iconArtwork(mark, inset) {
  const size = 256 - inset * 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
    <rect x="6" y="6" width="244" height="244" rx="38" fill="#211e1b" stroke="#625145" stroke-width="4"/>
    <image href="${mark}" x="${inset}" y="${inset}" width="${size}" height="${size}"/>
  </svg>`;
}

function bmp24(image, width, height) {
  const pixels = image.resize({ width, height, quality: 'best' }).toBitmap();
  const stride = (width * 3 + 3) & ~3;
  const output = Buffer.alloc(54 + stride * height);
  output.write('BM'); output.writeUInt32LE(output.length, 2);
  output.writeUInt32LE(54, 10); output.writeUInt32LE(40, 14);
  output.writeInt32LE(width, 18); output.writeInt32LE(height, 22);
  output.writeUInt16LE(1, 26); output.writeUInt16LE(24, 28);
  output.writeUInt32LE(stride * height, 34);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const source = (y * width + x) * 4;
    const target = 54 + (height - y - 1) * stride + x * 3;
    pixels.copy(output, target, source, source + 3);
  }
  return output;
}

function ico(image) {
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const frames = sizes.map((size) => image.resize({ width: size, height: size, quality: 'best' }).toPNG());
  const header = Buffer.alloc(6 + sizes.length * 16);
  header.writeUInt16LE(1, 2); header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  sizes.forEach((size, index) => {
    const p = 6 + index * 16;
    header[p] = size % 256; header[p + 1] = size % 256;
    header.writeUInt16LE(1, p + 4); header.writeUInt16LE(32, p + 6);
    header.writeUInt32LE(frames[index].length, p + 8);
    header.writeUInt32LE(offset, p + 12); offset += frames[index].length;
  });
  return Buffer.concat([header, ...frames]);
}

app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  const embedded = new Map(await Promise.all(references.map(async ([file, type]) => {
    const data = await readFile(path.join(directory, file));
    return [file, `data:${type};base64,${data.toString('base64')}`];
  })));
  const assets = [
    { name: 'arconte', source: iconArtwork(arconte, 24), width: 256, height: 256, format: 'ico' },
    { name: 'forja', source: iconArtwork(forja, 18), width: 256, height: 256, format: 'ico' },
    { name: 'installer-sidebar', source: await readFile(path.join(directory, 'installer-sidebar.svg'), 'utf8'), width: 328, height: 628, format: 'bmp' },
    { name: 'installer-header', source: await readFile(path.join(directory, 'installer-header.svg'), 'utf8'), width: 300, height: 114, format: 'bmp' },
  ];
  for (const { name, source, width, height, format } of assets) {
    if (installerOnly && format !== 'bmp') continue;
    const artwork = source.replace(/href="([^"]+)"/g, (_, file) => {
      if (!embedded.has(file)) throw new Error(`Unknown artwork reference: ${file}`);
      return `href="${embedded.get(file)}"`;
    });
    const window = new BrowserWindow({ width, height, show: false, frame: false, transparent: true,
      webPreferences: { offscreen: true, sandbox: true, nodeIntegration: false, contextIsolation: true } });
    try {
      await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(`<html><head><style>html,body{margin:0;overflow:hidden}body>svg{display:block;width:${width}px;height:${height}px}</style></head><body>${artwork}</body></html>`)}`);
      await window.webContents.executeJavaScript('document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))');
      const image = (await window.webContents.capturePage()).resize({ width, height, quality: 'best' });
      if (image.isEmpty()) throw new Error(`Could not rasterize ${name}`);
      await writeFile(path.join(directory, `${name}.png`), image.toPNG());
      await writeFile(path.join(directory, `${name}.${format}`), format === 'ico' ? ico(image) : bmp24(image, width, height));
    } finally {
      window.destroy();
    }
  }
  app.quit();
}).catch((error) => { console.error(error); app.exit(1); });
