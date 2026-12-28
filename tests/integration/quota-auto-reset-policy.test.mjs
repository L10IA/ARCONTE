import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  DEFAULT_QUOTA_AUTO_RESET_ENABLED,
  DEFAULT_QUOTA_AUTO_RESET_USED_PERCENT,
} from '../../packages/contracts/src/preferences.ts';
import { PreferencesService } from '../../packages/core/src/preferences-service.ts';
import {
  needsQuotaReset,
  parseCliInvocation,
  resolveQuotaAutoResetPolicy,
  runMcpCallCli,
} from '../../packages/mcp-bridges/src/mcp-call-cli.mjs';

function makeWorktree(t) {
  const root = mkdtempSync(join(tmpdir(), 'arconte-quota-reset-wt-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.git'));
  return root;
}

test('PreferencesService: reinicio automático de cuota desactivado por defecto y umbral configurable 1..99', t => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'arconte-quota-prefs-'));
  t.after(() => rmSync(dataRoot, { recursive: true, force: true }));

  const service = new PreferencesService(dataRoot, { now: () => new Date('2026-12-09T10:55:00.000Z') });
  const initial = service.get();
  assert.equal(initial.quotaAutoResetEnabled, DEFAULT_QUOTA_AUTO_RESET_ENABLED);
  assert.equal(initial.quotaAutoResetEnabled, false);
  assert.equal(initial.quotaAutoResetTriggerUsedPercent, DEFAULT_QUOTA_AUTO_RESET_USED_PERCENT);
  assert.equal(initial.quotaAutoResetTriggerUsedPercent, 99);

  const updated = service.update({ quotaAutoResetEnabled: true, quotaAutoResetTriggerUsedPercent: 85 });
  assert.equal(updated.quotaAutoResetEnabled, true);
  assert.equal(updated.quotaAutoResetTriggerUsedPercent, 85);
  assert.equal(service.get().quotaAutoResetEnabled, true);
  assert.equal(service.get().quotaAutoResetTriggerUsedPercent, 85);

  assert.throws(() => service.update({ quotaAutoResetTriggerUsedPercent: 0 }), /entre 1 y 99/);
  assert.throws(() => service.update({ quotaAutoResetTriggerUsedPercent: 100 }), /entre 1 y 99/);
  assert.throws(() => service.update({ quotaAutoResetTriggerUsedPercent: 95.5 }), /entre 1 y 99/);
  assert.throws(() => service.update({ quotaAutoResetEnabled: 'si' }), /booleano/);

  // Compatibilidad hacia atrás con archivos v1 previos que no incluían estas claves.
  writeFileSync(
    service.statePath,
    JSON.stringify({ schemaVersion: 1, defaultCliModels: { claude: 'claude-opus-5-5' } }, null, 2),
    'utf8',
  );
  const legacy = service.get();
  assert.equal(legacy.quotaAutoResetEnabled, false);
  assert.equal(legacy.quotaAutoResetTriggerUsedPercent, 99);
});

test('resolveQuotaAutoResetPolicy y needsQuotaReset respetan desactivado por defecto, umbral y precedencia', t => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'arconte-quota-policy-'));
  t.after(() => rmSync(dataRoot, { recursive: true, force: true }));

  assert.equal(needsQuotaReset({ usedPercent: 100, remainingPercent: 0, shouldReset: true }), false);

  const def = resolveQuotaAutoResetPolicy({ env: {}, dataRoot });
  assert.deepEqual(def, { enabled: false, triggerUsedPercent: 99, source: 'default' });

  const service = new PreferencesService(dataRoot);
  service.update({ quotaAutoResetEnabled: true, quotaAutoResetTriggerUsedPercent: 85 });

  const fromPrefs = resolveQuotaAutoResetPolicy({ env: {}, dataRoot });
  assert.deepEqual(fromPrefs, { enabled: true, triggerUsedPercent: 85, source: 'preferences' });
  assert.equal(needsQuotaReset({ usedPercent: 84, remainingPercent: 16 }, fromPrefs), false);
  assert.equal(needsQuotaReset({ usedPercent: 85, remainingPercent: 15 }, fromPrefs), true);

  const fromEnv = resolveQuotaAutoResetPolicy({
    env: { ARCONTE_AUTO_QUOTA_RESET: '0', ARCONTE_AUTO_QUOTA_RESET_USED_PERCENT: '90' },
    dataRoot,
  });
  assert.deepEqual(fromEnv, { enabled: false, triggerUsedPercent: 90, source: 'env' });
  assert.equal(needsQuotaReset({ usedPercent: 100, remainingPercent: 0, shouldReset: true }, fromEnv), false);

  const fromCli = resolveQuotaAutoResetPolicy({
    env: { ARCONTE_AUTO_QUOTA_RESET: '0', ARCONTE_AUTO_QUOTA_RESET_USED_PERCENT: '90' },
    dataRoot,
    autoResetEnabled: true,
    autoResetUsedPercent: 99,
  });
  assert.deepEqual(fromCli, { enabled: true, triggerUsedPercent: 99, source: 'cli' });
  assert.equal(needsQuotaReset({ remainingPercent: 2 }, fromCli), false);
  assert.equal(needsQuotaReset({ remainingPercent: 1 }, fromCli), true);
});

