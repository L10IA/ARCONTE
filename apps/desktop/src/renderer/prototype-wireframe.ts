import {
  lienzoLimits, type LienzoDocument, type LienzoFrame, type LienzoNode, type LienzoOperation,
} from '../../../../packages/contracts/src/lienzo.ts';
import type { ProtoElement, ProtoScreen } from '../../../../packages/contracts/src/lienzo-prototype.ts';

type Template = 'login' | 'dashboard';
type Layer = Omit<LienzoNode, 'id' | 'frameId'>;

// Each field and metric is one editable text layer, including its outline.
// The neutral fills are only for the sketch. The prototype uses the project palette.
const inputStyle = { fill: '#FFFFFF', stroke: '#737982', radius: 5, fontSize: 17 };
const buttonStyle = { fill: '#DCE0E5', stroke: '#626972', radius: 5, fontSize: 17 };
const cardStyle = { fill: '#F1F3F5', stroke: '#878C94', radius: 6, fontSize: 18 };

const templates: Record<Template, { name: string; width: number; height: number; layers: Layer[] }> = {
  login: {
    name: 'Acceso', width: 456, height: 420,
    layers: [
      { kind: 'text', name: 'Título de acceso', text: 'Accede a tu espacio', x: 40, y: 35, width: 376, height: 52, style: { fontSize: 30, fontWeight: 700 } },
      { kind: 'text', name: 'Ayuda de acceso', text: 'Usa datos de ejemplo.', x: 40, y: 88, width: 376, height: 38, style: { fontSize: 16 } },
      { kind: 'text', name: 'Campo de correo', text: 'Correo electrónico', x: 40, y: 148, width: 376, height: 54, style: inputStyle },
      { kind: 'text', name: 'Campo de contraseña', text: 'Contraseña', x: 40, y: 220, width: 376, height: 54, style: inputStyle },
      { kind: 'button', name: 'Botón de acceso', text: 'Entrar', buttonVariant: 'primary', x: 40, y: 320, width: 376, height: 54, style: buttonStyle },
    ],
  },
  dashboard: {
    name: 'Panel', width: 840, height: 400,
    layers: [
      { kind: 'text', name: 'Título del panel', text: 'Panel de actividad', x: 40, y: 34, width: 750, height: 52, style: { fontSize: 30, fontWeight: 700 } },
      { kind: 'text', name: 'Descripción del panel', text: 'Resumen de tus proyectos', x: 40, y: 88, width: 750, height: 38, style: { fontSize: 16 } },
      { kind: 'text', name: 'Tarjeta de proyectos activos', text: '12\nProyectos activos', x: 40, y: 154, width: 240, height: 100, style: cardStyle },
      { kind: 'text', name: 'Tarjeta de revisión', text: '3\nEn revisión', x: 300, y: 154, width: 240, height: 100, style: cardStyle },
      { kind: 'text', name: 'Tarjeta de proyectos completados', text: '8\nCompletados', x: 560, y: 154, width: 240, height: 100, style: cardStyle },
      { kind: 'button', name: 'Botón de salida', text: 'Cerrar sesión', buttonVariant: 'outline', x: 600, y: 304, width: 200, height: 50, style: buttonStyle },
    ],
  },
};

function position(doc: LienzoDocument, width: number, height: number) {
  const boxes = [...doc.frames, ...doc.nodes];
  // LIENZO bounds absolute node coordinates to 100 000. Wrap to a fresh row if needed.
  for (let y = 80; y + height <= 100_000; y += height + 64) {
    const row = boxes.filter(box => box.y < y + height + 64 && box.y + box.height + 64 > y);
    const x = Math.ceil(Math.max(80, ...row.map(box => box.x + box.width + 64)));
    if (x + width <= 100_000) return { x, y };
  }
  throw new Error('No queda espacio para otro marco. Crea una maqueta en un documento nuevo.');
}

export function wireframeOperations(doc: LienzoDocument, kind: Template): LienzoOperation[] {
  const { name, width, height, layers } = templates[kind];
  if (doc.frames.length >= lienzoLimits.maxFramesPerDocument || doc.nodes.length + layers.length > lienzoLimits.maxNodesPerDocument) {
    throw new Error('El documento no admite todas las capas de la plantilla. Crea otro documento o retira capas que ya no utilices.');
  }
  const { x, y } = position(doc, width, height);
  const names = new Set(doc.frames.map(frame => frame.name.trim().toLowerCase()));
  let label = name;
  for (let count = 2; names.has(label.toLowerCase()); count++) label = name + ' ' + count;
  const id = crypto.randomUUID();
  return [
    { type: 'add-frame', frame: { id, name: label, x, y, width, height, background: '#FAFBFC' } },
    ...layers.map((layer): LienzoOperation => ({
      type: 'add-node',
      node: {
        ...layer, id: crypto.randomUUID(), frameId: id, x: x + layer.x, y: y + layer.y,
        style: { ...layer.style },
      },
    })),
  ];
}

