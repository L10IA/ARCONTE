import { createHash } from 'node:crypto';

export interface ProviderAccount {
  key: string;
  label: string;
}

export type DispatchPermit = () => void;
export type AuthorizeProviderDispatch = (account: ProviderAccount | null, signal: AbortSignal, destination?: string, model?: string) => Promise<DispatchPermit | null>;

export function isProviderAccountKey(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

export function providerAccount(provider: 'codex' | 'claude-code', email: unknown, organization?: unknown): ProviderAccount | null {
  if (typeof email !== 'string' || email.length > 254 || !/^[\w.!#$%&'*+/=?^\x60{|}~-]+@[\w.-]+\.[a-z]{2,}$/i.test(email)) return null;
  const tenant = typeof organization === 'string' && /^[\w-]{1,128}$/.test(organization) ? organization : '';
  return {
    key: createHash('sha256').update(JSON.stringify([provider, email.toLowerCase(), tenant])).digest('hex'),
    label: email,
  };
}
