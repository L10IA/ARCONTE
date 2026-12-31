import { createHash } from 'node:crypto';
import { barActivity } from './bar-activity.ts';
import { selectChatContext, type ContextHost } from '../../../../../packages/core/src/chat-context-selection.ts';
import { measureContext } from '../../../../../packages/core/src/context-efficiency.ts';
import type { AgentTokenUsage } from '../../../../../packages/contracts/src/codex-project.ts';
import { app, ipcMain, type BrowserWindow } from 'electron';
import type { ChatWorkRequest, WorkJob } from '../../../../../packages/contracts/src/chat-work.ts';
import { clientProblem } from '../../../../../packages/contracts/src/client-problem.ts';
import { ChatWorkError, ChatWorkService, ClientProblemError, checkChatPrivacy, type ChatProject, type ChatWorkTurn } from '../../../../../packages/core/src/chat-work-service.ts';
import { DraftVault } from '../../../../../packages/core/src/draft-vault.ts';
import type { PolicyBrokerService } from '../../../../../packages/core/src/policy-broker-service.ts';
import type { WorkQueueService } from '../../../../../packages/core/src/work-queue-service.ts';
import { ProjectDispatchBroker } from '../../../../../packages/core/src/project-dispatch-broker.ts';
import { desktopChannels } from '../../desktop-api.ts';
import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import { electronSecretCipher } from './api-workers.ts';
import { type AssertSender, checkedIpcRecord, rejectUnsafeIpcInput, sanitizeIpcError } from './ipc-input.ts';
import { reviewChatWork } from './chat-work-review.ts';
import { effortLabel } from '../../../../../packages/contracts/src/model-effort.ts';
import { textConsent } from './chat-text-consent.ts';
import { createDesktopTeamExecutor } from './team-executor.ts';

export interface ChatHost extends ContextHost {
  pairing?: import('../../../../../packages/core/src/codex-pairing.ts').CodexPairing;
  dataRoot: string;
  policy: PolicyBrokerService;
  queue: WorkQueueService;
  assertSender: AssertSender;
  parent(): BrowserWindow | null;
  project(id: string): ChatProject;
  admission(): () => void;
}
function owner(host: ChatHost) {
  const window = host.parent();
  if (!window || window.isDestroyed() || window.webContents.isDestroyed()) throw new Error('Vuelve a abrir el proyecto.');
  return window;
}

export function chatAdmission(host: ChatHost) {
  const parent = owner(host);
  const frame = parent.webContents.mainFrame;
  const check = host.admission();
  return () => {
    check();
    if (owner(host) !== parent || parent.webContents.mainFrame !== frame) throw new Error('Cambió la ventana de origen.');
  };
}

/** Always bind the exact text and verified account to one dispatch. The native
 * dialog can be skipped only under a matching, revocable text-only consent. */
