import { randomUUID } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve } from 'node:path';
import { serveLiveTools, type LiveToolReply } from '../../../../../packages/agents/src/live-tools.ts';
import type { Lienzo11Agent, Lienzo11Ask, Lienzo11Photo, Lienzo11Refusal, Lienzo11Reply } from '../../../../../packages/contracts/src/lienzo-11.ts';
import { designTools } from '../../../../../packages/core/src/lienzo-11-agent.ts';
import { freeHTML } from '../../../../../packages/core/src/lienzo-11-free-export.ts';
import type { LiveDesignAccess } from '../../../../../packages/core/src/live-chat-service.ts';
import type { LiveDesignEdit } from '../../../../../packages/core/src/live-session.ts';
import { isPathWithinRoot } from '../../../../../packages/core/src/security-primitives.ts';
import type { Capture11 } from './code.ts';

/**
 * Las manos de los agentes en LIENZO 1.1.
 *
 * El diseño vive en el estudio que la persona tiene abierto, y solo él lo cambia: aquí se le lleva cada petición y se
 * trae su respuesta. Si no hay ninguno abierto en ese proyecto, se pide a la ventana que lo abra.
 */

type Obstacle = Lienzo11Refusal | 'window' | 'shared' | 'slow' | 'closed';
const forAgent: Record<Obstacle, string> = {
  other: 'La persona tiene a la vista en LIENZO otro proyecto. Pídele que abra este y sigue mientras con lo demás.',
  classic: 'En este proyecto la persona usa LIENZO 1.0. Pídele que abra LIENZO 1.1 para trabajar juntos en el diseño.',
  unsaved: 'LIENZO no pudo dejar a salvo el diseño que hay abierto de otro proyecto. Díselo a la persona y sigue con lo demás.',
  window: 'La ventana de ARCONTE no está disponible. Sigue con lo demás y dilo al terminar.',
  shared: 'Otro equipo trabaja ahora en el diseño de otro proyecto. Sigue con lo demás y vuelve a intentarlo después.',
  slow: 'LIENZO tardó demasiado en responder. Puede que lo aplique más tarde: lee el diseño antes de repetirlo.',
  closed: 'El diseño se cerró antes de confirmarlo. Léelo de nuevo para ver cómo quedó.',
};
const forPerson: Record<Obstacle, string> = {
  other: 'En LIENZO tienes a la vista otro proyecto. Abre este y vuelve a intentarlo.',
  classic: 'Este proyecto está en LIENZO 1.0. Abre LIENZO 1.1 y vuelve a intentarlo.',
  unsaved: 'No se pudo dejar a salvo el diseño que tienes abierto de otro proyecto. Revísalo en LIENZO y vuelve a intentarlo.',
  window: 'Abre la ventana de ARCONTE y vuelve a intentarlo.',
  shared: 'Otro equipo trabaja ahora en el diseño de otro proyecto. Espera a que termine y vuelve a intentarlo.',
  slow: 'LIENZO tardó demasiado en responder. Ábrelo en este proyecto y vuelve a intentarlo.',
  closed: 'El diseño se cerró antes de confirmarlo. Ábrelo en LIENZO para ver cómo quedó.',
};

/** El mensaje es para la persona. */
export class DesignError extends Error {
  readonly obstacle?: Obstacle;
  constructor(cause: Obstacle | { message: string }) {
    super(typeof cause === 'string' ? forPerson[cause] : cause.message);
    if (typeof cause === 'string') this.obstacle = cause;
  }
}

export interface LiveDesignCall {
  projectId: string;
  agent: Lienzo11Agent;
  /** Copia del agente, de donde salen sus imágenes. */
  folder: string;
  signal: AbortSignal;
  /** Deja constancia de lo que cambió, aunque el agente ya no espere la respuesta. */
  note(edit: LiveDesignEdit): void;
}

