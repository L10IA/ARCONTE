// Los mensajes, las pilas y los identificadores libres pueden contener rutas, texto del proyecto o credenciales.
const codes = new Set([
  'EACCES', 'EBUSY', 'EEXIST', 'EIO', 'EISDIR', 'EMFILE', 'ENOENT', 'ENOSPC', 'ENOTDIR', 'EPERM',
  'EROFS', 'ETIMEDOUT', 'ECONNREFUSED', 'ECONNRESET', 'EADDRINUSE', 'ERR_ABORTED', 'ERR_SQLITE_ERROR',
  'SQLITE_BUSY', 'SQLITE_CORRUPT', 'SQLITE_FULL', 'SQLITE_READONLY', 'invalid-input', 'unavailable',
]);

export function diagnosticFailure(error: unknown): string {
  try {
    if (!(error instanceof Error)) return 'Unknown';
    const code: unknown = Object.getOwnPropertyDescriptor(error, 'code')?.value;
    const kind = error instanceof TypeError ? 'TypeError' : error instanceof RangeError ? 'RangeError'
      : error instanceof SyntaxError ? 'SyntaxError' : 'Error';
    return typeof code === 'string' && codes.has(code) ? kind + ' ' + code : kind;
  } catch { return 'Unknown'; }
}

const methods = new Set([
  'initialize', 'authenticate', 'session/new', 'session/load', 'session/resume', 'session/close',
  'session/prompt', 'session/cancel', 'session/update', 'session/request_permission', 'session/set_config_option',
  '$/cancel_request', 'fs/read_text_file', 'fs/write_text_file',
]);

/** Traza de desarrollo. Únicamente el sentido, la operación conocida y el tipo de mensaje. */
export function protocolMetadata(direction: 'client' | 'server', message: Record<string, unknown>) {
  const method = typeof message.method === 'string' && methods.has(message.method) ? message.method : undefined;
  const kind = 'method' in message ? ('id' in message ? 'request' : 'notification')
    : 'error' in message ? 'error' : 'result' in message ? 'response' : 'unknown';
  return { at: new Date().toISOString(), direction: direction === 'client' || direction === 'server' ? direction : 'unknown', kind, method };
}
