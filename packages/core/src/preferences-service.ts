import { existsSync, lstatSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  DEFAULT_CLAUDE_MODEL,
  DEFAULT_QUOTA_AUTO_RESET_ENABLED,
  DEFAULT_QUOTA_AUTO_RESET_USED_PERCENT,
  MAX_QUOTA_AUTO_RESET_USED_PERCENT,
  MIN_QUOTA_AUTO_RESET_USED_PERCENT,
  USER_PREFERENCES_SCHEMA_VERSION,
  type DefaultCliModels,
  type UpdateUserPreferencesInput,
  type UserPreferencesV1,
  notificationDefaults,
  type NotificationPreferences,
} from '../../contracts/src/preferences.ts';
import type { UpdateChoice } from '../../contracts/src/desktop-update.ts';
import { isLanguagePreference } from '../../contracts/src/language.ts';
import {
  assertNoSymlinkSegments,
  ensurePlainDirectory,
  isLocalAbsolutePath,
  readBoundedFileByFd,
  writeBytesAtomic,
} from './security-primitives.ts';

const MAX_PREFERENCES_BYTES = 256 * 1024;
const SAFE_MODEL_ID_PATTERN = /^[a-zA-Z0-9._:/-]{1,128}$/;
const OPTIONAL_CLI_PROVIDERS = ['gemini', 'opencode', 'kimi', 'deepseek'] as const;

export interface PreferencesServiceOptions {
  now?: () => Date;
}

function isSafeModelId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_MODEL_ID_PATTERN.test(value.trim()) && !value.trim().startsWith('-');
}

function isValidQuotaUsedPercent(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= MIN_QUOTA_AUTO_RESET_USED_PERCENT &&
    value <= MAX_QUOTA_AUTO_RESET_USED_PERCENT
  );
}

function normalizeModelId(value: unknown, field: string, allowEmpty = false): string {
  if (typeof value !== 'string') {
    throw new Error(`La preferencia "${field}" debe ser texto.`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    if (allowEmpty) return '';
    throw new Error(`La preferencia "${field}" no puede estar vacía.`);
  }
  if (!SAFE_MODEL_ID_PATTERN.test(trimmed) || trimmed.startsWith('-')) {
    throw new Error(`Modelo inválido en "${field}": "${trimmed}".`);
  }
  return trimmed;
}

function isNotifications(input:unknown):input is NotificationPreferences {
  if (!input || typeof input!=='object' || Array.isArray(input)) return false;
  const fields=Object.keys(notificationDefaults);
  return Object.keys(input).length===fields.length && fields.every(k=>Object.hasOwn(input,k) &&
    typeof (input as Record<string,unknown>)[k]==='boolean');
}

function isUpdateChoice(value: unknown): value is UpdateChoice {
  return value === 'ask' || value === 'on' || value === 'off';
}

function defaultPreferences(): UserPreferencesV1 {
  return {
    notifications:{...notificationDefaults},
    schemaVersion: USER_PREFERENCES_SCHEMA_VERSION,
    defaultCliModels: {
      claude: DEFAULT_CLAUDE_MODEL,
    },
    defaultCodexModel: '',
    claudeContinueSessionByDefault: true,
    confirmCloseWithActiveTasks: true,
    syncThemeToSystemBar: true,
    quotaAutoResetEnabled: DEFAULT_QUOTA_AUTO_RESET_ENABLED,
    quotaAutoResetTriggerUsedPercent: DEFAULT_QUOTA_AUTO_RESET_USED_PERCENT,
    language: 'system',
    updateChecks: 'ask',
    updatedAt: null,
  };
}

function sanitizeStoredPreferences(raw: unknown): UserPreferencesV1 {
  const base = defaultPreferences();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return base;
  }
  const record = raw as Record<string, unknown>;
  if (record.schemaVersion !== undefined && record.schemaVersion !== USER_PREFERENCES_SCHEMA_VERSION) {
    throw new Error('Versión de preferencias incompatible.');
  }

  const models: DefaultCliModels = { claude: DEFAULT_CLAUDE_MODEL };
  const rawModels = record.defaultCliModels;
  if (rawModels && typeof rawModels === 'object' && !Array.isArray(rawModels)) {
    const modelMap = rawModels as Record<string, unknown>;
    if (isSafeModelId(modelMap.claude)) {
      models.claude = modelMap.claude.trim();
    }
    for (const provider of OPTIONAL_CLI_PROVIDERS) {
      if (isSafeModelId(modelMap[provider])) {
        models[provider] = modelMap[provider].trim();
      }
    }
  }

  const defaultCodexModel =
    typeof record.defaultCodexModel === 'string' &&
    (record.defaultCodexModel.trim() === '' || isSafeModelId(record.defaultCodexModel))
      ? record.defaultCodexModel.trim()
      : '';

  return {
    schemaVersion: USER_PREFERENCES_SCHEMA_VERSION,
    notifications:isNotifications(record.notifications)?{...record.notifications}:{...notificationDefaults},
    defaultCliModels: models,
    defaultCodexModel,
    claudeContinueSessionByDefault:
      typeof record.claudeContinueSessionByDefault === 'boolean'
        ? record.claudeContinueSessionByDefault
        : base.claudeContinueSessionByDefault,
    confirmCloseWithActiveTasks:
      typeof record.confirmCloseWithActiveTasks === 'boolean'
        ? record.confirmCloseWithActiveTasks
        : base.confirmCloseWithActiveTasks,
    syncThemeToSystemBar:
      typeof record.syncThemeToSystemBar === 'boolean'
        ? record.syncThemeToSystemBar
        : base.syncThemeToSystemBar,
    quotaAutoResetEnabled:
      typeof record.quotaAutoResetEnabled === 'boolean'
        ? record.quotaAutoResetEnabled
        : base.quotaAutoResetEnabled,
    quotaAutoResetTriggerUsedPercent: isValidQuotaUsedPercent(record.quotaAutoResetTriggerUsedPercent)
      ? record.quotaAutoResetTriggerUsedPercent
      : base.quotaAutoResetTriggerUsedPercent,
    language: isLanguagePreference(record.language) ? record.language : base.language,
    updateChecks: isUpdateChoice(record.updateChecks) ? record.updateChecks : base.updateChecks,
    updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : null,
  };
}

