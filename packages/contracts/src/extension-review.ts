export interface SlashEntry {
  id: string;
  command: string;
  kind: 'skill' | 'plugin' | 'mcp' | 'remote';
  name: string;
  description: string;
  revision: string;
  endpoint?: string;
  needsReview?: boolean;
  /** Only manual, public MCP queries in this local profile. */
  alwaysAllowed?: boolean;
  serverVersion?: string;
  inputSchema?: Record<string, unknown>;
  /** Reviewed source for a local text-only transform. Never automatic context. */
  program?: string;
}

export interface RemoteListing {
  endpoint: string;
  tools: {
    name: string; description: string; inputSchema: Record<string,unknown>;
    server: { name:string; version:string; protocol:string };
  }[];
  revision: string;
}

export interface ExtensionReviewApi {
  commands(projectId: string | null): Promise<SlashEntry[]>;
  invoke(projectId: string | null, id: string, revision: string, input: string): Promise<string>;
  discover(url: string): Promise<RemoteListing>;
  install(revision: string, names: string[]): Promise<void>;
  remote(): Promise<SlashEntry[]>;
  removeRemote(id: string, revision: string): Promise<void>;
  revokeRemote(id: string, revision: string): Promise<void>;
}
