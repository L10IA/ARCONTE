import type { ForgeTool } from './use-forge-inventory.ts';

// Both languages are searchable regardless of the UI language. These strings are
// index terms, not translated copy. No server metadata beyond the public listing.
const ignored = new Set('el la los las un una unos unas en del de al con por para que a y o mi mis me te se su sus este esta esto estas estos como puedo podemos quiero necesito quisiera busca buscar busco ayudame puedes favor herramienta herramientas hacer haz hazme podrias an the i my we our and or of for to from in into with on by please how can could do you need want would like find get help search tool tools'.split(' '));
const aliases: Record<string, string> = {
  pdf: 'pdf pdfs compositor combinar combina juntar unir une mezclar fusionar fusiona extraer extrae separar dividir ordenar reordenar mover paginas pagina documento documentos merge join combine extract split reorder pages page document documents composer',
  image: 'optimizar optimiza optimizador imagen imagenes foto fotos fotografia fotografias captura capturas comprimir comprime compresion reducir reduce bajar disminuye disminuir peso tamano redimensionar redimensiona convertir cambia formato resolucion calidad jpg jpeg png webp optimize optimiser optimizer optimise compress compression resize shrink smaller size dimensions quality format convert image images picture pictures photo photos screenshot screenshots',
  visual: 'estudio visual anotar anota anotaciones marcar marca comentar senalar dibujar imagen imagenes cola produccion tareas tarea recursos studio annotate annotations mark draw comment image images queue production task tasks assets foto fotos photo photos picture pictures screenshot screenshots',
  workflows: 'plantilla plantillas flujo flujos trabajo comparar compara comparacion alternativas pasos versiones template templates workflow workflows compare comparison alternatives steps versions',
  external: 'adaptar adaptador adaptadores ficha csv json convertir crc crc32 revisar revision adapt adapter adapters specification convert review',
};
const tags: Record<ForgeTool['kind'], string> = {
  included: 'incluida incluidas forja integrada integradas built included',
  mcp: 'mcp servidor servidores local locales server servers',
  remote: 'mcp servidor servidores remoto remotos server servers remote',
  plugin: 'plugin plugins complemento complementos',
  skill: 'skill skills habilidad habilidades instrucciones instructions',
};

const fold = (value: string) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
const tokens = (value: string) => value.match(/[\p{L}\p{N}]+/gu) ?? [];

export function searchTools(tools: ForgeTool[], text: string): ForgeTool[] {
  const query = fold(text.trim());
  if (!query) return tools;
  const slash = query.startsWith('/');
  const commandQuery = slash ? query.slice(1) : query;
  // A typed command is unambiguous. Do not split it into unrelated keywords.
  const exact = tools.filter(tool => tool.command && fold(tool.command.command) === commandQuery);
  if (exact.length) return exact;
  if (slash) return tools.filter(tool => tool.command && fold(tool.command.command).startsWith(commandQuery));
  const words = [...new Set(tokens(query).filter(word => !ignored.has(word)))];

  function score(tool: ForgeTool) {
    const command = tool.command && fold(tool.command.command);
    const name = fold(tool.name);
    if (name === query) return Number.MAX_SAFE_INTEGER;
    if (!words.length) return 0;
    const extra = tool.kind === 'included' ? aliases[tool.id] : '';
    const labels = new Set(tokens([tags[tool.kind], extra, name, command].join(' ')));
    const description = new Set(tokens(fold(tool.description)));
    let total = command?.startsWith(query) ? 2 : 0;
    for (const word of words) {
      if (labels.has(word)) total += 3;
      else if (description.has(word)) total += 2;
      else if (word.length >= 3 && (name.includes(word) || command?.includes(word))) total += 1;
    }
    return total;
  }

  return tools.map(tool => ({ tool, score: score(tool) }))
    .filter(row => row.score > 0)
    .sort((a, b) => b.score - a.score)
    .map(row => row.tool);
}
