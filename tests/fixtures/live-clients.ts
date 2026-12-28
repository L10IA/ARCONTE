import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import type { LiveAgent, LiveAgentEvent, LiveAgentOptions } from '../../packages/agents/src/live-agent.ts';
import type { LiveProvider, LiveUsage } from '../../packages/contracts/src/live-chat.ts';
import type { LiveChatServiceOptions } from '../../packages/core/src/live-chat-service.ts';

/**
 * Clientes simulados del chat en vivo para probar la aplicación entera. Solo falta el modelo: editan archivos de verdad
 * en su copia, piden permisos y llegan a LIENZO por el relevo de ARCONTE, como los reales.
 */

/** Lo que un agente hace en un turno. Cada prueba escribe el suyo. */
export interface Player {
  readonly folder: string;
  /** Lo que la persona le escribió a mitad de este turno. */
  readonly heard: string[];
  say(text: string): void;
  read(path: string): string;
  write(path: string, text: string): void;
  swap(path: string, from: string, to: string): void;
  /** Pide ejecutar una orden, o usar una herramienta que no es de ARCONTE, y espera la respuesta. */
  run(title: string, action?: 'command' | 'tool'): Promise<boolean>;
  /** Usa una herramienta de ARCONTE y devuelve su texto. */
  tool(name: string, input?: object): Promise<string>;
  /** Lo que su cliente dice que lleva gastado desde la última vez. */
  spends(usage: LiveUsage): void;
  /** Espera a que la prueba dé esta señal. */
  until(signal: string): Promise<void>;
  /** Se queda sin cuota: el turno acaba ahí, con lo que haya hecho en su copia. */
  spent(message: string, minutes: number): void;
}
export type Play = (agent: Player, text: string) => unknown;
export interface Stage { plays: Partial<Record<LiveProvider, Play>>; signals: Set<string>; sent: [LiveProvider, string][] }

/** Lo comparten la prueba, por `app.evaluate`, y los agentes, que corren en el proceso principal. */
export const stage = (): Stage => (globalThis as { liveStage?: Stage }).liveStage ??= { plays: {}, signals: new Set(), sent: [] };

class Tools {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly waiting = new Map<number, (reply: { result?: { content: { text?: string }[] }; error?: { message: string } }) => void>();
  private last = 0;
  constructor({ command, args, env }: NonNullable<LiveAgentOptions['mcp']>[number]) {
    this.child = spawn(command, args, { stdio: 'pipe', windowsHide: true, env: { SystemRoot: process.env.SystemRoot, ...env } as NodeJS.ProcessEnv });
    this.child.stdin.on('error', () => {});
    createInterface({ input: this.child.stdout }).on('line', line => { const reply = JSON.parse(line); this.waiting.get(reply.id)?.(reply); });
    void this.ask('initialize', { protocolVersion: '2025-03-26' });
  }
  ask(method: string, params: object) {
    return new Promise<string>((done, fail) => {
      this.waiting.set(++this.last, ({ result, error }) => error ? fail(Error(error.message)) : done(result?.content?.map(part => part.text ?? '').join('\n') ?? ''));
      this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: this.last, method, params }) + '\n');
    });
  }
  close() { this.child.kill(); }
}

function open(provider: LiveProvider, { cwd, model, mcp, resume, onEvent }: Omit<LiveAgentOptions, 'clientVersion'>): LiveAgent {
  let turn: { heard: string[]; over: boolean } | undefined, count = 0, tools: Tools | undefined;
  const asked = new Map<string, (allow: boolean) => void>();
  const tell = (event: LiveAgentEvent) => onEvent(event);
  const finish = (own: typeof turn, status: 'completed' | 'interrupted') => {
    if (!own || own.over) return;
    own.over = true;
    if (turn === own) turn = undefined;
    tell({ type: 'turn', status });
  };
  async function play(own: NonNullable<typeof turn>, text: string) {
    const step = async <T>(action: 'edit' | 'command' | 'tool' | 'design', title: string, run: () => Promise<T> | T) => {
      const id = `paso-${++count}`;
      tell({ type: 'activity', id, action, title, state: 'running' });
      const result = await run();
      tell({ type: 'activity', id, action, title, state: result === false ? 'failed' : 'done' });
      return result;
    };
    const read = (path: string) => readFileSync(join(cwd, path), 'utf8');
    const write = (path: string, content: string) => void step('edit', path, () => { mkdirSync(dirname(join(cwd, path)), { recursive: true }); writeFileSync(join(cwd, path), content); });
    await stage().plays[provider]?.({
      folder: cwd, heard: own.heard, read, write,
      say: message => { for (const part of message.match(/[\s\S]{1,12}/g) ?? []) tell({ type: 'text', text: part }); tell({ type: 'message', text: message }); },
      swap(path, from, to) {
        const now = read(path);
        if (!now.includes(from)) throw Error(`No está «${from}» en ${path}`);
        write(path, now.replace(from, () => to));
      },
      async run(title, action = 'command') {
        const id = `permiso-${++count}`, answer = new Promise<boolean>(done => asked.set(id, done));
        tell({ type: 'permission', id, action, title, detail: '' });
        return step(action, title, () => answer);
      },
      spends: usage => tell({ type: 'usage', usage }),
      tool: (name, input = {}) => step(name.startsWith('lienzo_') ? 'design' : 'tool', name.replace('lienzo_', ''), () => (tools ??= new Tools(mcp![0]!)).ask('tools/call', { name, arguments: input })),
      async until(signal) { while (!stage().signals.has(signal) && !own.over) await delay(20); },
      spent(message, minutes) {
        own.over = true;
        if (turn === own) turn = undefined;
        tell({ type: 'turn', status: 'failed', reason: 'quota', message, resetsAt: new Date(Date.now() + minutes * 60_000).toISOString() });
      },
    }, text);
  }
  return {
    model: model || 'simulado', models: [], account: 'prueba@example.org', steers: provider === 'claude-code' || provider === 'codex',
    conversation: resume ?? `${provider}-prueba`,
    get busy() { return !!turn; },
    async send(text) {
      stage().sent.push([provider, text]);
      if (turn) { turn.heard.push(text); return 'steered'; }
      const own = turn = { heard: [], over: false };
      setImmediate(() => play(own, text).then(() => finish(own, 'completed'), error => {
        if (own.over) return;
        tell({ type: 'message', text: `FALLO DE LA PRUEBA: ${error}` });
        finish(own, 'completed');
      }));
      return 'started';
    },
    answer(id, allow) { asked.get(id)?.(allow); asked.delete(id); },
    async interrupt() { finish(turn, 'interrupted'); },
    async close() { if (turn) turn.over = true; turn = undefined; tools?.close(); },
  };
}

export function scriptedClients(): LiveChatServiceOptions['clients'] {
  const client = (provider: LiveProvider, name: string) => ({
    name, executable: () => process.execPath, open: async (options: Omit<LiveAgentOptions, 'clientVersion'>) => open(provider, options),
    inspect: async () => ({ account: 'prueba@example.org', models: [{ id: 'simulado', name: 'Simulado', isDefault: true }] }),
  });
  return { 'claude-code': client('claude-code', 'Claude Code'), codex: client('codex', 'Codex'), antigravity: client('antigravity', 'Antigravity'), opencode: client('opencode', 'OpenCode') };
}
