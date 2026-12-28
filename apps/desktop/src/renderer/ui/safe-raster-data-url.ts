// Guarda única para las imágenes que el renderer pinta en línea con `data:`
// (la CSP de index.html admite `img-src 'self' data:`).
//
// Solo se aceptan PNG, JPEG o WebP en base64 canónico, que es lo que producen
// las miniaturas de Estudio Visual, el puente de imágenes de los agentes y las
// vistas previas de FORJA. Se rechaza todo lo demás: SVG (es un documento que
// puede llevar enlaces y recursos externos), HTML, otros esquemas, parámetros
// en el tipo, y base64 con espacios, saltos de línea u otros caracteres.
const SAFE_RASTER_DATA_URL = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

export function isSafeRasterDataUrl(value: unknown): value is string {
  return typeof value === 'string' && SAFE_RASTER_DATA_URL.test(value);
}

/** La misma cadena si pasa la guarda; si no, `null` y la imagen no se pinta. */
export function safeRasterDataUrl(value: unknown): string | null {
  return isSafeRasterDataUrl(value) ? value : null;
}
