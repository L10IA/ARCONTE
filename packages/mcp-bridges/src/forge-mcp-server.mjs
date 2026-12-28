import { request } from 'node:http';
import { BridgeError, createMcpStdioServer } from './mcp-stdio.mjs';

function dispatch({ port, token, signal }, path, payload) {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new BridgeError('El permiso de FORJA no está disponible o la operación falló.'));
    const req = request({ host: '127.0.0.1', port, path, method: 'POST', agent: false, signal,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' } }, response => {
      let data = '';
      response.setEncoding('utf8');
      response.on('error', fail);
      response.on('data', chunk => {
        if (data.length + chunk.length > 1024) { fail(); response.destroy(); }
        else data += chunk;
      });
      response.on('end', () => {
        if (response.statusCode !== 200) return fail();
        try { resolve(JSON.parse(data)); } catch { fail(); }
      });
    });
    req.once('error', fail);
    req.end(JSON.stringify(payload));
  });
}

/**
 * Lógica MCP de FORJA. Corre dentro de ARCONTE; el cliente llega por ArconteMcp.exe.
 * `signal` corta la operación en curso cuando el cliente se desconecta.
 */
export const createForgeMcpServer = session => createMcpStdioServer({
  name: 'arconte-forja', version: '1.0.0',
  toolsAvailable: async () => (await dispatch(session, '/inventory', {}).catch(() => null))?.active === true,
  tools: [{
    name: 'crc32', description: 'Calcula CRC-32 de los bytes UTF-8 del texto aprobado, en el clon aislado de FORJA.',
    inputSchema: { type: 'object', properties: { text: { type: 'string', maxLength: 8192 } }, required: ['text'], additionalProperties: false },
    async handler(args) {
      if (Object.keys(args).length !== 1 || typeof args.text !== 'string' || !args.text.isWellFormed() ||
          Buffer.byteLength(args.text) > 8192) throw new BridgeError('Se requiere un texto de hasta 8192 bytes.');
      const result = await dispatch(session, '/crc32', { text: args.text });
      if (!/^[0-9A-F]{8}$/.test(result?.output)) throw new BridgeError('Respuesta inválida de FORJA.');
      return { text: result.output };
    },
  }],
});
