import { checkModelEffort } from '../../contracts/src/model-effort.ts';
import { setTimeout as delay } from 'node:timers/promises';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ChatInboxApi, InboxMessage, InboxRequest, InboxTurn } from '../../contracts/src/chat-inbox.ts';
import type { StoreSecretCipher } from '../../storage/src/store-security.ts';
import { assertPlainDirectory } from '../../storage/src/acp-workspace-store.ts';
import { ChatWorkError, checkChatPrivacy, type ChatProject, type ChatWorkTurn } from './chat-work-service.ts';
import { readWorkSource, WorkEffectError } from './chat-work-effects.ts';
import { sealWorkflowRoot } from './workflow-project-root.ts';
import { defaultModelFor } from './team-execution-verdicts.ts';
import { localChatHelp } from './chat-local-help.ts';
import { arconteContext } from '../../contracts/src/chat-mentions.ts';
import { isArithmeticQuestion } from './chat-context-selection.ts';
import { QuotaOperationTracker, workItem, type QuotaWorkParticipant } from './quota-work.ts';
import type { WorkQueueService } from './work-queue-service.ts';
import {
  clean, InboxError, InboxStore, type LocalThread, validId, validMessage, validMembers, validModel, validProject, view,
} from './chat-inbox-store.ts';

interface InboxRuntime {
  /** Main-only observation after committing a turn. Never enables a dispatch. */
  observe?(threadId: string, projectId: string | null, turn: Readonly<InboxTurn> | null): void;
  dataRoot: string;
  cipher: StoreSecretCipher;
  queue: Pick<WorkQueueService, 'acquireLease' | 'assertActiveLease' | 'releaseLease' | 'renewLease'>;
  admission(): () => void;
  project(id: string): ChatProject;
  execute(turn: ChatWorkTurn, standalone: boolean): Promise<string>;
}

const changed = () => new InboxError('La conversación o su proyecto cambiaron. Abre el historial para revisar el destino.');
const now = () => new Date().toISOString();
const title = (text: string) => text.trim().replace(/\s+/g, ' ').slice(0, 96).toWellFormed();
const seal = (identity: string) => createHash('sha256').update(identity).digest('hex');
const agent = (client: InboxRequest['client']) => client === 'codex' ? 'codex' : 'claude-code';
const busy = () => new InboxError('Espera a que termine el mensaje o cancélalo antes de cambiar la conversación.');

// When the last reply alone exceeds the window, retain complete matching lines
// instead of dropping the conversation. Do not summarize or revisit old attachments.
function excerpt(output: string, question: string) {
  const terms = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}_-]{4,}/gu) ?? [];
  const wanted = new Set(terms(question).filter(t => !/^(?:para|este|esta|como|sobre|esto|that|this|from|with|what)$/.test(t)));
  const lines = output.split(/\r?\n/).map((line, i) => ({
    line, i, score: new Set(terms(line).filter(word => wanted.has(word))).size,
  })).filter(row => row.score && row.line.length <= 1000);
  const best = lines.sort((a,b) => b.score - a.score || a.i - b.i).slice(0,3).sort((a,b) => a.i - b.i);
  if (!best.length) return '';
  return '[Extractos de la respuesta anterior, contexto incompleto]\n' + best.map(row => row.line).join('\n…\n');
}

// Rebuild context from local, successful turns only. Never reopen a native session or old attachment.
function recent(question: string, thread?: LocalThread) {
  const rows: InboxMessage[] = [];
  if (!thread) return rows;
  const latestGroup = thread.turns.at(-1)?.groupId;
  for (let i = thread.turns.length - 1; i >= thread.contextStart; i--) {
    if (rows.length >= 4 && (!latestGroup || thread.turns[i]!.groupId !== latestGroup)) break;
    const t = thread.turns[i]!;
    if (t.imported || t.localHelp || t.status !== 'completed') continue;
    const row = { client: t.client, ...(t.model && {model:t.model}), text: t.text, output: t.output };
    if (Buffer.byteLength(JSON.stringify([row, ...rows])) > 12 * 1024) {
      if (rows.length) break;
      const output = excerpt(t.output, question);
      if (output && Buffer.byteLength(JSON.stringify([{ ...row, output }])) <= 12 * 1024) {
        checkChatPrivacy(t.text, t.output);
        rows.push({ ...row, output });
      }
      break;
    }
    checkChatPrivacy(t.text, t.output);
    rows.unshift(row);
  }
  return rows;
}

