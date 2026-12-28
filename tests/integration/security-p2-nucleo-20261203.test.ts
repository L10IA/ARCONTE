import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { crc32, createDeflate, deflateSync } from 'node:zlib';
import { AuthorizedSavingsError } from '../../packages/contracts/src/authorized-savings.ts';
import {
  AuthorizedSavingsService,
  reclaimOrphanLockFile,
  type LockFileSnapshot,
} from '../../packages/core/src/authorized-savings-service.ts';
import {
  createDefaultNodeImageProcessor,
  encodePngFromRgba,
  inspectImageBuffer,
} from '../../packages/core/src/image-capability.ts';
import { composePdfFiles, inspectPdfFile, scanPdfObjects } from '../../packages/core/src/pdf-capability.ts';

const execFileAsync = promisify(execFile);
const MiB = 1024 * 1024;

// ---------------------------------------------------------------------------------------------
// Utilidades: bombas zlib reales, PNG y PDF construidos a mano.
// ---------------------------------------------------------------------------------------------

/** Comprime `totalBytes` ceros por partes para no reservar el bloque entero en la prueba. */
async function deflateZeros(totalBytes: number): Promise<Buffer> {
  const deflate = createDeflate({ level: 9 });
  const parts: Buffer[] = [];
  deflate.on('data', (part: Buffer) => parts.push(part));
  const finished = once(deflate, 'end');
  const zeros = Buffer.alloc(MiB);
  for (let written = 0; written < totalBytes; written += zeros.length) {
    if (!deflate.write(zeros.subarray(0, Math.min(zeros.length, totalBytes - written)))) await once(deflate, 'drain');
  }
  deflate.end();
  await finished;
  return Buffer.concat(parts);
}

let bomb200MiB: Promise<Buffer> | undefined;
function getBomb200MiB(): Promise<Buffer> {
  bomb200MiB ??= deflateZeros(200 * MiB);
  return bomb200MiB;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngChunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(data, crc32(Buffer.from(type, 'ascii'))), 0);
  return Buffer.concat([head, data, crc]);
}

function pngIhdr(width: number, height: number, interlace = 0): Buffer {
  const data = Buffer.alloc(13);
  data.writeUInt32BE(width, 0);
  data.writeUInt32BE(height, 4);
  data[8] = 8;
  data[9] = 6;
  data[12] = interlace;
  return pngChunk('IHDR', data);
}

