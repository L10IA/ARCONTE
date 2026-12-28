import type { AcpWorkspaceApi } from '../../../../packages/contracts/src/acp-workspace.ts';
import type { ChatWorkApi } from '../../../../packages/contracts/src/chat-work.ts';
import type { ChatInboxApi } from '../../../../packages/contracts/src/chat-inbox.ts';
import type { CliAgentApi } from '../../../../packages/contracts/src/cli-agent-project.ts';
import type { CodexProjectApi } from '../../../../packages/contracts/src/codex-project.ts';
import type { ScreenControlApi } from '../../../../packages/contracts/src/screen-control.ts';

export interface AgentWorkspaceApi {
  codexPairing: import('../../../../packages/contracts/src/codex-pairing.ts').CodexPairingApi;
  extensions: import('../../../../packages/contracts/src/extension-review.ts').ExtensionReviewApi;
  localMcp: import('../../../../packages/contracts/src/local-mcp.ts').LocalMcpApi;
  chatInbox: ChatInboxApi;
  liveChat: import('../../../../packages/contracts/src/live-chat.ts').LiveChatApi;
  drafts: import('../../../../packages/contracts/src/draft-vault.ts').DraftVaultApi;
  chatContext: (projectId: string) => Promise<string[]>;
  chatWork: ChatWorkApi;
  screenControl: ScreenControlApi;
  acp: AcpWorkspaceApi;
  codex: CodexProjectApi;
  cliAgent: CliAgentApi;
}

export const agentWorkspaceChannels = {
  codexPairing: 'arconte:codex-pairing',
  extensions: 'arconte:extensions',
  localMcp: 'arconte:local-mcp',
  chatInbox: 'arconte:chat-inbox',
  liveChat: 'arconte:live-chat',
  liveChatChanged: 'arconte:live-chat-changed',
  drafts: 'arconte:drafts',
  chatContext: 'arconte:chat-context',
  chatWork: 'arconte:chat-work',
  screenControl: 'arconte:screen-control',
  acp: 'arconte:acp',
  codex: 'arconte:codex',
  cliAgent: 'arconte:cli-agent',
} as const;