export interface LiveDesignDeps {
  /** Entrega una petición a la ventana. `false` si no hay ninguna que la reciba. */
  ask(request: Lienzo11Ask): boolean;
  capture: Capture11;
  /** Deja una imagen PNG en base64 en un tamaño que un agente lee sin gastar de más. */
  shrink(png: string): { data: string; mimeType: string };
  /** `ArconteMcp.exe`, o `null` si esta instalación no lo trae: los agentes trabajan entonces sin LIENZO. */
  relay(): string | null;
  /** Cuánto se espera a que se abra el estudio, a que responda y a que otro proyecto quede libre. */
  waits?: { open: number; reply: number; quiet: number };
}

const maxPhotos = 12, maxPhoto = 8 * 1024 * 1024;
const types: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

async function photoOf(folder: string, file: string): Promise<Lienzo11Photo> {
  const type = types[extname(file).toLowerCase()];
  if (!type) return { problem: 'Usa un archivo PNG, JPG o WebP.' };
  const outside = { problem: `${file} está fuera de tu copia del proyecto.` }, asked = resolve(folder, file);
  // Antes de tocar el disco: abrir una ruta de red ya envía datos a ese servidor.
  if (relative(folder, asked).startsWith('..') || isAbsolute(relative(folder, asked))) return outside;
  try {
    // Se lee el archivo real: un enlace no puede sacar una imagen de fuera de su copia.
    const path = await realpath(asked), info = await stat(path);
    if (!isPathWithinRoot(folder, path)) return outside;
    if (!info.isFile()) return { problem: `${file} no es un archivo.` };
    if (info.size > maxPhoto) return { problem: `${file} supera los 8 MiB. Redúcela antes.` };
    return { data: await readFile(path), type };
  } catch { return { problem: `No existe ${file} en tu copia del proyecto.` }; }
}

async function photosOf(folder: string, input: unknown): Promise<[string, Lienzo11Photo][]> {
  const { changes } = Object(input) as { changes?: unknown };
  const files = new Set((Array.isArray(changes) ? changes : []).map(change => (Object(change) as { file?: unknown }).file)
    .filter((file): file is string => typeof file === 'string' && !!file.trim()).map(file => file.trim()));
  return Promise.all([...files].map(async (file, i) => [file, i < maxPhotos ? await photoOf(folder, file) : { problem: `Manda hasta ${maxPhotos} imágenes por llamada.` }] as [string, Lienzo11Photo]));
}

function parsed(json: unknown): Lienzo11Reply {
  const value = JSON.parse(String(json)) as Lienzo11Reply;
  if (typeof value?.text !== 'string' || value.changes !== undefined && !Array.isArray(value.changes) || value.pages !== undefined && typeof value.pages !== 'object') {
    throw new Error('Respuesta del estudio no válida.');
  }
  return value;
}

export type LiveDesign = LiveDesignAccess & {
  attach(session: string, projectId: string): void;
  detach(session: string): void;
  refuse(projectId: unknown, reason: unknown): void;
  reply(session: string, id: unknown, json: unknown): void;
  call(from: LiveDesignCall, tool: string, input: unknown): Promise<LiveToolReply>;
};

