import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { app, ipcMain, powerSaveBlocker } from 'electron';
import { signInClient } from '../../../../../packages/agents/src/client-sign-in.ts';
import { inspectLiveAcp, openLiveAcp } from '../../../../../packages/agents/src/live-acp.ts';
import { connectCodex } from '../../../../../packages/agents/src/codex-app-server.ts';
import { LiveAgentError } from '../../../../../packages/agents/src/live-agent.ts';
import { inspectLiveClaude, openLiveClaude } from '../../../../../packages/agents/src/live-claude.ts';
import { inspectLiveCodex, openLiveCodex } from '../../../../../packages/agents/src/live-codex.ts';
import { maxAgents, type LiveChatApi, type LiveProvider, type LiveSessionChange } from '../../../../../packages/contracts/src/live-chat.ts';
import { LiveChatService, type LiveChatServiceOptions, type LiveConsent, type LiveDesignAccess, type LiveProject } from '../../../../../packages/core/src/live-chat-service.ts';
import { LiveCopiesError } from '../../../../../packages/core/src/live-copies.ts';
import { LiveSessionError } from '../../../../../packages/core/src/live-session.ts';
import type { SkillEdition } from '../../../../../packages/core/src/live-skills.ts';
import { extensionLibraryStamp } from '../../../../../packages/core/src/local-extension-library.ts';
import { resolveActiveExtensionSet } from '../../../../../packages/core/src/local-extension-runtime.ts';
import { resolveAgyExecutable, resolveCodexExecutable, validateNativeExecutable } from '../../../../../packages/core/src/security-primitives.ts';
import { desktopChannels } from '../../desktop-api.ts';
import { resolveCliExecutable } from '../cli-agent-project.ts';
import { faultMessage } from '../../../../../packages/contracts/src/fault.ts';
import { DesignError } from '../lienzo-11/live.ts';
import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import { electronSecretCipher } from './api-workers.ts';
import { reviewLiveChat } from './chat-work-review.ts';
import { chatAdmission, type ChatHost } from './chat-work.ts';
import { checkedIpcRecord, sanitizeIpcError } from './ipc-input.ts';

/** El chat en vivo se aprueba una vez, con todo lo que hará solo a la vista. Lo demás se pregunta en la conversación. */
function describe({ kind, project, agents, check }: LiveConsent) {
  const rows: [string, string][] = [['Proyecto', project.name], ['Carpeta', project.root]];
  const modelRows: [number, string][] = agents.map((agent, index) => [index + rows.length, agent.model || agent.provider]);
  for (const { client, model, account } of agents) rows.push([client, account ? `${model}, con la cuenta ${account}` : `${model}, con la sesión que tengas iniciada en ${client}`]);
  if (kind === 'check') {
    return {
      modelRows, rows: [...rows, ['Orden', check!] as [string, string]], title: '¿Ejecutar esta comprobación en cada unión?', action: 'Usar esta comprobación',
      remember: 'Siempre: no se volverá a preguntar por esta orden en este proyecto. Puedes retirarlo en los permisos del chat.',
      note: 'Se ejecutará sola en la copia de cada agente antes de unir su trabajo a tu carpeta.',
      content: 'La orden corre con tu usuario de Windows y puede ejecutar lo que los agentes hayan escrito en su copia. Si falla por un cambio suyo, ese trabajo no se une hasta que el agente lo corrija.',
    };
  }
  if (kind === 'start') rows.push(['Comprobación', check ?? 'Ninguna. Cada trabajo se une sin comprobarse.']);
  const works = (provider: LiveConsent['agents'][number]['provider']) => agents.some(agent => agent.provider === provider);
  const alone = [
    'Leer el proyecto y enviar a su proveedor lo que necesite para trabajar. Los archivos privados, como .env, no llegan a su copia.',
    'Editar su copia y unir a tu carpeta lo que termine. Cada unión guarda antes un punto de restauración y se puede deshacer.',
    'Ver y cambiar el diseño de este proyecto en LIENZO 1.1 a la vez que tú. Lo que haga se ve al momento y se puede deshacer.',
    'Ejecutar órdenes que solo leen archivos de su copia.',
    'Leer las skills que tengas activas en ARCONTE para este proyecto.',
    ...(check ? [`Ejecutar «${check}» en su copia antes de cada unión, con tu usuario de Windows. Puede poner en marcha lo que los agentes hayan escrito.`] : []),
    ...(works('codex') ? ['Codex ejecuta además cualquier orden en su espacio protegido: no puede escribir fuera de su copia ni usar la red, pero sí leer otros archivos de este equipo.'] : []),
    // Claude Code y Codex se abren sin los suyos.
    ...[...new Set(agents.filter(({ provider }) => provider === 'opencode' || provider === 'antigravity').map(({ client }) => client))]
      .map(client => `${client} arranca además los servidores MCP que tengas configurados en él, y te preguntará antes de usarlos.`),
  ];
  return {
    modelRows, rows, title: kind === 'start' ? '¿Empezar a trabajar con estos agentes?' : '¿Añadir este agente a la conversación?', action: kind === 'start' ? 'Empezar' : 'Añadir',
    remember: 'Siempre: no se volverá a preguntar en este proyecto con estas cuentas y esta comprobación. Puedes retirarlo en los permisos del chat.' +
      [...new Set(agents.filter(({ account }) => !account).map(({ client }) => client))].map(client => ` Con ${client} vale para la sesión que tengas iniciada en cada momento.`).join(''),
    note: 'Cada agente trabaja en su propia copia del proyecto, con la sesión de su cliente, y consume tu cuota.',
    content: [
      'Sin volver a preguntarte, cada agente podrá:', ...alone.map(line => '• ' + line), '',
      'Te preguntará antes de:', '• Ejecutar cualquier otra orden, usar la red o salir de su copia.',
    ].join('\n'),
  };
}

