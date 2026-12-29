import type { UpdateChoice } from './desktop-update.ts';
import type { LanguagePreference } from './language.ts';

export const USER_PREFERENCES_SCHEMA_VERSION = 1 as const;
export const DEFAULT_CLAUDE_MODEL = 'claude-opus-5-5' as const;
export const DEFAULT_QUOTA_AUTO_RESET_ENABLED = false as const;
export const DEFAULT_QUOTA_AUTO_RESET_USED_PERCENT = 99 as const;
export const MIN_QUOTA_AUTO_RESET_USED_PERCENT = 1 as const;
export const MAX_QUOTA_AUTO_RESET_USED_PERCENT = 99 as const;

export interface DefaultCliModels {
  claude: string;
  gemini?: string;
  opencode?: string;
  kimi?: string;
  deepseek?: string;
}

export interface NotificationPreferences {
  enabled:boolean;
  task:boolean;
  question:boolean;
  permission:boolean;
  update:boolean;
}
export const notificationDefaults: Readonly<NotificationPreferences> = Object.freeze({
  enabled:false, task:true, question:true, permission:true, update:false,
});
export interface UserPreferencesV1 {
  notifications?:NotificationPreferences;
  schemaVersion: typeof USER_PREFERENCES_SCHEMA_VERSION;
  defaultCliModels: DefaultCliModels;
  defaultCodexModel: string;
  claudeContinueSessionByDefault: boolean;
  confirmCloseWithActiveTasks: boolean;
  syncThemeToSystemBar: boolean;
  quotaAutoResetEnabled: boolean;
  quotaAutoResetTriggerUsedPercent: number;
  /** Se aplica al abrir ARCONTE. */
  language: LanguagePreference;
  /** Permiso para buscar versiones nuevas en GitHub. Empieza en `ask`: no busca hasta que se responda. */
  updateChecks: UpdateChoice;
  updatedAt: string | null;
}

export interface UpdateUserPreferencesInput {
  notifications?:NotificationPreferences;
  defaultCliModels?: Partial<DefaultCliModels>;
  defaultCodexModel?: string;
  claudeContinueSessionByDefault?: boolean;
  confirmCloseWithActiveTasks?: boolean;
  syncThemeToSystemBar?: boolean;
  quotaAutoResetEnabled?: boolean;
  quotaAutoResetTriggerUsedPercent?: number;
  language?: LanguagePreference;
  updateChecks?: UpdateChoice;
}

export interface OpenDataRootResult {
  opened: boolean;
  path: string;
  detail?: string;
}

export interface UserPreferencesApi {
  get(): Promise<UserPreferencesV1>;
  update(patch: UpdateUserPreferencesInput): Promise<UserPreferencesV1>;
  openDataRoot(): Promise<OpenDataRootResult>;
  /** Cierra y vuelve a abrir ARCONTE. Devuelve false si se cancela por trabajo en curso. */
  restart(): Promise<boolean>;
}