export function createLiveDesign(deps: LiveDesignDeps): LiveDesign {
  const waits = deps.waits ?? { open: 30_000, reply: 20_000, quiet: 60_000 };
  let open: { session: string; projectId: string } | undefined, used = 0;
  const openings = new Map<string, { settle: (session: string) => void; fail: (reason: Obstacle) => void; session: Promise<string> }>();
  const asked = new Map<string, { session: string; settle: (reply: Lienzo11Reply) => void; fail: (reason: Obstacle) => void }>();

  /** El estudio abierto en ese proyecto. Entre dos proyectos no se alterna: espera a que el otro quede libre. */
  function studio(projectId: string): Promise<string> {
    if (open?.projectId === projectId) return Promise.resolve(open.session);
    const known = openings.get(projectId);
    if (known) return known.session;
    if (openings.size || open && Date.now() - used < waits.quiet) return Promise.reject(new DesignError('shared'));
    const { promise, resolve: settle, reject } = Promise.withResolvers<string>();
    const fail = (reason: Obstacle) => reject(new DesignError(reason));
    openings.set(projectId, { settle, fail, session: promise });
    const timer = setTimeout(fail, waits.open, 'slow');
    void promise.catch(() => {}).then(() => { clearTimeout(timer); openings.delete(projectId); });
    if (!deps.ask({ kind: 'open', projectId })) fail('window');
    return promise;
  }

  /** `arrived` recibe la respuesta aunque llegue tarde: lo que ya cambió en el diseño tiene que quedar anotado. */
  function exchange(session: string, request: (id: string) => Lienzo11Ask, arrived?: (reply: Lienzo11Reply) => void): Promise<Lienzo11Reply> {
    const id = randomUUID(), { promise, resolve: settle, reject } = Promise.withResolvers<Lienzo11Reply>();
    const fail = (reason: Obstacle) => reject(new DesignError(reason));
    const timer = setTimeout(fail, waits.reply, 'slow');
    used = Date.now();
    asked.set(id, { session, fail, settle: reply => { used = Date.now(); arrived?.(reply); settle(reply); } });
    void promise.catch(() => {}).then(() => clearTimeout(timer));
    if (!deps.ask(request(id))) { asked.delete(id); fail('window'); }
    return promise;
  }

  /** Atiende una petición de un agente. Lo que impide cumplirla se le explica. */
  async function call({ projectId, agent, folder, signal, note }: LiveDesignCall, tool: string, input: unknown): Promise<LiveToolReply> {
    try {
      const photos = tool === 'lienzo_edit' ? await photosOf(folder, input) : [];
      const session = await studio(projectId);
      const { text, isError, look } = await exchange(session, id => ({ kind: 'tool', session, id, agent, tool, input, photos }),
        reply => { if (reply.changes?.length) note({ changes: reply.changes, pages: reply.pages ?? {} }); });
      if (!look) return { text, ...(isError && { isError }) };
      const html = freeHTML(look);
      try { return { text, image: deps.shrink((await deps.capture(html, look.w, () => !signal.aborted)).image) }; }
      catch { return { text: `${text}\nNo se pudo preparar la imagen de esta pantalla. Trabaja con su lectura.`, isError: true }; }
    } catch (error) {
      if (error instanceof DesignError && error.obstacle) return { text: forAgent[error.obstacle], isError: true };
      throw error;
    }
  }

  return {
    /** El estudio ya puede atender a los agentes. */
    attach(session: string, projectId: string) {
      open = { session, projectId };
      openings.get(projectId)?.settle(session);
    },
    detach(session: string) {
      if (open?.session === session) open = undefined;
      for (const [id, waiting] of asked) if (waiting.session === session) { asked.delete(id); waiting.fail('closed'); }
    },
    refuse(projectId: unknown, reason: unknown) {
      if (reason === 'other' || reason === 'classic' || reason === 'unsaved') openings.get(String(projectId))?.fail(reason);
    },
    reply(session: string, id: unknown, json: unknown) {
      const waiting = asked.get(String(id));
      if (waiting?.session !== session) return;
      asked.delete(String(id));
      waiting.settle(parsed(json));
    },

    call,

    async tools({ projectId, conversation, agent, folder, signal, note, more }) {
      const relay = deps.relay();
      if (!relay) return [];
      // En cada conversación hay un «claude»: para el diseño son distintos, porque cada uno ha visto lo suyo.
      const from = { projectId, folder, signal, note, agent: { id: `${conversation}:${agent.id}`, name: agent.name, provider: agent.provider } };
      return [await serveLiveTools({
        relay, signal, tools: [...designTools, ...more],
        call: async (tool, input) => await more.find(({ name }) => name === tool)?.run(input) ?? call(from, tool, input),
      })];
    },

    /** Quita o repone lo que hizo un agente. Lo que otros cambiaron después se conserva y se cuenta en `skipped`. */
    async apply(projectId, changes) {
      const session = await studio(projectId);
      const { text, isError, changes: applied = [], skipped = 0 } = await exchange(session, id => ({ kind: 'apply', session, id, changes }));
      if (isError) throw new DesignError({ message: text });
      return { applied, skipped };
    },
  };
}
