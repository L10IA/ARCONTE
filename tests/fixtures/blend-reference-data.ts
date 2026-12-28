// Fixtures de metadatos para el preflight. Carecen de escena y de recursos cargables.
function block(code: string, data: Buffer, modern: boolean, pointerBytes: number, sdna = 0, address = 0, count = 1) {
  const header = Buffer.alloc(modern ? 32 : pointerBytes + 16);
  header.write(code, 'ascii');
  const elements = code === 'ENDB' ? 0 : count;
  if (modern) {
    header.writeUInt32LE(sdna, 4);
    header.writeBigUInt64LE(BigInt(data.length), 16);
    header.writeBigUInt64LE(BigInt(elements), 24);
  } else {
    header.writeUInt32LE(data.length, 4);
    header.writeUInt32LE(sdna, 8 + pointerBytes);
    header.writeUInt32LE(elements, 12 + pointerBytes);
  }
  header.writeUInt32LE(address, 8);
  return Buffer.concat([header, data]);
}

function u32(value: number) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value);
  return bytes;
}

function u16s(...values: number[]) {
  const bytes = Buffer.alloc(values.length * 2);
  values.forEach((value, index) => bytes.writeUInt16LE(value, index * 2));
  return bytes;
}

function strings(...values: string[]) {
  const bytes = Buffer.from(values.join('\0') + '\0');
  return Buffer.concat([u32(values.length), bytes, Buffer.alloc((4 - bytes.length % 4) % 4)]);
}

const fieldBytes = 1024;
const primitiveWidths = { uchar: 1, short: 2, float: 4 };

// Elementos del miembro de ruta de `ReferenceField`, según las dimensiones de su nombre (un escalar cuenta 1).
function fieldElements(fieldName: string) {
  return [...fieldName.matchAll(/\[(\d+)\]/g)].reduce((total, [, size]) => total * Number(size), 1);
}

function metadataSchema(
  pointerBytes: number, primitive?: keyof typeof primitiveWidths, fieldName = 'path[1024]', pointerField?: string, pointerStruct = 'PointerMetadata',
  typedStruct = 'ReferenceField',
) {
  const width = primitive ? primitiveWidths[primitive] : 1;
  const fieldSize = fieldElements(fieldName) * width;
  return Buffer.concat([
    Buffer.from('SDNANAME'), strings('name[1024]', 'filepath[1024]', '*packedfile', '*archive_parent_library', fieldName, 'resources[2]', pointerField ?? '*label'),
    Buffer.from('TYPE'), strings('char', 'Library', 'PackedFile', typedStruct, 'ReferenceMetadata', 'Raw', primitive ?? 'int', pointerStruct),
    Buffer.from('TLEN'), u16s(1, fieldBytes * 2 + pointerBytes * 2, 0, fieldSize, fieldSize * 2, 0, primitive ? width : 4, pointerBytes),
    Buffer.from('STRC'), u32(5),
    u16s(5, 0), // Raw
    u16s(1, 4, 0, 0, 0, 1, 2, 2, 1, 3), // Library
    u16s(3, 1, primitive ? 6 : 0, 4), // ReferenceField
    u16s(4, 1, 3, 5), // ReferenceMetadata
    u16s(7, 1, pointerField ? 6 : 0, 6), // PointerMetadata: `char *label`, o el puntero redeclarado con el tipo primitivo
  ]);
}

