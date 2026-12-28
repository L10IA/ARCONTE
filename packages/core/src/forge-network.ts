import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';

export const FORGE_MAX_RESOURCE_BYTES = 256 * 1024;
export type ForgeDownload = (url: URL, signal: AbortSignal) => Promise<Buffer>;

// The guest has no NIC. Only this fixed, read-only host operation can fetch a resource.
const nonPublicIPv4 = new BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) nonPublicIPv4.addSubnet(address, bits, 'ipv4');

export function forgeResourceUrl(raw: string): URL {
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search ||
      !url.hostname.includes('.') || url.hostname.endsWith('.') || isIP(url.hostname)) {
    throw new Error('[forge:network-url] La fuente debe ser HTTPS, con nombre de dominio y sin credenciales, consulta ni fragmento.');
  }
  return url;
}

export async function downloadApprovedForgeResource(
  raw: string, approved: readonly string[], signal: AbortSignal, download: ForgeDownload = downloadForgeHttps,
): Promise<Buffer> {
  const url = forgeResourceUrl(raw);
  signal.throwIfAborted();
  if (!approved.includes(url.href)) throw new Error('[forge:network-denied] La URL exacta carece de aprobación para esta ejecución.');
  const data = await download(url, signal);
  signal.throwIfAborted();
  if (data.length > FORGE_MAX_RESOURCE_BYTES) throw new Error('[forge:network-size] La respuesta excede el límite.');
  return data;
}

export async function downloadForgeHttps(url: URL, signal: AbortSignal): Promise<Buffer> {
  // Resolve once, reject non-public addresses and pin the address used by TLS.
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
  const entries = await new Promise<Awaited<ReturnType<typeof lookup>>[]>((resolve, reject) => {
    const onAbort = () => reject(deadline.reason);
    if (deadline.aborted) return onAbort();
    deadline.addEventListener('abort', onAbort, { once: true });
    lookup(url.hostname, { all: true, family: 4 }).then(resolve, reject).finally(() => {
      deadline.removeEventListener('abort', onAbort);
    });
  });
  const address = entries[0]?.address;
  if (!address || entries.some(item => nonPublicIPv4.check(item.address, 'ipv4'))) {
    throw new Error('[forge:network-address] La fuente debe resolver únicamente a direcciones IPv4 públicas.');
  }

  return new Promise<Buffer>((resolve, reject) => {
    const transfer = request(url, {
      agent: false,
      family: 4,
      signal: deadline,
      lookup: (_host, _options, done) => done(null, address, 4),
    }, response => {
      response.on('error', reject);
      if (response.statusCode !== 200) {
        response.destroy();
        reject(new Error('[forge:network-response] Solo se acepta HTTP 200 directamente de la fuente autorizada.'));
        return;
      }
      const chunks: Buffer[] = [];
      let bytes = 0;
      response.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > FORGE_MAX_RESOURCE_BYTES) {
          response.destroy(new Error('[forge:network-size] La respuesta excede el límite.'));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => resolve(Buffer.concat(chunks, bytes)));
    });
    transfer.on('error', reject);
    transfer.end();
  });
}
