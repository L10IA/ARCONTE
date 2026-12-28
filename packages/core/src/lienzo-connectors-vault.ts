import { existsSync, mkdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { lienzoConnectorKinds, type LienzoConnectorKind } from '../../contracts/src/lienzo.ts';
import { assertPlainDirectory, assertPlainFile } from '../../storage/src/acp-workspace-store.ts';
import type { SecretCipher } from './api-connection-service.ts';
import { readBoundedFileByFd, writeBytesAtomic } from './security-primitives.ts';

export type LienzoConnectorAuthMode = 'api-key' | 'pat' | 'oauth-pkce';
export interface LienzoConnectorMeta {
  provider: LienzoConnectorKind;
  label: string;
  authMode: LienzoConnectorAuthMode;
  scopes: string[];
  updatedAt: string;
  expiresAt?: string | null;
  hasSecret: boolean;
}
type StoredMeta = Omit<LienzoConnectorMeta, 'hasSecret'>;

function providerCheck(provider: LienzoConnectorKind): void {
  if (!(lienzoConnectorKinds as readonly unknown[]).includes(provider)) throw new Error('Proveedor inválido.');
}

/** La implementación real del cifrado la proporciona safeStorage/DPAPI en el proceso principal. */
export class LienzoConnectorVault {
  private readonly dir: string;
  private readonly metadataPath: string;
  private readonly dataRoot: string;
  private readonly cipher: SecretCipher;
  constructor(dataRoot: string, cipher: SecretCipher) {
    this.dataRoot = dataRoot; this.cipher = cipher;
    this.dir = join(dataRoot, 'lienzo-connectors');
    this.metadataPath = join(this.dir, 'metadata.json');
  }
  private ensureDir(): void {
    assertPlainDirectory(this.dataRoot);
    if (!existsSync(this.dir)) mkdirSync(this.dir, { mode: 0o700 });
    assertPlainDirectory(this.dir);
  }
  private path(provider: LienzoConnectorKind): string { providerCheck(provider); return join(this.dir, `${provider}.bin`); }
  private load(): StoredMeta[] {
    this.ensureDir();
    assertPlainFile(this.metadataPath);
    if (!existsSync(this.metadataPath)) return [];
    const parsed: unknown = JSON.parse(readBoundedFileByFd(this.metadataPath, 64 * 1024, { projectRoot: this.dataRoot }).toString('utf8'));
    if (!Array.isArray(parsed)) throw new Error('Metadatos de conectores inválidos.');
    return parsed.map((item: StoredMeta) => {
      if (!item || !(lienzoConnectorKinds as readonly unknown[]).includes(item.provider) || typeof item.label !== 'string' ||
          !['api-key', 'pat', 'oauth-pkce'].includes(item.authMode) || !Array.isArray(item.scopes) ||
          item.scopes.some(s => typeof s !== 'string') || typeof item.updatedAt !== 'string' ||
          (item.expiresAt !== undefined && item.expiresAt !== null && typeof item.expiresAt !== 'string')) throw new Error('Metadatos de conectores inválidos.');
      return { provider: item.provider, label: item.label, authMode: item.authMode, scopes: [...item.scopes], updatedAt: item.updatedAt, ...(item.expiresAt !== undefined ? { expiresAt: item.expiresAt } : {}) };
    });
  }
  private save(items: StoredMeta[]): void { assertPlainFile(this.metadataPath); writeBytesAtomic(this.metadataPath, JSON.stringify(items)); }
  listConnectors(): LienzoConnectorMeta[] {
    return this.load().map(item => {
      const path = this.path(item.provider); assertPlainFile(path);
      return { ...item, scopes: [...item.scopes], hasSecret: existsSync(path) };
    });
  }
  getConnectorMeta(provider: LienzoConnectorKind): LienzoConnectorMeta | null {
    providerCheck(provider); return this.listConnectors().find(item => item.provider === provider) ?? null;
  }
  setSecret(input: { provider: LienzoConnectorKind; label?: string; authMode: LienzoConnectorAuthMode; secret: string; scopes?: string[]; expiresAt?: string | null }): LienzoConnectorMeta {
    providerCheck(input.provider);
    if (!this.cipher.isAvailable()) throw new Error('Cifrado del sistema no disponible.');
    if (typeof input.secret !== 'string' || !input.secret.trim() || Buffer.byteLength(input.secret, 'utf8') > 4096) throw new Error('Secreto inválido.');
    if (!['api-key', 'pat', 'oauth-pkce'].includes(input.authMode) || (input.label !== undefined && (typeof input.label !== 'string' || !input.label.trim() || input.label.length > 120)) ||
        (input.scopes !== undefined && (!Array.isArray(input.scopes) || input.scopes.length > 64 || input.scopes.some(s => typeof s !== 'string' || !s.trim() || s.length > 120))) ||
        (input.expiresAt !== undefined && input.expiresAt !== null && (typeof input.expiresAt !== 'string' || !Number.isFinite(Date.parse(input.expiresAt))))) throw new Error('Metadatos inválidos.');
    // No admitir que un campo público copie el secreto o un fragmento de éste.
    const publicFields = [input.provider, input.label ?? input.provider, input.authMode, ...(input.scopes ?? []), input.expiresAt].filter((s): s is string => typeof s === 'string' && s.length > 0);
    const secretPrefix = input.secret.slice(0, Math.min(4, input.secret.length));
    if (publicFields.some(s => input.secret.includes(s) || s.includes(secretPrefix))) throw new Error('Los metadatos no pueden contener el secreto.');
    const items = this.load().filter(item => item.provider !== input.provider);
    const meta: StoredMeta = { provider: input.provider, label: input.label?.trim() ?? input.provider, authMode: input.authMode, scopes: [...(input.scopes ?? [])], updatedAt: new Date().toISOString(), ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}) };
    const path = this.path(input.provider); assertPlainFile(path);
    writeBytesAtomic(path, this.cipher.encrypt(input.secret));
    items.push(meta); this.save(items);
    return { ...meta, scopes: [...meta.scopes], hasSecret: true };
  }
  getSecret(provider: LienzoConnectorKind): string | null {
    providerCheck(provider);
    if (!this.cipher.isAvailable()) throw new Error('Cifrado del sistema no disponible.');
    this.ensureDir(); const path = this.path(provider); assertPlainFile(path);
    return existsSync(path) ? this.cipher.decrypt(readBoundedFileByFd(path, 64 * 1024, { projectRoot: this.dataRoot })) : null;
  }
  deleteSecret(provider: LienzoConnectorKind): boolean {
    const items = this.load(); const path = this.path(provider); assertPlainFile(path);
    const existed = existsSync(path);
    if (existed) unlinkSync(path);
    if (items.some(item => item.provider === provider)) this.save(items.filter(item => item.provider !== provider));
    return existed;
  }
  clearAll(): void { for (const provider of lienzoConnectorKinds) this.deleteSecret(provider); }
}
