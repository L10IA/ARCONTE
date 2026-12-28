import type { ChatEfficiency } from '../../../../../../packages/contracts/src/chat-work.ts';
import './savings.css';

const format = new Intl.NumberFormat('es-MX');
const count = (value: number | null) => value == null ? 'Sin dato' : format.format(value);

// The payload size is measured locally. Only the adapter can report actual token usage.
export function ContextUsage({ data, planning = false }: { data?: ChatEfficiency; planning?: boolean }) {
  if (!data) return null;
  const { beforeBytes, afterBytes, memories, inputTokens, outputTokens, totalTokens, cachedTokens } = data;
  const { cacheReadTokens, cacheCreationTokens } = data;
  const split = cacheReadTokens !== undefined || cacheCreationTokens !== undefined;
  const delta = afterBytes - beforeBytes;
  const label = planning ? 'Consumo del plan' : 'Contexto y consumo';
  return <details className="savings-usage" data-testid={planning ? 'plan-usage' : 'chat-usage'}
    onToggle={event => {
      if (event.currentTarget.open) event.currentTarget.scrollIntoView({ block: 'nearest' });
    }}>
    <summary>{label} · {totalTokens == null ? 'Total no informado' : count(totalTokens) + ' tokens'}</summary>
    <dl>
      <div><dt>Entrada</dt><dd>{count(inputTokens)}</dd></div>
      <div><dt>En caché</dt><dd>{count(cachedTokens)}</dd></div>
      <div><dt>Salida</dt><dd>{count(outputTokens)}</dd></div>
    </dl>
    {split && <dl aria-label="Desglose de la entrada">
      {inputTokens !== null && cachedTokens !== null && cacheReadTokens !== undefined && cacheCreationTokens !== undefined &&
        <div><dt>Fuera de caché</dt><dd>{count(inputTokens - cachedTokens)}</dd></div>}
      <div><dt>Leídos de caché</dt><dd>{count(cacheReadTokens ?? null)}</dd></div>
      <div><dt>Guardados en caché</dt><dd>{count(cacheCreationTokens ?? null)}</dd></div>
    </dl>}
    <p>La entrada ya incluye la caché. El total suma entrada y salida.</p>
    {!split && cachedTokens !== null && <p>Este registro no distingue lecturas de escrituras en caché.</p>}
    <p>Contexto antes de enviarlo al cliente · {count(beforeBytes)} → {count(afterBytes)} bytes
      {' '}({delta === 0 ? 'sin cambio' : count(Math.abs(delta)) + (delta > 0 ? ' más' : ' menos')}).</p>
    <p>{memories === 1 ? '1 referencia de memoria' : count(memories) + ' referencias de memoria'}.
      {' '}El tamaño en bytes no mide el ahorro de tokens.</p>
    {planning && <p>Solo incluye la consulta al coordinador. Abre cada encargo para ver su consumo.</p>}
  </details>;
}
