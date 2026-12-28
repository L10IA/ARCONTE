import { randomUUID } from 'node:crypto';
import type { EventEmitter } from 'node:events';
import type { Readable, Writable } from 'node:stream';
import type { SystemBarDestination } from '../../../../packages/contracts/src/system-bar.ts';
import type { AgentEvent } from '../../../../packages/contracts/src/event.ts';

// The native child has no credential, URL, IPC method or grant to reuse.
// Only the inherited streams of the launched process carry these messages.
const destinations = new Set<string>(['home', 'chat', 'projects', 'lienzo', 'forge', 'tasks']);
const statuses = new Set(['succeeded', 'failed', 'interrupted', 'cancelled', 'waiting-input', 'waiting-quota']);
type Choice = 'review' | 'deny';
type Pending = { id: string; finish: (answer: Choice) => void };
type CenterHooks = { connect(): void; open(ref?:string): void; disconnect(): void };
export type BarSignal = {
  agent: string;
  status: 'question' | 'review' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'permission' | 'idle';
  pending: number;
  ref?: string;
};
const reference = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

export class SystemBarSession {
  private pending?: Pending;
  private buffer = '';
  private ready = false;
  private centerReady = false;
  private managed=false;
  private center?: CenterHooks;
  private closed = false;
  private readonly write: (line: string) => boolean;
  private readonly navigate: (destination: SystemBarDestination) => void;
  private readonly focus: () => void;
  private readonly lifecycle?: { ready(): void; close(): void };
  constructor(write: (line: string) => boolean, navigate: (destination: SystemBarDestination) => void, focus: () => void,
    lifecycle?: { ready(): void; close(): void }) {
    this.lifecycle = lifecycle;
    this.write = write;
    this.navigate = navigate;
    this.focus = focus;
  }

  private send(data: object) {
    if (!this.ready || this.closed) return false;
    try { if (this.write(JSON.stringify(data) + '\n')) return true; } catch { /* disconnected */ }
    this.close();
    return false;
  }

  receive(chunk: string) {
    if (this.closed) return;
    this.buffer += chunk;
    if (this.buffer.length > 4096) return this.close();
    let newline: number;
    while ((newline = this.buffer.indexOf('\n')) !== -1) {
      const command = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      if (command === 'ready' && !this.ready) {
        this.ready = true;
        if (this.send({ kind: 'online' })) this.lifecycle?.ready();
      } else if (this.ready && command === 'center-v1' && !this.centerReady && this.center) {
        this.centerReady = true;
        this.center.connect();
      } else if (this.centerReady && command==='push-v1' && !this.managed) {
        this.managed=this.send({kind:'push-managed'});
      } else if (this.managed && command==='notification-settings') {
        this.navigate('notification-settings');
      } else if (this.centerReady && command === 'inbox') {
        this.center?.open();
      } else if (this.centerReady && command.startsWith('inbox ') && reference.test(command.slice(6))) {
        this.center?.open(command.slice(6));
      } else if (this.ready && destinations.has(command)) {
        this.navigate(command as SystemBarDestination);
      } else if (this.pending && command === 'review ' + this.pending.id) {
        this.pending.finish('review');
        this.focus();
      } else if (this.pending && command === 'deny ' + this.pending.id) {
        this.pending.finish('deny');
      }
    }
  }

  event(event: AgentEvent) {
    if (event.type !== 'run.status' || !statuses.has(event.status)) return;
    if (this.centerReady && event.runId.startsWith('desktop:')) return;
    // Never send prompt, title, account, paths, output or raw event data.
    this.send({ kind: 'status', status: event.status, project: event.runId.startsWith('desktop:') });
  }

  // A background request may be denied here. "Review" only opens the existing
  // trusted dialog, which remains the sole route to any grant.
  review(agent: string, signal: AbortSignal, onForeground: (resume: () => void) => () => void): Promise<Choice> {
    if (signal.aborted) return Promise.resolve('deny');
    if (!this.ready || this.closed || this.pending) return Promise.resolve('review');
    return new Promise(resolve => {
      const id = randomUUID();
      let detach = () => {};
      const abort = () => finish('deny');
      const timer = setTimeout(() => finish('review'), 20_000);
      const finish = (answer: Choice) => {
        if (this.pending?.id !== id) return;
        this.pending = undefined;
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        detach();
        this.send({ kind: 'resolved', id });
        resolve(signal.aborted ? 'deny' : answer);
      };
      this.pending = { id, finish };
      signal.addEventListener('abort', abort, { once: true });
      detach = onForeground(() => finish('review'));
      if (this.pending?.id === id) this.send({ kind: 'permission', id, agent });
    });
  }

  get managesPush() { return !this.centerReady || this.managed || this.closed; }
  get connected() { return this.ready && !this.closed; }
  bindCenter(center: CenterHooks) { this.center = center; }
  attention({ agent, status, pending, ref }: BarSignal) {
    if (!this.centerReady) return;
    const safe = ['codex', 'claude-code', 'antigravity'].includes(agent) ? agent : 'other';
    if (!['question','review','running','succeeded','failed','cancelled','permission','idle'].includes(status)) return;
    if (!Number.isInteger(pending)) return;
    this.send({ kind:'attention', agent:safe, status, pending: Math.min(99, Math.max(0, pending)),
      ...(ref && reference.test(ref) && {ref}) });
  }
  get disconnected() { return this.closed; }
  syncTheme() { this.send({ kind: 'theme' }); }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.ready = false;
    this.buffer = '';
    this.pending?.finish('review');
    if (this.centerReady) this.center?.disconnect();
    this.centerReady = false;
    this.center = undefined;
    this.lifecycle?.close();
  }
}

// A second process can exit immediately when Windows already runs a standalone
// bar. Only a handshake on this child's private pipes establishes ownership.
export function connectSystemBar(
  child: EventEmitter & { stdin: Writable; stdout: Readable },
  navigate: (destination: SystemBarDestination) => void,
  focus: () => void,
  timeoutMs = 5000,
) {
  let settle!: () => void;
  const startup = new Promise<void>(resolve => { settle = resolve; });
  const finish = () => { clearTimeout(timer); settle(); };
  const session = new SystemBarSession(line => {
    if (!child.stdin.writable || child.stdin.writableLength > 8192) return false;
    child.stdin.write(line);
    return true;
  }, navigate, focus, {
    ready: finish,
    close() {
      finish();
      // The native companion exits on EOF. Never signal a singleton by name.
      child.stdin.destroy();
      child.stdout.destroy();
    },
  });
  const disconnect = () => session.close();
  const timer = setTimeout(disconnect, timeoutMs);
  child.stdin.once('error', disconnect);
  child.stdout.once('error', disconnect);
  child.stdin.once('close', disconnect);
  child.stdout.once('close', disconnect);
  child.stdout.once('end', disconnect);
  child.once('exit', disconnect);
  child.once('error', disconnect);
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => session.receive(chunk));
  return { session, startup };
}
