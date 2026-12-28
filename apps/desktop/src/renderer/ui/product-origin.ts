export type Product = 'FORJA' | 'LIENZO';

// Solo se interpreta el identificador de herramienta del evento, nunca el texto del agente ni los argumentos.
export function toolProduct(data?: Record<string, unknown>): Product | undefined {
  if (!data || typeof data.toolCallId !== 'string' || !data.toolCallId) return;
  const name = typeof data.tool === 'string' ? data.tool : data.name;
  if (typeof name !== 'string') return;
  const server = data.server ?? data.serverName;
  const qualified = /^mcp__([\w-]+)__(\w+)$/.exec(name);
  if (qualified && server != null && server !== qualified[1]) return;
  const source = qualified?.[1] ?? server;
  const tool = qualified?.[2] ?? name;
  if (source === 'arconte-lienzo-live' &&
      /^lienzo_(list_documents|get_document|apply_ops|undo|compile_preview)$/.test(tool)) return 'LIENZO';
  if (typeof source === 'string' && /^forja_[a-f0-9]{12}$/.test(source) && tool === 'crc32') return 'FORJA';
}
