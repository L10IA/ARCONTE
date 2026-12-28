/** Local assets only. A routing client can serve several unrelated model families. */
const brands = [
  ['claudecode', 'claudecode-color.svg', /^claude[ -]?code\b/],
  ['claude', 'claude.svg', /^(?:claude|anthropic|opus|sonnet|haiku|mythos|fable)\b/],
  ['openai', 'openai.png', /^(?:openai\b|gpt(?:\b|\d)|o[134]\b|dall-e\b|chatgpt\b|sora\b)/],
  ['gemini', 'gemini.png', /^(?:gemini(?:\b|\d)|imagen\b|nano banana\b)/],
  ['gemma', 'gemma-color.svg', /^gemma(?:\b|\d)/],
  ['kimi', 'kimi-color.svg', /^(?:kimi|moonshotai|moonshot)\b/],
  ['deepseek', 'deepseek-color.svg', /^deepseek\b/],
  ['minimax', 'minimax-color.svg', /^minimax(?:\b|\d)/],
  ['mistral', 'mistral-color.svg', /^(?:mistralai|mistral|mixtral|codestral|devstral|pixtral)\b/],
  ['nvidia', 'nvidia-color.svg', /^(?:nvidia|nemotron)\b/],
  ['qwen', 'qwen-color.svg', /^qwen(?:\b|\d)/],
  ['meta', 'meta-color.svg', /^(?:meta(?:-llama)?|llama)(?:\b|\d)/],
  ['zai', 'zai.svg', /^(?:glm|z\.?ai|zhipu(?:ai)?)\b/],
  ['grok', 'grok.svg', /^(?:grok|xai)\b/],
  ['flux', 'flux.svg', /^(?:flux|black-forest-labs)\b/],
  ['ideogram', 'ideogram.svg', /^ideogram\b/],
  ['stability', 'stability-color.svg', /^(?:stable[ -]diffusion|stability(?:ai)?|sdxl)\b/],
  ['cohere', 'cohere-color.svg', /^(?:cohere|command-r)\b/],
  ['perplexity', 'perplexity-color.svg', /^(?:perplexity|sonar)\b/],
  ['codex', 'codex-color.svg', /^codex\b/],
  ['antigravity', 'antigravity-color.svg', /^antigravity\b/],
  ['opencode', 'opencode.svg', /^opencode\b/],
  ['ollama', 'ollama.svg', /^ollama\b/],
  ['omniroute', 'omniroute.svg', /^omniroute\b/],
  ['openrouter', 'openrouter.svg', /^openrouter\b/],
  ['groq', 'groq.svg', /^groq\b/],
] as const;

export const brandKeys = brands.map(([key]) => key);

function match(value: string) {
  const key = value.trim().toLowerCase().replaceAll('_', '-');
  return brands.find(([, , pattern]) => pattern.test(key));
}

export function modelBrand(id: string, name?: string) {
  // For example, opencode/deepseek-v4.1-flash-free is DeepSeek, not OpenCode.
  // Display labels such as "OpenCode (Kimi / DeepSeek)" name a client, not a route.
  const leaf = /\s/.test(id) ? id : id.slice(id.lastIndexOf('/') + 1);
  if (id === 'claude' && name === 'Claude Code') return match(name);
  if (/^omniroute\/auto\//i.test(id)) return match('omniroute');
  return match(leaf) ?? (name && name !== id ? match(name) : undefined) ?? (leaf !== id ? match(id) : undefined);
}
