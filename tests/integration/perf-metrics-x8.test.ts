import assert from 'node:assert/strict';
import os from 'node:os';
import test from 'node:test';
// @ts-expect-error build/perf-benchmark.mjs is an untyped ESM helper.
import * as rawPerfBenchmark from '../../build/perf-benchmark.mjs';

interface SampleSummary {
  count: number;
  min: number;
  mean: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

interface ThresholdCheck {
  measuredMs: number;
  targetMs: number;
  comparator: '<=' | '<';
  status: 'PASS' | 'GAP';
}

interface ThresholdEvaluation {
  status: 'PASS' | 'GAP';
  targets: {
    coldStartupMs: number;
    warmStartupMs: number;
    interactionP95Ms: number;
  };
  checks: {
    coldStartup: ThresholdCheck;
    warmStartup: ThresholdCheck;
    interactionP95: ThresholdCheck;
  };
}

interface HostMetadata {
  cpuModel: string;
  cpuCores: number;
  ramGiB: number;
  osPlatform: string;
  osArch: string;
  osRelease: string;
  nodeVersion: string;
  electronVersion: string | null;
}

interface InteractionSample {
  name: string;
  category: string;
  durationMs: number;
}

interface PerfBenchmarkModule {
  DEFAULT_THRESHOLDS: {
    coldStartupMs: number;
    warmStartupMs: number;
    interactionP95Ms: number;
  };
  percentile(samples: number[], p: number): number;
  summarizeSamples(samples: number[]): SampleSummary;
  evaluateThresholds(
    metrics: { coldStartupMs: number; warmStartupMs: number; interactionP95Ms: number },
    thresholds?: { coldStartupMs?: number; warmStartupMs?: number; interactionP95Ms?: number },
  ): ThresholdEvaluation;
  collectHostMetadata(opts?: { electronVersion?: string | null }): HostMetadata;
  formatHostMetadataSummary(metadata: HostMetadata): string;
  findPiiViolations(text: string, opts?: { forbidTokens?: string[] }): string[];
  assertPiiFree(text: string, label?: string, opts?: { forbidTokens?: string[] }): void;
  buildBenchmarkReport(input: {
    coldStartupMs: number;
    warmStartupMs: number;
    interactions: InteractionSample[];
    host: HostMetadata;
    measuredAt?: string;
  }): {
    schemaVersion: number;
    requirement: string;
    measuredAt: string;
    host: HostMetadata;
    hostSummary: string;
    startup: { coldMs: number; warmMs: number };
    interactions: SampleSummary & { byCategory: Record<string, SampleSummary>; samples: InteractionSample[] };
    evaluation: ThresholdEvaluation;
  };
}

const perf = rawPerfBenchmark as unknown as PerfBenchmarkModule;

test('percentile and summarizeSamples calculate accurate stats without mutating input', () => {
  const input = [40, 10, 30, 20, 50];
  const snapshot = [...input];

  assert.equal(perf.percentile(input, 0), 10);
  assert.equal(perf.percentile(input, 50), 30);
  assert.equal(perf.percentile(input, 95), 48);
  assert.equal(perf.percentile(input, 99), 49.6);
  assert.equal(perf.percentile(input, 100), 50);
  assert.deepEqual(input, snapshot);

  assert.equal(perf.percentile([42.126], 95), 42.13);

  const summary = perf.summarizeSamples([100, 20, 40, 60, 80, 10, 30, 50, 70, 90]);
  assert.deepEqual(summary, {
    count: 10,
    min: 10,
    mean: 55,
    p50: 55,
    p95: 95.5,
    p99: 99.1,
    max: 100,
  });

  assert.throws(() => perf.percentile([], 50), RangeError);
  assert.throws(() => perf.percentile([-1, 10], 50), RangeError);
  assert.throws(() => perf.percentile([Number.NaN, 10], 50), RangeError);
  assert.throws(() => perf.percentile([10], 101), RangeError);
});

test('evaluateThresholds classifies PASS and GAP strictly against §11 targets', () => {
  assert.deepEqual(perf.DEFAULT_THRESHOLDS, {
    coldStartupMs: 4000,
    warmStartupMs: 4000,
    interactionP95Ms: 150,
  });

  const passing = perf.evaluateThresholds({
    coldStartupMs: 3200,
    warmStartupMs: 1850,
    interactionP95Ms: 149.99,
  });
  assert.equal(passing.status, 'PASS');
  assert.equal(passing.checks.coldStartup.status, 'PASS');
  assert.equal(passing.checks.warmStartup.status, 'PASS');
  assert.equal(passing.checks.interactionP95.status, 'PASS');

  const interactionBoundaryGap = perf.evaluateThresholds({
    coldStartupMs: 2000,
    warmStartupMs: 1500,
    interactionP95Ms: 150,
  });
  assert.equal(interactionBoundaryGap.status, 'GAP');
  assert.equal(interactionBoundaryGap.checks.interactionP95.status, 'GAP');
  assert.equal(interactionBoundaryGap.checks.coldStartup.status, 'PASS');

  const startupGap = perf.evaluateThresholds({
    coldStartupMs: 4250,
    warmStartupMs: 4100,
    interactionP95Ms: 80,
  });
  assert.equal(startupGap.status, 'GAP');
  assert.equal(startupGap.checks.coldStartup.status, 'GAP');
  assert.equal(startupGap.checks.warmStartup.status, 'GAP');
  assert.equal(startupGap.checks.interactionP95.status, 'PASS');
});

test('collectHostMetadata and PII guard omit usernames, hostnames, and local paths', () => {
  const host = perf.collectHostMetadata({ electronVersion: '45.3.0' });
  assert.ok(host.cpuModel.length > 0);
  assert.ok(host.cpuCores >= 1);
  assert.ok(host.ramGiB > 0);
  assert.equal(host.osPlatform, os.platform());
  assert.equal(host.osArch, os.arch());
  assert.equal(host.osRelease, os.release());
  assert.equal(host.nodeVersion, process.versions.node);
  assert.equal(host.electronVersion, '45.3.0');

  const summary = perf.formatHostMetadataSummary(host);
  assert.match(summary, /OS /);
  assert.match(summary, /RAM \d+(?:\.\d+)? GiB/);
  assert.match(summary, /Electron 45\.3\.0/);

  const serialized = JSON.stringify({ host, summary });
  assert.equal(serialized.includes(os.homedir()), false);
  if (os.hostname().length >= 3) {
    assert.equal(serialized.toLowerCase().includes(os.hostname().toLowerCase()), false);
  }
  const username = os.userInfo().username;
  if (username.length >= 3) {
    assert.equal(serialized.toLowerCase().includes(username.toLowerCase()), false);
  }

  assert.throws(() => perf.assertPiiFree('C:\\Users\\sample-user\\repo', 'synthetic-win'), /windows-user-path/);
  assert.throws(() => perf.assertPiiFree('/home/sample-user/work', 'synthetic-posix'), /posix-user-path/);
  assert.throws(() => perf.assertPiiFree('person@corp-domain.org', 'synthetic-email'), /email-address/);
  assert.doesNotThrow(() => perf.assertPiiFree('tester@example.com', 'reserved-example-email'));
});

test('buildBenchmarkReport produces a deterministic PII-free summary report', () => {
  const host = perf.collectHostMetadata({ electronVersion: '45.3.0' });
  const interactions: InteractionSample[] = Array.from({ length: 30 }, (_, index) => ({
    name: `action-${index + 1}`,
    category: index % 2 === 0 ? 'navigation' : 'controls',
    durationMs: 25 + index,
  }));

  const report = perf.buildBenchmarkReport({
    coldStartupMs: 2800,
    warmStartupMs: 1400,
    interactions,
    host,
    measuredAt: '2026-12-08T16:00:00.000Z',
  });

  assert.equal(report.schemaVersion, 1);
  assert.equal(report.requirement, 'X-8 (§11)');
  assert.equal(report.interactions.count, 30);
  assert.equal(report.interactions.byCategory.navigation?.count, 15);
  assert.equal(report.interactions.byCategory.controls?.count, 15);
  assert.equal(report.evaluation.status, 'PASS');
});
