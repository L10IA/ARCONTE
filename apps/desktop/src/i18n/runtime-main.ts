// Se evalúa antes que cualquier otro módulo de Main: muchos textos son constantes de módulo y
// quedan fijados al cargarse. Por eso lee la preferencia por su cuenta y nunca interrumpe el arranque.
import { app } from 'electron';
import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { resolveLanguage, type LanguageCode } from '../../../../packages/contracts/src/language.ts';

function storedPreference(): unknown {
  const root = process.env.ARCONTE_DATA_DIR ?? join(process.env.LOCALAPPDATA ?? app.getPath('appData'), 'ARCONTE', 'state');
  if (!isAbsolute(root)) return undefined;
  // Mismo orden que preferencesFolder(): la carpeta nueva tiene prioridad cuando ya guarda un archivo.
  for (const folder of ['arconte-preferences', 'preferences']) {
    try {
      const stored: unknown = JSON.parse(readFileSync(join(root, folder, 'user-preferences-v1.json'), 'utf8'));
      return stored && typeof stored === 'object' ? (stored as { language?: unknown }).language : undefined;
    } catch { /* Sin archivo legible se usa el idioma de Windows. PreferencesService informa de los daños. */ }
  }
  return undefined;
}

export const language: LanguageCode = resolveLanguage(
  process.env.ARCONTE_LANGUAGE || storedPreference(),
  app.getPreferredSystemLanguages(),
);
export const english = language === 'en';