function words(value: string) {
  return value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();
}

function role(node: LienzoNode): ProtoElement['kind'] {
  if (node.kind === 'button' || node.kind === 'image') return node.kind;
  if (node.kind !== 'text' && node.kind !== 'rect') return 'shape';
  const name = words(node.name);
  const label = words(node.text ?? '').replace(/[\s*:]+$/g, '');
  const field = /^(campo|input|field)\b/.test(name);
  const email = /^(correo( electronico)?|e-?mail)$/;
  const password = /^(contrasena|password)$/;
  if (email.test(label) || email.test(name) || (field && /\b(correo|e-?mail)\b/.test(name))) return 'email';
  if (password.test(label) || password.test(name) || (field && /\b(contrasena|password)\b/.test(name))) return 'password';
  if (field) return 'input';
  if (/^(tarjeta|card)\b/.test(name)) return 'card';
  if (node.kind !== 'text') return 'shape';
  if (/^(titulo|encabezado|heading|title)\b/.test(name) || (node.style?.fontSize ?? 0) >= 24) return 'heading';
  return 'text';
}

function axis(offset: number, size: number, frameSize: number) {
  const percent = (value: number) => Math.round(value * 100_000 / frameSize) / 1000;
  const extent = Math.min(100, Math.max(.001, percent(size)));
  return { start: Math.min(100 - extent, Math.max(0, percent(offset))), extent };
}

function convert(node: LienzoNode, frame: LienzoFrame): ProtoElement {
  const kind = role(node);
  const horizontal = axis(node.x - frame.x, node.width, frame.width);
  const vertical = axis(node.y - frame.y, node.height, frame.height);
  const text = node.buttonVariant === 'icon-only' ? node.accessibleName : node.text;
  const element: ProtoElement = {
    id: crypto.randomUUID(), sourceNodeId: node.id, kind, text: text ?? node.name,
    x: horizontal.start, y: vertical.start, width: horizontal.extent, height: vertical.extent,
  };
  if (kind === 'email' || kind === 'password' || kind === 'input') element.required = !/\b(opcional|optional)\b/.test(words(node.name));
  if (kind === 'image' && node.imageRelativePath && node.imageSha256) {
    element.imagePath = node.imageRelativePath;
    element.imageSha256 = node.imageSha256;
  }
  const fill = node.style?.fill ?? node.style?.stroke;
  const neutral = kind === 'card' ? cardStyle : kind === 'button' ? buttonStyle
    : kind === 'email' || kind === 'password' ? inputStyle : null;
  const sketchFill = neutral && fill?.toUpperCase() === neutral.fill && node.style?.stroke === neutral.stroke;
  if (fill && /^#[0-9a-f]{6}$/i.test(fill) && !sketchFill) element.fill = fill;
  if (node.style?.fontSize) element.fontSize = Math.min(120, Math.max(10, Math.round(node.style.fontSize)));
  return element;
}

/** Revalida capas y roles actuales. No se conserva una copia de la maqueta en la guía. */
export function loginExercise(doc: LienzoDocument | null, frameId?: string) {
  if (!doc || !frameId) return;
  const visible = doc.nodes.filter(node => node.frameId === frameId && !node.hidden && node.style?.opacity !== 0);
  const heading = visible.find(node => node.kind === 'text' && role(node) === 'heading');
  if (!heading || heading.locked || !visible.some(node => role(node) === 'button')) return;
  for (const kind of ['email', 'password']) {
    const field = visible.find(node => role(node) === kind);
    if (!field || /\b(opcional|optional)\b/.test(words(field.name))) return;
  }
  const text = heading.text?.trim();
  return { heading: heading.id, renamed: !!text && text !== templates.login.layers[0]!.text };
}

export function screenFromFrame(doc: LienzoDocument, frameId: string): ProtoScreen {
  const frame = doc.frames.find(item => item.id === frameId);
  if (!frame) throw new Error('El marco ya no existe. Selecciona otro marco para convertirlo.');
  const elements = doc.nodes
    .filter(node => node.frameId === frame.id && !node.hidden && node.style?.opacity !== 0)
    .map(node => convert(node, frame));
  if (!elements.length) throw new Error('El marco está vacío. Añade una capa visible o elige un marco con contenido.');
  const name = words(frame.name);
  const has = (kind: ProtoElement['kind']) => elements.some(element => element.kind === kind);
  const login = has('password') && (has('email') || /^(acceso|iniciar sesion|login)\b/.test(name));
  const dashboard = has('card') && /^(panel|dashboard|tablero)\b/.test(name);
  return {
    id: crypto.randomUUID(), name: frame.name, kind: login ? 'login' : dashboard ? 'dashboard' : 'custom',
    sourceDocumentId: doc.id, sourceFrameId: frame.id, sourceRevision: doc.revision, elements,
  };
}
