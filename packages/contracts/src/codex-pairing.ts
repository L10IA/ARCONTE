export interface PairingView {
  revision: string;
  source: 'AGENTS.md' | 'AGENTS.override.md' | null;
  sections: { id: string; title: string; text: string; blocked: boolean }[];
  selected: string[];
  saved: boolean;
  changed: boolean;
  needsRenewal?: boolean;
  connected: boolean;
}

export interface CodexPairingApi {
  inspect(): Promise<PairingView>;
  save(revision: string, selected: string[]): Promise<PairingView>;
  login(): Promise<PairingView>;
  cancelLogin(): Promise<void>;
}
