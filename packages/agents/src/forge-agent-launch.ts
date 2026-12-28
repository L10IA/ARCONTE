import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { forgeAgentTurnBudgetMs } from '../../contracts/src/forge.ts';
import type { McpRelayEnv } from './mcp-relay-host.ts';

/**
 * Servidor MCP stdio de un turno: siempre `ArconteMcp.exe`, sin argumentos.
 * Constructed exclusively by the host, never accepted over renderer IPC or MCP.
 */
export interface McpRelayLaunch {
  name: string;
  command: string;
  args: [];
  env: McpRelayEnv;
  check: () => Promise<void>;
}

export type ForgeMcpLaunch = McpRelayLaunch;

export function codexForgeOverrides(launch: ForgeMcpLaunch): string[] {
  const prefix = 'mcp_servers.' + launch.name + '.';
  return [
    'command=' + JSON.stringify(launch.command), 'args=' + JSON.stringify(launch.args),
    'env_vars=["ARCONTE_MCP_PORT","ARCONTE_MCP_TOKEN"]',
    'enabled_tools=["crc32"]', 'tool_timeout_sec=' + Math.ceil(forgeAgentTurnBudgetMs / 1000), 'startup_timeout_sec=20',
  ].map(option => prefix + option);
}

/** Safe mode ignores --mcp-config; attach through the native control channel, then inspect the effective inventory. */
export async function attachClaudeForge(child: ChildProcessWithoutNullStreams, launch: ForgeMcpLaunch, signal: AbortSignal) {
  let buffered = '';
  let pending: { id: string; resolve(value: Record<string, unknown>): void; reject(reason: Error): void } | undefined;
  const fail = () => pending?.reject(new Error('Claude Code no confirmó el canal MCP de FORJA.'));
  const onData = (chunk: string | Buffer) => {
    buffered += chunk.toString();
    if (Buffer.byteLength(buffered) > 1024 * 1024) { fail(); return; }
    let newline: number;
    while ((newline = buffered.indexOf('\n')) >= 0) {
      const line = buffered.slice(0, newline);
      buffered = buffered.slice(newline + 1);
      if (!line.trim()) continue;
      try {
        const message = JSON.parse(line);
        const reply = message.response;
        if (message.type === 'control_response' && pending && reply?.request_id === pending.id) {
          if (reply.subtype !== 'success' || !reply.response || typeof reply.response !== 'object') fail();
          else pending.resolve(reply.response);
        }
      } catch { fail(); }
    }
  };
  const control = (subtype: string, extra: object = {}) => new Promise<Record<string, unknown>>((resolve, reject) => {
    signal.throwIfAborted();
    const id = randomUUID();
    pending = { id, resolve, reject };
    child.stdin.write(JSON.stringify({ type: 'control_request', request_id: id, request: { subtype, ...extra } }) + '\n');
  });
  child.stdout.on('data', onData);
  child.once('close', fail);
  child.once('error', fail);
  signal.addEventListener('abort', fail, { once: true });
  const timeout = setTimeout(fail, 20_000);
  try {
    await control('initialize');
    await control('mcp_set_servers', { servers: { [launch.name]: { type: 'stdio', command: launch.command,
      args: launch.args, env: { ...launch.env } } } });
    const { mcpServers } = await control('mcp_status');
    if (!Array.isArray(mcpServers) || mcpServers.length !== 1 || mcpServers[0]?.name !== launch.name ||
        mcpServers[0]?.status !== 'connected' || mcpServers[0]?.tools?.length !== 1 || mcpServers[0].tools[0]?.name !== 'crc32') {
      throw new Error('Claude Code no confirmó la única herramienta CRC-32 de FORJA.');
    }
  } finally {
    clearTimeout(timeout);
    child.stdout.removeListener('data', onData);
    child.removeListener('close', fail);
    child.removeListener('error', fail);
    signal.removeEventListener('abort', fail);
  }
}

/** Puente MCP stdio de imágenes por turno. Lo construye solo el host; nunca llega por IPC del renderer ni por MCP. */
export type VisualImageMcpLaunch = McpRelayLaunch;

/**
 * Igual que FORJA: el modo seguro ignora --mcp-config, así que el servidor se adjunta por el canal de control nativo
 * y luego se inspecciona el inventario efectivo (un único servidor conectado con la única herramienta `generate_image`).
 */
export async function attachClaudeVisualImageMcp(child: ChildProcessWithoutNullStreams, launch: VisualImageMcpLaunch, signal: AbortSignal) {
  let buffered = '';
  let pending: { id: string; resolve(value: Record<string, unknown>): void; reject(reason: Error): void } | undefined;
  const fail = () => pending?.reject(new Error('Claude Code no confirmó el canal MCP de imágenes de ARCONTE.'));
  const onData = (chunk: string | Buffer) => {
    buffered += chunk.toString();
    if (Buffer.byteLength(buffered) > 1024 * 1024) { fail(); return; }
    let newline: number;
    while ((newline = buffered.indexOf('\n')) >= 0) {
      const line = buffered.slice(0, newline);
      buffered = buffered.slice(newline + 1);
      if (!line.trim()) continue;
      try {
        const message = JSON.parse(line);
        const reply = message.response;
        if (message.type === 'control_response' && pending && reply?.request_id === pending.id) {
          if (reply.subtype !== 'success' || !reply.response || typeof reply.response !== 'object') fail();
          else pending.resolve(reply.response);
        }
      } catch { fail(); }
    }
  };
  const control = (subtype: string, extra: object = {}) => new Promise<Record<string, unknown>>((resolve, reject) => {
    signal.throwIfAborted();
    const id = randomUUID();
    pending = { id, resolve, reject };
    child.stdin.write(JSON.stringify({ type: 'control_request', request_id: id, request: { subtype, ...extra } }) + '\n');
  });
  child.stdout.on('data', onData);
  child.once('close', fail);
  child.once('error', fail);
  signal.addEventListener('abort', fail, { once: true });
  const timeout = setTimeout(fail, 20_000);
  try {
    await control('initialize');
    await control('mcp_set_servers', { servers: { [launch.name]: { type: 'stdio', command: launch.command,
      args: launch.args, env: { ...launch.env } } } });
    const { mcpServers } = await control('mcp_status');
    if (!Array.isArray(mcpServers) || mcpServers.length !== 1 || mcpServers[0]?.name !== launch.name ||
        mcpServers[0]?.status !== 'connected' || mcpServers[0]?.tools?.length !== 1 || mcpServers[0].tools[0]?.name !== 'generate_image') {
      throw new Error('Claude Code no confirmó la única herramienta generate_image de ARCONTE.');
    }
  } finally {
    clearTimeout(timeout);
    child.stdout.removeListener('data', onData);
    child.removeListener('close', fail);
    child.removeListener('error', fail);
    signal.removeEventListener('abort', fail);
  }
}
