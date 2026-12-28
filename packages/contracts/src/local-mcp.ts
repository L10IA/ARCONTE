/** One declarative text tool per server. The renderer never chooses a file path or command. */
export interface LocalServer {
  id: string;
  name: string;
  description: string;
  template: string;
  revision: string;
  enabled: boolean;
}

export interface LocalMcpInput {
  name: string;
  description: string;
  template: string;
  id?: string;
  revision?: string;
}

export interface LocalMcpApi {
  list(): Promise<LocalServer[]>;
  install(input: LocalMcpInput): Promise<LocalServer>;
  enable(id: string, revision: string, enabled: boolean): Promise<LocalServer>;
  remove(id: string, revision: string): Promise<void>;
  call(id: string, revision: string, text: string): Promise<string>;
  exportServer(id: string, revision: string): Promise<boolean>;
}
