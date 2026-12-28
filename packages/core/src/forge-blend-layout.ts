import { blenderSocketValuePointers, blenderTemplatePathPointers, blenderTextPointers } from './forge-blend-text-pointers.ts';

interface BlendLayout {
  headerBytes: number;
  pointerBytes: number;
  u16(bytes: Buffer, offset: number): number;
  u32(bytes: Buffer, offset: number): number;
  block(header: Buffer): { length: number; sdna: number; count: number; address: string };
}

export function readBlendLayout(prefix: Buffer, suffix?: Buffer): BlendLayout {
  const legacy = prefix.toString('latin1');
  const modern = suffix && Buffer.concat([prefix, suffix]).toString('latin1');
  if (modern && /^BLENDER17-01v\d{4}$/.test(modern)) {
    return {
      headerBytes: 32, pointerBytes: 8,
      u16: (bytes, offset) => bytes.readUInt16LE(offset),
      u32: (bytes, offset) => bytes.readUInt32LE(offset),
      block(header) {
        const length = header.readBigUInt64LE(12);
        const count = header.readBigUInt64LE(20);
        if (length > BigInt(Number.MAX_SAFE_INTEGER) || count > BigInt(Number.MAX_SAFE_INTEGER)) {
          throw new Error('Bloque de Blender demasiado grande.');
        }
        return {
          length: Number(length), count: Number(count), sdna: header.readUInt32LE(0),
          address: header.toString('hex', 4, 12),
        };
      },
    };
  }
  if (!/^BLENDER[-_][vV]\d{3}$/.test(legacy)) throw new Error('FORJA no reconoce el formato de este archivo de Blender.');
  const pointerBytes = legacy[7] === '-' ? 8 : 4;
  const little = legacy[8] === 'v';
  const u32 = (bytes: Buffer, offset: number) => little ? bytes.readUInt32LE(offset) : bytes.readUInt32BE(offset);
  return {
    headerBytes: pointerBytes + 16, pointerBytes,
    u16: (bytes, offset) => little ? bytes.readUInt16LE(offset) : bytes.readUInt16BE(offset),
    u32,
    block: header => ({
      length: u32(header, 0), sdna: u32(header, 4 + pointerBytes), count: u32(header, 8 + pointerBytes),
      address: header.toString('hex', 4, 4 + pointerBytes),
    }),
  };
}

interface Field {
  offset: number;
  bytes: number;
  /** Campo de ruta: además de UNC, dispositivos y unidades de red, rechaza URI (`file:`, `smb://`). */
  path?: boolean;
  /** Campo de ruta que puede abrir FFmpeg: rechaza también sus protocolos (`concat:`, `subfile,,…:`). */
  protocols?: boolean;
  /** Ruta que Blender expande como plantilla antes de leerla: no admite `{`. */
  templates?: boolean;
  /** Archivo de imagen, película, sonido o tira del secuenciador: FFmpeg sigue los segmentos de una lista HLS. */
  media?: boolean;
  /** Archivo de `CacheFile`: Blender abre como USD, con sus subcapas y referencias, lo que no es Alembic. */
  cache?: boolean;
}

interface StructMember {
  name: string;
  type: number;
}

interface StructDefinition {
  type: number;
  members: StructMember[];
}

export interface BlendStruct {
  type: string;
  bytes: number;
  strings: Field[];
  stringPointers: Field[];
  /** Punteros `void *` que Blender lee como un `bNodeSocketValue*` según el tipo del socket. */
  socketValues: Field[];
  libraryPaths: Field[];
  opaqueLibraryFields: Field[];
}

function invalidSchema(): never {
  throw new Error('El esquema de la escena de Blender no se pudo comprobar.');
}

function isTextPathField(type: string, name: string) {
  // Sin ancla: cubre también nombres pegados como `cachepath` (OceanModifierData) o el histórico `dir`.
  if (/(?:path|dir|file_?name|directory)$/i.test(name)) return true;
  if (name === 'name') return /^(?:Library|VFont|Image|bSound|Sound|MovieClip|CacheFile|Volume)$/.test(type);
  return (type === 'RenderData' && name === 'pic') || (type === 'bNodeSocketValueString' && name === 'value');
}

