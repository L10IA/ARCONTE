// El umbral de reinicio automático de cuota se escribe como texto y solo se
// guarda cuando el valor está completo. Guardarlo en cada tecla convertía
// «50» en un umbral del 5 %: con el reinicio automático activo, la cuota se
// habría canjeado casi de inmediato.
export function parseQuotaThresholdDraft(text: string): number | null {
  const trimmed = text.trim();
  if (!/^[1-9][0-9]?$/.test(trimmed)) return null;
  return Number(trimmed);
}