function validate(input: InboxRequest) {
  if (input?.members!==undefined && !validMembers(input.members)) throw new InboxError('Elige hasta seis modelos distintos.');
  if (!input || !validId(input.id) || !validId(input.dispatchId) || !validProject(input.projectId) ||
      !['codex','claude'].includes(input.client) || !clean(input.text, 8000) ||
      (input.model !== undefined && input.model !== '' && !validModel(input.model))) {
    throw new InboxError('Revisa el cliente, el modelo y el mensaje de hasta 8.000 caracteres.');
  }
  if (input.file !== undefined && input.file !== '' && (!input.projectId || !clean(input.file, 512))) {
    throw new InboxError('Para adjuntar un archivo, elige un proyecto y una ruta relativa válida.');
  }
  checkChatPrivacy(input.text, input.file ?? '');
}

export function scratch(dataRoot: string) {
  assertPlainDirectory(dataRoot);
  const root = mkdtempSync(join(dataRoot, 'inbox-turn-'));
  const binding = sealWorkflowRoot(root);
  return {
    project: { id: randomUUID(), name: 'Chat sin proyecto', root },
    verify() {
      binding.verify();
      if (readdirSync(root).length) throw changed();
    },
    async close() {
      // Only remove the original, empty leaf. Never follow or delete unrecognised content.
      for (const ms of [0, 80, 240, 600]) {
        if (ms) await delay(ms);
        binding.verify();
        try { rmdirSync(root); return; }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EBUSY' || ms===600) throw error;
        }
      }
    },
  };
}

export class ChatInboxService implements ChatInboxApi, QuotaWorkParticipant {
  private readonly store: InboxStore;
  private readonly runtime: InboxRuntime;
  private readonly active = new Map<string, AbortController>();
  private readonly tracker = new QuotaOperationTracker();

  constructor(runtime: InboxRuntime) {
    this.runtime = runtime;
    this.store = new InboxStore(runtime.dataRoot, runtime.cipher);
  }

  private bind(projectId: string | null) {
    if (projectId === null) return null;
    try {
      const project = { ...this.runtime.project(projectId) };
      if (project.id !== projectId || !clean(project.name, 256)) throw changed();
      const binding = sealWorkflowRoot(project.root);
      return {
        project, seal: seal(binding.identity),
        verify: () => {
          const actual = this.runtime.project(projectId);
          if (actual.id !== projectId || actual.name !== project.name || actual.root !== project.root) throw changed();
          binding.verify();
        },
      };
    } catch { throw changed(); }
  }

  async list() {
    return this.store.read().map(view);
  }

  async favorite(id: string, enabled: boolean) {
    if (!validId(id) || typeof enabled !== 'boolean') throw changed();
    if (this.active.has(id)) throw busy();
    const thread = this.store.read().find(row => row.id === id);
    if (!thread) throw changed();
    const next = { ...thread, favorite: enabled };
    this.store.put(next);
    return view(next);
  }

  async move(id: string, projectId: string | null) {
    if (!validId(id) || !validProject(projectId)) throw changed();
    if (this.active.has(id)) throw busy();
    const thread = this.store.read().find(row => row.id === id);
    if (!thread) throw changed();
    const projectSeal = this.bind(projectId)?.seal ?? null;
    if (projectId === thread.projectId && projectSeal === thread.projectSeal) return view(thread);
    const next = { ...thread, projectId, projectSeal, contextStart: thread.turns.length, updatedAt: now() };
    delete next.lastTextGrant;
    this.store.put(next);
    this.notify(next, null);
    return view(next);
  }

