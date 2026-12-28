import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { assertNoSymlinkSegments, readBoundedFileByFd, writeBytesAtomic } from '../../../../packages/core/src/security-primitives.ts';
import { resolveSystemBarDataDir } from '../../../../packages/core/src/system-bar-paths.ts';

const knownProviders = ['codex', 'claude-code', 'antigravity', 'other'] as const;
export type QuotaProvider = typeof knownProviders[number];
export interface QuotaCoverage { complete: boolean; providers: QuotaProvider[] }
export interface GlobalQuotaEvidence { cycleId: string; remainingPercent: number }

interface ActiveQuotaActorSource { listActiveQuotaActors(): (string | null)[] }

/** The durable task and lease stores may have active owners absent from this process. */
export function readPersistedQuotaProviders(tasks: ActiveQuotaActorSource, queue?: ActiveQuotaActorSource): QuotaProvider[] {
  if (!queue) return ['other'];
  try {
    const providers = new Set<QuotaProvider>();
    for (const actor of [...tasks.listActiveQuotaActors(), ...queue.listActiveQuotaActors()]) {
      switch (actor) {
        case 'codex': case 'desktop:codex': providers.add('codex'); break;
        case 'claude': case 'claude-code': case 'desktop:claude': providers.add('claude-code'); break;
        case 'gemini': case 'antigravity': providers.add('antigravity'); break;
        default: providers.add('other');
      }
    }
    return [...providers];
  } catch { return ['other']; }
}

interface ConsentRecord extends QuotaCoverage { version: 1; accounts: Partial<Record<QuotaProvider, string>> }
interface Pool {
  account: string;
  remainingPercent: number;
  observedAt: number;
  expiresAt: number;
  resetsAt: number;
}
const digest = /^[a-f0-9]{64}$/;
const coverageFile = 'global-quota-coverage-v1.json';
const poolsFile = 'global-quota-pools-v1.json';
const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const emptyCoverage = (): QuotaCoverage => ({ complete: false, providers: [] });

function coverage(value: unknown): QuotaCoverage {
  if (!isObject(value) || Object.keys(value).some(key => !['complete', 'providers'].includes(key)) ||
      typeof value.complete !== 'boolean' || !Array.isArray(value.providers) ||
      value.providers.length > knownProviders.length ||
      value.providers.some(provider => !knownProviders.includes(provider)) ||
      new Set(value.providers).size !== value.providers.length || (value.complete && !value.providers.length)) {
    throw new Error('El inventario de proveedores de cuota es inválido.');
  }
  const providers = value.providers;
  return { complete: value.complete, providers: knownProviders.filter(provider => providers.includes(provider)) };
}

function readJson(root: string, name: string, size = 16 * 1024): unknown {
  const file = join(root, name);
  return JSON.parse(readBoundedFileByFd(file, size, { projectRoot: root }).toString('utf8'));
}

function consentRecord(dataRoot: string): ConsentRecord {
  const saved = readJson(dataRoot, coverageFile);
  if (!isObject(saved) || saved.version !== 1 || !isObject(saved.accounts)) throw new Error('Inventario incompatible.');
  const selected = coverage({ complete: saved.complete, providers: saved.providers });
  for (const [provider, account] of Object.entries(saved.accounts)) {
    if (!selected.providers.includes(provider as QuotaProvider) || typeof account !== 'string' || !digest.test(account)) {
      throw new Error('Cuenta de cuota inválida.');
    }
  }
  return { version: 1, ...selected, accounts: saved.accounts as ConsentRecord['accounts'] };
}

export function readQuotaCoverage(dataRoot: string): QuotaCoverage {
  try { const { complete, providers } = consentRecord(dataRoot); return { complete, providers }; }
  catch { return emptyCoverage(); }
}

function readBarPools(dataRoot: string): Record<string, unknown> | null {
  const directory = resolveSystemBarDataDir({ dataRoot, dataDirOverride: process.env.ARCONTE_DATA_DIR });
  if (!directory) return null;
  try {
    const parsed = readJson(directory, poolsFile);
    if (!isObject(parsed) || parsed.version !== 1 || !isObject(parsed.pools)) return null;
    return parsed.pools;
  } catch { return null; }
}

