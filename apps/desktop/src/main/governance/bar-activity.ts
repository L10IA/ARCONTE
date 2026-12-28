import { randomUUID } from 'node:crypto';
import type { BrowserWindow } from 'electron';
import MarkdownIt from 'markdown-it';
import type { InboxTurn } from '../../../../../packages/contracts/src/chat-inbox.ts';
import type { ChatWorkSnapshot } from '../../../../../packages/contracts/src/chat-work.ts';
import { conversationForms } from '../../../../../packages/contracts/src/conversation-form.ts';
import type { ChatInboxService } from '../../../../../packages/core/src/chat-inbox-service.ts';
import type { ChatWorkService } from '../../../../../packages/core/src/chat-work-service.ts';
import type { ProjectTurnNotice } from '../../../../../packages/core/src/project-provider-turn.ts';
import { findOutboundPrivateData } from '../../../../../packages/core/src/outbound-privacy.ts';
import { readAcpWorkspaceSources } from '../../../../../packages/storage/src/acp-workspace-store.ts';
import { desktopChannels } from '../../desktop-api.ts';
import { desktopCheckpointAdmission } from '../quota-checkpoint-admission.ts';

/** For Desktop's isolated activity panel only. Never serialize this into the native bar pipe. */
export interface BarActivity {
  id: string;
  source: 'chat' | 'work' | 'project';
  agent: 'codex' | 'claude-code' | 'antigravity' | 'other';
  status: 'running' | 'question' | 'succeeded' | 'failed' | 'cancelled' | 'review';
  projectId: string | null;
  projectLabel?: string;
  threadId?: string;
  workId?: string;
  mode?: 'individual' | 'auto' | 'mentions';
  model?: string;
  text: string;
  canReply: boolean;
  canReview?: boolean;
  updatedAt: string;
}

type Listener = (event: BarActivity | null) => void;
type Reply = 'completed' | 'refused' | 'uncertain';
type Entry = {
  value: BarActivity;
  key: string;
  batch?: string;
  reply?: (text: string) => Promise<Reply>;
  review?: () => Promise<boolean>;
};

const markdown = new MarkdownIt({ html: false, linkify: true });
function safe(value?: string | null, max = 32_000) {
  if (!value || value.length > max || !value.isWellFormed() ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(value) ||
      findOutboundPrivateData([{ source: 'chat', text: value }]).length) return '';
  return value;
}

/** Match Desktop's standalone final text paragraph and validated form fences.
 * Code samples, quoted questions and links must not request a reply. */
function question(text: string) {
  if (!text) return '';
  if (text.includes('arconte-form')) {
    const form = conversationForms(text)[0];
    if (form) return [form.title, form.description, ...form.fields.map(f => f.label)].filter(Boolean).join('\n');
  }
  const body = text.trimEnd();
  if (!body.endsWith('?')) return '';
  const tokens = markdown.parse(body, {});
  const paragraph = tokens.at(-3);
  const children = tokens.at(-2)?.children;
  const only = children?.length === 1 && children[0];
  return paragraph?.type === 'paragraph_open' && paragraph.level === 0 && only && only.type === 'text' &&
    /^¿?[^\n]{1,400}\?$/.test(only.content) && body.endsWith(only.content) &&
    (body.length === only.content.length || body.at(-only.content.length - 1) === '\n') ? only.content : '';
}

/** Session-only. Commands are closures bound to the original turn or action.
 * The panel supplies neither an agent, a project nor a file to operate on. */
export class BarActivityFeed {
  private readonly connectedOnly: boolean;
  constructor(connectedOnly=false) { this.connectedOnly=connectedOnly; }
  get enabled() { return !this.connectedOnly || this.listeners.size>0; }
  private entries: Entry[] = [];
  private readonly listeners = new Set<Listener>();
  private readonly busy = new Set<string>();

  list() { return this.entries.map(row => ({ ...row.value })); }
  subscribe(listener: Listener) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
  private notify(event: BarActivity | null) {
    for (const listener of this.listeners) {
      try { listener(event && { ...event }); } catch { /* A closing panel cannot affect a turn. */ }
    }
  }
  private remove(where: (entry: Entry) => boolean) {
    const remaining = this.entries.filter(row => !where(row));
    if (remaining.length === this.entries.length) return;
    this.entries = remaining;
    this.notify(null);
  }
  clear() { this.remove(() => true); }
  forgetProject(id: string) { this.remove(row => row.value.projectId === id); }

  private record(key: string, event: Omit<BarActivity, 'id' | 'updatedAt' | 'canReply'>,
    commands: Pick<Entry, 'batch' | 'review' | 'reply'> = {}) {
    const previous = this.entries.find(row => row.key === key);
    // A late completion after closing the window or removing a project is not a new task.
    if (!previous && event.status !== 'running') return;
    if (previous?.value.status === event.status && event.status !== 'review') return;
    const value: BarActivity = {
      ...event, id: randomUUID(), updatedAt: new Date().toISOString(),
      canReply: !!commands.reply, ...(commands.review && { canReview: true }),
    };
    this.entries = [{ key, value, ...commands }, ...this.entries.filter(row => row !== previous)].slice(0, 40);
    this.notify(value);
  }