function clients(host: ChatHost): LiveChatServiceOptions['clients'] {
  const clientVersion = app.getVersion();
  // Electron falla si esa carpeta no existe. Solo hace falta cuando no hay LOCALAPPDATA, y su ausencia no debe impedir que ARCONTE se abra.
  const fallback = () => {
    try { return { appDataFallback: app.getPath('appData') }; }
    catch { return {}; }
  };
  // Con ARCONTE emparejado, Codex usa esa sesión y las instrucciones que la persona eligió.
  const paired = () => {
    try { return host.pairing?.bind(); }
    catch { throw new LiveAgentError('account', 'Abre «Emparejar Codex» y revisa la selección y la conexión.'); }
  };
  /** Con ARCONTE emparejado, se conecta su sesión y no la que la persona usa fuera. */
  const pairedLogin = () => {
    try { if (!host.pairing?.bind()) return undefined; } catch { /* Emparejado, pero sin cuenta o con la selección por revisar. */ }
    try { return host.pairing!.prepareLogin(); }
    catch { throw new LiveAgentError('account', 'Abre «Emparejar Codex» y revisa la selección y la conexión.'); }
  };
  const signIn = (provider: LiveProvider) => (executable: string, cwd: string, signal: AbortSignal) => signInClient({ provider, executable, cwd, signal });
  return {
    'claude-code': {
      name: 'Claude Code', executable: () => resolveCliExecutable('claude'),
      inspect: executable => inspectLiveClaude({ executable, clientVersion }), open: options => openLiveClaude({ ...options, clientVersion }),
      signIn: signIn('claude-code'),
    },
    codex: {
      name: 'Codex', executable: () => resolveCodexExecutable({ homeDir: app.getPath('home'), requireExisting: true, ...fallback() }),
      inspect: executable => { const pairing = paired(); return inspectLiveCodex({ executable, clientVersion, ...(pairing && { home: pairing.home }) }); },
      signIn: async (executable, cwd, signal) => {
        const login = pairedLogin();
        if (!login) return signInClient({ provider: 'codex', executable, cwd, signal });
        login.complete(await connectCodex(executable, login.home, clientVersion, signal, login.verify));
      },
      open: options => {
        const pairing = paired();
        return openLiveCodex({ ...options, clientVersion, ...(pairing && { home: pairing.home, instructions: [options.instructions, pairing.text].filter(Boolean).join('\n\n') }) });
      },
    },
    antigravity: {
      name: 'Antigravity', executable: () => resolveAgyExecutable(fallback()),
      inspect: executable => inspectLiveAcp('antigravity', { executable, clientVersion }), open: options => openLiveAcp('antigravity', { ...options, clientVersion }),
      signIn: signIn('antigravity'),
    },
    opencode: {
      // Quien solo tiene la aplicación de escritorio también tiene su cliente, fuera del PATH.
      name: 'OpenCode', executable: () => resolveCliExecutable('opencode') ??
        validateNativeExecutable(join(process.env.LOCALAPPDATA ?? '', 'Programs', 'ai.opencode.desktop', 'opencode-cli.exe'), 'opencode-cli.exe'),
      inspect: executable => inspectLiveAcp('opencode', { executable, clientVersion }), open: options => openLiveAcp('opencode', { ...options, clientVersion }),
      signIn: signIn('opencode'),
    },
  };
}