export function blendReferenceData(options: {
  modern?: boolean;
  pointer32?: boolean;
  resources?: string[];
  localLibrary?: string;
  libraryFilepath?: string;
  packedLibrary?: boolean;
  raw?: Buffer;
  rawCode?: string;
  rawString?: string;
  rawPadding?: number;
  /** Bytes nulos antes de `rawString`, para dejar la cadena fuera del inicio del bloque. */
  rawOffset?: number;
  linkRaw?: boolean;
  /** Guarda `rawString` en un bloque DATA con struct (`ReferenceField`, relleno hasta su tamaño) en lugar de sin tipo. */
  rawTyped?: boolean;
  /** Elementos del bloque `rawTyped` (por omisión 1); la cadena va en el primero. */
  rawTypedCount?: number;
  /** Añade, tras el bloque sin tipo de `rawString`, un bloque con struct en la misma dirección. */
  sameAddressTyped?: boolean;
  /** Añade, tras el bloque de `rawString`, otro bloque sin tipo con esta cadena en la misma dirección. */
  sameAddressRaw?: string;
  /** Redeclara el puntero de `PointerMetadata` con este nombre y el tipo primitivo (`int` por omisión) en vez de `char *label`. */
  pointerField?: string;
  /** Nombre del struct que contiene el puntero (por omisión `PointerMetadata`), para imitar un struct real de Blender. */
  pointerStruct?: string;
  /** Nombre del struct del campo de ruta y del bloque `rawTyped` (por omisión `ReferenceField`). */
  typedStruct?: string;
  primitive?: keyof typeof primitiveWidths;
  /** Nombre del miembro de ruta en el SDNA, con sus dimensiones (por omisión `path[1024]`). */
  fieldName?: string;
  truncateSchema?: boolean;
} = {}) {
  const {
    modern = true, pointer32, resources = [], localLibrary, libraryFilepath, packedLibrary,
    raw, rawCode = 'TEST', rawString, rawPadding = 0, rawOffset = 0, linkRaw, rawTyped, rawTypedCount = 1, sameAddressTyped, sameAddressRaw,
    pointerField, pointerStruct, typedStruct, primitive, fieldName = 'path[1024]', truncateSchema,
  } = options;
  const pointerBytes = !modern && pointer32 ? 4 : 8;
  const libraryBytes = fieldBytes * 2 + pointerBytes * 2;
  const fieldSize = fieldElements(fieldName) * (primitive ? primitiveWidths[primitive] : 1);
  const metadata = Buffer.alloc(fieldSize * 2);
  resources.forEach((value, index) => metadata.write(value, index * fieldSize, fieldSize - 1));
  const legacyHeader = pointer32 ? 'BLENDER_v402' : 'BLENDER-v402';
  const blocks = [Buffer.from(modern ? 'BLENDER17-01v0503' : legacyHeader)];
  if (raw) blocks.push(block(rawCode, raw, modern, pointerBytes));
  if (rawString) {
    const string = Buffer.concat([Buffer.alloc(rawOffset), Buffer.from(rawString + '\0'), Buffer.alloc(rawPadding)]);
    if (rawTyped && string.length > fieldSize) throw new Error('El campo del bloque con struct es demasiado pequeño para la cadena.');
    const data = rawTyped ? Buffer.concat([string, Buffer.alloc(fieldSize * rawTypedCount - string.length)]) : string;
    blocks.push(block('DATA', data, modern, pointerBytes, rawTyped ? 2 : 0, 42, rawTyped ? rawTypedCount : 1));
    if (sameAddressTyped) blocks.push(block('DATA', Buffer.alloc(fieldSize), modern, pointerBytes, 2, 42));
    if (sameAddressRaw !== undefined) blocks.push(block('DATA', Buffer.from(sameAddressRaw + '\0'), modern, pointerBytes, 0, 42));
    if (linkRaw) {
      const pointer = Buffer.alloc(pointerBytes);
      pointer.writeUInt32LE(42);
      blocks.push(block('DATA', pointer, modern, pointerBytes, 4));
    }
  }
  if (resources.length || primitive) blocks.push(block('DATA', metadata, modern, pointerBytes, 3));
  if (localLibrary || libraryFilepath || packedLibrary) {
    const library = Buffer.alloc(libraryBytes);
    library.write(localLibrary ?? '', 0, fieldBytes - 1);
    library.write(libraryFilepath ?? '', fieldBytes, fieldBytes - 1);
    if (packedLibrary) library[2048] = 1;
    blocks.push(block('LI', library, modern, pointerBytes, 1));
  }
  const dna = metadataSchema(pointerBytes, primitive, fieldName, pointerField, pointerStruct, typedStruct);
  blocks.push(block('DNA1', truncateSchema ? dna.subarray(0, -1) : dna, modern, pointerBytes));
  blocks.push(block('ENDB', Buffer.alloc(0), modern, pointerBytes, 0, 0));
  return Buffer.concat(blocks);
}
