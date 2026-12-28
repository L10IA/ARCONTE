import { LANGUAGE_ARGUMENT, resolveLanguage, type LanguageCode } from '../../../../packages/contracts/src/language.ts';

const argument = process.argv.find(value => value.startsWith(LANGUAGE_ARGUMENT))?.slice(LANGUAGE_ARGUMENT.length);
export const language: LanguageCode = resolveLanguage(argument ?? 'es', []);
export const english = language === 'en';