  async importThread(id: string, projectId: string | null, turns: InboxMessage[]) {
    if (!validId(id) || !validProject(projectId) || this.store.read().some(row => row.id === id)) throw changed();
    if (!Array.isArray(turns) || turns.length < 1 || turns.length > 20) {
      throw new InboxError('Copia entre uno y veinte intercambios completos.');
    }
    const projectSeal = this.bind(projectId)?.seal ?? null;
    const updatedAt = now();
    const copies = Array.from(turns, (row): InboxTurn => {
      if (!validMessage(row) || !row.output.trim()) {
        throw new InboxError('La copia requiere mensajes completos de hasta 8.000 caracteres y respuestas de hasta 32.000.');
      }
      checkChatPrivacy(row.text, row.output);
      return { text: row.text, output: row.output, client: row.client, dispatchId: randomUUID(),
        createdAt: updatedAt, status: 'completed', imported: true };
    });
    const thread = { id, title: title(copies[0]!.text), projectId, projectSeal, updatedAt, turns: copies, contextStart: copies.length };
    this.store.put(thread);
    return view(thread);
  }

  private notify(thread: LocalThread, turn: InboxTurn | null) {
    try { this.runtime.observe?.(thread.id, thread.projectId, turn && structuredClone(turn)); }
    catch { /* A notification must never affect persistence or delivery. */ }
  }

  /** A companion can answer a current turn. It cannot select a recipient,
   * attach files, broaden the audience, or resume a thread that has moved. */
  async replyTo(id: string, projectId: string | null, turnId: string, text: string) {
    let crossed = false;
    try {
      const thread = this.store.read().find(row => row.id === id);
      const last = thread?.turns.at(-1);
      const source = thread?.turns.find(row => row.dispatchId === turnId);
      if (!thread || !last || !source || thread.projectId !== projectId || this.active.has(id) ||
          thread.turns.indexOf(source) < thread.contextStart || source.status !== 'completed' ||
          source.imported || source.localHelp || !source.model ||
          (source !== last && (!source.groupId || source.groupId !== last.groupId)) ||
          !clean(text, 8000) || /^\s*[@/]/.test(text) || localChatHelp(text)) return 'refused' as const;
      const dispatchId = randomUUID();
      const sent = await this.dispatch({
        id, projectId, dispatchId, text, client: source.client, model: source.model,
        ...(source.effort && { effort: source.effort }),
      }, () => { crossed = true; });
      if (crossed && sent.turns.some(t => t.dispatchId === dispatchId && t.status === 'completed')) return 'completed' as const;
    } catch { /* Never relay an exception, an account label or a path to the companion. */ }
    return crossed ? 'uncertain' as const : 'refused' as const;
  }

  async send(request: InboxRequest) { return this.dispatch(request); }

