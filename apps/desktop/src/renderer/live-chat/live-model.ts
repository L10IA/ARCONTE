import {
  steeringProviders, type LiveAction, type LiveAgentView, type LiveCheckState, type LiveFileChange, type LiveItem, type LiveJoin, type LivePauseReason, type LiveProvider,
  type LiveSessionChange, type LiveSessionView, type LiveSkill, type LiveUsage,
} from '../../../../../packages/contracts/src/live-chat.ts';

/** Lo que la pantalla del chat en vivo deduce de la conversación, sin tocar el documento. */

export type ItemOf<K extends LiveItem['kind']> = Extract<LiveItem, { kind: K }>;
type Step = ItemOf<'activity'>;

/** Lo mismo que conserva el proceso principal. */
const maxItems = 2000;

export const isOf = <K extends LiveItem['kind']>(kind: K) => (item: LiveItem): item is ItemOf<K> => item.kind === kind;

/** Aplica un aviso. `null` si se perdió alguno: hay que pedir la conversación entera. */
export function applyChange(view: LiveSessionView, change: LiveSessionChange): LiveSessionView | null {
  if (change.id !== view.id || change.seq <= view.seq) return view;
  if (change.seq !== view.seq + 1) return null;
  let { items } = view;
  if (change.items.length) {
    const moved = new Map(change.items.map(item => [item.id, item]));
    // Lo que no cambió conserva su referencia: así solo se vuelve a pintar lo que se movió.
    items = items.map(item => {
      const next = moved.get(item.id);
      moved.delete(item.id);
      return next ?? item;
    });
    items.push(...moved.values());
    if (items.length > maxItems) items = items.slice(-maxItems);
  }
  return {
    ...view, items, seq: change.seq, title: change.title, agents: change.agents,
    ...(change.leftOut && { leftOut: change.leftOut }), ...(change.check !== undefined && { check: change.check }),
  };
}

export const isBusy = ({ status }: LiveAgentView) => status === 'starting' || status === 'working' || status === 'joining' || status === 'checking';

export interface Lane { agent: string; task?: string; items: LiveItem[]; /** Lo gastado en esta ronda. */ usage?: LiveUsage; /** Con el que respondió. */ model?: string }
export interface Round {
  id: number;
  person?: ItemOf<'person'>;
  /** Uno por agente, en el orden del equipo: cada uno está siempre en el mismo lado. */
  lanes: Lane[];
  /** Lo que no es de ningún agente. */
  notes: LiveItem[];
}

/** Cada mensaje de la persona y lo que hizo cada agente con él. */
export function rounds({ items, agents }: Pick<LiveSessionView, 'items' | 'agents'>): Round[] {
  const found = new Map<number, Round>();
  const at = (id: number) => {
    let round = found.get(id);
    if (!round) found.set(id, round = { id, lanes: [], notes: [] });
    return round;
  };
  const lane = (round: Round, agent: string) => {
    let known = round.lanes.find(entry => entry.agent === agent);
    if (!known) round.lanes.push(known = { agent, items: [] });
    return known;
  };
  for (const item of items) {
    const round = at(item.round);
    if (item.kind === 'person') {
      if (item.id === item.round) round.person = item;
      else for (const agent of item.to) lane(round, agent).items.push(item);
    } else if (item.kind === 'split') for (const { agent, task } of item.parts) {
      const own = lane(round, agent), text = task === round.person?.text ? 'Se encarga de todo.' : task;
      // Puede hacer también la parte de otro.
      own.task = own.task ? `${own.task}\n\n${text}` : text;
    }
    else if (item.agent && agents.some(agent => agent.id === item.agent)) lane(round, item.agent).items.push(item);
    else round.notes.push(item);
  }
  // Quien ya trabaja se ve aunque todavía no haya dicho nada.
  for (const agent of agents) if (isBusy(agent) && found.has(agent.round)) lane(at(agent.round), agent.id);
  const place = new Map(agents.map((agent, i) => [agent.id, i]));
  for (const { person, lanes } of found.values()) for (const own of lanes) {
    const usage = person?.spent?.[own.agent], model = person?.models?.[own.agent];
    if (usage) own.usage = usage;
    if (model) own.model = model;
  }
  for (const { lanes } of found.values()) lanes.sort((a, b) => place.get(a.agent)! - place.get(b.agent)!);
  return [...found.values()].sort((a, b) => a.id - b.id);
}

