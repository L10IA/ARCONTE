import assert from 'node:assert/strict';
import { writeFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { cliAgentModels } from '../../packages/contracts/src/cli-agent-project.ts';
import { chatDefaultModel } from '../../packages/contracts/src/model-effort.ts';
import { DEFAULT_CLAUDE_MODEL, USER_PREFERENCES_SCHEMA_VERSION } from '../../packages/contracts/src/preferences.ts';
import { ContinuityBackupService } from '../../packages/core/src/continuity-backup-service.ts';
import { EGM_DEFAULT_MODELS, isAllowedEgmModelForAgent } from '../../packages/core/src/egm-factory-pack.ts';
import { PreferencesService } from '../../packages/core/src/preferences-service.ts';
import { resolveSystemBarDataDir, writeSystemBarThemeSync } from '../../packages/core/src/system-bar-paths.ts';
import { TaskService } from '../../packages/core/src/task-service.ts';
import {
  assertLabSimulatorEnabled,
  isLabSimulatorsEnabled,
  PACKAGED_COORDINATOR_SIMULATION_ERROR,
  PACKAGED_POWER_SIMULATOR_ERROR,
} from '../../apps/desktop/src/main/governance/lab-mode.ts';

const repoRoot = resolve(import.meta.dirname, '..', '..');

test('Opus 5.6 se puede elegir y guardar sin cambiar el modelo inicial del chat y de EGM', t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-prefs-opus-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const model = 'claude-opus-5-6';
  assert.equal(cliAgentModels.claude.find(option => option.id === model)?.name, 'Claude Opus 5.6');
  assert.equal(isAllowedEgmModelForAgent('claude-code', model), true);
  assert.equal(isAllowedEgmModelForAgent('codex', model), false);
  const prefs = new PreferencesService(root);
  assert.equal(prefs.get().defaultCliModels.claude, 'claude-opus-5-5');
  prefs.update({ defaultCliModels: { claude: model } });
  assert.equal(new PreferencesService(root).get().defaultCliModels.claude, model);
  assert.equal(chatDefaultModel('claude'), 'claude-opus-5-5');
  assert.equal(EGM_DEFAULT_MODELS['claude-code'], 'claude-opus-5-5');
});

test('PreferencesService persiste user-preferences-v1.json de forma atómica y viaja en respaldos de continuidad', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-prefs-ola3-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const dataA = join(root, 'a');
  const dataB = join(root, 'b');
  mkdirSync(dataA, { recursive: true });
  mkdirSync(join(dataA, 'preferences')); // Legacy profile.
  mkdirSync(dataB, { recursive: true });

  const service = new PreferencesService(dataA);
  const initial = service.get();
  assert.equal(initial.schemaVersion, USER_PREFERENCES_SCHEMA_VERSION);
  assert.equal(initial.defaultCliModels.claude, DEFAULT_CLAUDE_MODEL);
  assert.equal(initial.defaultCliModels.claude, 'claude-opus-5-5');
  assert.equal(initial.defaultCodexModel, '');
  assert.equal(initial.claudeContinueSessionByDefault, true);
  assert.equal(initial.confirmCloseWithActiveTasks, true);
  assert.equal(initial.syncThemeToSystemBar, true);
  assert.equal(initial.updatedAt, null);
  assert.equal(existsSync(service.statePath), false);

  const updated = service.update({
    defaultCliModels: { claude: 'claude-sonnet-4-6' },
    defaultCodexModel: 'gpt-6.2-astra',
    claudeContinueSessionByDefault: false,
    confirmCloseWithActiveTasks: false,
    syncThemeToSystemBar: false,
  });
  assert.equal(updated.defaultCliModels.claude, 'claude-sonnet-4-6');
  assert.equal(updated.defaultCodexModel, 'gpt-6.2-astra');
  assert.equal(updated.claudeContinueSessionByDefault, false);
  assert.equal(updated.confirmCloseWithActiveTasks, false);
  assert.equal(updated.syncThemeToSystemBar, false);
  assert.ok(updated.updatedAt);
  assert.equal(existsSync(join(dataA, 'preferences', 'user-preferences-v1.json')), true);

  assert.throws(() => service.update({ defaultCliModels: { claude: '--bad-flag' } }), /Modelo inválido/);

  mkdirSync(join(dataA, 'arconte-preferences')); // Empty directory must not mask prior settings.
  const reopened = new PreferencesService(dataA).get();
  assert.deepEqual(reopened, updated);

  // Continuidad respalda y restaura preferences/user-preferences-v1.json
  const backupSvc = new ContinuityBackupService(dataA);
  const { manifest } = await backupSvc.createBackup({ label: 'Con preferencias' });
  assert.ok(manifest.files.some(f => f.relativePath === 'preferences/user-preferences-v1.json'));

  cpSync(backupSvc.backupsRoot, join(dataB, 'backups'), { recursive: true });
  writeFileSync(join(dataB, 'Preferences'), 'Chromium');
  const target = new ContinuityBackupService(dataB);
  await target.restoreBackup(manifest.backupId);
  assert.equal(readFileSync(join(dataB, 'Preferences'), 'utf8'), 'Chromium');
  assert.equal(existsSync(join(dataB, 'arconte-preferences', 'user-preferences-v1.json')), true);
  const roundTrip = await target.createBackup({ label: 'Perfil con Chromium' });
  assert.ok(roundTrip.manifest.files.some(f => f.relativePath === 'preferences/user-preferences-v1.json'));
  new PreferencesService(dataB).update({ confirmCloseWithActiveTasks: true });
  await target.restoreBackup(roundTrip.manifest.backupId);
  assert.equal(readFileSync(join(dataB, 'Preferences'), 'utf8'), 'Chromium');
  assert.deepEqual(new PreferencesService(dataB).get(), updated);
});

