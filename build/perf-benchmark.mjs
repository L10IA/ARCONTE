import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_THRESHOLDS = Object.freeze({
  coldStartupMs: 4000,
  warmStartupMs: 4000,
  interactionP95Ms: 150,
});

const PII_PATTERNS = [
  { id: 'windows-user-path', pattern: /\b[A-Z]:\\{1,2}Users\\{1,2}[^\\\s"'`<>|]+/i },
  { id: 'posix-user-path', pattern: /(?:^|[\s"'(=])\/(?:Users|home)\/[A-Za-z0-9._-]+/i },
  { id: 'local-file-url', pattern: /\bfile:\/\/\/?(?:[A-Z]:[\\/]|(?:Users|home)\/)/i },
  { id: 'email-address', pattern: /\b[A-Z0-9._%+-]{1,64}@(?!example\.(?:com|org|net)\b|example\b|invalid\b|test\b|localhost\b)[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,63}\b/i },
];

export function roundMs(value) {
  return Math.round(value * 100) / 100;
}

function validateSamples(samples) {
  if (!Array.isArray(samples) || samples.length === 0) {
    throw new RangeError('samples must be a non-empty array of finite non-negative numbers.');
  }
  const copy = new Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    const value = samples[i];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw new RangeError(`Invalid duration sample at index ${i}: ${String(value)}`);
    }
    copy[i] = value;
  }
  copy.sort((a, b) => a - b);
  return copy;
}

export function percentile(samples, p) {
  if (typeof p !== 'number' || !Number.isFinite(p) || p < 0 || p > 100) {
    throw new RangeError(`Percentile p must be between 0 and 100; got ${String(p)}`);
  }
  const sorted = validateSamples(samples);
  if (sorted.length === 1) return roundMs(sorted[0]);
  const rank = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  if (lo === hi) return roundMs(sorted[lo]);
  const interpolated = sorted[lo] + (sorted[hi] - sorted[lo]) * (rank - lo);
  return roundMs(interpolated);
}

export function summarizeSamples(samples) {
  const sorted = validateSamples(samples);
  const total = sorted.reduce((acc, value) => acc + value, 0);
  return {
    count: sorted.length,
    min: roundMs(sorted[0]),
    mean: roundMs(total / sorted.length),
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: roundMs(sorted[sorted.length - 1]),
  };
}

function assertMetricNumber(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`Metric ${name} must be a finite non-negative number; got ${String(value)}`);
  }
}

export function evaluateThresholds(metrics, thresholds = DEFAULT_THRESHOLDS) {
  if (!metrics || typeof metrics !== 'object') {
    throw new TypeError('metrics object is required.');
  }
  assertMetricNumber(metrics.coldStartupMs, 'coldStartupMs');
  assertMetricNumber(metrics.warmStartupMs, 'warmStartupMs');
  assertMetricNumber(metrics.interactionP95Ms, 'interactionP95Ms');

  const coldTarget = thresholds.coldStartupMs ?? DEFAULT_THRESHOLDS.coldStartupMs;
  const warmTarget = thresholds.warmStartupMs ?? DEFAULT_THRESHOLDS.warmStartupMs;
  const interactionTarget = thresholds.interactionP95Ms ?? DEFAULT_THRESHOLDS.interactionP95Ms;

  const coldStatus = metrics.coldStartupMs <= coldTarget ? 'PASS' : 'GAP';
  const warmStatus = metrics.warmStartupMs <= warmTarget ? 'PASS' : 'GAP';
  const interactionStatus = metrics.interactionP95Ms < interactionTarget ? 'PASS' : 'GAP';

  const status =
    coldStatus === 'PASS' && warmStatus === 'PASS' && interactionStatus === 'PASS'
      ? 'PASS'
      : 'GAP';

  return {
    status,
    targets: {
      coldStartupMs: coldTarget,
      warmStartupMs: warmTarget,
      interactionP95Ms: interactionTarget,
    },
    checks: {
      coldStartup: {
        measuredMs: roundMs(metrics.coldStartupMs),
        targetMs: coldTarget,
        comparator: '<=',
        status: coldStatus,
      },
      warmStartup: {
        measuredMs: roundMs(metrics.warmStartupMs),
        targetMs: warmTarget,
        comparator: '<=',
        status: warmStatus,
      },
      interactionP95: {
        measuredMs: roundMs(metrics.interactionP95Ms),
        targetMs: interactionTarget,
        comparator: '<',
        status: interactionStatus,
      },
    },
  };
}

export function sanitizeHardwareText(value) {
  if (typeof value !== 'string') return 'unknown';
  const collapsed = value
    .replace(/\b[A-Z]:\\{1,2}Users\\{1,2}[^\\\s"'`<>|]+/gi, '[redacted-path]')
    .replace(/(?:^|[\s"'(=])\/(?:Users|home)\/[A-Za-z0-9._-]+/gi, ' [redacted-path]')
    .replace(/\s+/g, ' ')
    .trim();
  return collapsed || 'unknown';
}

export function findPiiViolations(text, { forbidTokens = [] } = {}) {
  if (typeof text !== 'string') return [];
  const hits = [];
  for (const rule of PII_PATTERNS) {
    if (rule.pattern.test(text)) hits.push(rule.id);
  }
  const lower = text.toLowerCase();
  for (const token of forbidTokens) {
    if (typeof token !== 'string') continue;
    const clean = token.trim();
    if (clean.length < 3) continue;
    if (lower.includes(clean.toLowerCase())) {
      hits.push('runtime-identity-token');
      break;
    }
  }
  return hits;
}

export function assertPiiFree(text, label = 'output', options = {}) {
  const hits = findPiiViolations(text, options);
  if (hits.length > 0) {
    throw new Error(`PII or local path detected in ${label}: ${hits.join(', ')}`);
  }
}

export function collectHostMetadata({ electronVersion = null } = {}) {
  const cpus = os.cpus();
  const rawCpuModel = cpus[0]?.model ?? 'unknown';
  const metadata = {
    cpuModel: sanitizeHardwareText(rawCpuModel),
    cpuCores: cpus.length,
    ramGiB: roundMs(os.totalmem() / (1024 ** 3)),
    osPlatform: os.platform(),
    osArch: os.arch(),
    osRelease: os.release(),
    nodeVersion: process.versions.node,
    electronVersion: typeof electronVersion === 'string' && electronVersion.trim()
      ? electronVersion.trim()
      : (process.versions.electron ?? null),
  };

  const runtimeTokens = [];
  try {
    const info = os.userInfo();
    if (info?.username) runtimeTokens.push(info.username);
  } catch {
    // Ignore restricted userInfo environments.
  }
  try {
    const host = os.hostname();
    if (host) runtimeTokens.push(host);
  } catch {
    // Ignore restricted hostname environments.
  }

  assertPiiFree(JSON.stringify(metadata), 'hostMetadata', { forbidTokens: runtimeTokens });
  return metadata;
}

export function formatHostMetadataSummary(metadata) {
  const electronPart = metadata.electronVersion ? `Electron ${metadata.electronVersion}` : 'Electron n/a';
  const summary =
    `OS ${metadata.osPlatform} ${metadata.osArch} ${metadata.osRelease} | ` +
    `CPU ${metadata.cpuModel} (${metadata.cpuCores} logical cores) | ` +
    `RAM ${metadata.ramGiB} GiB | Node v${metadata.nodeVersion} | ${electronPart}`;
  assertPiiFree(summary, 'hostMetadataSummary');
  return summary;
}

export function buildBenchmarkReport({
  coldStartupMs,
  warmStartupMs,
  interactions,
  host,
  thresholds = DEFAULT_THRESHOLDS,
  measuredAt = new Date().toISOString(),
}) {
  if (!Array.isArray(interactions) || interactions.length === 0) {
    throw new RangeError('interactions must be a non-empty array.');
  }
  const normalizedInteractions = interactions.map((item, idx) => {
    if (!item || typeof item !== 'object') {
      throw new TypeError(`Invalid interaction entry at index ${idx}.`);
    }
    assertMetricNumber(item.durationMs, `interactions[${idx}].durationMs`);
    return {
      name: String(item.name ?? `interaction-${idx + 1}`),
      category: String(item.category ?? 'general'),
      durationMs: roundMs(item.durationMs),
    };
  });

  const durations = normalizedInteractions.map(item => item.durationMs);
  const stats = summarizeSamples(durations);
  const evaluation = evaluateThresholds(
    {
      coldStartupMs,
      warmStartupMs,
      interactionP95Ms: stats.p95,
    },
    thresholds,
  );

  const byCategory = {};
  for (const item of normalizedInteractions) {
    if (!byCategory[item.category]) byCategory[item.category] = [];
    byCategory[item.category].push(item.durationMs);
  }
  const categoryStats = Object.fromEntries(
    Object.entries(byCategory).map(([category, values]) => [category, summarizeSamples(values)]),
  );

  const report = {
    schemaVersion: 1,
    requirement: 'X-8 (§11)',
    measuredAt,
    host,
    hostSummary: formatHostMetadataSummary(host),
    startup: {
      coldMs: roundMs(coldStartupMs),
      warmMs: roundMs(warmStartupMs),
    },
    interactions: {
      ...stats,
      byCategory: categoryStats,
      samples: normalizedInteractions,
    },
    evaluation,
  };

  assertPiiFree(JSON.stringify(report), 'benchmarkReport');
  return report;
}

export function writeBenchmarkReport(outputPath, report) {
  const serialized = `${JSON.stringify(report, null, 2)}\n`;
  assertPiiFree(serialized, 'benchmarkReportFile');
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, serialized, 'utf8');
  return outputPath;
}

const isEntrypoint =
  Boolean(process.argv[1]) &&
  resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();

if (isEntrypoint) {
  const inputPath = process.argv[2] ? resolve(process.argv[2]) : resolve('test-results', 'perf-x8-baseline.json');
  const parsed = JSON.parse(readFileSync(inputPath, 'utf8'));
  const summary = {
    status: parsed.evaluation?.status ?? 'UNKNOWN',
    hostSummary: parsed.hostSummary ?? formatHostMetadataSummary(collectHostMetadata()),
    coldStartupMs: parsed.startup?.coldMs ?? null,
    warmStartupMs: parsed.startup?.warmMs ?? null,
    interactionCount: parsed.interactions?.count ?? 0,
    p50Ms: parsed.interactions?.p50 ?? null,
    p95Ms: parsed.interactions?.p95 ?? null,
    p99Ms: parsed.interactions?.p99 ?? null,
  };
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
}
