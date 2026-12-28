import { request } from 'node:http';
import { BridgeError, createMcpStdioServer } from './mcp-stdio.mjs';

const MAX_HTTP_RESPONSE_BYTES = 256 * 1024;
const ASPECT_RATIOS = ['1:1', '16:9', '9:16', '4:3', '3:4'];
const SIZES = ['1024x1024', '1536x1024', '1024x1536', '1792x1024', '1024x1792'];

const GENERATE_IMAGE_TOOL = {
  name: 'generate_image',
  description:
    'Genera una imagen y la guarda dentro del proyecto activo de ARCONTE. ARCONTE elige automáticamente el mejor ' +
    'modelo de imagen disponible (primero la suscripción de Codex, sin API facturada) y devuelve la ruta relativa ' +
    'verificada, el formato y las dimensiones. Úsala cuando necesites crear o ilustrar una imagen para la conversación, ' +
    'un diseño o una interfaz.',
  inputSchema: {
    type: 'object',
    properties: {
      prompt: { type: 'string', minLength: 1, maxLength: 4000, description: 'Descripción detallada de la imagen a generar.' },
      relativePath: {
        type: 'string',
        maxLength: 260,
        description: 'Ruta opcional relativa al proyecto (.png, .jpg, .jpeg o .webp). Si se omite, se guarda en assets/generated/.',
      },
      aspectRatio: { type: 'string', enum: ASPECT_RATIOS, description: 'Relación de aspecto opcional.' },
      size: { type: 'string', enum: SIZES, description: 'Tamaño opcional en píxeles.' },
    },
    required: ['prompt'],
    additionalProperties: false,
  },
};

function postJson({ port, token, path, payload, signal }) {
  return new Promise((resolveReq, rejectReq) => {
    const fail = (message = 'El puente de imágenes de ARCONTE no respondió o rechazó la operación.') =>
      rejectReq(new BridgeError(message));
    const body = JSON.stringify(payload ?? {});
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method: 'POST',
        agent: false,
        signal,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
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
            fail('La respuesta del puente de imágenes supera 256 KiB.');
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
            if (response.statusCode !== 200 || parsed?.ok !== true) {
              return fail(typeof parsed?.errorMessage === 'string' ? parsed.errorMessage.slice(0, 900) : undefined);
            }
            resolveReq(parsed);
          } catch {
            fail();
          }
        });
      },
    );
    req.once('error', () => fail());
    req.end(body);
  });
}

function validateArgs(args) {
  const keys = Object.keys(args);
  if (keys.some(key => !['prompt', 'relativePath', 'aspectRatio', 'size'].includes(key))) {
    throw new BridgeError('generate_image solo admite prompt, relativePath, aspectRatio y size.');
  }
  if (typeof args.prompt !== 'string' || !args.prompt.trim() || args.prompt.length > 4000) {
    throw new BridgeError('prompt debe ser texto no vacío de hasta 4000 caracteres.');
  }
  if (args.relativePath !== undefined && (typeof args.relativePath !== 'string' || args.relativePath.length > 260)) {
    throw new BridgeError('relativePath debe ser texto de hasta 260 caracteres.');
  }
  if (args.aspectRatio !== undefined && !ASPECT_RATIOS.includes(args.aspectRatio)) {
    throw new BridgeError(`aspectRatio debe ser uno de: ${ASPECT_RATIOS.join(', ')}.`);
  }
  if (args.size !== undefined && !SIZES.includes(args.size)) {
    throw new BridgeError(`size debe ser uno de: ${SIZES.join(', ')}.`);
  }
  return {
    prompt: args.prompt,
    ...(args.relativePath !== undefined ? { relativePath: args.relativePath } : {}),
    ...(args.aspectRatio !== undefined ? { aspectRatio: args.aspectRatio } : {}),
    ...(args.size !== undefined ? { size: args.size } : {}),
  };
}

function safeImage(image) {
  if (!image || typeof image !== 'object' || typeof image.relativePath !== 'string' ||
      !Number.isSafeInteger(image.width) || !Number.isSafeInteger(image.height)) {
    throw new BridgeError('Respuesta inválida del puente de imágenes.');
  }
  return {
    relativePath: image.relativePath,
    format: image.format,
    width: image.width,
    height: image.height,
    sizeBytes: image.sizeBytes,
    sha256: image.sha256,
    model: image.model,
    routeUsed: image.routeUsed,
    usesBilledApi: image.usesBilledApi === true,
  };
}

/**
 * Lógica MCP de imágenes. Corre dentro de ARCONTE; el cliente llega por ArconteMcp.exe.
 * `signal` corta la generación en curso cuando el cliente se desconecta.
 */
export function createVisualImageMcpServer({ port, token, signal }) {
  return createMcpStdioServer({
    name: 'arconte-visual-image',
    version: '1.0.0',
    tools: [{
      ...GENERATE_IMAGE_TOOL,
      async handler(args) {
        const payload = validateArgs(args);
        const reply = await postJson({ port, token, path: '/generate-image', payload, signal });
        const image = safeImage(reply.image);
        return { text: JSON.stringify(image), structuredContent: image };
      },
    }],
  });
}