function currentPool(value: unknown, now: number): Pool | null {
  if (!isObject(value)) return null;
  const { account, observedAt, expiresAt, resetsAt, remainingPercent } = value;
  if (typeof account !== 'string' || !digest.test(account) ||
      typeof remainingPercent !== 'number' || !Number.isFinite(remainingPercent) || remainingPercent < 0 || remainingPercent > 100 ||
      typeof observedAt !== 'number' || !Number.isSafeInteger(observedAt) || observedAt <= 0 || observedAt > now ||
      typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt) || expiresAt <= now || expiresAt - observedAt > 420 ||
      typeof resetsAt !== 'number' || !Number.isSafeInteger(resetsAt) || resetsAt < expiresAt) return null;
  return { account, observedAt, expiresAt, resetsAt, remainingPercent };
}

export function setQuotaCoverage(dataRoot: string, value: unknown): QuotaCoverage {
  const next = coverage(value);
  const accounts: ConsentRecord['accounts'] = {};
  if (next.complete && !next.providers.some(p => p === 'antigravity' || p === 'other')) {
    const pools = readBarPools(dataRoot);
    for (const provider of next.providers) {
      const pool = currentPool(pools?.[provider], Date.now() / 1000);
      if (!pool) {
        // The user has corrected the declared inventory. Even when the new account
        // cannot be bound yet, the old declaration must stop qualifying immediately.
        writeBytesAtomic(join(dataRoot, coverageFile), JSON.stringify({ version: 1, ...next, complete: false, accounts: {} }));
        throw new Error('La Barra ARCONTE aún no puede verificar la cuota global de ' + provider +
          '. Se necesita una lectura vigente que descarte saldo suplementario, créditos y límites sin informar.');
      }
      accounts[provider] = pool.account;
    }
  }
  writeBytesAtomic(join(dataRoot, coverageFile), JSON.stringify({ version: 1, ...next, accounts }));
  return next;
}

// An enabled API model can introduce an independent, unmeasured pool. Inspect only the
// model inventory, never the keys directory or encrypted/session credential material.
function noUnmeasuredApiModels(dataRoot: string): boolean {
  const file = join(dataRoot, 'api-workers', 'connections-v1.json');
  assertNoSymlinkSegments(file, { allowMissingSuffix: true });
  if (!lstatSync(file, { throwIfNoEntry: false })) return true;
  const state = readJson(dataRoot, join('api-workers', 'connections-v1.json'), 1024 * 1024);
  return isObject(state) && state.version === 1 && Array.isArray(state.connections) &&
    state.connections.every(connection => isObject(connection) && Array.isArray(connection.enabledModels) && !connection.enabledModels.length);
}

export function readGlobalQuotaEvidence(dataRoot: string, activeProviders: readonly QuotaProvider[] | (() => readonly QuotaProvider[]) = []): GlobalQuotaEvidence | null {
  try {
    const selected = consentRecord(dataRoot);
    if (!selected.complete || selected.providers.some(p => p === 'antigravity' || p === 'other') ||
        !noUnmeasuredApiModels(dataRoot)) return null;
    const observations = readBarPools(dataRoot);
    if (!observations || Object.keys(observations).some(provider => !selected.providers.includes(provider as QuotaProvider))) return null;
    const now = Date.now() / 1000;
    const pools: Pool[] = [];
    for (const provider of selected.providers) {
      const pool = currentPool(observations[provider], now);
      if (!pool || selected.accounts[provider] !== pool.account) return null;
      pools.push(pool);
    }
    // Percentages with different denominators cannot be averaged. Without absolute
    // capacities we can prove which side of the threshold the total lies on only
    // when all pools agree. Report the upper bound on either side.
    const min = Math.min(...pools.map(pool => pool.remainingPercent));
    const max = Math.max(...pools.map(pool => pool.remainingPercent));
    if (min <= 2 && max > 2) return null;
    const active = typeof activeProviders === 'function' ? activeProviders() : activeProviders;
    if (active.some(provider => !selected.providers.includes(provider)) ||
        pools.some(pool => pool.expiresAt <= Date.now() / 1000)) return null;
    const cycle = pools.map(pool => [pool.account, pool.resetsAt]);
    return { cycleId: createHash('sha256').update(JSON.stringify(cycle)).digest('hex'), remainingPercent: max };
  } catch { return null; }
}
