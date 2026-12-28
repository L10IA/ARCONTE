export type ChatIntent = { kind: 'create' | 'move' | 'overview'; name: string };

const creation = /^(?:crea|crear|cr[eé]ame|puedes crear|quiero crear) (?:un |el )?(?:nuevo )?proyecto(?: nuevo)?(?: (.+))?$/iu;
const movement = /^(?:mueve|mover|pasa|traslada|guarda|puedes mover|quiero mover) (?:(?:este|el) chat|(?:esta|la) conversaci[oó]n) (?:a|al|en) (.+)$/iu;
const project = /^(?:(?:el|un|otro|mi) )?proyecto(?: (.+))?$/iu;
const overview = /^(?:de qu[eé] (?:trata|se trata|es|va)|en qu[eé] consiste|qu[eé] (?:hace|es)|resume|describe|explica|expl[ií]came) (?:el|este|mi) proyecto(?: actual)?$/iu;

function named(kind: 'create' | 'move', arg?: string): ChatIntent | null {
  if (!arg) return { kind, name: '' };
  const name = arg.replace(/^(?:"(.+)"|«(.+)»|“(.+)”|'(.+)')$/u, '$1$2$3$4').trim();
  // This is a suggested display name, never a path or a project identifier.
  if (name.length > 100 || !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._&'-]*$/u.test(name) ||
      name.endsWith('.') || name.includes('..') || /\by (?:crea|mueve|env[ií]a|ejecuta|borra|elimina)\b/iu.test(name)) return null;
  return { kind, name };
}

/** Only suggest a local action for a complete, unambiguous line typed by the user.
 * Never interpret a transcript, quoted request, code block or agent instruction as a command. */
export function chatIntent(text: string): ChatIntent | null {
  if (typeof text !== 'string' || text.length > 256 || /[\p{C}\p{Zl}\p{Zp}@\x60]/u.test(text) || /^ {4}/.test(text)) return null;
  const line = text.normalize('NFC').trim().replace(/ +/g, ' ');
  const slash = /^\/(proyecto|mover)(?: (.+))?$/iu.exec(line);
  if (slash) return named(slash[1]!.toLowerCase() === 'proyecto' ? 'create' : 'move', slash[2]);

  const request = line.replace(/^[¿¡]/u, '').replace(/[?!.]$/u, '')
    .replace(/^por favor,? /iu, '').replace(/,? por favor$/iu, '');
  const create = creation.exec(request);
  if (create) {
    const suffix = create[1];
    if (!suffix || /^desde cero$/iu.test(suffix)) return named('create');
    const explicit = /^(?:llamado|que se llame|con (?:el )?nombre(?: de)?) (.+)$/iu.exec(suffix);
    if (explicit) return named('create', explicit[1]);
    if (/^(?:para|con|de|en|desde|y|que|llamado)\b/iu.test(suffix)) return null;
    return named('create', suffix);
  }
  const destination = movement.exec(request)?.[1];
  if (destination) {
    const target = project.exec(destination);
    if (target) return named('move', target[1]?.replace(/^llamado /iu, ''));
    if (/^[\p{Lu}"'«“]/u.test(destination)) return named('move', destination);
  }
  const question = request.replace(/^(?:dime|cu[eé]ntame|expl[ií]came|puedes decirme) ¿?/iu, '');
  if (overview.test(question) || overview.test(request) || /^(?:dame|haz) un resumen de(?:l| este| mi) proyecto$/iu.test(request)) {
    return { kind: 'overview', name: '' };
  }
  return null;
}