// Chromium owns a file named Preferences in the same Windows profile.
// Retain legacy directories, but never create one that collides with the browser.
export function preferencesFolder(root: string): 'preferences' | 'arconte-preferences' {
  const legacy = lstatSync(join(root, 'preferences'), { throwIfNoEntry: false });
  if (!legacy?.isDirectory()) return 'arconte-preferences';
  const current = lstatSync(join(root, 'arconte-preferences'), { throwIfNoEntry: false });
  if (!current) return 'preferences';
  return current.isDirectory() && !lstatSync(join(root, 'arconte-preferences', 'user-preferences-v1.json'), { throwIfNoEntry: false })
    ? 'preferences' : 'arconte-preferences';
}

export class PreferencesService {
  private readonly notificationListeners=new Set<(prefs:NotificationPreferences)=>void>();
  onNotifications(handler:(prefs:NotificationPreferences)=>void) {
    this.notificationListeners.add(handler);
    return ()=>this.notificationListeners.delete(handler);
  }
  readonly dataRoot: string;
  readonly preferencesDir: string;
  readonly statePath: string;
  private readonly now: () => Date;

  constructor(dataRoot: string, options: PreferencesServiceOptions = {}) {
    if (!isLocalAbsolutePath(dataRoot)) {
      throw new Error('PreferencesService requiere una ruta dataRoot absoluta y local.');
    }
    this.dataRoot = resolve(dataRoot);
    this.preferencesDir = join(this.dataRoot, preferencesFolder(this.dataRoot));
    this.statePath = join(this.preferencesDir, 'user-preferences-v1.json');
    this.now = options.now ?? (() => new Date());
  }

