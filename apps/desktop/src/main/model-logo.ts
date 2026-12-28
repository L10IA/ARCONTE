import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { modelBrand } from '../model-brand.ts';

// Only bundled marks may reach the isolated windows. No path or URL from a provider.
const cache = new Map<string, string>();
export function resolveModelLogoDataUrl(modelValue: string | null | undefined, name?: string): string | null {
  if (!modelValue) return null;
  const brand = modelBrand(modelValue, name);
  if (!brand) return null;
  const file = brand[1];
  const stored = cache.get(file);
  if (stored) return stored;
  const mime = file.endsWith('.svg') ? 'image/svg+xml' : 'image/png';
  try {
    const bytes = readFileSync(join(__dirname, 'renderer', 'visual', 'modelos', file));
    const data = `data:${mime};base64,${bytes.toString('base64')}`;
    cache.set(file, data);
    return data;
  } catch {
    return null;
  }
}
