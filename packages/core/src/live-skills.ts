import { oneLine } from '../../agents/src/live-agent.ts';
import type { LiveTool, LiveToolReply } from '../../agents/src/live-tools.ts';
import type { LiveSkill } from '../../contracts/src/live-chat.ts';
import type { ExtensionDescriptor } from '../../contracts/src/local-extensions.ts';
import { splitDocuments } from './local-extension-selection.ts';
import { labelCommands } from './slash-catalog.ts';

/**
 * Las skills que la persona tiene activas en ARCONTE, para los agentes del chat en vivo.
 *
 * A cada agente le llega solo la lista, y lee entera la que necesite. Meterlas todas en cada conversación gastaría
 * decenas de miles de tokens antes de empezar.
 */

export interface SkillEdition { descriptor: Pick<ExtensionDescriptor, 'id' | 'kind' | 'name' | 'description'>; instructions: string }
export interface ActiveSkill extends LiveSkill { edition: SkillEdition }

/** Lo que ocupa la lista como mucho, y cada parte de un documento: los clientes recortan las respuestas más largas. */
const listRoom = 8000, partRoom = 30_000;

export function activeSkills(editions: readonly SkillEdition[]): ActiveSkill[] {
  const named = labelCommands(editions.map(({ descriptor: { id, kind, name, description } }) => ({ id, kind, name, description, command: '', revision: '' })));
  return named.map(({ command, name, description }, i) => ({ command, name, about: oneLine(description), edition: editions[i]! }))
    .sort((a, b) => a.command.localeCompare(b.command, 'es'));
}

const line = ({ command, about }: LiveSkill, limit?: number) => `- ${command}${about && ': ' + oneLine(about, limit)}`;

/** Una línea por skill. Con muchas se acortan sus descripciones, y si aun así no caben quedan solo los nombres. */
export function skillList(skills: readonly LiveSkill[]): string {
  for (const limit of [240, 120, 60]) {
    const list = skills.map(skill => line(skill, limit)).join('\n');
    if (list.length <= listRoom) return list;
  }
  let room = listRoom;
  const over = skills.findIndex(({ command }) => (room -= command.length + 2) < 0), shown = over < 0 ? skills : skills.slice(0, over);
  return shown.map(({ command }) => command).join(', ') + (over < 0 ? '' : ` y ${skills.length - over} más`);
}

const fold = (value: string) => value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().trim();

/** Las que la persona pide en su mensaje con `/nombre`. Una ruta o una dirección no lo son. */
export function askedSkills(text: string, skills: readonly LiveSkill[]): string[] {
  const named = new Set([...text.matchAll(/(?<![\p{L}\p{N}_./\\:-])\/([\p{L}\p{N}_-]+)(?![\p{L}\p{N}_/\\-]|\.[\p{L}\p{N}])/gu)].map(found => fold(found[1]!)));
  return skills.filter(({ command }) => named.has(command)).map(({ command }) => command);
}

export const skillTool: LiveTool = {
  name: 'skill_read',
  description: 'Lee una skill que la persona tiene activa en ARCONTE: instrucciones para hacer bien un tipo de trabajo. Las que hay te llegan en <equipo>. Si no sabes cuál, escribe en name el tema y te dirá las que se parecen.',
  inputSchema: {
    type: 'object', required: ['name'], additionalProperties: false,
    properties: {
      name: { type: 'string', description: 'Nombre de la skill, como aparece en la lista.' },
      document: { type: 'string', description: 'Otro documento de esa skill. Sin él, el principal.' },
      part: { type: 'integer', minimum: 1, description: 'Parte de un documento largo. Sin ella, la primera.' },
    },
  },
};

/** Las que tratan de lo que se pide, por su nombre antes que por su descripción. */
function similar(skills: readonly ActiveSkill[], wanted: string): ActiveSkill[] {
  const words = [...new Set(wanted.split(/[^\p{L}\p{N}]+/u).filter(word => word.length > 2))];
  const score = ({ command, name, edition }: ActiveSkill) => {
    const title = fold(command + ' ' + name), about = fold(edition.descriptor.description);
    return words.reduce((sum, word) => sum + (title.includes(word) ? 3 : about.includes(word) ? 1 : 0), 0);
  };
  return skills.map(skill => ({ skill, score: score(skill) })).filter(({ score }) => score).sort((a, b) => b.score - a.score).slice(0, 8).map(({ skill }) => skill);
}

/** Un documento largo se da por partes, cortadas entre líneas. */
function partsOf(text: string): string[] {
  const parts: string[] = [];
  for (let rest = text; rest;) {
    const end = rest.length <= partRoom ? rest.length : rest.lastIndexOf('\n', partRoom - 1) + 1 || partRoom;
    parts.push(rest.slice(0, end));
    rest = rest.slice(end);
  }
  return parts;
}

/** Lo que contesta `skill_read`. `read` es el nombre de la skill, si la leyó. */
export function readSkill(skills: readonly ActiveSkill[], input: Record<string, unknown>): LiveToolReply & { read?: string } {
  const typed = typeof input.name === 'string' ? oneLine(input.name, 120) : '', wanted = fold(typed.replace(/^\//, ''));
  if (!skills.length) return { text: 'La persona no tiene ninguna skill activa ahora. Sigue sin ellas.' };
  const skill = skills.find(({ command }) => command === wanted) ?? skills.find(({ name }) => fold(name) === wanted);
  if (!skill) {
    const near = similar(skills, wanted);
    return { text: near.length ? `Ninguna skill activa se llama «${typed}». Las que se parecen:\n${near.map(item => line(item)).join('\n')}` : `Ninguna skill activa trata de «${typed}». Sigue sin ella.` };
  }
  const documents = splitDocuments(skill.edition), titles = documents.map(({ title }) => title), { name } = skill;
  const main = documents.find(({ title }) => /^SKILL\.md$/i.test(title)) ?? documents[0];
  const document = typeof input.document === 'string' && input.document.trim() ? documents.find(({ title }) => fold(title) === fold(input.document as string)) : main;
  if (!document) return { isError: true, text: `La skill «${name}» no tiene ese documento. Tiene: ${titles.join(', ')}.` };
  const parts = partsOf(document.body), at = Number.isSafeInteger(input.part) ? input.part as number : 1, body = parts[at - 1];
  if (body === undefined) return { isError: true, text: `«${document.title}», de la skill «${name}», no tiene parte ${at}: tiene ${parts.length}.` };
  const others = titles.filter(title => title !== document.title);
  return {
    read: name,
    text: `Skill «${name}», documento ${document.title}${parts.length > 1 ? `, parte ${at} de ${parts.length}` : ''}.${
      at < parts.length ? ` Sigue en part: ${at + 1}.` : ''}${
      others.length ? `\nOtros documentos suyos: ${others.join(', ')}. Si te hacen falta, pídelos con document.` : ''
    }\nARCONTE solo guarda sus textos: si nombra programas u otros archivos que no están en tu copia, no los tienes.\n\n${body}`,
  };
}
