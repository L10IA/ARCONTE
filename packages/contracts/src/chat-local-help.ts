// Match a complete help question, never a command, mention, transcript or substring.
// Keep the visible names of the controls in both languages.
const answers: ReadonlyArray<readonly [RegExp, string]> = [
  [/^que (?:puedo|puedes|podemos) hacer (?:aqui|en arconte)$/,
    'Puedes hacer preguntas sin elegir un proyecto. Para trabajar con archivos, elige un proyecto arriba y escribe lo que necesitas: los agentes trabajan en su propia copia y puedes deshacer lo que unan. Usa / para ver comandos.'],
  [/^what can (?:i|you|we) do (?:here|in arconte)$/,
    'Ask questions without a project. To work with files, choose a project at the top and write what you need: agents work in their own copy and you can undo what they merge. Use / for commands.'],

  [/^como (?:inicio|empiezo|abro|creo|iniciar|empezar|abrir|crear) (?:un (?:nuevo chat|chat nuevo|chat)|una (?:nueva conversacion|conversacion nueva))(?: en arconte| sin proyecto)?$/,
    'Pulsa «Nuevo chat» en la barra lateral. Deja «Sin proyecto» para conversar sin compartir archivos o elige un proyecto en la cabecera.'],
  [/^how (?:do|can) i (?:start|open|create) a (?:new )?(?:chat|conversation)(?: in arconte| without a project)?$/,
    'Select “Nuevo chat” in the sidebar. Keep “Sin proyecto” to chat without sharing files or choose a project at the top.'],

  [/^como (?:creo|crear|puedo crear) un (?:proyecto|proyecto nuevo|nuevo proyecto)(?: en arconte| desde el chat| aqui)?$/,
    'Abre el selector de proyecto, arriba en el chat, y pulsa «Añadir un proyecto». Escribe un nombre y pulsa «Elegir carpeta». Puedes crear una carpeta o elegir una existente. Revisa la ruta y confirma.'],
  [/^how (?:do|can) i create a (?:new )?project(?: in arconte| from (?:this |the )?chat| here)?$/,
    'Open the project menu at the top of the chat and select “Añadir un proyecto”. Enter a name, select “Elegir carpeta” to create or choose a folder, then check the path and confirm.'],

  [/^como (?:muevo|mover|paso|puedo mover) (?:este|el|un) chat a (?:un|otro) proyecto$/,
    'Abre la conversación, pulsa «Más → Mover chat», elige el destino y confirma. El siguiente envío empieza con contexto nuevo. Los archivos y permisos se quedan en su proyecto.'],
  [/^how (?:do|can) i move (?:this|the|a) chat to (?:a|another) project$/,
    'Open the conversation, select “Más → Mover chat”, choose the destination and confirm. The next message starts with fresh context. Files and permissions stay with their project.'],

  [/^donde (?:esta|veo|encuentro|puedo ver) (?:el|mi) historial de (?:chats|conversaciones)(?: en arconte)?$/,
    'Abre «Historial» en la cabecera del chat. Busca una conversación o usa «Recientes», «Favoritos» y «Por proyecto».'],
  [/^where (?:is my|can i (?:find|see) my) chat history(?: in arconte)?$/,
    'Select “Historial” at the top of the chat. Search for a conversation or browse “Recientes”, “Favoritos” and “Por proyecto”.'],

  [/^como (?:uso (?:las )?menciones|funcionan las menciones|menciono a (?:un agente|varios agentes)|reparto tareas entre agentes)(?: en arconte| en el chat| aqui)?$/,
    'Elige un proyecto, añade a los agentes y escribe @ para dirigirte a uno. Por ejemplo, «@Codex revisa el formulario. @Claude propone pruebas». Sin menciones, el primero de la lista reparte el trabajo.'],
  [/^how (?:do mentions work|do i (?:use mentions|mention an agent|split tasks between agents))(?: in arconte| in chat| here)?$/,
    'Choose a project, add the agents and type @ to address one, for example “@Codex review the form. @Claude suggest tests.” Without mentions, the first agent in the list splits the work.'],

  [/^como (?:activo|configuro|funciona) la memoria(?: de arconte| en arconte| del chat| del proyecto| aqui)$/,
    'Elige un proyecto y abre «Más → Memoria y ahorro». Revisa «Recordar hechos del proyecto». Puede incluir hasta dos hechos comprobados en chats compatibles. Revisa el texto antes de compartirlo.'],
  [/^how (?:does (?:memory work in arconte|arconte memory work)|do i (?:enable|configure) (?:project memory|memory in arconte))$/,
    'Choose a project and open “Más → Memoria y ahorro”. “Recordar hechos del proyecto” can include up to two verified facts in compatible chats. Check the text before sharing it.'],

  [/^como (?:ahorro|puedo ahorrar) tokens (?:aqui|en arconte|en el chat)$/,
    'Elige un proyecto y abre «Más → Memoria y ahorro». Revisa «Evitar repeticiones» y «Compactar el contexto». Consulta «Contexto y consumo» en las respuestas compatibles para ver los tokens que informó el agente.'],
  [/^how (?:do|can) i save tokens (?:here|in arconte|in chat)$/,
    'Select a project, open “Más → Memoria y ahorro” and review “Evitar repeticiones” and “Compactar el contexto”. Check “Contexto y consumo” on supported replies for reported token counts.'],
];

export function localChatHelp(text: string): string | null {
  if (typeof text !== 'string' || text.length > 120 || /^ {4}/.test(text) ||
      /[\p{C}\p{Zl}\p{Zp}@]/u.test(text)) return null;
  const question = text.normalize('NFC').toLowerCase().normalize('NFD').replace(/\u0301/g, '')
    .trim().replace(/ +/g, ' ').replace(/^¿ ?/, '').replace(/ ?[?.]$/, '');
  return answers.find(([pattern]) => pattern.test(question))?.[1] ?? null;
}
