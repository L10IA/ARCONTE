import { request } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BridgeError, containsPrivateData, createMcpStdioServer } from './mcp-stdio.mjs';

const MAX_HTTP_RESPONSE_BYTES = 256 * 1024;
/** Presupuesto de la lista que se entrega al cliente MCP (F2). */
const MAX_LISTED_TOOLS_BYTES = 192 * 1024;
const TOOL_NAME_RE = /^forge\.[A-Za-z0-9._-]{1,194}$/;
const CATALOG_TIMEOUT_MS = 15_000;
const CALL_TIMEOUT_MS = 15 * 60 * 1000;

function readBridgeConfig(env = process.env) {
  // Variables propias: no se comparten con el puente de un solo uso de forge-agent-broker.
  const port = Number(env.ARCONTE_FORJA_CAPABILITIES_PORT);
  const authToken = env.ARCONTE_FORJA_CAPABILITIES_TOKEN;
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^[A-Za-z0-9_-]{43}$/.test(authToken ?? '')) {
    throw new Error('Se requiere una sesión autenticada válida para la pasarela de capacidades FORJA.');
  }
  return { port, authToken };
}

function postJson({ port, authToken, path, payload, signal, timeoutMs }) {
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
  return new Promise((resolveReq, rejectReq) => {
    const fail = (message = 'La pasarela de capacidades FORJA no respondió o rechazó la operación.') =>
      rejectReq(new BridgeError(message));
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method: 'POST',
        agent: false,
        signal: requestSignal,
        headers: {
          Authorization: `Bearer ${authToken}`,
          'Content-Type': 'application/json',
        },
      },
      response => {
        const chunks = [];
        let total = 0;
        let settled = false;
        response.on('error', () => {
          if (!settled) {
            settled = true;
            fail();
          }
        });
        response.on('data', chunk => {
          if (settled) return;
          total += chunk.length;
          if (total > MAX_HTTP_RESPONSE_BYTES) {
            settled = true;
            fail('La respuesta de capacidades FORJA supera 256 KiB.');
            response.destroy();
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () => {
          if (settled) return;
          settled = true;
          try {
            const parsed = JSON.parse(Buffer.concat(chunks, total).toString('utf8'));
            if (response.statusCode !== 200) {
              return fail(typeof parsed?.errorMessage === 'string' ? parsed.errorMessage : undefined);
            }
            resolveReq(parsed);
          } catch {
            fail();
          }
        });
      },
    );
    req.once('error', () => fail());
    req.end(JSON.stringify(payload ?? {}));
  });
}

export function createForgeCapabilitiesStdioServer(env = process.env) {
  const { port, authToken } = readBridgeConfig(env);
  const disconnected = new AbortController();

  const call = (path, payload, timeoutMs) =>
    postJson({ port, authToken, path, payload, signal: disconnected.signal, timeoutMs });

  // F4: versión, paquete y sello de activación de cada herramienta tal como se listó por
  // última vez. Una llamada se liga a lo que el agente vio, no a lo que esté activo al llamar.
  let listedBindings = new Map();

  /**
   * F2: cada herramienta se comprueba por separado con el mismo detector que aplica
   * `mcp-stdio`. Una que no pasa, o que no cabe en el presupuesto, se descarta sola:
   * el resto del catálogo sigue llegando al agente.
   */
  async function fetchActiveTools() {
    const reply = await call('/tools/list', {}, CATALOG_TIMEOUT_MS);
    const items = Array.isArray(reply?.tools) ? reply.tools : [];
    const descriptors = [];
    const bindings = new Map();
    let bytes = 0;
    for (const item of items) {
      if (
        !item || typeof item !== 'object' ||
        typeof item.toolName !== 'string' || !TOOL_NAME_RE.test(item.toolName) ||
        typeof item.description !== 'string' ||
        !item.inputSchema || typeof item.inputSchema !== 'object' || Array.isArray(item.inputSchema) ||
        typeof item.version !== 'string' || typeof item.packageSha256 !== 'string' ||
        typeof item.activationSha256 !== 'string' ||
        bindings.has(item.toolName)
      ) {
        continue;
      }
      // La descripción ya llega saneada y marcada como texto no confiable desde el registro.
      const descriptor = { name: item.toolName, description: item.description, inputSchema: item.inputSchema };
      if (containsPrivateData(descriptor)) continue;
      const size = Buffer.byteLength(JSON.stringify(descriptor), 'utf8');
      if (bytes + size > MAX_LISTED_TOOLS_BYTES) continue;
      bytes += size;
      descriptors.push(descriptor);
      bindings.set(item.toolName, {
        version: item.version,
        packageSha256: item.packageSha256,
        activationSha256: item.activationSha256,
      });
    }
    listedBindings = bindings;
    return descriptors;
  }

  // Solo se llama lo que figura en la última lista, con la versión y el sello listados.
  // Lo que no figura es una herramienta desconocida: el agente debe volver a listar.
  async function resolveActiveTool(toolName) {
    const binding = listedBindings.get(toolName);
    return binding ? makeToolHandler(toolName, binding) : null;
  }

  function makeToolHandler(toolName, binding) {
    return async args => {
      // Si la versión activa ya no es la listada, el puente responde stale-tool.
      const reply = await call(
        '/tools/call',
        {
          toolName,
          arguments: args,
          expectedVersion: binding.version,
          expectedPackageSha256: binding.packageSha256,
          expectedActivationSha256: binding.activationSha256,
        },
        CALL_TIMEOUT_MS,
      );
      const receipt = reply?.receipt;
      if (!receipt || typeof receipt !== 'object') {
        throw new BridgeError('Recibo inválido al invocar herramienta FORJA.');
      }
      if (!receipt.ok) {
        return {
          text: typeof receipt.errorMessage === 'string' ? receipt.errorMessage : 'Invocación FORJA denegada.',
          structuredContent: receipt,
          isError: true,
        };
      }
      return {
        text: JSON.stringify(receipt),
        structuredContent: receipt,
      };
    };
  }

  return {
    server: createMcpStdioServer({
      name: 'arconte-forja-capabilities',
      version: '1.0.0',
      listTools: fetchActiveTools,
      resolveTool: resolveActiveTool,
    }),
    abort() {
      disconnected.abort();
    },
  };
}

const isEntrypoint = Boolean(
  process.argv[1] &&
  resolve(process.argv[1]).toLowerCase() === resolve(fileURLToPath(import.meta.url)).toLowerCase(),
);
if (isEntrypoint) {
  const { server, abort } = createForgeCapabilitiesStdioServer();
  process.stdin.once('end', abort);
  await server.start();
}
