import type { LiveItem, LivePart } from '../../contracts/src/live-chat.ts';
import { fencedBlocks } from './fenced-json.ts';

/** Lo que ARCONTE dice a los agentes de una conversación en vivo. */

export function teamInstructions(name: string, project: string, rules: readonly string[]): string {
  const follow = rules.length ? `\n- Sigue las reglas del proyecto, que están en ${rules.join(' y ')}. Si aún no las tienes, léelas antes de empezar.` : '';
  return `Eres ${name} y trabajas con otros agentes en el proyecto «${project}» dentro de ARCONTE.
- Tu carpeta es una copia del proyecto solo para ti. Edítala con normalidad y con rutas relativas. Al terminar tu turno, ARCONTE une tu trabajo con el de los demás. No hagas commits, ramas ni push, y no busques la carpeta original.
- Haz solo lo que se te encarga. Si otro agente lleva una parte, no la repitas ni la cambies.
- Lo que va entre <equipo> y </equipo> al principio de un mensaje lo escribe ARCONTE: qué hacen los demás y qué cambió en tu copia.${follow}
- Guarda los textos en UTF-8. En Windows PowerShell, \`Set-Content\`, \`Add-Content\` y \`>\` usan otra codificación y estropean los acentos: edita con tus herramientas o añade \`-Encoding utf8\`. Al unir, ARCONTE conserva los finales de línea y corrige la codificación: no gastes pasos en comprobarlos.
- No instales dependencias si tu encargo no las necesita. Las que ya existían llegan solas a tu copia, a veces cuando ya has empezado.
- La persona lee tus mensajes en un chat junto a los de todo el equipo. Responde en su idioma, con claridad y brevedad. Al terminar, di qué cambiaste y qué comprobaste.`;
}

/** Se añade cuando el agente tiene las herramientas de LIENZO. */
export const designInstructions = `
- El proyecto tiene además un diseño en LIENZO 1.1, el estudio de diseño de ARCONTE. No está en tu copia: lo ves con lienzo_read y lienzo_look, lo cambias con lienzo_edit y, si todavía no hay ninguno, lo empiezas con lienzo_new. La persona y los demás agentes trabajan en él a la vez que tú y ven cada cambio al momento. Úsalo cuando el encargo trate de ese diseño; el código del proyecto se cambia en tu copia.
- Si repartes trabajo de diseño, da a cada agente pantallas distintas y cítalas por su nombre. LIENZO pone los ids: no los acuerdes.`;

export interface TeamNote {
  /** `paused`: no puede seguir hasta que la persona lo resuelva o vuelva su cuota. */
  team: { name: string; task?: string; paused?: boolean }[];
  /** Archivos que cambiaron en su copia y quién lo hizo. `null` es la persona. */
  touched: { path: string; by: string | null }[];
  /** Lo que sigue en su copia solo porque un programa lo tiene abierto. */
  held?: readonly string[];
  /** Un programa tenía abierto algo de su copia, y no ha podido recibir lo último de los demás. */
  late?: boolean;
  /** La persona escribe desde LIENZO. */
  design?: boolean;
  /** Las dependencias aún no han llegado a su copia. */
  preparing?: boolean;
  /** Su copia guarda lo que hizo en un turno que no terminó. */
  unfinished?: boolean;
  /** Las skills activas de la persona, si no las conoce o cambiaron. Vacío: ya no tiene ninguna. */
  skills?: string;
  /** Las que la persona pide usar. */
  asked?: readonly string[];
  /** Hay skills activas y va a repartir el trabajo. */
  splitting?: boolean;
}