function buildPng(width: number, height: number, idatChunks: Buffer[], interlace = 0): Buffer {
  return Buffer.concat([
    PNG_SIGNATURE,
    pngIhdr(width, height, interlace),
    ...idatChunks.map(data => pngChunk('IDAT', data)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function decodeWithHeadlessProcessor(inputBuffer: Buffer, width = 1, height = 1) {
  return createDefaultNodeImageProcessor().transform({
    inputBuffer,
    inputFormat: 'png',
    sourceWidth: width,
    sourceHeight: height,
    targetFormat: 'png',
    targetWidth: 1,
    targetHeight: 1,
    quality: 82,
    backgroundHex: '#faf9f5',
    hasAlpha: true,
  });
}

/** PDF de una pagina cuyos /Contents son los flujos FlateDecode indicados. */
function buildPdfWithFlateContents(streams: Buffer[]): Buffer {
  const contentIds = streams.map((_, index) => 4 + index);
  const parts: Buffer[] = [
    Buffer.from(
      '%PDF-1.4\n' +
      '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n' +
      '2 0 obj\n<< /Type /Pages /Count 1 /Kids [3 0 R] >>\nendobj\n' +
      `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents [${contentIds.map(id => `${id} 0 R`).join(' ')}] >>\nendobj\n`,
      'latin1',
    ),
  ];
  streams.forEach((stream, index) => {
    parts.push(
      Buffer.from(`${contentIds[index]} 0 obj\n<< /Length ${stream.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'),
      stream,
      Buffer.from('\nendstream\nendobj\n', 'latin1'),
    );
  });
  parts.push(Buffer.from(`trailer\n<< /Size ${4 + streams.length} /Root 1 0 R >>\n%%EOF\n`, 'latin1'));
  return Buffer.concat(parts);
}

function withTempDir<T>(prefix: string, fn: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, { recursive: true, force: true }));
}

const PDF_LIMIT = /limite seguro de descompresion/;

// ---------------------------------------------------------------------------------------------
// P2-A · Imagen
// ---------------------------------------------------------------------------------------------

test('P2-A imagen: la inspección rechaza dimensiones nulas, gigantes o fuera del presupuesto de píxeles', () => {
  const header = (width: number, height: number) => buildPng(width, height, [Buffer.alloc(0)]);
  const outOfRange = /Dimensiones de imagen fuera del limite seguro/;

  assert.throws(() => inspectImageBuffer(header(0, 10), 'cero.png'), outOfRange);
  assert.throws(() => inspectImageBuffer(header(10, 0), 'cero.png'), outOfRange);
  // Un solo lado excesivo con pocos píxeles en total: solo lo detiene el tope por lado.
  assert.throws(() => inspectImageBuffer(header(20_000, 10), 'ancho.png'), outOfRange);
  assert.throws(() => inspectImageBuffer(header(100_000, 100_000), 'absurdo.png'), outOfRange);
  assert.throws(() => inspectImageBuffer(header(0xffffffff, 0xffffffff), 'maximo.png'), outOfRange);
  // Cada lado dentro del tope, pero 256 MP: solo lo detiene el presupuesto de píxeles.
  assert.throws(() => inspectImageBuffer(header(16_000, 16_000), 'enorme.png'), /megapixeles/);

  // JPEG (SOF0 65535x65535) y WebP VP8X (20000x20000) pasan por el mismo control.
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0xff, 0xff, 0xff, 0xff, 0x03, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.throws(() => inspectImageBuffer(jpeg, 'enorme.jpg'), outOfRange);
  const webp = Buffer.alloc(30);
  webp.write('RIFF', 0, 'ascii');
  webp.writeUInt32LE(22, 4);
  webp.write('WEBP', 8, 'ascii');
  webp.write('VP8X', 12, 'ascii');
  webp.writeUInt32LE(10, 16);
  webp.writeUIntLE(19_999, 24, 3);
  webp.writeUIntLE(19_999, 27, 3);
  assert.throws(() => inspectImageBuffer(webp, 'enorme.webp'), outOfRange);

  // Control: 8K UHD (33 MP) sigue siendo aceptable.
  const uhd = inspectImageBuffer(header(7680, 4320), 'uhd.png');
  assert.equal(uhd.width, 7680);
  assert.equal(uhd.height, 4320);
});

test('P2-A imagen: un IDAT que se infla a 200 MiB se corta en el tamaño exacto declarado', async () => {
  const bomb = await getBomb200MiB();
  assert.ok(bomb.length < 512 * 1024, `la bomba debe ser pequeña (${bomb.length} bytes)`);
  const png = buildPng(64, 64, [bomb]);

  // La cabecera es inocente: la inspección la acepta y el freno tiene que estar en el decodificador.
  assert.equal(inspectImageBuffer(png, 'bomba.png').width, 64);
  await assert.rejects(() => decodeWithHeadlessProcessor(png, 64, 64), /posible bomba de descompresion/);

  // IDAT corto: no se rellena con ceros en silencio.
  const short = buildPng(64, 64, [deflateSync(Buffer.alloc(100))]);
  await assert.rejects(() => decodeWithHeadlessProcessor(short, 64, 64), /no coinciden con las dimensiones declaradas/);

  // Control: un PNG legítimo se sigue decodificando.
  const rgba = Buffer.alloc(8 * 8 * 4, 0x7f);
  const legit = encodePngFromRgba(rgba, 8, 8, 82);
  const out = await decodeWithHeadlessProcessor(legit, 8, 8);
  assert.equal(inspectImageBuffer(out.outputBuffer, 'salida.png').width, 1);
});

test('P2-A imagen: el decodificador rechaza chunks fuera del búfer, IDAT acumulados excesivos, Adam7 y cabeceras gigantes', async () => {
  // Chunk IDAT que declara 2 GiB dentro de un archivo de unos pocos bytes.
  const truncated = buildPng(2, 2, [deflateSync(Buffer.alloc(2 * (2 * 4 + 1)))]);
  const idatOffset = truncated.indexOf(Buffer.from('IDAT', 'ascii')) - 4;
  truncated.writeUInt32BE(0x7fffffff, idatOffset);
  await assert.rejects(() => decodeWithHeadlessProcessor(truncated, 2, 2), /se sale del archivo/);

  // 41 chunks IDAT de 1 MiB, cada uno dentro del búfer: la suma supera los 40 MiB.
  const oneMiB = Buffer.alloc(MiB);
  const manyIdat = buildPng(64, 64, Array.from({ length: 41 }, () => oneMiB));
  await assert.rejects(() => decodeWithHeadlessProcessor(manyIdat, 64, 64), /IDAT del PNG superan el limite seguro/);

  const adam7 = buildPng(2, 2, [deflateSync(Buffer.alloc(64))], 1);
  await assert.rejects(() => decodeWithHeadlessProcessor(adam7, 2, 2), /entrelazado \(Adam7\)/);

  // Llamada directa al procesador sin inspección previa: las dimensiones se revalidan al decodificar.
  const giant = buildPng(100_000, 100_000, [deflateSync(Buffer.alloc(16))]);
  await assert.rejects(() => decodeWithHeadlessProcessor(giant), /Dimensiones de imagen fuera del limite seguro/);
});

// ---------------------------------------------------------------------------------------------
// P2-A · PDF
// ---------------------------------------------------------------------------------------------

test('P2-A PDF: un flujo FlateDecode bomba en /Contents o /ObjStm falla cerrado con el error del módulo', async () => {
  const bomb = await getBomb200MiB();
  await withTempDir('arconte-p2-pdf-bomb-', dir => {
    const bombPdf = join(dir, 'bomba.pdf');
    writeFileSync(bombPdf, buildPdfWithFlateContents([bomb]));
    assert.throws(() => inspectPdfFile({ path: bombPdf, projectRoot: dir }), PDF_LIMIT);
    assert.throws(
      () => composePdfFiles({ operation: 'extract', inputPaths: [bombPdf], outputPath: join(dir, 'salida.pdf'), pages: [1], projectRoot: dir }),
      PDF_LIMIT,
    );

    const objStm = Buffer.concat([
      Buffer.from(`%PDF-1.5\n5 0 obj\n<< /Type /ObjStm /N 1 /First 4 /Length ${bomb.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'),
      bomb,
      Buffer.from('\nendstream\nendobj\n', 'latin1'),
    ]);
    assert.throws(() => scanPdfObjects(objStm), PDF_LIMIT);

    // Un flujo FlateDecode corrupto (no es zlib) conserva el comportamiento previo: se usa tal cual.
    const corruptPdf = join(dir, 'corrupto.pdf');
    writeFileSync(corruptPdf, buildPdfWithFlateContents([Buffer.from('BT (Hola) Tj ET', 'latin1')]));
    assert.equal(inspectPdfFile({ path: corruptPdf, projectRoot: dir }).pages[0]?.textPreview, 'Hola');
  });
});

test('P2-A PDF: 16 MiB por flujo y 64 MiB por documento, con el borde exacto aceptado', async () => {
  const z15 = deflateSync(Buffer.alloc(15 * MiB));
  const z16 = deflateSync(Buffer.alloc(16 * MiB));
  const z32 = await deflateZeros(32 * MiB);
  const tiny = deflateSync(Buffer.from('BT (x) Tj ET', 'latin1'));
  await withTempDir('arconte-p2-pdf-budget-', dir => {
    const write = (name: string, streams: Buffer[]) => {
      const path = join(dir, name);
      writeFileSync(path, buildPdfWithFlateContents(streams));
      return path;
    };
    // Un solo flujo de 32 MiB cabe en el presupuesto del documento, pero no en el tope por flujo.
    assert.throws(() => inspectPdfFile({ path: write('un-flujo.pdf', [z32]), projectRoot: dir }), PDF_LIMIT);
    // Cinco flujos de 15 MiB: cada uno es válido, la suma (75 MiB) no.
    assert.throws(() => inspectPdfFile({ path: write('suma.pdf', [z15, z15, z15, z15, z15]), projectRoot: dir }), PDF_LIMIT);
    // Exactamente 64 MiB se acepta; cualquier byte inflado de más se rechaza.
    const exact = inspectPdfFile({ path: write('exacto.pdf', [z16, z16, z16, z16]), projectRoot: dir });
    assert.equal(exact.pageCount, 1);
    assert.throws(() => inspectPdfFile({ path: write('exacto-mas-uno.pdf', [z16, z16, z16, z16, tiny]), projectRoot: dir }), PDF_LIMIT);
  });
});

// ---------------------------------------------------------------------------------------------
// P2-B · Bloqueo huérfano del almacén de ahorro autorizado
// ---------------------------------------------------------------------------------------------

async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
  const pid = child.pid;
  await once(child, 'close');
  assert.ok(pid);
  assert.throws(() => process.kill(pid, 0), (error: NodeJS.ErrnoException) => error.code === 'ESRCH');
  return pid;
}

function reclaimLeftovers(dataRoot: string): string[] {
  return readdirSync(dataRoot).filter(name => name.endsWith('.reclaim'));
}

function ageFile(path: string, ageMs: number): void {
  const old = new Date(Date.now() - ageMs);
  utimesSync(path, old, old);
}

const isBlocked = (error: unknown) => error instanceof AuthorizedSavingsError && error.code === 'unsafe-state';

test('P2-B ahorro: un bloqueo de un PID muerto se recupera, en formato antiguo y nuevo', async () => {
  await withTempDir('arconte-p2-lock-dead-', async base => {
    const dataRoot = join(base, 'data');
    mkdirSync(dataRoot, { recursive: true });
    const svc = new AuthorizedSavingsService(dataRoot, { lockTimeoutMs: 300 });
    const lockPath = `${svc.statePath}.lock`;
    const pid = await deadPid();

    writeFileSync(lockPath, `${pid}:${Date.now()}\n`);
    const granted = await svc.grantAuthorization({ projectId: 'proj-dead', techniqueId: 'prompt-deduplication' });
    assert.equal(granted.status, 'authorized');
    assert.equal(lstatSync(lockPath, { throwIfNoEntry: false }), undefined);

    writeFileSync(lockPath, `${pid}:${Date.now()}:${randomUUID()}\n`);
    await svc.revokeAuthorization({ projectId: 'proj-dead', techniqueId: 'prompt-deduplication' });
    assert.equal(await svc.isAuthorized('proj-dead', 'prompt-deduplication'), false);
    assert.equal(lstatSync(lockPath, { throwIfNoEntry: false }), undefined);
    assert.deepEqual(reclaimLeftovers(dataRoot), []);
  });
});

test('P2-B ahorro: TTL vencido libera un bloqueo de PID vivo o con contenido corrupto', async () => {
  await withTempDir('arconte-p2-lock-ttl-', async base => {
    const dataRoot = join(base, 'data');
    mkdirSync(dataRoot, { recursive: true });
    const svc = new AuthorizedSavingsService(dataRoot, { lockTimeoutMs: 300 });
    const lockPath = `${svc.statePath}.lock`;

    // PID vivo (posible PID reutilizado) pero el archivo lleva 10 minutos sin cambios.
    writeFileSync(lockPath, `${process.pid}:${Date.now() - 600_000}:${randomUUID()}\n`);
    ageFile(lockPath, 600_000);
    await svc.grantAuthorization({ projectId: 'proj-ttl', techniqueId: 'verified-resume-summary' });

    // Contenido ilegible: solo el TTL lo libera.
    writeFileSync(lockPath, 'contenido-ilegible');
    ageFile(lockPath, 600_000);
    assert.equal(await svc.isAuthorized('proj-ttl', 'verified-resume-summary'), true);
    assert.equal(lstatSync(lockPath, { throwIfNoEntry: false }), undefined);
    assert.deepEqual(reclaimLeftovers(dataRoot), []);
  });
});

test('P2-B ahorro: un bloqueo vivo, protegido (EPERM) o corrupto reciente sigue bloqueando', async () => {
  await withTempDir('arconte-p2-lock-live-', async base => {
    const dataRoot = join(base, 'data');
    mkdirSync(dataRoot, { recursive: true });
    const svc = new AuthorizedSavingsService(dataRoot, { lockTimeoutMs: 150 });
    const lockPath = `${svc.statePath}.lock`;

    const expectBlockedAndIntact = async (content: string) => {
      writeFileSync(lockPath, content);
      const before = lstatSync(lockPath, { bigint: true });
      await assert.rejects(() => svc.grantAuthorization({ projectId: 'proj-live', techniqueId: 'context-window-trim' }), isBlocked);
      const after = lstatSync(lockPath, { bigint: true });
      assert.equal(readFileSync(lockPath, 'latin1'), content);
      assert.equal(after.ino, before.ino);
      assert.equal(after.mtimeNs, before.mtimeNs);
    };

    await expectBlockedAndIntact(`${process.pid}:${Date.now()}:${randomUUID()}\n`);
    await expectBlockedAndIntact(`${process.pid}:${Date.now()}\n`);
    await expectBlockedAndIntact('99999:sin-marca');
    await expectBlockedAndIntact('');

    // Proceso existente que no podemos señalar: EPERM no significa muerto.
    const protectedPid = process.platform === 'win32' ? 4 : 1;
    let protectedCode: string | undefined;
    try {
      process.kill(protectedPid, 0);
    } catch (error) {
      protectedCode = (error as NodeJS.ErrnoException).code;
    }
    if (protectedCode === 'EPERM') {
      await expectBlockedAndIntact(`${protectedPid}:${Date.now()}\n`);
    }

    rmSync(lockPath, { force: true });
    await svc.grantAuthorization({ projectId: 'proj-live', techniqueId: 'context-window-trim' });
    assert.equal(await svc.isAuthorized('proj-live', 'context-window-trim'), true);
  });
});

test('P2-B ahorro: al liberar no se borra un bloqueo ajeno que ocupó la ruta durante la sección crítica', async () => {
  await withTempDir('arconte-p2-lock-release-', async base => {
    const dataRoot = join(base, 'data');
    mkdirSync(dataRoot, { recursive: true });
    let lockPath = '';
    let foreign = '';
    let stealOnNextClock = false;
    const svc = new AuthorizedSavingsService(dataRoot, {
      now: () => {
        if (stealOnNextClock) {
          // Simula que otro proceso dio nuestro bloqueo por huérfano y creó el suyo.
          stealOnNextClock = false;
          foreign = `${process.pid}:${Date.now()}:${randomUUID()}\n`;
          rmSync(lockPath, { force: true });
          writeFileSync(lockPath, foreign);
        }
        return new Date();
      },
    });
    lockPath = `${svc.statePath}.lock`;

    stealOnNextClock = true;
    await svc.grantAuthorization({ projectId: 'proj-release', techniqueId: 'worker-offload-routing' });
    assert.ok(foreign, 'el reloj debió invocarse dentro de la sección crítica');
    const survivor = lstatSync(lockPath, { bigint: true, throwIfNoEntry: false });
    assert.ok(survivor, 'el bloqueo ajeno debe seguir en su sitio');
    assert.equal(readFileSync(lockPath, 'latin1'), foreign);
    assert.deepEqual(reclaimLeftovers(dataRoot), []);
    rmSync(lockPath, { force: true });
  });
});

function lockSnapshot(path: string): LockFileSnapshot {
  const stat = lstatSync(path, { bigint: true });
  return {
    content: readFileSync(path, 'latin1'),
    dev: stat.dev,
    ino: stat.ino,
    size: stat.size,
    mtimeNs: stat.mtimeNs,
    mtimeMs: Number(stat.mtimeMs),
  };
}

test('P2-B ahorro: retirar un bloqueo que cambió tras inspeccionarlo lo devuelve intacto a su sitio', async () => {
  await withTempDir('arconte-p2-lock-swap-', async dir => {
    const lockPath = join(dir, 'estado.json.lock');
    const pid = await deadPid();
    writeFileSync(lockPath, `${pid}:${Date.now()}\n`);
    const orphan = lockSnapshot(lockPath);

    // Entre la inspección y el rename, otro proceso recuperó el huérfano y creó su bloqueo vivo.
    rmSync(lockPath);
    const live = `${process.pid}:${Date.now()}:${randomUUID()}\n`;
    writeFileSync(lockPath, live);
    const liveBefore = lstatSync(lockPath, { bigint: true });
    assert.equal(reclaimOrphanLockFile(lockPath, orphan), 'kept');
    const liveAfter = lstatSync(lockPath, { bigint: true });
    assert.equal(readFileSync(lockPath, 'latin1'), live);
    assert.equal(liveAfter.ino, liveBefore.ino, 'el enlace duro conserva la identidad del bloqueo vivo');
    assert.deepEqual(readdirSync(dir), ['estado.json.lock']);

    // Mismo archivo, pero modificado después de inspeccionarlo: tampoco se retira.
    const inspected = lockSnapshot(lockPath);
    const later = new Date(Date.now() + 5_000);
    utimesSync(lockPath, later, later);
    assert.equal(reclaimOrphanLockFile(lockPath, inspected), 'kept');
    assert.equal(readFileSync(lockPath, 'latin1'), live);

    // Sin cambios desde la inspección: se retira y no deja copias apartadas.
    assert.equal(reclaimOrphanLockFile(lockPath, lockSnapshot(lockPath)), 'removed');
    assert.deepEqual(readdirSync(dir), []);
    assert.equal(reclaimOrphanLockFile(lockPath, orphan), 'missing');
  });
});

test('P2-B ahorro: tres procesos compiten por un bloqueo huérfano sin perder escrituras', async () => {
  await withTempDir('arconte-p2-lock-race-', async base => {
    const dataRoot = join(base, 'data');
    mkdirSync(dataRoot, { recursive: true });
    const svc = new AuthorizedSavingsService(dataRoot);
    const lockPath = `${svc.statePath}.lock`;
    writeFileSync(lockPath, `${await deadPid()}:${Date.now()}\n`);

    const workerScript = [
      "import { AuthorizedSavingsService } from './packages/core/src/authorized-savings-service.ts';",
      'const svc = new AuthorizedSavingsService(process.argv[1]);',
      'await svc.grantAuthorization({ projectId: process.argv[2], techniqueId: process.argv[3] });',
    ].join(' ');
    const jobs: Array<[string, string]> = [
      ['proj-orphan-1', 'prompt-deduplication'],
      ['proj-orphan-2', 'verified-resume-summary'],
      ['proj-orphan-3', 'demonstration-replay'],
    ];
    await Promise.all(
      jobs.map(([projectId, techniqueId]) =>
        execFileAsync(process.execPath, ['--input-type=module', '-e', workerScript, dataRoot, projectId, techniqueId], {
          cwd: process.cwd(),
        }),
      ),
    );
    const snapshot = await svc.getSnapshot();
    for (const [projectId, techniqueId] of jobs) {
      assert.ok(
        snapshot.authorizations.some(a => a.projectId === projectId && a.techniqueId === techniqueId && a.status === 'authorized'),
        `falta la autorización de ${projectId}`,
      );
    }
    assert.equal(lstatSync(lockPath, { throwIfNoEntry: false }), undefined);
    assert.deepEqual(reclaimLeftovers(dataRoot), []);
  });
});

test('P2-A auditoría: PNG indexado sin PLTE, IHDR corto y targetWidth fuera de cota fallan cerrado; /Contents compartido se descuenta una vez', async () => {
  // 1) PNG indexado (colorType=3) sin chunk PLTE debe fallar cerrado antes de devolver memoria.
  const ihdrNoPlte = Buffer.alloc(13);
  ihdrNoPlte.writeUInt32BE(2, 0);
  ihdrNoPlte.writeUInt32BE(2, 4);
  ihdrNoPlte[8] = 8;
  ihdrNoPlte[9] = 3; // indexado
  ihdrNoPlte[10] = 0;
  ihdrNoPlte[11] = 0;
  ihdrNoPlte[12] = 0;
  const rawIdx = Buffer.from([0, 0, 1, 0, 2, 3]);
  const noPltePng = Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', ihdrNoPlte),
    pngChunk('IDAT', deflateSync(rawIdx)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  const processor = createDefaultNodeImageProcessor();
  await assert.rejects(
    processor.transform({
      inputBuffer: noPltePng,
      inputFormat: 'png',
      sourceWidth: 2,
      sourceHeight: 2,
      targetFormat: 'png',
      targetWidth: 2,
      targetHeight: 2,
      quality: 80,
      backgroundHex: '#ffffff',
      hasAlpha: false,
    }),
    /PLTE/,
  );

  // 2) IHDR truncado (< 13 bytes) falla con error propio, nunca RangeError.
  const shortIhdr = Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', Buffer.from([0, 0, 0, 1])),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  assert.throws(() => inspectImageBuffer(shortIhdr, 'corto.png'), (err: unknown) =>
    err instanceof Error && !(err instanceof RangeError) && /IHDR/.test(err.message),
  );
  await assert.rejects(
    processor.transform({
      inputBuffer: shortIhdr,
      inputFormat: 'png',
      sourceWidth: 1,
      sourceHeight: 1,
      targetFormat: 'png',
      targetWidth: 1,
      targetHeight: 1,
      quality: 80,
      backgroundHex: '#ffffff',
      hasAlpha: false,
    }),
    (err: unknown) => err instanceof Error && !(err instanceof RangeError) && /IHDR/.test(err.message),
  );

  // 3) targetWidth fuera de cota rechazado por el procesador.
  const valid1x1 = encodePngFromRgba(Buffer.from([10, 20, 30, 255]), 1, 1, 80);
  await assert.rejects(
    processor.transform({
      inputBuffer: valid1x1,
      inputFormat: 'png',
      sourceWidth: 1,
      sourceHeight: 1,
      targetFormat: 'png',
      targetWidth: 20_000,
      targetHeight: 1,
      quality: 80,
      backgroundHex: '#ffffff',
      hasAlpha: false,
    }),
    /limite seguro/,
  );

  // 4) Un mismo /Contents de 10 MiB referenciado por 7 páginas (=70 MiB si se duplicara > 64 MiB) pasa al cobrarse una sola vez.
  await withTempDir('arconte-p2-pdf-shared-', async dir => {
    const sharedText = Buffer.from(`BT (${'A'.repeat(10 * MiB - 8)}) Tj ET`, 'latin1');
    const sharedCompressed = deflateSync(sharedText, { level: 9 });
    const kidsRefs = Array.from({ length: 7 }, (_, i) => `${3 + i} 0 R`).join(' ');
    const pageObjs = Array.from({ length: 7 }, (_, i) =>
      `${3 + i} 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 10 0 R >>\nendobj\n`,
    ).join('');
    const head = Buffer.from(
      `%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [${kidsRefs}] /Count 7 >>\nendobj\n${pageObjs}10 0 obj\n<< /Length ${sharedCompressed.length} /Filter /FlateDecode >>\nstream\n`,
      'latin1',
    );
    const tail = Buffer.from('\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n', 'latin1');
    const pdfPath = join(dir, 'compartido.pdf');
    writeFileSync(pdfPath, Buffer.concat([head, sharedCompressed, tail]));
    const parsed = inspectPdfFile({ path: pdfPath, projectRoot: dir });
    assert.equal(parsed.pageCount, 7);
  });
});
