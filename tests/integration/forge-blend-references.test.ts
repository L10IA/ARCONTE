import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gzipSync, zstdCompressSync } from 'node:zlib';
import {
  blenderComputedPathMessage, blenderLinkedFileMessage, blenderNetworkReferenceMessage, blenderProjectMessage, hasBlendNetworkReference,
  inspectBlendReferences, mappedBlendDrivePattern,
} from '../../packages/core/src/forge-blend-references.ts';
import { blendReferenceData } from '../fixtures/blend-reference-data.ts';

const local = ['//texturas/ladrillo.png', String.raw`C:\recursos\fuente.ttf`];
const blocked = String.raw`\\example.invalid\recursos\marca.png`;

async function inspect(file: string) {
  return inspectBlendReferences(file, await lstat(file, { bigint: true }), AbortSignal.timeout(15000));
}

test('El filtro de Blender distingue rutas locales, cadenas ordinarias y referencias explícitas de red', () => {
  for (const value of [...local, 'blender:filmiclog_rec709_scene', 'sim:prop:{}:selection', 'Versión: edición']) {
    assert.equal(hasBlendNetworkReference(value), false);
  }
  for (const value of [
    blocked,
    String.raw`\\example.invalid\ recurso\fuente.ttf`,
    String.raw`\\example.invalid@SSL\recursos\modelo.blend`,
    String.raw`\\equipo!\cache`,
    String.raw`\\?\UNC\example.invalid\sonido\pista.wav`,
    String.raw`\??\device`,
    String.raw`\/example.invalid\recursos`,
    '///example.invalid/recursos',
    'file://example.invalid/recursos/fuente.ttf',
    'smb://example.invalid/recursos/volumen.vdb',
  ]) assert.equal(hasBlendNetworkReference(value), true);
  const mapped = mappedBlendDrivePattern('YZ')!;
  assert.equal(mapped.test(String.raw`Z:\recursos\archivo.blend`), true);
  assert.equal(mapped.test('y:archivo.blend'), true);
  assert.equal(mapped.test('//z:recurso-local'), false);
});

