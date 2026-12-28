import type { BrandKit, Prototype, ProtoElement, ProtoScreen, PrototypeStudio } from '../../../../packages/contracts/src/lienzo-prototype.ts';
import type { StudioTarget } from './chat-session-model.ts';
import { changesFor } from './studio-chat-targets.ts';

export function withScreen(prototype: Prototype, screen: ProtoScreen): Prototype {
  return { ...prototype, screens: prototype.screens.map(item => item.id === screen.id ? screen : item) };
}

export function withElement(screen: ProtoScreen, element: ProtoElement): ProtoScreen {
  return { ...screen, elements: screen.elements.map(item => item.id === element.id ? element : item) };
}

export interface Conversion {
  prototype: Prototype;
  screen: ProtoScreen;
  links: string[];
  newPrototype: boolean;
}

// Add only the new screen. An existing connection is never overwritten, including on a third import.
export function planConversion(screen: ProtoScreen, existing?: Prototype, originId?: string): Conversion {
  if (!existing) return { prototype: { id: crypto.randomUUID(), name: screen.name, startId: screen.id, screens: [screen] },
    screen, links: [], newPrototype: true };
  if (existing.screens.some(s => s.sourceDocumentId === screen.sourceDocumentId && s.sourceFrameId === screen.sourceFrameId)) {
    throw new Error('Este marco ya está en el prototipo. Abre su pantalla para editarla o elige otro marco.');
  }
  const source = existing.screens.find(s => s.id === originId) ?? existing.screens.find(s => s.id === existing.startId);
  if (!source) throw new Error('Elige la pantalla desde la que quieres enlazar la maqueta.');
  const links: string[] = [];
  function connect(from: ProtoScreen, to: ProtoScreen) {
    const action = from.elements.find(item => item.kind === 'button' && !item.targetId);
    if (!action) return from;
    links.push(from.name + ' · ' + action.text + ' → ' + to.name);
    return withElement(from, { ...action, targetId: to.id });
  }
  const next = connect(screen, source);
  const attached = withScreen(existing, connect(source, next));
  return { prototype: { ...attached, screens: [...attached.screens, next] }, screen: next, links, newPrototype: false };
}

type Field = { value: string | number; update: (value: string) => void };

export function prototypeTarget(studio: PrototypeStudio, proto: Prototype, screen: ProtoScreen,
  selectedId: string | null, creating: boolean, busy: boolean, apply: (next: Prototype) => Promise<void>): StudioTarget {
  const elements = !creating && selectedId ? screen.elements.filter(item => item.id === selectedId) : screen.elements;
  const brand = studio.brand;
  const label = (creating ? 'Maqueta' : 'Pantalla') + ' · ' + screen.name;
  function schema(copy: ProtoScreen) {
    const fields: Record<string, Field> = {};
    const color = (x: string) => {
      if (!/^#[0-9a-f]{6}$/i.test(x)) throw new Error('Color inválido');
      return x;
    };
    elements.forEach((element, idx) => {
      const item = copy.elements.find(e => e.id === element.id)!;
      const n = String(idx + 1);
      if (item.kind !== 'shape' && item.kind !== 'image') {
        fields['Texto ' + n] = { value: item.text, update(value) {
          if (!value.trim()) throw new Error('Escribe un texto.');
          item.text = value;
        } };
        fields['Color ' + n] = { value: item.color ?? '', update: v => { item.color = color(v); } };
        fields['Tamaño ' + n] = { value: item.fontSize ?? 0, update(value) {
          const size = Number(value);
          if (!Number.isInteger(size) || size < 10 || size > 120) throw new Error('Tamaño no válido');
          item.fontSize = size;
        } };
      }
      if (item.kind !== 'image') {
        fields['Fondo ' + n] = { value: item.fill ?? '', update: v => { item.fill = color(v); } };
      }
    });
    return fields;
  }
  const values = Object.fromEntries(Object.entries(schema(screen)).map(([key, entry]) => [key, entry.value]));
  const context = JSON.stringify({ marca: publicBrand(brand), pantalla: screen.name, tipo: screen.kind,
    elementos: elements.map((el, i) => [i + 1, el.kind]), editables: values });
  return {
    studio: 'LIENZO', label, id: creating ? 'convert/' + screen.sourceDocumentId + '/' + screen.sourceFrameId : 'edit/' + proto.id + '/' + screen.id, busy,
    stamp: JSON.stringify([studio.projectId, studio.revision, proto.id, screen.id, selectedId, creating, context]),
    context,
    example: creating ? 'Convierte esta maqueta en un prototipo con la marca del proyecto. Refina la jerarquía visual y los textos.' : 'Haz el título más breve y destaca la acción principal.',
    instruction: 'Ajusta esta pantalla de un prototipo funcional. Mantén la estructura, las conexiones y el kit de marca. ' +
      'Explica el cambio en una frase. Termina con un bloque de código JSON {"changes":{"Texto 1":"Nuevo título","Tamaño 1":36}}. ' +
      'Usa solo claves del objeto editables. Cada número identifica un elemento de la selección. Usa colores #RRGGBB y tamaños enteros de 10 a 120. ' +
      'Los campos vacíos y el tamaño 0 heredan la marca. Omite valores sin cambios. No envíes código ni acciones.',
    propose(response) {
      const changes = changesFor(response, values);
      const copy = structuredClone(screen);
      const fields = schema(copy);
      for (const [key, , value] of changes) fields[key]!.update(value);
      return { changes, apply: () => apply(withScreen(proto, copy)) };
    },
  };
}

function publicBrand({name, primary, accent, ink, background, font, headingFont, radius, buttonStyle}: BrandKit) {
  return { name, primary, accent, ink, background, font, headingFont, radius, buttonStyle };
}
