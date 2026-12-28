import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createLienzo11Session, type Lienzo11Authority } from './lienzo-11-session.ts';
import { assertNoSymlinkSegments, isLocalAbsolutePath, readBoundedFileByFd, writeBytesAtomic } from './security-primitives.ts';

// Laboratorio C1/C2. Una sola operación en un proyecto sintético y privado por directorio.
// El proceso dueño elige el directorio, el canal, la política y la decisión humana.
// Solo se entrega el puerto de propuesta. Sin IPC, rutas de clientes ni escritura sobre la fuente.
type Example = { revision: number; text: string; note: string };
type Phase = 'prepared' | 'published';
type Decision = Readonly<{ before: string; after: string; revision: number; digest: string }>;
const origin = { projectId: 'ensayo', prototypeId: 'acceso', screenId: 'inicio', elementId: 'entrar' };
const sha = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
const present = (path: string) => lstatSync(path, {throwIfNoEntry: false}) !== undefined;

function requireState(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}

function directory(root: string) {
  requireState(isLocalAbsolutePath(root) && root === resolve(root) && dirname(root) === resolve(tmpdir()) &&
    /^lienzo-11-lab-[A-Za-z0-9]{6}$/.test(basename(root)), 'Se requiere un proyecto temporal del laboratorio.');
  assertNoSymlinkSegments(root);
  const stat = lstatSync(root, {bigint: true});
  requireState(stat.isDirectory(), 'Directorio de ensayo no válido.');
  const slot = join(root, 'operacion');
  const check = () => {
    assertNoSymlinkSegments(root);
    const current = lstatSync(root, {bigint: true});
    requireState(current.dev === stat.dev && current.ino === stat.ino && current.isDirectory(), 'Cambió el directorio.');
    if (present(slot)) {
      assertNoSymlinkSegments(slot);
      requireState(lstatSync(slot).isDirectory(), 'Reserva inválida.');
    }
  };
  check();
  return {check, slot, original:join(root,'original.json'), journal:join(slot,'registro.json'), copy:join(slot,'copia.json')};
}
function read(file: string) {
  return new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(readBoundedFileByFd(file, 32 * 1024));
}
function literal(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= 200 &&
    value.isWellFormed() && !/[\x00-\x1f\x7f]/.test(value);
}
function example(bytes: string): Example {
  const value = JSON.parse(bytes);
  requireState(value && Number.isSafeInteger(value.revision) && value.revision >= 0 &&
    value.revision < Number.MAX_SAFE_INTEGER && literal(value.text) && literal(value.note) &&
    JSON.stringify({revision:value.revision,text:value.text,note:value.note}) === bytes, 'Ejemplo no válido.');
  return value;
}

// Los tamaños sintéticos solo ejercitan el contrato de revisión. La geometría real se mide en G1.
function session(base: Example, version: number, current: () => boolean) {
  const selection = {...origin, revision:base.revision};
  const authority: Lienzo11Authority = {
    source:{kind:'prototype',projectId:origin.projectId,revision:base.revision,prototype:{
      id:origin.prototypeId, name:'Ensayo', startId:origin.screenId, screens:[{
        id:origin.screenId, name:'Inicio', kind:'login', sourceDocumentId:'ensayo',
        sourceFrameId:'inicio',sourceRevision:base.revision,
        elements:[{id:origin.elementId,kind:'button',text:base.text},{id:'nota',kind:'text',text:base.note}],
      }],
    }},
    permit:{selection,active:true,locked:false,canPreview:true,canApplyCopy:true,version,allowed:['text']},
    protectedProperties:[], current,
    views:[390,768,1440].map(width=>({name:String(width),measure:p=>p.screens[0]!.elements.map((item,index)=>({
      screenId:origin.screenId,elementId:item.id,x:0,y:index*60,width,height:40,
    }))})),
  };
  return {gate:createLienzo11Session(authority), selection};
}

// El registro nunca reproduce instrucciones. La existencia de la copia íntegra decide la publicación.
// En caso de interrupción se conserva la carpeta para identificar el estado, sin reintentar la escritura.
export function recoverLienzo11Journal(root: string, expected?: Decision) {
  const files = directory(root);
  const source = read(files.original);
  if (!present(files.slot)) return 'clean';
  if (!present(files.journal)) {
    requireState(!present(files.copy), 'Copia sin registro.');
    return 'interrupted';
  }
  const record = JSON.parse(read(files.journal));
  requireState(record && typeof record.text === 'string' && sha(record.text) === record.checksum, 'Registro dañado.');
  const row = JSON.parse(record.text);
  requireState(row?.schema === 'lienzo-lab-1' && [row.base,row.result,row.approval].every(
    hash=>typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash)), 'Registro inválido.');
  if (sha(source) !== row.base) return 'conflict';
  if (!present(files.copy)) return 'interrupted';
  const bytes = read(files.copy);
  const base = example(source), result = example(bytes);
  requireState(sha(bytes) === row.result && result.revision === base.revision+1 &&
    result.note === base.note && result.text !== base.text, 'Copia dañada.');
  // Without a separately retained ticket this is only a consistency check, never an authorization.
  if (expected) requireState(expected.digest === row.approval && expected.before === base.text &&
    expected.revision === base.revision && expected.after === result.text, 'Difiere de la aprobación conservada.');
  return 'published';
}