test('parseCliInvocation y runMcpCallCli aplican el reinicio automático solo cuando está habilitado y alcanza el umbral', async t => {
  const root = makeWorktree(t);
  const dataRoot = mkdtempSync(join(tmpdir(), 'arconte-quota-cli-data-'));
  t.after(() => rmSync(dataRoot, { recursive: true, force: true }));

  const parsedDefault = parseCliInvocation(['codex', 'codex_ask', '--project-root', root], {});
  assert.equal('autoResetEnabled' in parsedDefault, false);

  const parsedCustom = parseCliInvocation(
    ['codex', 'codex_ask', '--project-root', root, '--auto-reset', '--auto-reset-used-percent', '85'],
    {},
  );
  assert.equal(parsedCustom.autoResetEnabled, true);
  assert.equal(parsedCustom.autoResetUsedPercent, 85);
  assert.throws(
    () => parseCliInvocation(['codex', 'codex_ask', '--project-root', root, '--auto-reset', '--no-auto-reset'], {}),
    /No puedes combinar/,
  );
  assert.throws(
    () => parseCliInvocation(['codex', 'codex_ask', '--project-root', root, '--auto-reset-used-percent', '100'], {}),
    /entre 1 y 99/,
  );

  let resetCalls = 0;
  let preQuotaMock = { ok: true, usedPercent: 100, remainingPercent: 0, shouldReset: true, ordinaryUsageAllowed: true };

  const makeClient = () => ({
    initialize: async () => {},
    close: async () => {},
    callTool: async name => {
      if (name === 'codex_quota') {
        const snap = resetCalls === 0 ? preQuotaMock : { ok: true, usedPercent: 0, remainingPercent: 100, ordinaryUsageAllowed: true };
        return { structuredContent: snap };
      }
      return { content: [{ type: 'text', text: 'OK' }], structuredContent: { ok: true } };
    },
  });

  // 1) Por defecto (desactivado), no canjea crédito ni con 0 % restante.
  const disabledOutcome = await runMcpCallCli({
    provider: 'codex',
    toolName: 'codex_ask',
    rawArgs: { prompt: 'revisa', cwd: root },
    projectRoot: root,
    dataRoot,
    diagnosticsDir: join(dataRoot, 'diagnostics'),
    env: {},
    resolveCodexBin: () => 'codex.exe',
    consumeReset: async () => {
      resetCalls += 1;
      return { ok: true, outcome: 'consumed', ordinaryUsageAllowed: true, postSummary: { usedPercent: 0 } };
    },
    createClient: makeClient,
  });
  assert.equal(disabledOutcome.exitCode, 0);
  assert.equal(resetCalls, 0);

  // 2) Activado al 85 % usado en preferencias del usuario: con 84 % no dispara, con 85 % sí dispara.
  new PreferencesService(dataRoot).update({ quotaAutoResetEnabled: true, quotaAutoResetTriggerUsedPercent: 85 });

  preQuotaMock = { ok: true, usedPercent: 84, remainingPercent: 16, ordinaryUsageAllowed: true };
  const belowOutcome = await runMcpCallCli({
    provider: 'codex',
    toolName: 'codex_ask',
    rawArgs: { prompt: 'revisa', cwd: root },
    projectRoot: root,
    dataRoot,
    diagnosticsDir: join(dataRoot, 'diagnostics-below'),
    env: {},
    resolveCodexBin: () => 'codex.exe',
    consumeReset: async () => {
      resetCalls += 1;
      return { ok: true, outcome: 'consumed', ordinaryUsageAllowed: true, postSummary: { usedPercent: 0 } };
    },
    createClient: () => ({
      initialize: async () => {},
      close: async () => {},
      callTool: async name =>
        name === 'codex_quota'
          ? { structuredContent: preQuotaMock }
          : { content: [{ type: 'text', text: 'OK' }], structuredContent: { ok: true } },
    }),
  });
  assert.equal(belowOutcome.exitCode, 0);
  assert.equal(resetCalls, 0);

  preQuotaMock = { ok: true, usedPercent: 85, remainingPercent: 15, ordinaryUsageAllowed: true };
  const hitOutcome = await runMcpCallCli({
    provider: 'codex',
    toolName: 'codex_ask',
    rawArgs: { prompt: 'revisa', cwd: root },
    projectRoot: root,
    dataRoot,
    diagnosticsDir: join(dataRoot, 'diagnostics-hit'),
    env: {},
    resolveCodexBin: () => 'codex.exe',
    consumeReset: async () => {
      resetCalls += 1;
      return { ok: true, outcome: 'consumed', ordinaryUsageAllowed: true, postSummary: { usedPercent: 0 } };
    },
    createClient: makeClient,
  });
  assert.equal(hitOutcome.exitCode, 0);
  assert.equal(resetCalls, 1);
});
