import { dirname, join } from 'node:path';
import type { CliAgentRun } from '../../contracts/src/cli-agent-project.ts';
import type { CodexProjectRun } from '../../contracts/src/codex-project.ts';
import type { PolicyAgentId } from '../../contracts/src/policy-broker.ts';
import type { EfficiencyRunSample } from '../../contracts/src/profiles-and-security.ts';
import { assertPlainDirectory } from '../../storage/src/acp-workspace-store.ts';
import { usageIdentity } from './agent-token-usage.ts';
import { readCliAgentProjectHistory } from './cli-agent-service.ts';
import { readCodexProjectHistory } from './codex-project-service.ts';

function readObservedRunSamples<T extends CliAgentRun | CodexProjectRun>(
  dataRoot: string,
  provenance: string,
  readHistory: (path: string) => T[],
  source: (run: T) => { provider: PolicyAgentId; threadId?: string | null; sessionId?: string | null; turnId?: string | null },
): EfficiencyRunSample[] {
  try {
    const path = join(dataRoot, provenance);
    assertPlainDirectory(dirname(path));
    const samples: EfficiencyRunSample[] = [];
    const seen = new Set<string>();
    for (const run of readHistory(path)) {
      const { id, projectId, prompt, output, tokenUsage } = run;
      const identityFields = source(run);
      if (tokenUsage?.usageKey) {
        const identity = usageIdentity({ id, projectId, tokenUsage, ...identityFields });
        if (seen.has(identity)) continue;
        seen.add(identity);
      }
      samples.push({
        id,
        projectId,
        provider: identityFields.provider,
        promptText: prompt,
        promptChars: prompt.length,
        outputChars: output.length,
        inputTokens: tokenUsage?.inputTokens ?? null,
        outputTokens: tokenUsage?.outputTokens ?? null,
        provenance,
      });
    }
    return samples;
  } catch {
    return [];
  }
}

export function resolveObservedRuns(dataRoot: string): EfficiencyRunSample[] {
  return [
    ...readObservedRunSamples(dataRoot, 'cli-agents/project-runs-v1.json', readCliAgentProjectHistory,
      ({ provider, sessionId }) => ({
        provider: provider === 'claude' ? 'claude-code' : provider === 'gemini' ? 'antigravity' : provider,
        sessionId,
      })),
    ...readObservedRunSamples(dataRoot, 'codex/project-runs-v1.json', readCodexProjectHistory,
      ({ threadId, turnId }) => ({ provider: 'codex', threadId, turnId })),
  ];
}