export function readBlendSchema(dna: Buffer, layout: BlendLayout) {
  let cursor = 0;
  const align = () => { cursor += (4 - cursor % 4) % 4; };
  const number32 = () => {
    const value = layout.u32(dna, cursor);
    cursor += 4;
    if (value > 32767) invalidSchema();
    return value;
  };
  const number16 = () => {
    const value = layout.u16(dna, cursor);
    cursor += 2;
    return value;
  };
  const tag = (value: string) => {
    if (dna.toString('latin1', cursor, cursor + 4) !== value) invalidSchema();
    cursor += 4;
  };
  const strings = () => {
    const count = number32();
    const entries: string[] = [];
    for (let i = 0; i < count; i++) {
      const end = dna.indexOf(0, cursor);
      if (end <= cursor || end - cursor > 2048) invalidSchema();
      entries.push(dna.toString('latin1', cursor, end));
      cursor = end + 1;
    }
    align();
    return entries;
  };

  tag('SDNA');
  tag('NAME');
  const names = strings();
  tag('TYPE');
  const types = strings();
  tag('TLEN');
  const lengths = types.map(number16);
  align();
  tag('STRC');
  if (new Set(types).size !== types.length) invalidSchema();
  const definitions: StructDefinition[] = [];
  const byType = new Map<number, StructDefinition>();
  const structCount = number32();
  for (let index = 0; index < structCount; index++) {
    const type = number16();
    const memberCount = number16();
    if (types[type] === undefined || byType.has(type) || memberCount > (dna.length - cursor) / 4) invalidSchema();
    const members: StructMember[] = [];
    for (let i = 0; i < memberCount; i++) {
      const memberType = number16();
      const name = names[number16()];
      if (!name || types[memberType] === undefined) invalidSchema();
      members.push({ type: memberType, name });
    }
    const definition = { type, members };
    definitions.push(definition);
    byType.set(type, definition);
  }
  if (cursor !== dna.length) invalidSchema();

  const schemas = new Map<number, BlendStruct>();
  const visiting = new Set<number>();
  let fieldCount = 0;
  function build(definition: StructDefinition): BlendStruct {
    const { type, members } = definition;
    const cached = schemas.get(type);
    if (cached) return cached;
    if (!members.length || visiting.has(type) || visiting.size >= 64) invalidSchema();
    visiting.add(type);
    const schema: BlendStruct = {
      type: types[type]!, bytes: lengths[type]!, strings: [], stringPointers: [], socketValues: [], libraryPaths: [], opaqueLibraryFields: [],
    };
    let offset = 0;
    let nodeIdname = false;
    const addField = (fields: Field[], field: Field) => {
      if (++fieldCount > 131072) invalidSchema();
      fields.push(field);
    };
    for (const member of members) {
      const pointer = member.name.startsWith('*') || member.name.startsWith('(*');
      const dimensions = [...member.name.matchAll(/\[(\d+)\]/g)].map(([, size]) => Number(size));
      const count = dimensions.reduce((total, size) => total * size, 1);
      const elementBytes = pointer ? layout.pointerBytes : lengths[member.type]!;
      const bytes = count * elementBytes;
      if (!Number.isSafeInteger(bytes) || bytes <= 0 || offset + bytes > schema.bytes) invalidSchema();
      const field = { offset, bytes };
      const name = member.name.split('[', 1)[0]!;
      // Blender puede convertir los arreglos primitivos de un esquema antiguo al cargarlos. Solo un arreglo
      // puede llevar una ruta; los escalares numéricos con nombre parecido (KeyingSet.active_path) se admiten.
      if (!pointer && dimensions.length && !byType.has(member.type) && types[member.type] !== 'char' && isTextPathField(schema.type, name)) {
        invalidSchema();
      }
      if (pointer) {
        if (schema.type === 'Library' && /^\*(?:packedfile|archive_parent_library)$/.test(member.name)) {
          schema.opaqueLibraryFields.push(field);
        }
        // Blender empareja los punteros por nombre y lee estos como cadena con su propio tipo (`char *`),
        // sin importar el tipo que declare el SDNA del archivo ni el del bloque al que apuntan.
        const pointerName = name.slice(1);
        const single = /^\*[^*]/.test(name);
        const path = single && isTextPathField(schema.type, pointerName);
        const textPointer = single && (types[member.type] === 'char' || path || blenderTextPointers.has(`${schema.type}.${pointerName}`));
        const templates = single && blenderTemplatePathPointers.has(`${schema.type}.${pointerName}`);
        if (textPointer || templates || (schema.type === 'IDPropertyData' && name === '*pointer')) {
          for (let index = 0; index < count; index++) {
            addField(schema.stringPointers, { offset: offset + index * elementBytes, bytes: elementBytes, path, templates });
          }
        }
        if (single && blenderSocketValuePointers.has(`${schema.type}.${pointerName}`)) {
          for (let index = 0; index < count; index++) {
            addField(schema.socketValues, { offset: offset + index * elementBytes, bytes: elementBytes });
          }
        }
      } else if (types[member.type] === 'char' && dimensions.length && !member.name.startsWith('_pad')) {
        if (elementBytes !== 1) invalidSchema();
        const width = dimensions.at(-1)!;
        const path = isTextPathField(schema.type, name);
        // Un socket de texto guarda también nombres de atributo con dos puntos (`sim:prop:{}:selection`), y los nodos
        // que lo leen como ruta (Import CSV, OBJ, PLY, SPZ, STL, Text y VDB) abren el archivo sin pasar por FFmpeg.
        const protocols = path && !(schema.type === 'bNodeSocketValueString' && name === 'value');
        // `StripElem.name` es el archivo de una tira del secuenciador, dentro de `Strip.dir`.
        const media = path || (schema.type === 'StripElem' && name === 'name');
        const cache = (schema.type === 'CacheFile' || schema.type === 'CacheFileLayer') && name === 'filepath';
        const flags = { path, protocols, media, cache };
        for (let index = 0; index < count; index += width) addField(schema.strings, { offset: offset + index, bytes: width, ...flags });
        // Blender empareja el miembro por su nombre sin dimensiones y lo copia plano: `name[1024][1]` llega como
        // una sola cadena de 1024 bytes. Se revisa también el arreglo completo desde su inicio.
        if (dimensions.length > 1) addField(schema.strings, { offset, bytes: count, ...flags });
        // Older files store the library path under its historical name.
        if (schema.type === 'Library' && /^(?:name|filepath)\[\d+\]$/.test(member.name)) schema.libraryPaths.push(field);
        if (schema.type === 'bNode' && name === 'idname') {
          if (nodeIdname || dimensions.length !== 1) invalidSchema();
          nodeIdname = true;
        }
      } else {
        const nested = byType.get(member.type);
        if (nested) {
          const { strings, stringPointers, socketValues } = build(nested);
          if (strings.length || stringPointers.length || socketValues.length) {
            for (let index = 0; index < count; index++) {
              const memberOffset = offset + index * elementBytes;
              for (const field of strings) addField(schema.strings, { ...field, offset: memberOffset + field.offset });
              for (const field of stringPointers) addField(schema.stringPointers, { ...field, offset: memberOffset + field.offset });
              for (const field of socketValues) addField(schema.socketValues, { ...field, offset: memberOffset + field.offset });
            }
          }
        }
      }
      offset += bytes;
    }
    if (offset !== schema.bytes) invalidSchema();
    // Un nodo sin `idname` en el esquema llegaría sin tipo comprobable: Blender lo empareja solo por ese nombre.
    if (schema.type === 'bNode' && !nodeIdname) invalidSchema();
    visiting.delete(type);
    schemas.set(type, schema);
    return schema;
  }
  // Schema subsets can keep empty placeholders for types absent from the file.
  return (index: number) => {
    const definition = definitions[index];
    if (!definition) invalidSchema();
    return build(definition);
  };
}