/** Antepone al mensaje lo que el agente necesita saber del equipo. */
export function withTeamNote(message: string, { team, touched, held = [], late, design, preparing, unfinished, skills, asked = [], splitting }: TeamNote): string {
  const lines = team.map(({ name, task, paused }) => paused ? `${name} está en pausa y ahora no puede trabajar.` : task ? `${name} trabaja en: «${task}»` : `${name} está libre.`);
  if (touched.length) {
    const shown = touched.slice(0, 40).map(({ path, by }) => `${path} (${by ?? 'la persona'})`).join(', ');
    lines.push(`Cambió en tu copia desde tu último turno: ${shown}${touched.length > 40 ? ` y ${touched.length - 40} archivos más` : ''}`);
  }
  if (held.length) lines.push(`Sigue en tu copia solo porque un programa lo tiene abierto, y ya no cuenta como trabajo tuyo: ${held.slice(0, 40).join(', ')}${held.length > 40 ? ` y ${held.length - 40} archivos más` : ''}. Si ese programa es tuyo, ciérralo y deja cada archivo como está en Git, o bórralo si Git no lo tiene. Si lo necesitas, créalo de nuevo después.`);
  if (late) lines.push('Tu copia todavía no tiene lo último de los demás, porque un programa tenía abierto un archivo de ella. Si ese programa es tuyo y sigue abierto, ciérralo. Si te hace falta algo de los demás, no lo inventes: haz lo que puedas y di qué falta. Lo tendrás en tu próximo turno.');
  if (unfinished) lines.push('Tu copia guarda, sin unir, lo que cambiaste en un turno que no terminó. Si ahora cambias algo, al acabar se une todo junto: completa aquello o deshaz lo que ya no haga falta. Si ya estaba completo, termina tu mensaje con <completo/>. Si solo contestas a otra cosa, se queda como está.');
  if (preparing) lines.push('Las dependencias del proyecto aún se están copiando a tu carpeta. Aparecerán de golpe, completas. Hasta entonces fallará lo que las necesite: haz antes lo demás y no las instales.');
  if (design) lines.push('La persona escribe desde LIENZO, con el diseño delante: habla de él salvo que diga otra cosa. lienzo_read te dice qué pantalla y qué pieza tiene elegidas.');
  if (skills) lines.push(`Skills que la persona tiene activas ahora. Se leen con skill_read: no las busques en carpetas. Si una encaja con tu encargo, léela antes de empezar y síguela, dentro de lo que ya puedes hacer. Si choca con lo que pidió la persona, haz lo que pidió la persona; si choca con cómo un compañero escribió tu parte, sigue la skill. Si no encaja ninguna, no leas ninguna:\n${skills}`);
  else if (skills !== undefined) lines.push('La persona ya no tiene skills activas.');
  if (splitting) lines.push('Al repartir, si una skill encaja con una parte, nómbrala en ella y no dictes lo que decide la skill, como el texto o el formato: la leerá quien haga esa parte.');
  if (splitting && asked.length) lines.push(`Si en vez de repartir contestas o haces tú el trabajo, lee antes con skill_read lo que la persona pide usar: ${asked.join(', ')}.`);
  else if (asked.length) lines.push(asked.length === 1 ? `La persona pide usar la skill ${asked[0]}: léela con skill_read antes de empezar.` : `La persona pide usar estas skills: ${asked.join(', ')}. Léelas con skill_read antes de empezar.`);
  return lines.length ? `<equipo>\n${lines.join('\n')}\n</equipo>\n\n${message}` : message;
}

/** Pide al primer agente libre que reparta un mensaje para todo el equipo. */
export function splitRequest(request: string, own: string, free: { id: string; name: string }[], busy: { name: string; task: string }[]): string {
  return `La persona escribió esto a todo el equipo:

«${request}»

Quiere que trabajen a la vez. Antes de que nadie empiece, decide cómo repartirlo, sin cambiar archivos todavía.
Agentes libres: ${free.map(agent => `${agent.name} ("${agent.id}")${agent.id === own ? ', que eres tú' : ''}`).join('; ')}.${busy.length ? `
Agentes ocupados: ${busy.map(agent => `${agent.name}, con «${agent.task}»`).join('; ')}.` : ''}

Si hay trabajo que repartir:
- Si dice cuántos participan, quién hace qué o «cada uno», hazlo así. Si no, da una parte a cada agente libre mientras haya partes que puedan avanzar a la vez.
- Varias partes pueden tocar los mismos archivos: ARCONTE une los cambios. Di a cada una dónde poner lo suyo, por ejemplo después de qué función.
- Cada parte debe entenderse sola: qué hacer, en qué archivos y qué acordar con las demás, como nombres de funciones, rutas o formatos. Mira antes lo necesario para seguir las convenciones del proyecto, como su sistema de módulos y sus pruebas.

Responde solo con un objeto JSON, con una de estas formas:
{"mode":"each"} si pregunta algo, pide opinión o da una indicación que todos deben conocer. Contesta cada uno.
{"mode":"one","agent":"id"} si no se puede partir: una sola corrección, un cambio único o pasos que necesitan el anterior.
{"mode":"split","parts":[{"agent":"id","task":"encargo completo de esa parte"}]} en todo lo demás.`;
}

