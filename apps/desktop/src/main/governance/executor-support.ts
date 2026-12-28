import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { CliAgentProvider } from '../../../../../packages/contracts/src/cli-agent-project.ts';
import type { PolicyAgentId } from '../../../../../packages/contracts/src/policy-broker.ts';
import { assertPlainDirectory } from '../../../../../packages/storage/src/acp-workspace-store.ts';

export function mapAgentIdToCliProvider(agentId: PolicyAgentId): CliAgentProvider | null {
  switch (agentId) {
    case 'claude-code':
      return 'claude';
    case 'antigravity':
      return 'gemini';
    case 'opencode':
      return 'opencode';
    case 'kimi':
      return 'kimi';
    case 'deepseek':
      return 'deepseek';
    default:
      return null;
  }
}

export function ensurePlainSubdir(baseDir: string, ...segments: string[]): string {
  assertPlainDirectory(baseDir);
  let cursor = resolve(baseDir);
  for (const segment of segments) {
    cursor = join(cursor, segment);
    if (existsSync(cursor)) {
      assertPlainDirectory(cursor);
    } else {
      mkdirSync(cursor);
      assertPlainDirectory(cursor);
    }
  }
  return cursor;
}
