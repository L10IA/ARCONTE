import type { StudioSource } from '../../../../../packages/core/src/lienzo-11-document.ts';
import { contentLanguage, exampleIn, exampleTexts } from '../../../../../packages/core/src/lienzo-11-example.ts';
import { bruma } from './bruma.ts';
import lago from './recursos/lago.webp';
import marca from './recursos/marca.webp';

/** Ejemplo con el que empieza un estudio nuevo. Los originales se incluyen en el paquete. */
export const studioSource: StudioSource = {
  template: exampleIn(bruma.prototypes[0]!, exampleTexts(contentLanguage)),
  brand: bruma.brand,
  assets: { 'recursos/marca.webp': marca, 'recursos/lago.webp': lago },
};