export function openLienzo11Journal(root: string, onPhase?: (phase: Phase)=>void) {
  const files = directory(root);
  let version = 0;
  const policy = join(root, 'permiso.json');
  function permission() {
    files.check();
    if (!present(policy)) return {id:'initial',locked:false};
    const p = JSON.parse(read(policy));
    requireState(typeof p?.id === 'string' && p.id.length === 36 && typeof p.locked === 'boolean', 'Política inválida.');
    return {id:p.id,locked:p.locked};
  }
  let pending: {ticket: Decision; publish: ()=>Promise<void>} | undefined;
  function withdraw() { version++; pending = undefined; }
  // An explicit policy change applies to every host of this temporary project.
  // Closing a single request invalidates only its own local capability.
  function revoke(locked = permission().locked) {
    withdraw();
    files.check();
    writeBytesAtomic(policy,JSON.stringify({id:randomUUID(),locked}));
  }
  function grant(channel: string) {
    const issuedPolicy = permission();
    requireState(channel === 'editor' && !issuedPolicy.locked, 'Canal denegado o capa protegida.');
    files.check();
    requireState(!present(files.slot), 'La operación ya está reservada.');
    const source = read(files.original), base = example(source);
    withdraw();
    const issued = version;
    const current = () => {
      const p = permission();
      return issued === version && !p.locked && p.id === issuedPolicy.id;
    };
    function check() {
      requireState(current(), 'Capacidad revocada.');
      files.check();
      requireState(read(files.original) === source, 'El original cambió.');
    }
    const {gate,selection} = session(base, issued, current);
    return Object.freeze({
      async propose(text: unknown): Promise<Decision> {
        check();
        requireState(literal(text), 'Solo se admite el literal de texto de esta selección.');
        const proposal = {selection,changes:{text}};
        const preview = await gate.preview(proposal);
        check();
        requireState(preview.ok, 'Propuesta no válida.');
        const views = preview.digests;
        const digest = sha(JSON.stringify([randomUUID(),selection,issued,sha(source),text,views]));
        const ticket = Object.freeze({before:base.text,after:text,revision:base.revision,digest});
        pending = {ticket, async publish() {
          check();
          const applied = await gate.approveCopy(proposal,views);
          check();
          requireState(applied.ok, 'La aprobación ya no coincide.');
          const next = applied.copy.screens[0]!.elements[0]!.text;
          requireState(next === ticket.after, 'El resultado difiere de lo aprobado.');
          const bytes = JSON.stringify({...base,revision:base.revision+1,text:next});
          example(bytes);
          const row = JSON.stringify({schema:'lienzo-lab-1',base:sha(source),result:sha(bytes),approval:digest});
          // Reserva exclusiva entre procesos. Nadie recupera un bloqueo abandonado para volver a publicar.
          mkdirSync(files.slot, {mode:0o700});
          writeBytesAtomic(files.journal,JSON.stringify({text:row,checksum:sha(row)}));
          onPhase?.('prepared');
          check();
          writeBytesAtomic(files.copy,bytes,{replaceFile(temp,target) {
            check();
            requireState(!present(files.copy), 'Ya existe una copia en la reserva.');
            renameSync(temp,target);
          }});
          onPhase?.('published');
          requireState(recoverLienzo11Journal(root,ticket) === 'published', 'Conflicto posterior a la publicación.');
        }};
        return ticket;
      },
    });
  }
  return Object.freeze({
    grant, revoke:()=>revoke(),
    setLocked(value: boolean) { revoke(value); },
    // Operación del dueño, no del puerto. Un mensaje serializado o una huella aislada no aprueban.
    async confirm(ticket: Decision, digest: string) {
      const decision = pending;
      requireState(decision && decision.ticket === ticket && ticket.digest === digest, 'Falta la aprobación exacta.');
      pending = undefined;
      try { await decision.publish(); } finally { withdraw(); }
    },
  });
}
