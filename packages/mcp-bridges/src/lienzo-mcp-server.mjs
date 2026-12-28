import { request } from 'node:http';
import { BridgeError, createMcpStdioServer } from './mcp-stdio.mjs';

const MAX_HTTP_RESPONSE_BYTES = 256 * 1024;

function postJson({ port, token, path, payload, signal }) {
  return new Promise((resolveReq, rejectReq) => {
    const fail = (message = 'El puente MCP de LIENZO no respondió o rechazó la operación.') =>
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
            fail('La respuesta del puente MCP de LIENZO supera 256 KiB.');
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
              return resolveReq({
                ok: false,
                errorCode: typeof parsed?.errorCode === 'string' ? parsed.errorCode : 'operation-failed',
                errorMessage: typeof parsed?.errorMessage === 'string' ? parsed.errorMessage.slice(0, 600) : 'Operación rechazada.',
              });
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

/**
 * Lógica MCP de LIENZO en vivo. Corre dentro de ARCONTE; el cliente llega por ArconteMcp.exe.
 * `signal` corta las operaciones en curso cuando la conexión termina.
 */
export function createLienzoMcpServer({ port, token, signal }) {
  async function callBridge(path, payload) {
    const reply = await postJson({ port, token, path, payload, signal });
    if (!reply.ok) {
      return {
        text: JSON.stringify(reply),
        structuredContent: reply,
        isError: true,
      };
    }
    return {
      text: JSON.stringify(reply),
      structuredContent: reply,
    };
  }

  return createMcpStdioServer({
    name: 'arconte-lienzo-live',
    version: '1.0.0',
    tools: [
      {
        name: 'lienzo_list_documents',
        description: 'Lista los documentos de LIENZO del proyecto activo.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        handler: () => callBridge('/list-documents', {}),
      },
      {
        name: 'lienzo_get_document',
        description: 'Lee el estado actual de un documento de LIENZO (marcos, nodos, pistas y clips de video).',
        inputSchema: {
          type: 'object',
          properties: { documentId: { type: 'string', minLength: 1, maxLength: 128 } },
          required: ['documentId'],
          additionalProperties: false,
        },
        handler: args => callBridge('/get-document', { documentId: args.documentId }),
      },
      {
        name: 'lienzo_apply_ops',
        description:
          'Aplica en vivo un lote atómico de operaciones sobre un documento de LIENZO. Si otro modelo editó una pista o nodo distinto desde baseRevision, ARCONTE reconcilia automáticamente; si hay conflicto devuelve errorCode="conflict".',
        inputSchema: {
          type: 'object',
          properties: {
            documentId: { type: 'string', minLength: 1, maxLength: 128 },
            baseRevision: { type: 'integer', minimum: 1 },
            operations: { type: 'array', minItems: 1, maxItems: 64 },
            touched: { type: 'object' },
          },
          required: ['documentId', 'operations'],
          additionalProperties: false,
        },
        handler: args =>
          callBridge('/apply-ops', {
            documentId: args.documentId,
            operations: args.operations,
            ...(args.baseRevision !== undefined ? { baseRevision: args.baseRevision } : {}),
            ...(args.touched !== undefined ? { touched: args.touched } : {}),
          }),
      },
      {
        name: 'lienzo_undo',
        description: 'Revierte únicamente el último lote aplicado por este mismo agente en el documento de LIENZO (sin tocar cambios de otros agentes ni del usuario).',
        inputSchema: {
          type: 'object',
          properties: { documentId: { type: 'string', minLength: 1, maxLength: 128 } },
          required: ['documentId'],
          additionalProperties: false,
        },
        handler: args => callBridge('/undo', { documentId: args.documentId }),
      },
      {
        name: 'lienzo_compile_preview',
        description: 'Compila un documento de LIENZO a html-css o react-tailwind y devuelve hashes SHA-256 y advertencias.',
        inputSchema: {
          type: 'object',
          properties: {
            documentId: { type: 'string', minLength: 1, maxLength: 128 },
            target: { type: 'string', enum: ['html-css', 'react-tailwind'] },
            frameId: { type: 'string', maxLength: 128 },
          },
          required: ['documentId'],
          additionalProperties: false,
        },
        handler: args =>
          callBridge('/compile-preview', {
            documentId: args.documentId,
            ...(args.target !== undefined ? { target: args.target } : {}),
            ...(args.frameId !== undefined ? { frameId: args.frameId } : {}),
          }),
      },
    ],
  });
}