  async reply(id: string, text: string): Promise<Reply> {
    const entry = this.entries.find(row => row.value.id === id);
    if (!entry?.reply || this.busy.has(id) || typeof text !== 'string' || !text.trim() || text.length > 8000) return 'refused';
    this.busy.add(id);
    try {
      if (entry.value.source !== 'project') {
        return await desktopCheckpointAdmission.run(desktopChannels.chatInbox, 'send', () => entry.reply!(text));
      }
      const channel = entry.value.agent === 'codex' ? desktopChannels.codex : desktopChannels.cliAgent;
      return await desktopCheckpointAdmission.run(channel, 'run', () => entry.reply!(text));
    } catch { return 'refused'; }
    finally { this.busy.delete(id); }
  }
  async review(id: string): Promise<boolean> {
    const entry = this.entries.find(row => row.value.id === id);
    if (!entry?.review || this.busy.has(id)) return false;
    this.busy.add(id);
    try {
      return await desktopCheckpointAdmission.run(desktopChannels.chatWork, 'decide', entry.review);
    } catch { return false; }
    finally { this.busy.delete(id); }
  }

  inbox(service: Pick<ChatInboxService, 'replyTo'>, threadId: string, projectId: string | null,
    turn: Readonly<InboxTurn> | null, projectName?: string) {
    if (!this.enabled) return;
    const batch = turn?.groupId || turn?.dispatchId;
    if (!turn || turn.status === 'running') {
      this.remove(row => row.value.threadId === threadId && row.batch !== batch);
    }
    if (!turn || turn.localHelp || turn.imported) return;
    const { dispatchId, model, client, status } = turn;
    const output = safe(status === 'completed' ? turn.output : turn.error);
    const ask = status === 'completed' && question(output);
    this.record('chat:' + dispatchId, {
      source: 'chat', agent: client === 'codex' ? 'codex' : 'claude-code', projectId,
      projectLabel: safe(projectName, 256), threadId, model,
      status: status === 'completed' ? ask ? 'question' : 'succeeded' : status,
      text: ask || output,
    }, {
      batch,
      ...(status === 'completed' && model && output && !conversationForms(output).length && {
        reply: (text: string) => service.replyTo(threadId, projectId, dispatchId, text),
      }),
    });
  }

  work(service: Pick<ChatWorkService, 'reviewFromBar'>, view: ChatWorkSnapshot, projectName: string) {
    if (!this.enabled) return;
    const { projectId, id, jobs } = view;
    const key = 'work:' + id;
    // Only one current proposal can be addressed per project.
    this.remove(row => row.value.source === 'work' && row.value.projectId === projectId && row.key !== key);
    const active = jobs.find(job => job.actions.some(a => a.status === 'reviewing' || a.status === 'running'));
    const owner = jobs.find(job => job.actions.some(a => a.status === 'pending'));
    const action = owner?.actions.find(a => a.status === 'pending');
    const decision = !active && view.status === 'review' && action ? action.id : null;
    const job = active || owner || jobs.find(j => j.status === 'failed') || jobs[0];
    const result = safe(view.error || (decision ? owner?.summary :
      view.status === 'ready' ? jobs.map(j => j.instruction).join('\n\n') :
      jobs.map(j => [j.summary, ...j.actions.map(action => action.result)].filter(Boolean).join('\n')).join('\n\n')));
    const ask = view.status === 'done' && question(result);
    const state = view.status === 'done' ? (ask ? 'question' : 'succeeded') :
      view.status === 'failed' || view.status === 'cancelled' ? view.status :
      decision || view.status === 'ready' ? 'review' : 'running';
    this.record(key, {
      source: 'work', projectId, projectLabel: safe(projectName, 256), status: state, workId: id, mode: view.mode,
      agent: view.status === 'ready' ? view.agent :
        !decision && !active && jobs.some(j => j.agent !== job?.agent) ? 'other' : job?.agent || view.agent,
      model: view.status === 'ready' ? view.models?.[view.agent] :
        !decision && !active && jobs.some(j => j.model !== job?.model) ? undefined : job?.model,
      text: ask || result,
    }, decision ? {
      review: async () => {
        // decide(true) starts the existing native review, never authorizes the action itself.
        await service.reviewFromBar(projectId, id, decision);
        return true;
      },
    } : {});
  }

  project(notice: ProjectTurnNotice) {
    if (!this.enabled) return;
    const { provider, id, status, projectId } = notice;
    const output = status === 'completed' ? safe(notice.output) : '';
    const ask = question(output);
    this.record('project:' + provider + ':' + id, {
      source: 'project', projectId, projectLabel: safe(notice.projectName, 256),
      agent: provider === 'codex' ? 'codex' : provider === 'claude' ? 'claude-code' :
        provider === 'antigravity' || provider === 'gemini' ? 'antigravity' : 'other',
      model: safe(notice.model, 256), text: ask || output,
      status: status === 'completed' ? ask ? 'question' : 'succeeded' :
        status === 'cancelled' || status === 'running' ? status : 'failed',
    }, output && notice.reply && !conversationForms(output).length ? { reply: notice.reply } : {});
  }
}

// Without a linked companion there is no reason to duplicate a transcript.
export const barActivity = new BarActivityFeed(true);

export function projectActivityHost(dataRoot: string, getWindow: () => BrowserWindow | null,
  submit: (request: unknown) => Promise<void>) {
  return {
    observeTurn(notice: ProjectTurnNotice) {
      if (!barActivity.enabled) return;
      const info = readAcpWorkspaceSources(dataRoot).projects.find(item => item.id === notice.projectId);
      if (!info) { barActivity.forgetProject(notice.projectId); return; }
      barActivity.project({ ...notice, projectName: info.name });
    },
    replyHost: {
      bindWindow() {
        const owner = getWindow();
        if (!owner || owner.isDestroyed()) throw new Error();
        const frame = owner.webContents.mainFrame;
        return () => getWindow() === owner && !owner.isDestroyed() && !owner.webContents.isDestroyed() &&
          frame === owner.webContents.mainFrame;
      },
      submit,
    },
  };
}
