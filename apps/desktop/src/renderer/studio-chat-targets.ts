import type { LienzoDocument, LienzoOperation, LienzoNodeStyle, LienzoNode } from '../../../../packages/contracts/src/lienzo.ts';
import type { StudioTarget } from './chat-session-model.ts';

export type ForgeChatArgs = {
  projectId: string; title: string; fields: Record<string, string>;
  apply: (changes: Record<string, string>) => void; busy?: boolean;
  /** Lo que la persona pidió, para redactar una ficha desde cero. */
  need?: string;
  /** Muestra el chat ya abierto. */
  open?: boolean;
};
export type LienzoChatArgs = {
  doc: LienzoDocument; frameId: string | null; selectedNodeId: string | null; busy: boolean;
  apply: (operations: LienzoOperation[], revision: number) => Promise<void>;
};

type Fields = Record<string, string | number>;
const instructions = 'Si propones una edición, explica el motivo en una frase y termina con un solo bloque de código JSON de la forma {"changes":{"campo":"valor"}}. Usa exclusivamente las claves editables indicadas y conserva el tipo de cada valor. Omite lo que no cambie. No ejecutes acciones.';
export function changesFor(response: string, values: Fields) {
  const fence = /\x60{3}(?:json)?\s*([\s\S]*?)\x60{3}\s*$/i.exec(response.trim());
  const raw: unknown = JSON.parse(fence?.[1] ?? response.trim());
  if (!raw || typeof raw !== 'object' || !('changes' in raw) || Object.keys(raw).length !== 1 ||
      !raw.changes || typeof raw.changes !== 'object' || Array.isArray(raw.changes)) throw new Error('Respuesta inválida');
  const result: Array<[string, string, string]> = [];
  for (const [field, value] of Object.entries(raw.changes)) {
    if (!Object.hasOwn(values, field) || typeof value !== typeof values[field] ||
        (typeof value === 'number' && !Number.isFinite(value)) ||
        (typeof value === 'string' && (value.length > 2000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u202a-\u202e\u2066-\u2069]/u.test(value)))) {
      throw new Error('Campo incompatible');
    }
    if (value !== values[field]) result.push([field, String(values[field]), String(value)]);
  }
  if (!result.length) throw new Error('Sin cambios');
  return result;
}

export function forgeTarget({ projectId, title, fields, busy, need, apply }: ForgeChatArgs): StudioTarget {
  const request = 'Redacta el nombre, para qué sirve y las instrucciones a partir de la necesidad indicada.';
  return {
    studio: 'FORJA', id: title, label: title, busy: !!busy,
    stamp: JSON.stringify([projectId, title, fields, need]),
    context: JSON.stringify({ ficha: title, necesidad: need, editables: fields }, null, 2),
    instruction: instructions + ' Los valores de la ficha son cadenas de texto. No añadas ubicaciones, código ni datos de acceso.' +
      (need === undefined ? '' : ' Cada valor admite hasta 2000 caracteres. Las instrucciones las seguirá otro agente: escríbelas como pasos claros.'),
    example: need === undefined ? 'Revisa esta configuración y propón una mejora concreta.' : request,
    ...(need !== undefined && { initialPrompt: request, sendLabel: 'Pedir borrador' }),
    propose(response) {
      const changes = changesFor(response, fields);
      return { changes, async apply() { apply(Object.fromEntries(changes.map(([key, , next]) => [key, next]))); } };
    },
  };
}

export function lienzoTarget({ doc, frameId, selectedNodeId, busy, apply }: LienzoChatArgs): StudioTarget | null {
  const node = doc.nodes.find(row => row.id === selectedNodeId);
  if (selectedNodeId && !node) return null;
  const frame = doc.frames.find(item => item.id === (node?.frameId ?? frameId));
  if ((!frame && !node) || node?.locked) return null;
  const canWriteText = node?.kind === 'text' || node?.kind === 'button';
  const values: Fields = node ? {
    nombre: node.name, x: node.x, y: node.y, ancho: node.width, alto: node.height,
    ...(canWriteText ? { texto: node.text ?? '', fuente: node.style?.fontSize ?? 16 } : {}),
    ...(node.kind !== 'image' ? { relleno: node.style?.fill ?? '', borde: node.style?.stroke ?? '' } : {}),
  } : {
    nombre: frame!.name, ancho: frame!.width, alto: frame!.height, fondo: frame!.background,
    'añadir título': '',
  };
  const label = (node ? 'Capa · ' + node.name : 'Marco · ' + frame!.name) + ' · v' + doc.revision;
  return {
    studio: 'LIENZO', id: doc.id, label, busy, example: node
      ? (canWriteText ? 'Mejora el texto y aumenta su tamaño.' : 'Aumenta un 10 % el ancho de esta capa.')
      : 'Añade un título breve en la parte superior del marco.',
    stamp: JSON.stringify([doc.projectId, doc.id, doc.revision, frame?.id, node?.id, values]),
    context: JSON.stringify({ tipo: node?.kind ?? 'marco', editables: values }, null, 2),
    instruction: instructions + ' Usa píxeles enteros y colores #RRGGBB. «fuente» es el tamaño del texto en píxeles. «añadir título» crea una capa de texto nueva.',
    propose(response) {
      const changes = changesFor(response, values);
      const patch: Partial<LienzoNode> = {};
      const style: LienzoNodeStyle = {};
      const ops: LienzoOperation[] = [];
      let background: string | undefined;
      for (const [key, , value] of changes) {
        const n = Number(value);
        if (typeof values[key] === 'number' && (!Number.isSafeInteger(n) || Math.abs(n) > 32000 ||
          (['alto', 'ancho', 'fuente'].includes(key) && n <= 0) || (key === 'fuente' && n > 512))) throw new Error('Medida inválida');
        if (['fondo','relleno','borde'].includes(key) && !/^#[0-9a-f]{6}$/i.test(value)) throw new Error('Color inválido');
        switch (key) {
          case 'nombre':
            if (!value.trim() || value.length > 120) throw new Error('Nombre inválido');
            patch.name = value; break;
          case 'x': patch.x = n; break;
          case 'y': patch.y = n; break;
          case 'ancho': patch.width = n; break;
          case 'alto': patch.height = n; break;
          case 'texto': patch.text = value; break;
          case 'fuente': style.fontSize = n; break;
          case 'relleno': style.fill = value; break;
          case 'borde': style.stroke = value; break;
          case 'fondo': background = value; break;
          case 'añadir título':
            if (!frame || !value.trim()) throw new Error('Marco inválido');
            ops.push({ type: 'add-node', node: { kind: 'text', name: 'Título', frameId: frame.id, x: frame.x + 24, y: frame.y + 24,
              width: Math.max(1, Math.min(640, frame.width - 48)), height: 60, text: value, style: {fontSize: 28} } });
            break;
        }
      }
      if (node) {
        if (Object.keys(style).length) patch.style = { ...node.style, ...style };
        ops.push({ type: 'update-node', nodeId: node.id, patch });
      } else if (frame && (background || Object.keys(patch).length)) {
        ops.unshift({ type: 'update-frame', frameId: frame.id, patch: { ...patch, ...(background && { background }) } });
      }
      if (!ops.length) throw new Error('Sin operaciones');
      return { changes, apply: () => apply(ops, doc.revision) };
    },
  };
}