test('El preflight comprueba campos anidados de un bloque, incluso si cruzan una lectura o están comprimidos', async t => {
  const root = await mkdtemp(join(tmpdir(), 'forge-blend-paths-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const formats = [
    { name: 'moderno', encode: (bytes: Buffer) => bytes, modern: true },
    { name: 'gzip', encode: gzipSync, modern: false },
    { name: 'zstd', encode: zstdCompressSync, modern: true },
  ];
  for (const { name, encode, modern } of formats) {
    const valid = join(root, name + '.blend');
    const forbidden = join(root, name + '-bloqueado.blend');
    const raw = Buffer.alloc(65536 - (modern ? 17 + 64 : 12 + 48) - 1026);
    Buffer.from([92, 92, 82, 0, 122, 58, 0]).copy(raw);
    await writeFile(valid, encode(blendReferenceData({ resources: local, raw, modern })));
    const proof = await inspect(valid);
    proof.verifyUnchanged();
    await writeFile(forbidden, encode(blendReferenceData({ resources: [local[0]!, blocked], raw, modern })));
    await assert.rejects(inspect(forbidden), { message: blenderNetworkReferenceMessage });
  }
});

test('El preflight recorre las bibliotecas locales y descarta la prueba si cambia una biblioteca verificada', async t => {
  const root = await mkdtemp(join(tmpdir(), 'forge-blend-library-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const scene = join(root, 'escena.blend');
  const library = join(root, 'biblioteca.blend');
  await writeFile(scene, zstdCompressSync(blendReferenceData({ resources: local, localLibrary: '//biblioteca.blend' })));
  await writeFile(library, gzipSync(blendReferenceData({ resources: local })));
  const proof = await inspect(scene);
  proof.verifyUnchanged();
  await writeFile(library, gzipSync(blendReferenceData({ resources: [blocked] })));
  assert.throws(proof.verifyUnchanged, /cambió/);
  await assert.rejects(inspect(scene), { message: blenderNetworkReferenceMessage });
});

test('El preflight comprueba ambos nombres de ruta de biblioteca y rechaza datos opacos, ciclos o esquemas truncados', async t => {
  const root = await mkdtemp(join(tmpdir(), 'forge-blend-metadata-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const scene = join(root, 'escena.blend');
  await writeFile(scene, blendReferenceData({ localLibrary: blocked, libraryFilepath: '//biblioteca.blend' }));
  await assert.rejects(inspect(scene), { message: blenderNetworkReferenceMessage });
  await writeFile(scene, blendReferenceData({ localLibrary: '//biblioteca.blend', packedLibrary: true }));
  await assert.rejects(inspect(scene), /Desempaqueta las bibliotecas/);
  await writeFile(scene, blendReferenceData({ localLibrary: '//biblioteca.blend' }));
  await writeFile(join(root, 'biblioteca.blend'), blendReferenceData({ localLibrary: '//escena.blend' }));
  await assert.rejects(inspect(scene), /se referencian en ciclo/);
  await writeFile(scene, blendReferenceData({ resources: local, truncateSchema: true }));
  await assert.rejects(inspect(scene));
});

test('El preflight examina cadenas de DATA y rechaza miembros de ruta con tipos incompatibles', async t => {
  const root = await mkdtemp(join(tmpdir(), 'forge-blend-string-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const scene = join(root, 'escena.blend');
  const inspectWithMappedDrive = async () =>
    inspectBlendReferences(scene, await lstat(scene, { bigint: true }), AbortSignal.timeout(15000), async () => 'Z');
  await writeFile(scene, blendReferenceData({ rawString: '//cache-local' }));
  (await inspectWithMappedDrive()).verifyUnchanged();
  await writeFile(scene, blendReferenceData({ rawString: blocked }));
  await assert.rejects(inspectWithMappedDrive(), { message: blenderNetworkReferenceMessage });
  await writeFile(scene, blendReferenceData({ rawString: blocked, rawPadding: 48, linkRaw: true }));
  await assert.rejects(inspectWithMappedDrive(), { message: blenderNetworkReferenceMessage });
  await writeFile(scene, blendReferenceData({ resources: ['Z:cache'] }));
  await assert.rejects(inspectWithMappedDrive(), { message: blenderNetworkReferenceMessage });
  await writeFile(scene, blendReferenceData({ raw: Buffer.alloc(4), rawCode: 'LI' }));
  await assert.rejects(inspectWithMappedDrive(), /carece de un esquema verificable/);
  for (const primitive of ['uchar', 'short', 'float'] as const) {
    await writeFile(scene, blendReferenceData({ primitive }));
    await assert.rejects(inspectWithMappedDrive(), /esquema de la escena de Blender/);
  }
});

test('El preflight acepta una biblioteca local ausente de un archivo de 32 bits y comprueba que siga ausente', async t => {
  const root = await mkdtemp(join(tmpdir(), 'forge-blend-missing-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const scene = join(root, 'escena.blend');
  await writeFile(scene, blendReferenceData({ modern: false, pointer32: true, localLibrary: '//ausente.blend' }));
  const proof = await inspect(scene);
  proof.verifyUnchanged();
  await writeFile(join(root, 'ausente.blend'), blendReferenceData());
  assert.throws(proof.verifyUnchanged, /apareció después de la inspección/);
  (await inspect(scene)).verifyUnchanged();
});

test('El preflight revisa el campo de ruta completo aunque cambie su forma o su nombre no lleve guion bajo', async t => {
  const root = await mkdtemp(join(tmpdir(), 'forge-blend-shape-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const scene = join(root, 'escena.blend');
  // Blender empareja el miembro sin dimensiones y copia `path[1024][1]` como una sola cadena plana.
  await writeFile(scene, blendReferenceData({ resources: [blocked], fieldName: 'path[1024][1]' }));
  await assert.rejects(inspect(scene), { message: blenderNetworkReferenceMessage });
  await writeFile(scene, blendReferenceData({ resources: ['', blocked], fieldName: 'path[512][2]' }));
  await assert.rejects(inspect(scene), { message: blenderNetworkReferenceMessage });
  await writeFile(scene, blendReferenceData({ resources: local, fieldName: 'path[1024][1]' }));
  (await inspect(scene)).verifyUnchanged();
  // `cachepath` (OceanModifierData) no lleva guion bajo antes de `path`.
  for (const fieldName of ['cachepath[1024]', 'cachepath[1024][1]']) {
    await writeFile(scene, blendReferenceData({ primitive: 'uchar', fieldName }));
    await assert.rejects(inspect(scene), /esquema de la escena de Blender/);
  }
  // Un escalar numérico con nombre de ruta (KeyingSet.active_path es un int) no puede llevar una cadena.
  await writeFile(scene, blendReferenceData({ primitive: 'short', fieldName: 'active_path' }));
  (await inspect(scene)).verifyUnchanged();
});

test('El preflight rechaza un char * que apunta a un bloque con struct cuyo contenido es una ruta de red', async t => {
  const root = await mkdtemp(join(tmpdir(), 'forge-blend-typed-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const scene = join(root, 'escena.blend');
  const typed = { rawString: blocked, rawTyped: true, primitive: 'uchar', fieldName: 'values[256]' } as const;
  // Sin un puntero de texto hacia él, el bloque es un dato binario más y se acepta.
  await writeFile(scene, blendReferenceData(typed));
  (await inspect(scene)).verifyUnchanged();
  // Blender leería el `char *` como cadena sin comprobar el tipo del bloque al que apunta.
  await writeFile(scene, blendReferenceData({ ...typed, linkRaw: true }));
  await assert.rejects(inspect(scene), { message: blenderNetworkReferenceMessage });
  // El archivo puede redeclarar el tipo del puntero (`uchar *directory`); Blender lo empareja por nombre como `char *`.
  await writeFile(scene, blendReferenceData({ ...typed, linkRaw: true, pointerField: '*directory' }));
  await assert.rejects(inspect(scene), { message: blenderNetworkReferenceMessage });
  await writeFile(scene, blendReferenceData({
    rawString: blocked, rawPadding: 48, linkRaw: true, pointerField: '*simulation_bake_directory', primitive: 'uchar', fieldName: 'values[256]',
  }));
  await assert.rejects(inspect(scene), { message: blenderNetworkReferenceMessage });
  // Un `char *` real de Blender sin nombre de ruta (`NodeInputString.string`) también se lee como cadena aunque el
  // archivo lo declare `int *string`. El mismo puntero en un struct que Blender no conoce es un dato más.
  const padded = { rawString: blocked, rawPadding: 48, linkRaw: true, pointerField: '*string' } as const;
  await writeFile(scene, blendReferenceData({ ...padded, pointerStruct: 'NodeInputString' }));
  await assert.rejects(inspect(scene), { message: blenderNetworkReferenceMessage });
  await writeFile(scene, blendReferenceData(padded));
  (await inspect(scene)).verifyUnchanged();
});

test('El preflight admite URI en textos libres, pero no en campos de ruta, y rechaza rutas SMB en cualquier texto', async t => {
  const root = await mkdtemp(join(tmpdir(), 'forge-blend-uri-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const scene = join(root, 'escena.blend');
  const license = 'https://creativecommons.org/licenses/by/4.0/';
  // Una licencia o una descripción con URL (cadena completa sin tipo o apuntada por `char *label`) no es una ruta.
  await writeFile(scene, blendReferenceData({ rawString: license }));
  (await inspect(scene)).verifyUnchanged();
  await writeFile(scene, blendReferenceData({ rawString: license, linkRaw: true }));
  (await inspect(scene)).verifyUnchanged();
  await writeFile(scene, blendReferenceData({ rawString: license, linkRaw: true, pointerField: '*directory' }));
  await assert.rejects(inspect(scene), { message: blenderNetworkReferenceMessage });
  // En un `char[]` sin nombre de ruta se admite la URI, pero no una ruta UNC.
  await writeFile(scene, blendReferenceData({ resources: [license], fieldName: 'notes[1024]' }));
  (await inspect(scene)).verifyUnchanged();
  await writeFile(scene, blendReferenceData({ resources: [blocked], fieldName: 'notes[1024]' }));
  await assert.rejects(inspect(scene), { message: blenderNetworkReferenceMessage });
  await writeFile(scene, blendReferenceData({ resources: ['smb://example.invalid/recursos/volumen.vdb'] }));
  await assert.rejects(inspect(scene), { message: blenderNetworkReferenceMessage });
  // FFmpeg resuelve sus propios protocolos al abrir imágenes, películas o sonido: en un campo de ruta no se admiten.
  for (const protocol of ['subfile,,start,0,end,0,,:' + blocked, String.raw`concat:C:\a.wav|\\example.invalid\b.wav`]) {
    await writeFile(scene, blendReferenceData({ resources: [protocol] }));
    await assert.rejects(inspect(scene), { message: blenderNetworkReferenceMessage });
  }
  // Una misma dirección en dos bloques conserva el nivel más alto: la URI posterior no rebaja la ruta UNC.
  await writeFile(scene, blendReferenceData({ rawString: blocked, rawPadding: 48, sameAddressRaw: license, linkRaw: true }));
  await assert.rejects(inspect(scene), { message: blenderNetworkReferenceMessage });
  // Una plantilla de salida de Blender lleva dos puntos dentro de llaves, pero no es un protocolo.
  await writeFile(scene, blendReferenceData({ resources: ['{camera_name}_{frame:####}.png'] }));
  (await inspect(scene)).verifyUnchanged();
});

test('El preflight rechaza las rutas que Blender calcula al abrir la escena', async t => {
  const root = await mkdtemp(join(tmpdir(), 'forge-blend-computed-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const scene = join(root, 'escena.blend');
  // Un nodo Import abre una ruta que otros nodos pueden calcular; cualquier otro nodo se revisa como siempre.
  const node = { rawTyped: true, typedStruct: 'bNode', fieldName: 'idname[64]' } as const;
  await writeFile(scene, blendReferenceData({ ...node, rawString: 'GeometryNodeImportOBJ' }));
  await assert.rejects(inspect(scene), { message: blenderComputedPathMessage });
  await writeFile(scene, blendReferenceData({ ...node, rawString: 'GeometryNodeMeshCube' }));
  (await inspect(scene)).verifyUnchanged();
  await writeFile(scene, blendReferenceData({ ...node, fieldName: 'label[64]', rawString: 'GeometryNodeMeshCube' }));
  await assert.rejects(inspect(scene), /esquema de la escena de Blender/);
  // Blender lee un nodo desde el inicio del bloque al que apunta la lista, aunque el bloque no tenga struct.
  await writeFile(scene, blendReferenceData({ rawString: 'GeometryNodeImportOBJ', rawOffset: 100 }));
  await assert.rejects(inspect(scene), { message: blenderComputedPathMessage });
  // Blender completa la plantilla del directorio de horneado con nombres de la escena (`\` + `\host\share`).
  const bake = { linkRaw: true, pointerStruct: 'NodesModifierBake', pointerField: '*directory' } as const;
  await writeFile(scene, blendReferenceData({ ...bake, rawString: String.raw`\{modifier_name}` }));
  await assert.rejects(inspect(scene), { message: blenderComputedPathMessage });
  await writeFile(scene, blendReferenceData({ ...bake, rawString: String.raw`\{modifier_name}`, rawTyped: true }));
  await assert.rejects(inspect(scene), { message: blenderComputedPathMessage });
  await writeFile(scene, blendReferenceData({ ...bake, rawString: '//horneados/escena' }));
  (await inspect(scene)).verifyUnchanged();
  // Fuera de los directorios de horneado, Blender no expande plantillas al leer.
  await writeFile(scene, blendReferenceData({ ...bake, pointerStruct: 'PointerMetadata', rawString: String.raw`\{modifier_name}` }));
  (await inspect(scene)).verifyUnchanged();
  // Blender lee la configuración de un proyecto (`.blender_project`) de cualquier carpeta superior de la escena.
  const nested = join(root, 'escenas', 'escena.blend');
  await mkdir(join(root, 'escenas'));
  await writeFile(nested, blendReferenceData({ resources: local }));
  const accepted = await inspect(nested);
  await mkdir(join(root, '.blender_project'));
  assert.throws(() => accepted.verifyUnchanged(), { message: blenderProjectMessage });
  await assert.rejects(inspect(nested), { message: blenderProjectMessage });
});

test('El preflight rechaza archivos que abren otros: cachés que no son Alembic y listas HLS', async t => {
  const root = await mkdtemp(join(tmpdir(), 'forge-blend-linked-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const scene = join(root, 'escena.blend');
  // Blender abre como USD, con sus subcapas, referencias y payloads, la caché que no es Alembic.
  const cache = { typedStruct: 'CacheFile', fieldName: 'filepath[1024]' } as const;
  await writeFile(scene, blendReferenceData({ ...cache, resources: ['//caches/escena.abc', ''] }));
  (await inspect(scene)).verifyUnchanged();
  await writeFile(scene, blendReferenceData({ ...cache, resources: ['//caches/escena.ABC. '] }));
  (await inspect(scene)).verifyUnchanged();
  for (const path of ['//caches/escena.usda', '//caches/escena.usdc', '//caches/escena']) {
    await writeFile(scene, blendReferenceData({ ...cache, resources: [path] }));
    await assert.rejects(inspect(scene), { message: blenderLinkedFileMessage });
  }
  await writeFile(scene, blendReferenceData({ typedStruct: 'CacheFileLayer', fieldName: 'filepath[1024]', resources: ['capa.usd'] }));
  await assert.rejects(inspect(scene), { message: blenderLinkedFileMessage });
  // FFmpeg sigue los segmentos de una lista HLS; Windows descarta los puntos y espacios finales del nombre.
  for (const path of ['//videos/lista.m3u8', String.raw`C:\videos\lista.M3U. `, '//videos/lista.hls']) {
    await writeFile(scene, blendReferenceData({ resources: [path] }));
    await assert.rejects(inspect(scene), { message: blenderLinkedFileMessage });
  }
  await writeFile(scene, blendReferenceData({ resources: ['//videos/clip.mp4'] }));
  (await inspect(scene)).verifyUnchanged();
  // El archivo de una tira del secuenciador está en `StripElem.name`, dentro de `Strip.dir`.
  const strip = { typedStruct: 'StripElem', fieldName: 'name[256]' } as const;
  await writeFile(scene, blendReferenceData({ ...strip, resources: ['lista.m3u8'] }));
  await assert.rejects(inspect(scene), { message: blenderLinkedFileMessage });
  await writeFile(scene, blendReferenceData({ ...strip, resources: ['clip.mp4'] }));
  (await inspect(scene)).verifyUnchanged();
});

test('El preflight exige que el valor de un socket apunte a su struct bNodeSocketValue', async t => {
  const root = await mkdtemp(join(tmpdir(), 'forge-blend-socket-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const scene = join(root, 'escena.blend');
  const socket = { linkRaw: true, pointerStruct: 'bNodeSocket', pointerField: '*default_value' } as const;
  // Un bloque sin tipo que cabe en `bNodeSocketValueString` (1032 bytes) con la ruta en `value` (desplazamiento 8).
  await writeFile(scene, blendReferenceData({ ...socket, rawString: blocked, rawOffset: 8, rawPadding: 1000 }));
  await assert.rejects(inspect(scene), /esquema de la escena de Blender/);
  // Un bloque con otro struct tampoco vale, sea cual sea su tamaño en el archivo.
  await writeFile(scene, blendReferenceData({ ...socket, rawString: 'texto', rawTyped: true, primitive: 'uchar', fieldName: 'values[16]' }));
  await assert.rejects(inspect(scene), /esquema de la escena de Blender/);
  // Blender no lee como cadena un bloque sin tipo menor que el struct, y el struct correcto se revisa como siempre.
  await writeFile(scene, blendReferenceData({ ...socket, rawString: blocked, rawOffset: 8 }));
  (await inspect(scene)).verifyUnchanged();
  const value = { ...socket, rawTyped: true, typedStruct: 'bNodeSocketValueString', fieldName: 'value[1040]' } as const;
  await writeFile(scene, blendReferenceData({ ...value, rawString: '//modelos/pieza.obj' }));
  (await inspect(scene)).verifyUnchanged();
  // Un socket de texto también guarda nombres de atributo con dos puntos, como los recursos oficiales de dinámica.
  await writeFile(scene, blendReferenceData({ ...value, rawString: 'sim:prop:{}:selection' }));
  (await inspect(scene)).verifyUnchanged();
  await writeFile(scene, blendReferenceData({ ...value, rawString: blocked }));
  await assert.rejects(inspect(scene), { message: blenderNetworkReferenceMessage });
  // Varios elementos de un struct pequeño (65 × 16 bytes de `bNodeSocketValueFloat`) suman el tamaño de la cadena.
  await writeFile(scene, blendReferenceData({
    ...socket, rawString: 'x', rawTyped: true, rawTypedCount: 65, typedStruct: 'bNodeSocketValueFloat', primitive: 'uchar', fieldName: 'values[16]',
  }));
  await assert.rejects(inspect(scene), /esquema de la escena de Blender/);
  // Blender resuelve las direcciones dentro de cada ID: un bloque con struct no tapa otro sin tipo en la misma dirección.
  await writeFile(scene, blendReferenceData({
    ...socket, rawString: blocked, rawOffset: 8, rawPadding: 1000, sameAddressTyped: true, typedStruct: 'bNodeSocketValueString', fieldName: 'value[1032]',
  }));
  await assert.rejects(inspect(scene), /esquema de la escena de Blender/);
  // El asignador de Blender redondea a 4 bytes: 1029 bytes ya pasarían por los 1032 del struct; 1028 no.
  await writeFile(scene, blendReferenceData({ ...socket, rawString: blocked, rawOffset: 8, rawPadding: 1029 - 45 }));
  await assert.rejects(inspect(scene), /esquema de la escena de Blender/);
  await writeFile(scene, blendReferenceData({ ...socket, rawString: blocked, rawOffset: 8, rawPadding: 1028 - 45 }));
  (await inspect(scene)).verifyUnchanged();
});
