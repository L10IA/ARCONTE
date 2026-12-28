/**
 * Recorte de bloques ``` en respuestas de modelos, en tiempo lineal.
 *
 * Antes se hacía con expresiones regulares del tipo `\s*([\s\S]*?)\s*`, que
 * retroceden de forma cúbica: una respuesta con unos miles de espacios tras
 * la apertura dejaba el proceso principal sin responder durante segundos o
 * minutos. El texto viene de un modelo, así que no se puede suponer su forma.
 */

const FENCE = '```';

/** Posición donde empieza el contenido tras la apertura, saltando la etiqueta `json` si la hay. */
function contentStart(text: string, fenceIndex: number): number {
  const start = fenceIndex + FENCE.length;
  return text.slice(start, start + 4).toLowerCase() === 'json' ? start + 4 : start;
}

/**
 * Si el texto completo es un único bloque (empieza y termina con ```), devuelve
 * su interior sin espacios alrededor; si no, null. El texto debe venir ya recortado.
 */
export function unwrapOuterFence(text: string): string | null {
  if (text.length < FENCE.length * 2 || !text.startsWith(FENCE) || !text.endsWith(FENCE)) return null;
  const start = contentStart(text, 0);
  const end = text.length - FENCE.length;
  return start <= end ? text.slice(start, end).trim() : null;
}

/** Interior de los primeros `limit` bloques ``` cerrados que aparecen en el texto. */
export function fencedBlocks(text: string, limit: number): string[] {
  const blocks: string[] = [];
  let cursor = 0;
  while (blocks.length < limit) {
    const open = text.indexOf(FENCE, cursor);
    if (open < 0) break;
    const start = contentStart(text, open);
    const close = text.indexOf(FENCE, start);
    if (close < 0) break;
    blocks.push(text.slice(start, close).trim());
    cursor = close + FENCE.length;
  }
  return blocks;
}
