/**
 * Serializa el estado de un almacén JSON sin superar el tope con el que después se va a leer.
 *
 * Los almacenes de registro leen con un límite de bytes. Si se escribe un archivo mayor que ese
 * límite, toda lectura posterior falla y el almacén queda inservible. Esta función garantiza que
 * eso no ocurra: mientras el estado no quepa, llama a `dropOldest` para que el servicio retire su
 * entrada más antigua; si no hay nada más que retirar (o el servicio no admite retirar), lanza
 * `RangeError` ANTES de que se escriba nada, y el archivo anterior sigue siendo legible.
 */
export function serializeWithinLimit<T>(
  state: T,
  maxBytes: number,
  dropOldest?: (state: T) => boolean,
): string {
  for (;;) {
    const json = `${JSON.stringify(state, null, 2)}\n`;
    if (Buffer.byteLength(json, 'utf8') <= maxBytes) return json;
    if (!dropOldest || !dropOldest(state)) {
      throw new RangeError(`El estado serializado supera el tope de ${maxBytes} bytes del almacén.`);
    }
  }
}

/** Recorta un texto a `maxChars` caracteres dejando constancia visible del recorte. */
export function clampText(value: string, maxChars: number, marker = '…[recortado]'): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, Math.max(0, maxChars - marker.length))}${marker}`;
}
