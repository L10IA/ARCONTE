import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { brandKeys, modelBrand } from '../../apps/desktop/src/model-brand.ts';
import { cliAgentModels } from '../../packages/contracts/src/cli-agent-project.ts';

test('Cada opción del catálogo tiene marca y los intermediarios conservan la del modelo', () => {
  for (const options of Object.values(cliAgentModels)) {
    for (const { id, name } of options) assert.ok(modelBrand(id, name), id);
  }
  for (const [id, brand] of Object.entries({
    'claude-opus-5-6': 'claude', 'claude-code': 'claudecode', 'gpt-6.2-astra': 'openai',
    'codex': 'codex', 'antigravity': 'antigravity', 'Gemini CLI': 'gemini',
    'OpenCode (Kimi / DeepSeek)': 'opencode', 'opencode/deepseek-v4.1-flash-free': 'deepseek', 'omniroute/cfp/moonshotai/kimi-k2.7-code': 'kimi',
    'omniroute/codex/gpt-6.2-sol': 'openai', 'omniroute/auto/best-coding': 'omniroute',
    'omniroute/gemini/gemini-4-neon': 'gemini', 'omniroute/claude/claude-sonnet-5-5': 'claude',
    'nvidia/nemotron-3-ultra-550b-a55b': 'nvidia', 'z-ai/glm-5.3-flash': 'zai',
    'mistralai/mistral-large': 'mistral', 'minimaxai/minimax-m3.1-flash': 'minimax',
  })) assert.equal(modelBrand(id, 'OpenCode')?.[0], brand, id);
  assert.equal(modelBrand('opaque-21', 'Gemini 4 Neon')?.[0], 'gemini');
  assert.equal(modelBrand('cliente-desconocido/mi-modelo'), undefined);
  assert.equal(modelBrand('archivo-sin-logo.svg'), undefined);
});

test('Los logos se distribuyen localmente y mantienen las huellas de sus fuentes', () => {
  const folder = new URL('../../apps/desktop/src/renderer/visual/modelos/', import.meta.url);
  const { files } = JSON.parse(readFileSync(new URL('provenance.json', folder), 'utf8'));
  for (const key of brandKeys) {
    const entry = modelBrand(key);
    assert.equal(entry?.[0], key);
    assert.ok(entry && Object.hasOwn(files, entry[1]), key);
  }
  for (const [name, info] of Object.entries(files as Record<string, { sha256: string }>)) {
    const bytes = readFileSync(new URL(name, folder));
    assert.equal(createHash('sha256').update(bytes).digest('hex').toUpperCase(), info.sha256, name);
    if (name.endsWith('.svg')) assert.doesNotMatch(bytes.toString(), /<(?:script|foreignObject|image)\b|\bon\w+\s*=|href=|url\((?!#)/i);
  }
});
