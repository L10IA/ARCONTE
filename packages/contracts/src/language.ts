// Idiomas de la interfaz. Única lista: la usan Main, los preloads, la ventana y la comprobación del catálogo.
export const LANGUAGES = [
  { code: 'es', name: 'Español' },
  { code: 'en', name: 'English' },
] as const;

export type LanguageCode = (typeof LANGUAGES)[number]['code'];
export type LanguagePreference = 'system' | LanguageCode;

export const LANGUAGE_ARGUMENT = '--arconte-language=';

export function isLanguageCode(value: unknown): value is LanguageCode {
  return LANGUAGES.some(language => language.code === value);
}

export function isLanguagePreference(value: unknown): value is LanguagePreference {
  return value === 'system' || isLanguageCode(value);
}

// Windows entrega sus idiomas por orden de preferencia. Se usa el primero que ARCONTE ofrece.
export function resolveLanguage(preference: unknown, systemLanguages: readonly string[]): LanguageCode {
  if (isLanguageCode(preference)) return preference;
  for (const tag of systemLanguages) {
    const match = LANGUAGES.find(language => language.code === tag.toLowerCase().split('-')[0]);
    if (match) return match.code;
  }
  return 'en';
}