/** Las skills activas de un proyecto. Leer la biblioteca detiene un instante la ventana: lo leído vale un par de segundos, mientras nadie la cambie. */
function skillsOf(dataRoot: string) {
  let last: { key: string; until: number; editions: readonly SkillEdition[] } | undefined;
  return ({ id, root }: LiveProject) => {
    const key = `${id} ${extensionLibraryStamp(dataRoot)}`;
    if (last?.key !== key || Date.now() > last.until) {
      const { editions } = resolveActiveExtensionSet(dataRoot, { projectId: id, projectRoot: root });
      last = { key, until: Date.now() + 2000, editions };
    }
    return last.editions;
  };
}

type Test = (value: unknown) => boolean;
const words = (limit: number): Test => value => typeof value === 'string' && value.length <= limit;
const id: Test = value => typeof value === 'string' && value.length > 0 && value.length <= 256;
const flag: Test = value => typeof value === 'boolean';
const or = (test: Test, other: unknown): Test => value => value === other || test(value);
const oneOf = (...options: string[]): Test => value => options.includes(value as string);
const list = (test: Test, limit: number): Test => value => Array.isArray(value) && value.length <= limit && value.every(test);
const agent: Test = value => { const { provider, model, effort, ...rest } = Object(value); return id(provider) && words(200)(model) && or(id, undefined)(effort) && !Object.keys(rest).length; };

/** Lo que admite cada operación, en el orden en que lo pide la página. */
const shapes: Record<Exclude<keyof LiveChatApi, 'onChange'>, Test[]> = {
  setup: [id], client: [id], signIn: [id], cancelSignIn: [], recent: [], remembered: [id], forget: [id], skills: [id], list: [id],
  start: [value => { const { projectId, agents, check, ...rest } = checkedIpcRecord(value, ['projectId', 'agents', 'check']); return id(projectId) && list(agent, maxAgents)(agents) && or(words(1000), null)(check) && !Object.keys(rest).length; }],
  open: [id], remove: [id], send: [id, words(200_000), list(id, maxAgents), or(flag, undefined)], stop: [id, id], answer: [id, Number.isSafeInteger, oneOf('once', 'session', 'always', 'deny')],
  addAgent: [id, agent], configure: [id, id, words(200), or(id, undefined)], removeAgent: [id, id], setCheck: [id, or(words(1000), null)],
  join: [id, id, flag], retry: [id, id], discard: [id, id], clash: [id, id], settle: [id, id, words(1000), oneOf('folder', 'agent')],
  undo: [id, list(id, 2000)], undoDesign: [id, Number.isSafeInteger], joinPatch: [id, id, words(1000)], pendingPatch: [id, id, words(1000)],
};