export type Block = { id: number; steps: Step[] } | { id: number; item: Exclude<LiveItem, Step> };

/** Los pasos seguidos de un agente se leen como uno solo. */
export function blocks(items: readonly LiveItem[]): Block[] {
  const list: Block[] = [];
  for (const item of items) {
    const last = list.at(-1);
    if (item.kind !== 'activity') list.push({ id: item.id, item });
    else if (last && 'steps' in last) last.steps.push(item);
    else list.push({ id: item.id, steps: [item] });
  }
  return list;
}

/** Los pasos en LIENZO no llevan archivo ni orden: su clave ya dice qué son. */
const designSteps: Record<string, [now: string, done: string]> = {
  read: ['Lee el diseño', 'Leyó el diseño'], look: ['Mira el diseño', 'Miró el diseño'], new: ['Empieza un diseño', 'Empezó un diseño'], edit: ['Cambia el diseño', 'Cambió el diseño'],
};
export const designStep = (title: string, done = false) => designSteps[title]?.[done ? 1 : 0] ?? title;

const capital = (text: string) => text.slice(0, 1).toUpperCase() + text.slice(1);

/** «Leyó 6 archivos, cambió 2 y ejecutó una orden», en el orden en que lo hizo. */
export function summary(steps: readonly Step[]): string {
  const found = new Map<LiveAction, Set<string>>();
  for (const { action, title } of steps) found.set(action, (found.get(action) ?? new Set()).add(title));
  return capital([...found].map(([action, { size: n }]) => {
    if (action === 'read') return n === 1 ? 'leyó un archivo' : `leyó ${n} archivos`;
    if (action === 'edit') return n === 1 ? 'cambió un archivo' : `cambió ${n} archivos`;
    if (action === 'command') return n === 1 ? 'ejecutó una orden' : `ejecutó ${n} órdenes`;
    if (action === 'search') return n === 1 ? 'hizo una búsqueda' : `hizo ${n} búsquedas`;
    if (action === 'web') return n === 1 ? 'consultó una página' : `consultó ${n} páginas`;
    if (action === 'design') return 'trabajó en LIENZO';
    if (action === 'skill') return n === 1 ? 'leyó una skill' : `leyó ${n} skills`;
    return n === 1 ? 'usó una herramienta' : `usó ${n} herramientas`;
  }).join(', '));
}

const pauses: Record<LivePauseReason, string> = {
  quota: 'Sin cuota por ahora', account: 'Revisa su cuenta', model: 'Elige otro modelo', client: 'Dejó de responder',
  clash: 'Espera tu decisión', check: 'No pasa la comprobación', folder: 'No pudo unir su trabajo',
};
const fileName = (path: string) => path.split(/[\\/]/).at(-1) || path;

/** Lo que hace un agente ahora, en pocas palabras. */
export function doing(agent: LiveAgentView, now?: 'asking' | 'writing'): string {
  if (now === 'asking') return 'Espera tu permiso';
  if (agent.pause) return pauses[agent.pause.reason];
  if (agent.status === 'starting') return 'Se está abriendo';
  if (agent.status === 'joining') return 'Une su trabajo';
  if (agent.status === 'checking') return 'Comprueba su trabajo';
  if (agent.status === 'working') {
    if (agent.splitting) return 'Reparte el trabajo';
    if (!agent.doing) return now === 'writing' ? 'Escribe su respuesta' : 'Pensando';
    const { action, title } = agent.doing;
    if (action === 'read') return `Lee ${fileName(title)}`;
    if (action === 'edit') return `Edita ${fileName(title)}`;
    if (action === 'command') return `Ejecuta ${title}`;
    if (action === 'search') return `Busca ${title}`;
    if (action === 'web') return `Consulta ${title}`;
    if (action === 'design') return designStep(title);
    if (action === 'skill') return `Lee la skill ${title}`;
    return `Usa ${title}`;
  }
  if (agent.waits) return `Espera a ${listed(agent.waits)}`;
  return agent.pending.length ? 'Tiene cambios sin unir' : 'Libre';
}

