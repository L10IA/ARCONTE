import { readWorkSource } from '../../../../../packages/core/src/chat-work-effects.ts';

// Fixed candidates only. Do not enumerate project trees, dotfiles or agent instructions.
const candidates = [
  'README.md', 'readme.md', 'README.es.md', 'README.txt', 'LEEME.md',
  'docs/README.md', 'docs/index.md', 'docs/overview.md', 'docs/architecture.md',
  'package.json', 'pyproject.toml', 'Cargo.toml',
];

/** Return suggestions, never content or a read capability. Resolve the registered project
 * in Main and read the chosen file again at the point of dispatch. */
export function suggestChatContext(root: string): string[] {
  const paths: string[] = [];
  for (const path of candidates) {
    if (paths.some(item => item.toLowerCase() === path.toLowerCase())) continue;
    try {
      if (readWorkSource(root, path).content.trim()) paths.push(path);
      if (paths.length === 8) break;
    } catch {
      // Missing, too large, private or unsafe sources are omitted without exposing local paths.
    }
  }
  return paths;
}
