import test from 'node:test';
import assert from 'node:assert/strict';
import { stripReasoningBlocks } from '../../packages/contracts/src/api-workers.ts';
import { extractAntigravityCwd, stripAntigravityWrappers } from '../../packages/core/src/context-memory-service.ts';
import { fencedBlocks, unwrapOuterFence } from '../../packages/core/src/fenced-json.ts';
import { parseTeamVerdicts } from '../../packages/core/src/team-execution-verdicts.ts';

// Implementaciones anteriores, solo como referencia de comportamiento sobre entradas pequeñas.
const oldOuter = (clean: string) => /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(clean)?.[1]?.trim() ?? null;
const oldBlocks = (clean: string) => [...clean.matchAll(/```(?:json)?\s*([\s\S]*?)\s*```/gi)].map(match => match[1]!.trim());
function oldStripReasoning(text: string): string {
  let cleaned = text.replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '').trimStart();
  if (/^<think\b[^>]*>/i.test(cleaned)) return '';
  const openIdx = cleaned.search(/<think\b[^>]*>/i);
  if (openIdx >= 0) cleaned = cleaned.slice(0, openIdx).trimEnd();
  return cleaned.trimStart();
}
function oldCwd(raw: string): string | null {
  const fromCmd = /(?:^|[\r\n>])\s*Command Working Directory:\s*([^\r\n<]+)/.exec(raw)?.[1]?.trim();
  if (fromCmd && fromCmd.length <= 32000) return fromCmd;
  const fromWs = /(?:^|[\r\n>])\s*Active Workspaces:\s*\r?\n\s*-\s+([^\r\n<]+)/.exec(raw)?.[1]?.trim();
  if (fromWs && fromWs.length <= 32000) return fromWs;
  return null;
}
const oldWrappers = (raw: string) => raw
  .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '')
  .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/g, '')
  .replace(/<\/?USER_REQUEST>/g, '');

/** Generador determinista: combina fragmentos que ejercitan los bordes de cada recorte. */
function corpus(pieces: string[], count: number, maxPieces: number): string[] {
  let seed = 0x2f6e2b1;
  const next = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 0x100000000;
  return Array.from({ length: count }, () =>
    Array.from({ length: 1 + Math.floor(next() * maxPieces) }, () => pieces[Math.floor(next() * pieces.length)]!).join(''));
}

function within(limitMs: number, work: () => unknown): void {
  const started = performance.now();
  work();
  const elapsed = performance.now() - started;
  assert.ok(elapsed < limitMs, `tardó ${elapsed.toFixed(0)} ms (límite ${limitMs} ms)`);
}

test('revisión congelamientos: el recorte de bloques ``` conserva el resultado anterior', () => {
  const samples = corpus(['```', '```json', '```JSON', ' ', '\n', '{"a":1}', '[1]', 'texto', '`', '``', 'json', '\t', '\r\n'], 4000, 7);
  for (const sample of samples) {
    const clean = sample.trim();
    assert.equal(unwrapOuterFence(clean), oldOuter(clean), JSON.stringify(clean));
    const expected = oldBlocks(clean);
    assert.deepEqual(fencedBlocks(clean, 2), expected.slice(0, 2), JSON.stringify(clean));
  }
  const verdicts = '```json\n{"criteriaVerdicts":[{"criterion":"c","status":"verified"}]}\n```';
  assert.equal(parseTeamVerdicts(verdicts).length, 1);
  assert.equal(parseTeamVerdicts(`  ${verdicts}  `).length, 1);
  assert.deepEqual(parseTeamVerdicts('no es json'), []);
});

test('revisión congelamientos: los bloques <think> se recortan igual que antes', () => {
  const samples = corpus(['<think>', '</think>', '<THINK a="b">', '</THINK>', '<think', '>', ' ', '\n', 'respuesta', '<thinking>', '{"a":1}'], 4000, 7);
  for (const sample of samples) assert.equal(stripReasoningBlocks(sample), oldStripReasoning(sample), JSON.stringify(sample));
});

test('revisión congelamientos: carpeta de trabajo y envoltorios de Antigravity dan el mismo resultado', () => {
  const pieces = ['Command Working Directory:', 'Active Workspaces:', '\n', '\r\n', ' ', '\t', '>', '<', '- ', '-', 'C:\\proyecto', '/home/p',
    '<ADDITIONAL_METADATA>', '</ADDITIONAL_METADATA>', '<USER_SETTINGS_CHANGE>', '</USER_SETTINGS_CHANGE>', '<USER_REQUEST>', '</USER_REQUEST>', 'x'];
  for (const sample of corpus(pieces, 6000, 9)) {
    assert.equal(extractAntigravityCwd(sample), oldCwd(sample), JSON.stringify(sample));
    assert.equal(stripAntigravityWrappers(sample), oldWrappers(sample), JSON.stringify(sample));
  }
});

test('revisión congelamientos: entradas adversas grandes terminan enseguida', () => {
  const spaces = ' '.repeat(200_000);
  within(250, () => parseTeamVerdicts('```' + spaces));
  within(250, () => unwrapOuterFence('```' + spaces));
  within(250, () => fencedBlocks('x```' + spaces, 2));
  within(250, () => fencedBlocks('```a'.repeat(100_000), 2));
  within(250, () => stripReasoningBlocks('<think>'.repeat(100_000)));
  within(250, () => stripReasoningBlocks('<think '.repeat(100_000)));
  within(250, () => stripReasoningBlocks('<think>a</think>'.repeat(50_000) + '<think>'));
  const blank = '\n'.repeat(400_000);
  within(250, () => extractAntigravityCwd(blank));
  within(250, () => extractAntigravityCwd('Active Workspaces:' + blank));
  within(250, () => extractAntigravityCwd(('Active Workspaces:' + '\n'.repeat(400)).repeat(1000)));
  within(250, () => extractAntigravityCwd('> '.repeat(200_000)));
  within(250, () => stripAntigravityWrappers('<ADDITIONAL_METADATA>'.repeat(50_000)));
  within(250, () => stripAntigravityWrappers('<USER_SETTINGS_CHANGE>x</USER_SETTINGS_CHANGE>'.repeat(20_000) + '<USER_SETTINGS_CHANGE>'));
});