const when = new Intl.DateTimeFormat('es-MX', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/** Una pausa puede seguir ahí días después, con la cuota ya de vuelta. */
export function renewal(resetsAt: string, now = Date.now()): string {
  const at = when.format(new Date(resetsAt));
  return Date.parse(resetsAt) > now ? `Se renueva: ${at}` : `Se renovó: ${at}`;
}

/** A quién nombra el texto con @. El nombre más largo manda: «@Claude 2» no es «@Claude». */
export function mentioned(text: string, agents: readonly Pick<LiveAgentView, 'id' | 'name'>[]): string[] {
  const names = agents.flatMap(({ id, name }) => [[name, id], [id, id]] as const).sort((a, b) => b[0].length - a[0].length);
  const lower = text.toLowerCase(), found = new Set<string>();
  for (let at = lower.indexOf('@'); at >= 0; at = lower.indexOf('@', at + 1)) {
    if (/[\p{L}\p{N}_.-]/u.test(lower[at - 1] ?? ' ')) continue;
    const hit = names.find(([name]) => lower.startsWith(name.toLowerCase(), at + 1) && !/[\p{L}\p{N}_-]/u.test(lower[at + 1 + name.length] ?? ' '));
    if (hit) found.add(hit[1]);
  }
  return agents.filter(({ id }) => found.has(id)).map(({ id }) => id);
}

/** `@` nombra a un agente y `/`, una skill. */
export interface Mention { sign: '@' | '/'; start: number; typed: string }
/** Lo que se está nombrando justo antes del cursor. Un correo, una ruta o una dirección no nombran nada. */
export function mentionAt(text: string, caret: number): Mention | null {
  const before = text.slice(0, caret);
  const agent = /(?:^|[^\p{L}\p{N}_.-])@([\p{L}\p{N}]*(?: \d*)?)$/u.exec(before)?.[1];
  const typed = agent ?? /(?:^|[^\p{L}\p{N}_./\\:-])\/([\p{L}\p{N}_-]*)$/u.exec(before)?.[1];
  return typed === undefined ? null : { sign: agent === undefined ? '/' : '@', start: caret - typed.length - 1, typed: typed.toLowerCase() };
}

/** Lo que se está nombrando, mientras siga escrito: al enviar el mensaje, el texto cambia sin que nadie teclee. */
export const stillThere = (mention: Mention | null, text: string) =>
  mention && text.slice(mention.start).toLowerCase().startsWith(mention.sign + mention.typed) ? mention : null;

/** Si hasta ahí solo se nombra a agentes o skills. En medio de una frase, «/api» puede ser una ruta. */
export const opening = (before: string) => !/[^\s,:]/.test(before.replace(/(?<![^\s,:])[@/][\p{L}\p{N}_-]+(?: \d+)?(?![^\s,:])|(?<=\s)(?:y|and)(?=\s)/giu, ''));

export type LiveTool = 'lienzo' | 'forja';
/** Las herramientas de ARCONTE que se abren desde el chat, con lo que se escriba detrás. */
export const toolCommands: readonly { command: LiveTool; about: string }[] = [
  { command: 'lienzo', about: 'Diseñar en LIENZO con este proyecto' },
  { command: 'forja', about: 'Crear una herramienta para tus agentes en FORJA' },
];
export function toolCommand(text: string): { tool: LiveTool; text: string } | null {
  const found = /^\s*\/(lienzo|forja)(?:\s+([\s\S]*))?$/i.exec(text);
  return found && { tool: found[1]!.toLowerCase() as LiveTool, text: found[2]?.trim() ?? '' };
}

const plain = (value: string) => value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
/** Las skills que encajan con lo escrito: las que empiezan así o, si no hay ninguna, las que lo llevan dentro. */
export function matching(skills: readonly LiveSkill[], typed: string): LiveSkill[] {
  const wanted = plain(typed), starts = skills.filter(({ command }) => command.startsWith(wanted));
  return (starts.length ? starts : skills.filter(({ command, name }) => plain(command + ' ' + name).includes(wanted))).slice(0, 8);
}

const names = new Intl.ListFormat('es-MX', { type: 'conjunction' });
export const listed = (items: readonly string[]) => names.format(items);

/** Cuándo leerá cada uno lo que se está escribiendo. `to` vacío es todo el equipo. */
export function readers(agents: readonly LiveAgentView[], to: readonly string[]): string {
  const team = agents.filter(agent => agent.status !== 'removed' && (!to.length || to.includes(agent.id)));
  const ready = team.filter(agent => !agent.pause), free = ready.filter(agent => !isBusy(agent));
  const paused = team.filter(agent => agent.pause && !['clash', 'check', 'folder'].includes(agent.pause.reason)).map(agent => agent.name);
  const said: string[] = [];
  const say = (who: string[], one: string, many: string) => { if (who.length) said.push(who.length === 1 ? one : many); };
  if (!to.length && team.length > 1 && free.length) {
    said.push(free.length === 1 ? `Lo toma ${free[0]!.name}, que está libre.` : `${free[0]!.name} lo reparte entre quienes están libres.`);
  } else {
    const soon = ready.filter(agent => isBusy(agent) && steeringProviders.includes(agent.provider)).map(agent => agent.name);
    const later = ready.filter(agent => isBusy(agent) && !steeringProviders.includes(agent.provider)).map(agent => agent.name);
    say(soon, `${listed(soon)} lo lee en su siguiente paso.`, `${listed(soon)} lo leen en su siguiente paso.`);
    say(later, `${listed(later)} lo lee al terminar lo que hace.`, `${listed(later)} lo leen al terminar lo que hacen.`);
  }
  if (to.length || !ready.length) say(paused, `${listed(paused)} está en pausa y lo leerá al volver.`, `${listed(paused)} están en pausa y lo leerán al volver.`);
  return said.join(' ');
}

/** «3 piezas nuevas y una pieza cambiada en «Inicio»». */
export function drawn({ added, changed, removed, pages }: ItemOf<'design'>): string {
  const names = Object.values(pages);
  const where = !names.length ? '' : names.length > 3 ? `${names.length} pantallas` : listed(names.map(name => `«${name}»`));
  const said = [
    added && (added === 1 ? 'una pieza nueva' : `${added} piezas nuevas`),
    changed && (changed === 1 ? 'una pieza cambiada' : `${changed} piezas cambiadas`),
    removed && (removed === 1 ? 'una pieza quitada' : `${removed} piezas quitadas`),
  ].filter(part => typeof part === 'string');
  if (!said.length) return where ? `cambios en ${where}` : 'cambios en todo el documento';
  return where ? `${listed(said)} en ${where}` : listed(said);
}

export const checked: Record<LiveCheckState, string> = {
  passed: 'comprobado', failing: 'la comprobación ya fallaba antes', slow: 'la comprobación no terminó a tiempo', skipped: 'sin comprobar',
};

export function totals(files: readonly LiveFileChange[]) {
  return files.reduce((sum, file) => ({ added: sum.added + file.added, removed: sum.removed + file.removed }), { added: 0, removed: 0 });
}

/** Uniones que siguen en la carpeta, de la más nueva a la más antigua. */
export const standing = (items: readonly LiveItem[], agent?: string) =>
  items.filter(isOf('join')).filter(({ join }) => join.kind === 'join' && !join.undoneBy && (!agent || join.author === agent)).reverse();

/** Lo que se unió después de `joinId` sobre esos mismos archivos y aún sigue ahí. Quitarlo también permite deshacer. */
export function onTop(items: readonly LiveItem[], joinId: string, files: readonly string[]): LiveJoin[] {
  // Lo que una base de datos tiene al lado es parte de ella.
  const whole = (path: string) => path.replace(/(?:-(?:journal|shm|wal)|\.wal)$/, ''), names = new Set(files.map(whole));
  const joins = items.filter(isOf('join')).map(item => item.join);
  return joins.slice(joins.findIndex(join => join.id === joinId) + 1)
    .filter(join => join.kind === 'join' && !join.undoneBy && join.files.some(file => names.has(whole(file.path))));
}

export interface News { id: number; text: string }
/** Lo último que merece decirse en voz alta. El texto de los agentes se lee en su carril. */
export function news(view: Pick<LiveSessionView, 'items' | 'agents'>): News | undefined {
  const { items, agents } = view;
  const item = items.findLast((item): item is ItemOf<'join' | 'design' | 'notice' | 'permission'> =>
    item.kind === 'join' || item.kind === 'design' || item.kind === 'notice' || item.kind === 'permission' && item.state === 'waiting');
  if (!item) return undefined;
  const name = agents.find(agent => agent.id === item.agent)?.name ?? '';
  const say = (text: string): News => ({ id: item.id, text });
  if (item.kind === 'permission') return say(`${name} espera tu permiso: ${item.action === 'design' ? designStep(item.title) : item.title}`);
  if (item.kind === 'design') return say(item.undone ? `Se retiró de LIENZO lo que hizo ${name}.` : `${name} cambió el diseño.`);
  if (item.kind === 'join') return say(item.join.kind === 'undo' ? 'Se retiró trabajo de tu carpeta.' : `El trabajo de ${name} está en tu carpeta.`);
  return say(item.text);
}

const marks: Record<LiveProvider, string> = { 'claude-code': 'CL', codex: 'CX', antigravity: 'AG', opencode: 'OC' };
/** Dos letras del cliente y, si hay varios iguales, su número. */
export const initials = ({ provider, name }: Pick<LiveAgentView, 'provider' | 'name'>) => marks[provider] + (/ (\d+)$/.exec(name)?.[1] ?? '');

const brief = new Intl.NumberFormat('es-MX', { notation: 'compact', maximumSignificantDigits: 2 });
/** «9.8 k»: el detalle exacto no ayuda a decidir. */
export const tokens = (count: number) => brief.format(count);
/** La entrada ya incluye la caché. */
export const spentIn = (usage: LiveUsage | undefined) => usage ? usage.input + usage.output : 0;

export function clock(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000)), minutes = Math.floor(seconds / 60);
  const two = (n: number) => String(n).padStart(2, '0');
  return minutes < 60 ? `${minutes}:${two(seconds % 60)}` : `${Math.floor(minutes / 60)}:${two(minutes % 60)}:${two(seconds % 60)}`;
}

export interface PatchLine { kind: 'same' | 'added' | 'removed' | 'gap'; text: string }
/** Las líneas de un cambio, sin las cabeceras de Git. */
export function patchLines(patch: string): PatchLine[] {
  const found: PatchLine[] = [];
  let inside = false;
  for (const line of patch.split('\n')) {
    if (line.startsWith('@@')) {
      if (inside) found.push({ kind: 'gap', text: '' });
      inside = true;
    } else if (inside && /^[ +-]/.test(line)) found.push({ kind: line[0] === '+' ? 'added' : line[0] === '-' ? 'removed' : 'same', text: line.slice(1) });
  }
  return found;
}
