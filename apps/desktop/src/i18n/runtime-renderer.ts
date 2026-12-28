import { resolveLanguage, type LanguageCode } from '../../../../packages/contracts/src/language.ts';

// El preload publica el idioma antes de que se ejecute la página.
export const language: LanguageCode = resolveLanguage(
  (globalThis as { arconteLanguage?: unknown }).arconteLanguage ?? 'es', [],
);
export const english = language === 'en';
document.documentElement.lang = language;