test('writeSystemBarThemeSync escribe desktop-sync.json atómicamente sin abrir ni crear hub.db', t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-bar-sync-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const dataRoot = join(root, 'state');
  mkdirSync(dataRoot, { recursive: true });

  const resolved = resolveSystemBarDataDir({ dataRoot, dataDirOverride: dataRoot });
  assert.equal(resolved, join(dataRoot, 'bar'));

  const result = writeSystemBarThemeSync(dataRoot, 'dark', { dataDirOverride: dataRoot });
  assert.equal(result.path, join(dataRoot, 'bar', 'desktop-sync.json'));
  assert.equal(result.payload.schemaVersion, 1);
  assert.equal(result.payload.theme, 'dark');
  assert.equal(existsSync(result.path), true);
  assert.equal(existsSync(join(dataRoot, 'bar', 'hub.db')), false, 'Desktop jamás debe crear ni abrir hub.db');

  const onDisk = JSON.parse(readFileSync(result.path, 'utf8'));
  assert.equal(onDisk.theme, 'dark');
  assert.equal(onDisk.schemaVersion, 1);

  assert.throws(() => writeSystemBarThemeSync(dataRoot, 'invalid' as 'dark', { dataDirOverride: dataRoot }));
});

test('lab-mode bloquea simuladores en build empaquetado (!app.isPackaged) y mantiene catálogo claude-opus-5-5', () => {
  assert.equal(isLabSimulatorsEnabled(false), true);
  assert.equal(isLabSimulatorsEnabled(true), false);

  assert.doesNotThrow(() => assertLabSimulatorEnabled(false, PACKAGED_POWER_SIMULATOR_ERROR));
  assert.throws(
    () => assertLabSimulatorEnabled(true, PACKAGED_POWER_SIMULATOR_ERROR),
    new RegExp(PACKAGED_POWER_SIMULATOR_ERROR),
  );
  assert.throws(
    () => assertLabSimulatorEnabled(true, PACKAGED_COORDINATOR_SIMULATION_ERROR),
    new RegExp(PACKAGED_COORDINATOR_SIMULATION_ERROR),
  );

  // Catálogo y defaults alineados a claude-opus-5-5
  assert.equal(cliAgentModels.claude[0]?.id, 'claude-opus-5-5');
  assert.equal(EGM_DEFAULT_MODELS['claude-code'], 'claude-opus-5-5');

  const powerMain = readFileSync(join(repoRoot, 'apps/desktop/src/main/governance/power.ts'), 'utf8');
  assert.match(powerMain, /assertLabSimulatorEnabled\(app\.isPackaged,\s*PACKAGED_POWER_SIMULATOR_ERROR\)/);

  const teamMain = readFileSync(join(repoRoot, 'apps/desktop/src/main/governance/team-execution.ts'), 'utf8');
  assert.match(teamMain, /assertLabSimulatorEnabled\(app\.isPackaged,\s*PACKAGED_COORDINATOR_SIMULATION_ERROR\)/);
  assert.doesNotMatch(teamMain, /claude-fable-5-2/);

  const forgeExt = readFileSync(join(repoRoot, 'apps/desktop/src/main/forge-external.ts'), 'utf8');
  assert.doesNotMatch(forgeExt, /claude-fable-5-2/);
  assert.match(forgeExt, /PreferencesService/);
});

test('TaskService soporta CRUD completo de tareas locales (completar, renombrar, eliminar)', t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-task-crud-'));
  const service = new TaskService(join(root, 'arconte.sqlite'));
  t.after(() => {
    service.close();
    rmSync(root, { recursive: true, force: true });
  });

  const created = service.createTask({ title: 'Revisar configuración', workspaceId: 'local' });
  assert.equal(created.completed, undefined);

  const completed = service.updateTask(created.id, { completed: true });
  assert.equal(completed.completed, true);
  assert.ok(completed.completedAt);

  const renamed = service.updateTask(created.id, { title: 'Revisar configuración v8', completed: false });
  assert.equal(renamed.title, 'Revisar configuración v8');
  assert.equal(renamed.completed, false);
  assert.equal(renamed.completedAt, null);

  const del = service.deleteTask(created.id);
  assert.equal(del.deleted, true);
  assert.equal(service.getTask(created.id), undefined);
});