/** Las rutas del proyecto, o sus carpetas si son muchas, para repartir por archivos sin explorarlo entero. */
export function projectOutline(paths: readonly string[]): string {
  if (!paths.length) return '\n\nEl proyecto todavía no tiene archivos.';
  let shown = [...paths];
  for (let depth = 3; shown.length > 120 && depth > 0; depth--) {
    const folders = new Map<string, number>();
    for (const path of paths) {
      const parts = path.split('/'), key = parts.length > depth ? parts.slice(0, depth).join('/') + '/' : path;
      folders.set(key, (folders.get(key) ?? 0) + 1);
    }
    shown = [...folders].map(([key, count]) => key.endsWith('/') ? `${key} (${count})` : key);
  }
  const rest = shown.length - 120;
  return `\n\nArchivos del proyecto${shown.length < paths.length ? ' (entre paréntesis, cuántos hay en cada carpeta)' : ''}:\n${shown.slice(0, 120).join('\n')}${rest > 0 ? `\ny ${rest} más` : ''}`;
}

export type LiveSplit = { mode: 'one'; agent: string } | { mode: 'each' } | { mode: 'split'; parts: LivePart[] };

/** `null` si la respuesta no es un reparto. Lo que toque a quien no está en `agents` lo hace quien reparte. */
export function parseSplit(answer: string, own: string, agents: readonly string[]): LiveSplit | null {
  const candidates = [...fencedBlocks(answer, 4), answer.slice(answer.indexOf('{'), answer.lastIndexOf('}') + 1)];
  for (const candidate of candidates) {
    let value: { mode?: unknown; agent?: unknown; parts?: unknown };
    try { value = JSON.parse(candidate); } catch { continue; }
    if (!value || typeof value !== 'object') continue;
    if (value.mode === 'each') return { mode: 'each' };
    if (value.mode === 'one') return { mode: 'one', agent: agents.includes(value.agent as string) ? value.agent as string : own };
    if (value.mode !== 'split' || !Array.isArray(value.parts)) continue;
    const tasks = new Map<string, string[]>();
    for (const part of value.parts) {
      if (!part || typeof part.task !== 'string' || !part.task.trim()) return null;
      const agent = agents.includes(part.agent) ? part.agent : own;
      tasks.set(agent, [...tasks.get(agent) ?? [], part.task.trim()]);
    }
    if (!tasks.size) return null;
    return { mode: 'split', parts: [...tasks].map(([agent, list]) => ({ agent, task: list.join('\n\n') })) };
  }
  return null;
}

export function partMessage(request: string, task: string, others: { name: string; task: string }[]): string {
  return `La persona pidió al equipo: «${request}»

Tu parte:
${task}
${others.length ? `
Partes de los demás, que no te tocan:
${others.map(other => `- ${other.name}: ${other.task}`).join('\n')}
` : ''}
Haz solo tu parte.${others.length ? ' Si algo tuyo no se puede terminar hasta que otro acabe la suya, haz lo demás sin esperar y termina tu mensaje con <pendiente>qué falta</pendiente>. ARCONTE te avisará para completarlo. Si no te falta nada, no lo escribas.' : ''}`;
}

/** Para quien hace la parte de un compañero que se quedó sin cuota o no se pudo abrir. */
export function takeoverMessage(request: string, task: string, from: string): string {
  return `La persona pidió al equipo: «${request}»

${from} no puede seguir ahora y no había empezado esta parte. Hazla tú, además de la tuya si tienes:
${task}`;
}

/** Para quien se queda entero un mensaje dirigido al equipo. */
export const wholeMessage = (request: string) => `${request}\n\n(La persona lo escribió a todo el equipo y se decidió que lo hagas tú entero.)`;

/** Separa del mensaje lo que un agente dejó a la espera de otro. */
export function takePending(text: string): { text: string; pending?: string } {
  const found = /<(pendiente|pending)>([\s\S]*?)(?:<\/\1>|$)/i.exec(text), pending = found?.[2]!.trim();
  if (!found) return { text };
  // Algunos escriben la etiqueta para decir que no les falta nada.
  if (pending && /^(?:(?:no [\w ]{0,20})?(?:nada|nothing)|ning[uú]n[oa]?|sin pendientes?|none|n\/a)(?![\w])/i.test(pending)) return { text: text.replace(found[0], () => pending).trim() };
  return { text: (text.slice(0, found.index) + (pending ? `**Pendiente:** ${pending}` : '') + text.slice(found.index + found[0].length)).trim(), ...(pending && { pending }) };
}