  private async dispatch(request: InboxRequest, sentNotice?: () => void) {
    validate(request);
    const input = { ...request };
    const { id, dispatchId, projectId, text, client, file } = input;
    const model = input.model || defaultModelFor(agent(client));
    const all = /^@all(?:\s|$)/i.test(text);
    const question = all ? text.slice(4).trim() : text;
    const members = input.members?.map(p=>({client:p.client,model:p.model}));
    if (all && (!question || !members || members.length < 2 || input.effort)) {
      throw new InboxError('Añade al menos dos modelos al grupo y escribe una pregunta después de @all.');
    }
    const recipients = all ? members! : [{client,model}];
    const effort = checkModelEffort(client, model, input.effort);
    const threads = this.store.read();
    const previous = threads.find(t => t.id === id);
    const duplicate = threads.find(t => t.turns.some(turn => turn.dispatchId === dispatchId));
    if (duplicate) {
      const row = duplicate.turns.find(t => t.dispatchId === dispatchId)!;
      if (duplicate !== previous || duplicate.projectId !== projectId || row.imported ||
          (all ? row.groupId!==dispatchId || JSON.stringify(duplicate.turns.filter(t=>t.groupId===dispatchId)
            .map(t=>({client:t.client,model:t.model})))!==JSON.stringify(recipients) : !!row.groupId || row.client!==client || row.model!==model) ||
          row.effort !== effort || row.text !== text || row.file !== (file || undefined)) throw changed();
      return view(duplicate);
    }
    if (this.active.has(id)) throw busy();
    const admission = this.runtime.admission();
    admission();
    const bound = this.bind(projectId);
    const projectSeal = bound?.seal ?? null;
    if (previous && (previous.projectId !== projectId || previous.projectSeal !== projectSeal)) throw changed();
    const help = !file && localChatHelp(text);
    const source = file && bound ? readWorkSource(bound.project.root, file) : null;
    const conversation = help ? [] : recent(text, previous);
    const context = help ? '' : JSON.stringify({
      conversation,
      ...(source && { document: { name: file, text: source.content } }),
    });
    const turns: InboxTurn[] = recipients.map(({client,model},index)=>({
      dispatchId:index===0 ? dispatchId : randomUUID(), text, output:help||'', client, model,
      status:help?'completed':'running', createdAt:now(), ...(all && {groupId:dispatchId}),
      ...(help && {localHelp:true}), ...(effort && {effort}), ...(file && {file}),
    }));
    const roster=members ?? previous?.members;
    let thread: LocalThread = {id,projectId,projectSeal,contextStart:previous?.contextStart ?? 0,
      ...(roster && {members:roster}), ...(previous?.favorite && {favorite:true}),
      title:previous?.title ?? title(question),updatedAt:now(),turns:[...(previous?.turns ?? []),...turns]};
    this.store.put(thread);
    if (help) { this.notify(thread, null); return view(thread); }
    const controller = new AbortController();
    this.active.set(id,controller);
    for (const turn of turns) this.notify(thread, turn);
    let release: (()=>void)|undefined;
    let temp: ReturnType<typeof scratch>|undefined;
    const persist = (result:InboxTurn, grant?:string) => {
      const next = {...thread,updatedAt:now(), turns:thread.turns.map(t=>t.dispatchId===result.dispatchId ? result : t),
        ...(grant && result.status==='completed' && {lastTextGrant:grant})};
      this.store.put(next);
      thread=next;
    };
    try {
      const target = bound ?? (temp = scratch(this.runtime.dataRoot));
      const { project } = target;
      const { queue } = this.runtime;
      const ttlMs = 15000;
      let lease = queue.acquireLease({ workspaceId: project.id, projectRoot: project.root, agentId: 'desktop:chat-inbox',
        runId: randomUUID(), ttlMs });
      const heartbeat = setInterval(() => {
        try { lease = queue.renewLease(lease, ttlMs); }
        catch { clearInterval(heartbeat); controller.abort(); }
      }, ttlMs / 3);
      heartbeat.unref();
      release = () => {
        clearInterval(heartbeat);
        try { queue.releaseLease(lease); } catch { /* The lease may already have expired. */ }
      };
      // One project lease, identical frozen history, distinct authorizations and receipts.
      const results = await Promise.allSettled(turns.map(async turn=>{
        const {client,dispatchId}=turn;
        const model = turn.model!;
        const operation = workItem('chat-inbox',dispatchId,'running',{provider:agent(client),model,...(projectId&&{projectId})});
        return this.tracker.run(operation,async signal=>{
          let sent=false;
          const result={...turn};
          let approvedTextGrant:string|undefined;
          try {
            const verify = () => {
              signal.throwIfAborted();
              admission();
              queue.assertActiveLease(lease);
              target.verify();
              source?.verify();
              if (this.store.read().find(t => t.id === id) !== thread) throw changed();
            };
            verify();
            const item: ChatWorkTurn['item'] = { id: randomUUID(), agent: agent(client), model, ...(effort && { effort }),
              status: 'waiting', instruction: question, actions: [] };
            const output = await this.runtime.execute({
              project, signal, context, verify,
              ...(!source && !all && { textConsent: {
                mode: 'direct', history: conversation.length > 0, previousGrant: previous?.lastTextGrant,
                remember: (grantId: string) => { approvedTextGrant = grantId; },
              } }),
              item, conversation: true,
              // Avoid repeating the app tour for each group member or for simple arithmetic.
              prompt: (all || isArithmeticQuestion(question)
                ? 'ARCONTE · Solo lees el texto recibido.' : arconteContext) + ' No simules acciones. ' +
                'Sé breve en preguntas sencillas salvo que pidan detalle.\n\n' + question,
              ready: async processSignal => { processSignal.throwIfAborted(); verify(); },
              sending: () => { verify(); if (sent) throw changed(); sent = true; sentNotice?.(); },
            }, !bound);
            verify();
            if (!sent || !clean(output, 32000)) throw new InboxError('No se pudo confirmar una respuesta de hasta 32.000 caracteres.');
            checkChatPrivacy(output);
            if (item.efficiency) result.efficiency = item.efficiency;
            result.output = output;
            result.status = 'completed';
          } catch (error) {
            operation.outcome = 'unconfirmed';
            result.status = signal.aborted ? 'cancelled' : 'failed';
            if (all && !sent) result.notSent = true;
            result.error = sent ? 'El mensaje pudo llegar al agente. No se confirmó el resultado. Revisa el historial antes de repetirlo.'
              : signal.aborted ? 'Se canceló el envío.'
              : error instanceof ChatWorkError || error instanceof InboxError || error instanceof WorkEffectError ? error.message
              : !release ? 'No se pudo reservar la carpeta para el chat. Revisa si hay otro trabajo en curso.'
              : 'No se pudo enviar. Revisa el cliente, el modelo y los archivos seleccionados.';
          }
          persist(result,approvedTextGrant);
        },controller.signal);
      }));
      if (results.some(r=>r.status==='rejected')) throw changed();
    } catch {
      for (const turn of thread.turns.filter(t=>t.status==='running')) {
        persist({...turn,status:controller.signal.aborted?'cancelled':'failed',...(!release && all && {notSent:true as const}),
          error:release ? 'No se confirmó el resultado. Revisa el historial antes de repetir.' :
            'No se pudo reservar la carpeta para el chat. Revisa si hay otro trabajo en curso.'});
      }
    } finally {
      try {await temp?.close();} catch {
        const last=thread.turns.at(-1)!;
        persist({...last,error:last.error??'No se pudo retirar la carpeta temporal.'});
      } finally {
        release?.();
        this.active.delete(id);
        // Keep replies unavailable until every participant has settled and
        // the lease is released. A partial group must not start a new turn.
        for (const turn of thread.turns.slice(-turns.length)) {
          this.notify(thread, turn.status === 'running' ? null : turn);
        }
      }
    }
    return view(thread);
  }

  async cancel(id: string) {
    if (!validId(id)) throw changed();
    this.active.get(id)?.abort();
  }

  trackExtensionReview(provider:'codex'|'claude-code', model:string, operation:(signal: AbortSignal)=>Promise<string>) {
    return this.tracker.run(workItem('extension-review',randomUUID(),'running',{provider,model}),operation);
  }
  get hasActiveWork() { return this.active.size > 0 || this.tracker.collectQuotaWork().length>0; }
  activeQuotaProviders() { return this.tracker.activeQuotaProviders(); }
  collectQuotaWork() { return this.tracker.collectQuotaWork(); }
  stopQuotaWork() { return this.tracker.stopQuotaWork(); }
}
