import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { hashAntigravityExecutable, prepareAntigravityText } from '../../packages/agents/src/antigravity-text-turn.ts';
import { runCliAgent } from '../../packages/agents/src/cli-agent-runner.ts';

for (const transport of ['argv', 'stream-json']) {
  test('agy real devuelve el marcador por ' + transport, { skip: process.env.ARCONTE_LIVE_AGY !== '1' }, async t => {
    const cwd = mkdtempSync(join(tmpdir(), 'arconte-agy-live-'));
    t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
    const marker = 'ARCONTE-' + randomUUID();
    const padding = transport === 'stream-json' ? 'Relleno de prueba.\n'.repeat(1400) : '';
    const result = await runCliAgent({ provider: 'gemini', executable: process.platform === 'win32' ? 'agy.exe' : 'agy',
      cwd, prompt: padding + 'Responde exclusivamente con este marcador literal en una línea: ' + marker,
      model: 'gemini-4-neon-high', readOnly: true, signal: t.signal });
    assert.equal(result.status, 'completed', result.message ?? 'Antigravity debe completar la solicitud.');
    assert.equal(result.output, marker);
  });
}

test('agy real ejecuta un turno aislado de Equipos con suscripción y telemetría de tokens', {
  skip: process.env.ARCONTE_LIVE_AGY !== '1',
}, async t => {
  const localAppData = process.env.LOCALAPPDATA ?? '';
  const exe = join(localAppData, 'agy', 'bin', 'agy.exe');
  assert.equal(existsSync(exe), true, 'Se requiere agy.exe local para la prueba en vivo.');
  const projectRoot = mkdtempSync(join(tmpdir(), 'arconte-agy-team-live-'));
  t.after(() => rmSync(projectRoot, { recursive: true, force: true, maxRetries: 3 }));
  const marker = 'ARCONTE-TEAM-' + randomUUID();
  const { sha256 } = await hashAntigravityExecutable(exe, t.signal);
  const turn = await prepareAntigravityText({
    executablePath: exe,
    executableSha256: sha256,
    model: 'gemini-helium-low',
    label: 'Equipo · prueba en vivo',
    operation: 'team-step',
    text: 'Responde exclusivamente con este marcador literal en una línea: ' + marker,
    projectId: 'live-team',
    projectRoot,
    verifySource() {},
    async authorize() { return () => {}; },
    signal: t.signal,
  });
  try {
    const out = (await turn.run()).trim();
    assert.equal(out, marker);
    assert.ok((turn.tokenUsage?.totalTokens ?? 0) > 0);
  } finally {
    await turn.dispose();
  }
});
