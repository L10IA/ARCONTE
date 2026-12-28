import { useState } from 'react';

export function SupervisedHandoff({ client, root, prompt, file, model, primary }: {
  client: string; root: string; prompt: string; file?: string; model?: string | null; primary?: boolean;
}) {
  const [notice, setNotice] = useState('');
  const handoff = [`Proyecto: ${root}`, model && `Modelo: ${model}`, file && `Archivo seleccionado: ${file}`, prompt.trim()].filter(Boolean).join('\n\n');
  return <details className="acp-technical" open={primary} onToggle={() => setNotice('')}>
    <summary>Continuar en {client} con supervisión</summary>
    <p>Abre esta carpeta en {client}, pega el encargo y revisa allí los permisos de ejecución.</p>
    <pre className="codex-text">{handoff}</pre>
    <button className="button" type="button" onClick={async () => {
      try { await navigator.clipboard.writeText(handoff); setNotice('Encargo copiado.'); }
      catch { setNotice('Selecciona y copia el texto que aparece arriba.'); }
    }}>Copiar encargo</button>
    {notice && <span role="status">{notice}</span>}
  </details>;
}
