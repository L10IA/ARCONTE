import { Worker } from 'node:worker_threads';
import { sha256Buffer } from './forge-paths.ts';
import type { ForgeLocalExecution, ForgeRunApproval } from './forge-isolated-executor.ts';
import { localAdapter, type LocalTarget } from './forge-local-evidence.ts';
import { localImages } from './forge-local-images.ts';

const invalid = () => new Error('[forge:local-integrity] No se pudo verificar el adaptador y la entrada de esta ejecución.');
const failed = () => new Error('[forge:local-failed] El adaptador local terminó sin devolver un resultado válido.');
export class ForgeLocalCleanupError extends Error {
  constructor() { super('[forge:cleanup] No se pudo confirmar el cierre del adaptador local.'); }
}
const inputErrors: Readonly<Record<number, string>> = {
  [-1]: 'Selecciona una entrada de hasta 64 KiB.',
  [-2]: 'Guarda los datos como texto UTF-8 y vuelve a intentarlo.',
  [-3]: 'Revisa las comillas y el número de columnas. El CSV necesita encabezados y al menos una fila.',
  [-4]: 'Usa encabezados únicos y completos para todas las columnas.',
  [-5]: 'Reduce el CSV a 128 columnas y 4096 filas como máximo, con encabezados de hasta 256 bytes.',
  [-6]: 'La salida supera 64 KiB. Divide la entrada en archivos más pequeños.',
};

// This source is constant. Only the pinned, built-in WASM image and a private byte copy cross
// the boundary. No evaluation of package text, WASI, JS imports, callbacks or shared memory.
const workerUrl = new URL('data:text/javascript,' + encodeURIComponent(`
  import { parentPort, workerData } from 'node:worker_threads';
  const { image, input } = workerData;
  const module = new WebAssembly.Module(image);
  const entries = WebAssembly.Module.exports(module);
  if (WebAssembly.Module.imports(module).length || entries.length !== 2 ||
      !entries.some(e => e.kind === 'function' && e.name === 'run') ||
      !entries.some(e => e.kind === 'memory' && e.name === 'memory')) throw Error();
  const { memory, run } = new WebAssembly.Instance(module, {}).exports;
  if (!(memory.buffer instanceof ArrayBuffer) || memory.buffer.byteLength !== 524288 ||
      input.byteLength > 65536 || run.length !== 1) throw Error();
  const buffer = memory.buffer;
  new Uint8Array(buffer, 131072, input.byteLength).set(input);
  const n = run(input.byteLength);
  if (memory.buffer !== buffer || !Number.isInteger(n) || n > 65536 || n === 0) throw Error();
  parentPort.postMessage(n < 0 ? n : new Uint8Array(buffer.slice(196608, 196608 + n)));
`));

async function transform(image: Buffer, input: Buffer, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  // A fresh isolate per call. Never copy a pooled Buffer's backing slab or inherit NODE_OPTIONS.
  const worker = new Worker(workerUrl, {
    name: 'forja-local', env: {}, execArgv: [], stdin: false, stdout: true, stderr: true,
    resourceLimits: { maxOldGenerationSizeMb: 24, maxYoungGenerationSizeMb: 4, stackSizeMb: 2 },
    workerData: { image: Uint8Array.from(image), input: Uint8Array.from(input) },
  });
  let rejectPending: (reason: unknown) => void;
  const pending = new Promise<string>((resolve, reject) => {
    rejectPending = reject;
    worker.once('error', () => reject(failed()));
    worker.once('exit', () => reject(failed()));
    worker.once('messageerror', () => reject(failed()));
    worker.once('message', (data: unknown) => {
      if (typeof data === 'number' && inputErrors[data]) {
        reject(new Error('[forge:local-input] ' + inputErrors[data]));
      } else if (data instanceof Uint8Array && data.length && data.length <= 65536) {
        try { resolve(new TextDecoder('utf-8', { fatal: true }).decode(data)); }
        catch { reject(failed()); }
      } else reject(failed());
    });
  });
  const cancel = () => rejectPending(signal.reason);
  signal.addEventListener('abort', cancel, { once: true });
  const timeout = setTimeout(() => rejectPending(new Error('[forge:timeout] Se agotó el tiempo de ejecución local.')), 5000);
  try {
    if (signal.aborted) cancel();
    return await pending;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', cancel);
    try { await worker.terminate(); }
    catch { throw new ForgeLocalCleanupError(); }
  }
}

export class ForgeLocalBackend implements ForgeLocalExecution {
  private readonly kind: LocalTarget;

  constructor(kind: LocalTarget) { this.kind = kind; }

  private select(summary: ForgeRunApproval, input: Buffer | null) {
    const name = localAdapter(this.kind, summary);
    if (!name) throw new Error('[forge:local-unsupported] No hay un adaptador local para estos bytes. Revisa la versión y su origen.');
    if (!input || (name === 'csv' && !input.length)) {
      throw new Error('[forge:local-input] Elige un archivo CSV con encabezados y datos.');
    }
    if (input.length > (name === 'csv' ? 65536 : 8192) || sha256Buffer(input) !== summary.inputSha256) throw invalid();
    const { base64, sha256 } = localImages[name];
    const image = Buffer.from(base64, 'base64');
    if (!image.length || image.length > 65536 || sha256Buffer(image) !== sha256) throw invalid();
    return { name, image, input };
  }

  validateLocal(summary: ForgeRunApproval, input: Buffer | null): void { this.select(summary, input); }

  async executeLocal(summary: ForgeRunApproval, input: Buffer | null, signal: AbortSignal) {
    const checked = this.select(summary, input);
    const result = await transform(checked.image, checked.input, signal);
    signal.throwIfAborted();
    if (checked.name === 'crc') {
      if (!/^[0-9A-F]{8}$/.test(result)) throw failed();
    } else {
      const rows: unknown = JSON.parse(result);
      if (!Array.isArray(rows) || !rows.length || rows.length > 4096 ||
          rows.some(row => !row || typeof row !== 'object' || Array.isArray(row) ||
            Object.values(row).some(v => typeof v !== 'string'))) throw failed();
    }
    return result;
  }
}
