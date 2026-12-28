import { testPolicy } from './mcp-test-policy.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createCodexMcpServer } from '../../packages/mcp-bridges/src/codex-mcp-server.mjs';

function pairs(args, flag) {
  return args.flatMap((value, index) => (value === flag ? [args[index + 1]] : []));
}

function serverFor(workDir, calls) {
  return createCodexMcpServer({
    policy: testPolicy(workDir),
    executable: 'C:\\Stub\\codex.exe',
    listCodexMcpServers: async () => [],
    baseEnv: { PATH: process.env.PATH ?? '', SYSTEMROOT: process.env.SYSTEMROOT ?? 'C:\\Windows' },
    probeCodex: async () => ({
      cliVersion: 'codex-cli 0.163.0',
      account: { type: 'chatgpt', planType: 'pro' },
      configuredModel: 'gpt-6.1-terra',
      modelList: { data: [{ id: 'gpt-6.1-terra', model: 'gpt-6.1-terra', isDefault: true, hidden: false }] },
    }),
    runCodexExec: async call => {
      calls.push(call);
      return {
        exitCode: 0,
        stdout: [
          JSON.stringify({ type: 'thread.started', thread_id: '12345678-1111-4111-8111-123456789abc' }),
          JSON.stringify({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'OK' } }),
        ].join('\n'),
        stderr: '',
        durationMs: 5,
        timedOut: false,
        outputFileText: 'OK',
      };
    },
  });
}

function call(server, name, args) {
  return server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
}

// Un proyecto de confianza puede declarar `notify` o hooks en su .codex/config.toml. Son programas que Codex
// ejecuta fuera del sandbox, así que un turno de solo lectura tampoco debe cargarlos.
function assertNoProjectPrograms(args, label) {
  assert.ok(args.includes('--ignore-user-config'), `${label}: conserva --ignore-user-config`);
  assert.ok(args.includes('--ignore-rules'), `${label}: conserva --ignore-rules`);
  assert.ok(pairs(args, '-c').includes('notify=[]'), `${label}: apaga notify`);
  const disabled = pairs(args, '--disable');
  assert.ok(disabled.includes('hooks'), `${label}: apaga hooks`);
  assert.ok(disabled.includes('plugin_hooks'), `${label}: apaga los hooks de plugins`);
}

test('Fase 6 · Codex en solo lectura apaga notify y hooks en codex_ask y en las dos formas de codex_review', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-fase6-codex-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const workDir = join(root, 'workspace');
  mkdirSync(join(workDir, '.git'), { recursive: true });
  const calls = [];
  const server = serverFor(workDir, calls);

  const ask = await call(server, 'codex_ask', { cwd: workDir, prompt: 'Resume el proyecto.' });
  assert.equal(ask.result.structuredContent.ok, true);
  assert.equal(ask.result.structuredContent.sandbox, 'read-only');
  assertNoProjectPrograms(calls[0].args, 'codex_ask');
  assert.equal(calls[0].args.at(-1), '-', 'el prompt sigue entrando por stdin');

  const review = await call(server, 'codex_review', { cwd: workDir, uncommitted: true });
  assert.equal(review.result.structuredContent.ok, true);
  assertNoProjectPrograms(calls[1].args, 'codex_review');
  const reviewAt = calls[1].args.indexOf('review');
  assert.ok(reviewAt > 0);
  for (const flag of ['--disable', '--ignore-user-config', '--ignore-rules']) {
    assert.ok(calls[1].args.indexOf(flag) < reviewAt, `${flag} va antes del subcomando review`);
  }
  assert.ok(calls[1].args.indexOf('notify=[]') < reviewAt, 'notify=[] va antes del subcomando review');

  const reviewWithPrompt = await call(server, 'codex_review', { cwd: workDir, base: 'main', prompt: 'Busca regresiones.' });
  assert.equal(reviewWithPrompt.result.structuredContent.ok, true);
  assertNoProjectPrograms(calls[2].args, 'codex_review con prompt');
});