test('Estructura de Configuración en 6 categorías, diálogos de confirmación y compatibilidad preservada', () => {
  const settingsSrc = readFileSync(
    join(repoRoot, 'apps/desktop/src/renderer/settings/SettingsWorkspace.tsx'),
    'utf8',
  );
  for (const testId of [
    'settings-nav-appearance-a11y',
    'settings-nav-models',
    'settings-nav-privacy-security',
    'settings-nav-backups-data',
    'settings-nav-bar-shortcuts',
    'settings-nav-integrations',
    'settings-open-dataroot-btn',
    'settings-default-model-claude',
    'settings-default-model-codex',
    'settings-probe-auth-btn',
  ]) {
    assert.ok(settingsSrc.includes(testId), `Falta data-testid ${testId} en SettingsWorkspace.tsx`);
  }
  assert.match(settingsSrc, /labSimulatorsEnabled\s*&&[\s\S]*PowerAndAlertsPanel/);

  const continuitySrc = readFileSync(join(repoRoot, 'apps/desktop/src/renderer/governance/continuity.tsx'), 'utf8');
  assert.match(continuitySrc, /<dialog[\s\S]*continuity-restore-confirm-dialog/);

  const policySrc = readFileSync(join(repoRoot, 'apps/desktop/src/renderer/governance/policy.tsx'), 'utf8');
  assert.match(policySrc, /<dialog[\s\S]*policy-revoke-confirm-dialog/);

  const appearanceSrc = readFileSync(join(repoRoot, 'apps/desktop/src/renderer/ui/appearance.tsx'), 'utf8');
  assert.ok(appearanceSrc.includes("arconte.appearance"));
  assert.ok(appearanceSrc.includes('El aspecto cambió solo para esta sesión. No se pudo guardar la preferencia.'));

  const mainSrc = readFileSync(join(repoRoot, 'apps/desktop/src/renderer/main.tsx'), 'utf8');
  assert.ok(mainSrc.includes('data-testid="nav-settings"'));
  assert.ok(mainSrc.includes('<ArconteMark'));
  assert.ok(!mainSrc.includes('src="./arconte.ico"'));
  assert.ok(mainSrc.includes('<p id="history-title" className="sidebar-history-title">'));
  assert.ok(mainSrc.includes('data-testid="env-probe-auth-btn"'));
  assert.ok(!mainSrc.includes('labSimulatorsEnabled ?? true'), 'UI debe fallar cerrado (?? false) para simuladores');

  const forgeWsSrc = readFileSync(join(repoRoot, 'apps/desktop/src/renderer/forge-workspace.tsx'), 'utf8');
  assert.match(forgeWsSrc, /labSimulatorsEnabled\s*=\s*false/);
  assert.match(forgeWsSrc, /labSimulatorsEnabled\s*&&[\s\S]*forge-actor-select/);
  assert.ok(!forgeWsSrc.includes('data-testid="tab-power"'));
  assert.ok(!forgeWsSrc.includes('<GovernancePanel'));
  assert.ok(!forgeWsSrc.includes('<CollaborationPanel'));

  const prodSrc = readFileSync(join(repoRoot, 'apps/desktop/src/renderer/production/ProjectProductionView.tsx'), 'utf8');
  assert.match(prodSrc, /<CollaborationPanel[\s\S]*labSimulatorsEnabled=\{labSimulatorsEnabled\}/);

  const collabSrc = readFileSync(join(repoRoot, 'apps/desktop/src/renderer/collaboration-panel.tsx'), 'utf8');
  const teamSectionSrc = readFileSync(join(repoRoot, 'apps/desktop/src/renderer/studios/collaboration/TeamRunsSection.tsx'), 'utf8');
  assert.match(collabSrc, /labSimulatorsEnabled\s*=\s*false/);
  assert.match(teamSectionSrc, /labSimulatorsEnabled\s*=\s*false/);
  assert.match(teamSectionSrc, /labSimulatorsEnabled\s*&&[\s\S]*team-failover-/);

  const mainIndexSrc = readFileSync(join(repoRoot, 'apps/desktop/src/main/index.ts'), 'utf8');
  assert.match(mainIndexSrc, /Boolean\(durable\?\.hasActiveWork\)/);
  assert.match(mainIndexSrc, /existing\.workspaceId !== workspaceId/);

  const bridgeUiSrc = readFileSync(join(repoRoot, 'apps/desktop/src/renderer/governance/arconte-hub.tsx'), 'utf8');
  assert.ok(bridgeUiSrc.includes('data-testid="arcontehub-panel"'));
  assert.ok(!bridgeUiSrc.includes('ihub-req-1'));
  assert.ok(!bridgeUiSrc.includes('ihub-file-1'));
});