/** El mensaje de quien dice que lo que su copia guardaba ya estaba completo, sin la etiqueta. */
export function takeComplete(text: string): string | undefined {
  const tag = /<(completo|complete)\s*(?:\/>|>(?:\s*<\/\1>)?)/i;
  return tag.test(text) ? text.replace(tag, '').trim() || 'Ya estaba completo.' : undefined;
}

/** `paused`: quienes no terminaron su parte y podrían seguir más tarde. */
export function pendingRequest(pending: string, paused: readonly string[]): string {
  const names = paused.join(' y ');
  return `Los demás ya no trabajan en sus partes. Completa ahora lo que dejaste pendiente: «${pending}». Si ya está hecho, dilo en una frase.${
    !paused.length ? '' : ` ${paused.length === 1 ? `${names} está en pausa sin terminar la suya` : `${names} están en pausa sin terminar las suyas`}. Si te falta justo eso, haz lo demás y termina tu mensaje con <pendiente>qué falta</pendiente>: ARCONTE te avisará cuando esté.`}`;
}

/** Para un agente ocupado cuando nadie está libre para repartir. */
export function broadcastMessage(request: string, taker: string | null): string {
  return `${request}

(La persona lo escribió a todo el equipo. ${taker ? `Si pide algo nuevo, lo hace ${taker}; tú ten en cuenta lo que afecte a tu parte.` : 'Si pide algo nuevo, hazlo tú al terminar lo que tienes.'})`;
}

/** `kept`: archivos que uno borró o movió y otro cambió, y por eso siguen donde estaban. */
export function clashRequest(files: readonly string[], others: readonly string[], again: boolean, kept: readonly string[] = []): string {
  return `${again ? 'Todavía quedan marcas de choque' : `Tu trabajo choca con el de ${others.join(' y ') || 'otros'}: cambiaron las mismas líneas`} en:
${files.map(file => '- ' + file).join('\n')}

Tu copia ya tiene las dos versiones, separadas por marcas (<<<<<<<, |||||||, =======, >>>>>>>). La primera es la que ya está en el proyecto y la última es la tuya.
Integra las dos intenciones y quita todas las marcas. No borres el trabajo de los demás para resolverlo. Si de verdad son incompatibles, conserva lo que ya está en el proyecto, adapta lo tuyo y explícalo en una frase.`
    + (kept.length ? `\n\nSigue en tu copia, porque uno lo borró o lo movió y otro lo cambió: ${kept.join(', ')}. Si su contenido está ahora en otro archivo, lleva allí ese cambio y bórralo.` : '');
}

/** `waiting`: otros aún no han terminado sus partes. `unsure`: quizá ya fallaba antes. */
export function checkRequest(command: string, output: string, waiting: boolean, unsure = false): string {
  return `${unsure ? 'Tu trabajo unido con el de los demás no pasa la comprobación del proyecto. No se pudo mirar si ya fallaba antes, porque un programa tiene abierto un archivo de tu copia: si es tuyo, ciérralo. Si el fallo no viene de lo que cambiaste, dilo y no lo toques.'
    : 'Tu trabajo unido con el de los demás no pasa la comprobación del proyecto, que antes sí pasaba.'} Todavía no está en la carpeta de la persona.

Orden: ${command}
Final de la salida:
${output}

Corrígelo en tu copia, que ya incluye el trabajo de los demás. Adapta lo tuyo a cómo ya funciona el proyecto, no al revés. No cambies ni quites pruebas para que pase.${waiting ? '\nSi solo falla porque falta la parte de otro, no la hagas ni cambies la tuya: termina tu mensaje con <pendiente>qué falta</pendiente>, y tu trabajo se unirá cuando esté.' : ''}`;
}

export function resumeRequest(request: string): string {
  return `Tu turno anterior se cortó antes de terminar. Mira qué quedó hecho en tu copia y complétalo. El encargo era:

${request}`;
}

/** Últimos mensajes, para un cliente que ya no conserva la conversación. */
export function recap(items: readonly LiveItem[], agent: string): string {
  const lines: string[] = [];
  let size = 0;
  for (const item of items.toReversed()) {
    const line = item.kind === 'person' && (!item.to.length || item.to.includes(agent)) ? 'Persona: ' + item.text :
      item.kind === 'text' && item.agent === agent && !item.open ? 'Tú: ' + item.text : '';
    if (!line) continue;
    size += line.length;
    if (size > 8000 || lines.length >= 16) break;
    lines.unshift(line);
  }
  return lines.length ? `El cliente perdió la conversación anterior. Esto es lo último que se dijo:\n${lines.join('\n')}\n\nMensaje nuevo:\n` : '';
}