function operations(service: LiveChatService): Omit<LiveChatApi, 'onChange'> {
  const on = (conversation: string) => service.session(conversation);
  return {
    setup: project => service.setup(project),
    client: provider => service.client(provider),
    signIn: provider => service.signIn(provider),
    cancelSignIn: async () => service.cancelSignIn(),
    recent: () => service.recent(),
    remembered: async project => service.remembered(project),
    forget: async permit => service.forget(permit),
    skills: project => service.skills(project),
    list: project => service.list(project),
    start: input => service.start(input),
    open: conversation => service.open(conversation),
    remove: conversation => service.remove(conversation),
    send: async (conversation, text, to, design) => (await on(conversation)).send(text, to, design),
    stop: async (conversation, who) => (await on(conversation)).stop(who),
    answer: async (conversation, item, answer) => (await on(conversation)).answer(item, answer),
    addAgent: (conversation, input) => service.addAgent(conversation, input),
    configure: (conversation, who, model, effort) => service.configure(conversation, who, { model, ...(effort && { effort }) }),
    removeAgent: async (conversation, who) => (await on(conversation)).removeAgent(who),
    setCheck: (conversation, command) => service.setCheck(conversation, command),
    join: async (conversation, who, skipCheck) => (await on(conversation)).joinNow(who, skipCheck),
    retry: async (conversation, who) => (await on(conversation)).retry(who),
    discard: async (conversation, who) => (await on(conversation)).discard(who),
    clash: async (conversation, who) => (await on(conversation)).clashSides(who),
    settle: async (conversation, who, path, side) => (await on(conversation)).settle(who, path, side),
    undo: async (conversation, joins) => {
      const result = await (await on(conversation)).undo(joins);
      return result.kind === 'undone' ? { kind: 'undone' } : result;
    },
    undoDesign: async (conversation, item) => (await on(conversation)).undoDesign(item),
    joinPatch: async (conversation, join, path) => (await on(conversation)).joinPatch(join, path),
    pendingPatch: async (conversation, who, path) => (await on(conversation)).pendingPatch(who, path),
  };
}

/** Mientras un agente avanza, Windows no suspende el equipo por inactividad. La pantalla sí puede apagarse. */
function keepAwake(advancing: () => boolean) {
  let hold: number | undefined, timer: NodeJS.Timeout | undefined;
  return function check() {
    clearTimeout(timer);
    if (advancing()) {
      hold ??= powerSaveBlocker.start('prevent-app-suspension');
      timer = setTimeout(check, 10_000).unref();
    } else if (hold !== undefined) {
      powerSaveBlocker.stop(hold);
      hold = undefined;
    }
  };
}

export function registerLiveChat(host: ChatHost, changed: (change: LiveSessionChange) => void, design: LiveDesignAccess) {
  const awake = keepAwake(() => service.advancing);
  const record = ({ agents }: LiveConsent, view: ReturnType<typeof describe>, allowed: boolean) => host.policy.recordChatAction(agents.map(item => item.provider).join('+') || 'arconte', 'chat en vivo',
    createHash('sha256').update(JSON.stringify([view.rows, view.content])).digest('hex'), allowed);
  const service = new LiveChatService({
    root: join(host.dataRoot, 'vivo'), cipher: electronSecretCipher, clients: clients(host), design, skills: skillsOf(host.dataRoot),
    changed(change) { awake(); changed(change); },
    project(projectId) {
      try { return host.project(projectId); }
      catch { throw new LiveSessionError('No se encontró la carpeta de este proyecto. Vuelve a añadirlo en Proyectos.'); }
    },
    repeated(request) {
      chatAdmission(host)();
      record(request, describe(request), true);
    },
    async consent(request) {
      const admitted = chatAdmission(host), parent = host.parent()!, view = describe(request);
      const approved = await reviewLiveChat(parent, request.agents[0]?.provider ?? 'arconte', view, new AbortController().signal);
      admitted();
      record(request, view, approved !== false);
      return approved;
    },
  });
  const calls = operations(service) as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const { assertSender } = host;
  handleDesktopIpc(ipcMain, desktopChannels.liveChat, assertSender, async (_event, method: unknown, ...args: unknown[]) => {
    try {
      const shape = typeof method === 'string' && Object.hasOwn(shapes, method) ? shapes[method as keyof typeof shapes] : undefined;
      if (!shape || args.length > shape.length || !shape.every((test, i) => test(args[i]))) throw new LiveSessionError('Operación no válida en el chat en vivo.');
      return await calls[method as string]!(...args);
    } catch (error) {
      throw sanitizeIpcError(error, faultMessage(error, 'No se pudo completar la operación del chat en vivo.'), { preserveErrorClasses: [LiveSessionError, LiveCopiesError, LiveAgentError, DesignError] });
    }
  });
  return service;
}