  get(): UserPreferencesV1 {
    assertNoSymlinkSegments(this.dataRoot);
    assertNoSymlinkSegments(this.statePath, { allowMissingSuffix: true });
    if (!existsSync(this.statePath)) {
      return defaultPreferences();
    }
    const content = readBoundedFileByFd(this.statePath, MAX_PREFERENCES_BYTES).toString('utf8');
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      throw new Error('El archivo de preferencias de usuario no contiene JSON válido.');
    }
    return sanitizeStoredPreferences(parsed);
  }

  update(patch: UpdateUserPreferencesInput): UserPreferencesV1 {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new Error('Los cambios de preferencias deben enviarse como un objeto.');
    }
    const current = this.get();
    const nextModels: DefaultCliModels = { ...current.defaultCliModels };

    if (patch.defaultCliModels !== undefined) {
      if (!patch.defaultCliModels || typeof patch.defaultCliModels !== 'object' || Array.isArray(patch.defaultCliModels)) {
        throw new Error('defaultCliModels debe ser un objeto válido.');
      }
      if (patch.defaultCliModels.claude !== undefined) {
        nextModels.claude = normalizeModelId(patch.defaultCliModels.claude, 'defaultCliModels.claude', false);
      }
      for (const provider of OPTIONAL_CLI_PROVIDERS) {
        const val = patch.defaultCliModels[provider];
        if (val !== undefined) {
          const normalized = normalizeModelId(val, `defaultCliModels.${provider}`, true);
          if (normalized) nextModels[provider] = normalized;
          else delete nextModels[provider];
        }
      }
    }

    const nextCodexModel =
      patch.defaultCodexModel !== undefined
        ? normalizeModelId(patch.defaultCodexModel, 'defaultCodexModel', true)
        : current.defaultCodexModel;

    if (patch.claudeContinueSessionByDefault !== undefined && typeof patch.claudeContinueSessionByDefault !== 'boolean') {
      throw new Error('claudeContinueSessionByDefault debe ser booleano.');
    }
    if (patch.confirmCloseWithActiveTasks !== undefined && typeof patch.confirmCloseWithActiveTasks !== 'boolean') {
      throw new Error('confirmCloseWithActiveTasks debe ser booleano.');
    }
    if (patch.syncThemeToSystemBar !== undefined && typeof patch.syncThemeToSystemBar !== 'boolean') {
      throw new Error('syncThemeToSystemBar debe ser booleano.');
    }
    if (patch.quotaAutoResetEnabled !== undefined && typeof patch.quotaAutoResetEnabled !== 'boolean') {
      throw new Error('quotaAutoResetEnabled debe ser booleano.');
    }
    if (
      patch.quotaAutoResetTriggerUsedPercent !== undefined &&
      !isValidQuotaUsedPercent(patch.quotaAutoResetTriggerUsedPercent)
    ) {
      throw new Error(
        `quotaAutoResetTriggerUsedPercent debe ser un entero entre ${MIN_QUOTA_AUTO_RESET_USED_PERCENT} y ${MAX_QUOTA_AUTO_RESET_USED_PERCENT}.`,
      );
    }

    if (patch.language !== undefined && !isLanguagePreference(patch.language)) {
      throw new Error('El idioma elegido no está disponible.');
    }

    if (patch.updateChecks !== undefined && !isUpdateChoice(patch.updateChecks)) {
      throw new Error('La búsqueda de versiones debe estar activada o desactivada.');
    }

    if (patch.notifications!==undefined && !isNotifications(patch.notifications)) throw new Error('Selección de notificaciones inválida.');
    const notifications={...(patch.notifications??current.notifications??notificationDefaults)};
    const next: UserPreferencesV1 = {
      notifications,
      schemaVersion: USER_PREFERENCES_SCHEMA_VERSION,
      defaultCliModels: nextModels,
      defaultCodexModel: nextCodexModel,
      claudeContinueSessionByDefault:
        patch.claudeContinueSessionByDefault ?? current.claudeContinueSessionByDefault,
      confirmCloseWithActiveTasks:
        patch.confirmCloseWithActiveTasks ?? current.confirmCloseWithActiveTasks,
      syncThemeToSystemBar:
        patch.syncThemeToSystemBar ?? current.syncThemeToSystemBar,
      quotaAutoResetEnabled:
        patch.quotaAutoResetEnabled ?? current.quotaAutoResetEnabled,
      quotaAutoResetTriggerUsedPercent:
        patch.quotaAutoResetTriggerUsedPercent ?? current.quotaAutoResetTriggerUsedPercent,
      language: patch.language ?? current.language,
      updateChecks: patch.updateChecks ?? current.updateChecks,
      updatedAt: this.now().toISOString(),
    };

    ensurePlainDirectory(this.preferencesDir);
    writeBytesAtomic(this.statePath, JSON.stringify(next, null, 2) + '\n');
    if (patch.notifications!==undefined) {
      for (const listener of this.notificationListeners) {
        try { listener({...notifications}); } catch { /* Already committed. */ }
      }
    }
    return next;
  }
}