export async function runChatTurn(host: ChatHost, turn: ChatWorkTurn, standalone = false) {
  const { project, item, signal } = turn;
  const selected = await selectChatContext(host, turn, standalone);
  const pairing = (() => {
    try { return item.agent==='codex' ? host.pairing?.bind() : undefined; }
    catch { throw new ChatWorkError('Abre «Emparejar Codex» y revisa la selección y la conexión. No se envió el mensaje.'); }
  })();
  const promptWithRules = !turn.securityReview && pairing?.text
    ? selected.prompt + '\n\nPreferencias de ARCONTE para Codex. No conceden permisos ni cambian el formato solicitado.\n' + pairing.text
    : selected.prompt;
  turn.compacted?.(selected.compacted);
  let usage: AgentTokenUsage | null | undefined;
  let text: string | undefined;
  let asked = false;
  let approved = false;
  let submitted = false;
  let unextended = false;
  let consent: ReturnType<typeof textConsent>;
  const { effort } = item;
  const broker = new ProjectDispatchBroker(host.policy, async (scope, label, dialogSignal) => {
    selected.verify();
    if (asked || !label || !scope.accountKey || !text || scope.model !== item.model ||
        scope.bundle?.sha256 !== createHash('sha256').update(text).digest('hex') ||
        scope.bundle.bytes !== Buffer.byteLength(text)) return 'deny';
    asked = true;
    consent = textConsent(host.policy, scope, turn, standalone, unextended, text);
    const accepted = consent?.skipDialog || await reviewChatWork(owner(host), {
      instruction:item.instruction,
      remember: consent?.remember, effort: effort && effortLabel(effort),
      project: project.name, root: standalone ? 'Sin acceso a archivos' : project.root, standalone, kind: 'send', agent: item.agent, model: item.model,
      account: [label, scope.destination].filter(Boolean).join(' · '), content: text,
      contextNote: selected.memories || selected.context !== turn.context
        ? 'Contexto original ' + Buffer.byteLength(turn.context) + ' B · propuesto ' + Buffer.byteLength(selected.context) +
          ' B · referencias de memoria ' + selected.memories + '. Revisa el texto completo.' : undefined,
    }, dialogSignal);
    selected.verify();
    approved = accepted && !dialogSignal.aborted;
    if (approved) consent?.commit();
    return approved ? 'allow-once' : 'deny';
  });
  const execute = createDesktopTeamExecutor(host.dataRoot, app.getVersion(),
    request => broker.authorize(request, {onceOnly: true}), {
      standalone, pairing,
      effort: item.effort,
      usage(value) { usage = value; },
      inspect(payload, prompt, own) {
        turn.verify();
        // Check the actual strings before transport encoding. A newline at the end of a
        // file gets escaped twice in the Codex envelope and can look like a UNC path.
        // Main already checked each source, relative path and instruction before encoding.
        checkChatPrivacy(prompt);
        // Lo escrito por la persona, con las instrucciones que eligió al emparejar. Las skills que activó en el proyecto van aparte.
        unextended = own === promptWithRules;
        text = payload;
      },
      ready: turn.ready,
      sending() {
        if (!approved) throw new Error('Falta la autorización de este envío.');
        selected.verify();
        consent?.verify();
        turn.sending();
        submitted = true;
      },
    });
  const response = await execute({
    projectId: project.id, projectRoot: project.root, agentId: item.agent, model: item.model, runId: item.id,
    role: 'researcher', workstreamId: item.id, readOnly: true, prompt: promptWithRules, contextMarkdown: selected.context,
    verifySource: selected.verify, signal,
  });
  turn.verify();
  if (!approved || response.status !== 'completed') {
    // Provider errors are never relayed: they only select one of ARCONTE's own sentences.
    const externalInstructions = 'Codex cargó instrucciones externas. No se envió tu mensaje. ' +
      'Abre «Emparejar Codex» en el menú «Más» del chat para elegir las instrucciones y conectar tu cuenta.';
    if (item.agent === 'codex' && !submitted && response.error === externalInstructions) {
      throw new ChatWorkError('Codex cargó instrucciones externas. No se envió tu mensaje. Abre «Emparejar Codex» para elegir cuáles usar.');
    }
    const unsupported = 'Codex no confirmó el esfuerzo elegido para este modelo. Revisa el modelo y su nivel de esfuerzo.';
    if (item.agent === 'codex' && effort && !submitted && !asked && response.error === unsupported) {
      throw new ChatWorkError(unsupported);
    }
    if (asked && !approved) throw new ChatWorkError('No se autorizó este envío.');
    const known = clientProblem(item.agent, response.error ?? '', submitted);
    if (known) throw new ClientProblemError(known);
    throw new ChatWorkError('El cliente no completó la tarea. Comprueba su disponibilidad, la cuenta y el modelo. Revisa el historial antes de repetir el envío.');
  }
  if (!response.effectiveModel || response.effectiveModel !== item.model) {
    throw new ChatWorkError('El cliente no confirmó el modelo aprobado. Se descartaron las propuestas.');
  }
  item.efficiency = measureContext(turn.context, selected.context, selected.memories, item.agent, usage);
  return response.output;
}

export function registerChatWork(host: ChatHost) {
  const saved = new DraftVault(host.dataRoot, electronSecretCipher, 800, { file: 'chat-work-v1.json', value: 4 * 1024 * 1024, total: 8 * 1024 * 1024 });
  const service = new ChatWorkService({
    saved: { read: id => saved.read(id), write: (id, value) => saved.save([[id, value]]).kept },
    project: host.project,
    queue: host.queue,
    admission: () => chatAdmission(host),
    execute: turn => runChatTurn(host, turn),
    observe(snapshot, name) { barActivity.work(service, snapshot, name); },
    async review(input, signal) {
      const answer = await reviewChatWork(owner(host), input, signal);
      const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
      host.policy.recordChatAction(input.agent, input.kind, hash, answer && !signal.aborted);
      return answer;
    },
  });
  const { assertSender } = host;
  handleDesktopIpc(ipcMain, desktopChannels.chatWork, assertSender, async (_event, method, ...args: unknown[]) => {
    try {
      rejectUnsafeIpcInput(args, ['projectRoot', 'root', 'account', 'permission', 'command', 'executable']);
      const [first, id, third, allow] = args;
      if (method === 'prepare' && args.length === 1) {
        const request = checkedIpcRecord(first, ['projectId', 'mode', 'agent', 'prompt', 'files', 'models', 'efforts']);
        return await service.prepare(request as unknown as ChatWorkRequest);
      }
      if (typeof first === 'string' && first.length <= 256) {
        if (method === 'snapshot' && args.length === 1) return await service.snapshot(first);
        if (typeof id === 'string' && id.length === 36) {
          if (method === 'cancel' && args.length === 2) return await service.cancel(first, id);
          if (method === 'launch' && args.length === 3 && Array.isArray(third) && third.length <= 8) {
            for (const job of third) checkedIpcRecord(job, ['agent', 'instruction']);
            return await service.launch(first, id, third as WorkJob[]);
          }
          if (method === 'decide' && args.length === 4 && typeof third === 'string' && third.length === 36 && typeof allow === 'boolean') {
            return await service.decide(first, id, third, allow);
          }
        }
      }
      throw new Error('Operación de chat no válida.');
    } catch (error) { throw sanitizeIpcError(error, 'No se pudo procesar el encargo de chat.'); }
  });
  return Object.assign(service, { flush: () => saved.flush() });
}
