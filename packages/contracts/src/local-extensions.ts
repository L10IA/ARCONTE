export type LocalExtensionKind = 'skill' | 'plugin';

export type ExtensionScope =
  | { mode: 'pending' }
  | { mode: 'global' }
  | { mode: 'selected'; organizationIds: string[]; projectIds: string[] };

export interface ExtensionVersion { version: string; digest: string }

export interface ExtensionDescriptor extends ExtensionVersion {
  id: string;
  kind: LocalExtensionKind;
  name: string;
  description: string;
  source: string;
  capability: 'instructions' | 'catalog' | 'text-v1';
  notice: string;
}

export interface ExtensionCandidate extends ExtensionDescriptor {
  /** La trae el propio cliente (`.system`): se ofrece, pero no se elige por la persona. */
  bundled?: true;
  status: 'new' | 'current' | 'update';
}

export interface ExtensionScan { candidates: ExtensionCandidate[]; warnings: string[] }

export interface LocalExtension extends ExtensionDescriptor {
  /** Created in this library, never imported runtime packages. */
  authored?: true;
  scope: ExtensionScope;
  enabled: boolean;
  revision: number;
  versions: ExtensionVersion[];
}

export interface ExtensionImportSelection { id: string; digest: string; scope?: ExtensionScope }
export interface ExtensionRead { id: string; digest: string; source: 'scan' | 'library' }
export interface ExtensionEdit { id: string; revision: number; instructions: string }
export interface ExtensionCreation {
  kind: LocalExtensionKind;
  capability?: 'text-v1';
  name: string;
  description: string;
  instructions: string;
  scope: ExtensionScope;
}
export interface ExtensionManagement {
  items: { id: string; revision: number }[];
  action: 'enable' | 'disable' | 'scope' | 'remove' | 'rollback';
  scope?: ExtensionScope;
  digest?: string;
}

export interface LocalExtensionsApi {
  list(): Promise<LocalExtension[]>;
  create(input: ExtensionCreation): Promise<{ id: string; items: LocalExtension[] }>;
  scan(kind: LocalExtensionKind): Promise<ExtensionScan>;
  chooseFolder(kind: LocalExtensionKind): Promise<ExtensionScan | null>;
  read(input: ExtensionRead): Promise<string>;
  importItems(items: ExtensionImportSelection[]): Promise<LocalExtension[]>;
  saveCopy(input: ExtensionEdit): Promise<LocalExtension[]>;
  manage(input: ExtensionManagement): Promise<LocalExtension[]>;
}
