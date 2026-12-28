// Lectores estrictos de lo guardado: un valor con otra forma se descarta en vez de llegar a la vista.
export type Reader<T> = (value: unknown) => T | undefined;
type OptionalKeys<T> = { [K in keyof T]-?: undefined extends T[K] ? K : never }[keyof T];
type Readers<T> = { [K in keyof T]-?: Reader<Exclude<T[K], undefined>> };

export const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
export const text: Reader<string> = value => typeof value === 'string' ? value : undefined;
export const flag: Reader<boolean> = value => typeof value === 'boolean' ? value : undefined;
export const oneOf = <T extends string>(options: readonly T[]): Reader<T> => value => options.find(option => option === value);
export const either = <A, B>(first: Reader<A>, second: Reader<B>): Reader<A | B> => value => first(value) ?? second(value);

export const list = <T>(item: Reader<T>): Reader<T[]> => value => {
  if (!Array.isArray(value)) return;
  const items = value.map(entry => item(entry));
  return items.includes(undefined) ? undefined : items as T[];
};

/** Conserva las entradas que se entienden. */
export const table = <T>(item: Reader<T>): Reader<Record<string, T>> => value => {
  if (!isRecord(value)) return;
  return Object.fromEntries(Object.entries(value).flatMap(([key, entry]) => {
    const found = item(entry);
    return found === undefined ? [] : [[key, found]];
  }));
};

/** Exige los campos obligatorios y retira los opcionales que no se entienden. El tipo obliga a declararlos todos. */
export function shape<T extends object>(required: Readers<Omit<T, OptionalKeys<T>>>, optional: Readers<Pick<T, OptionalKeys<T>>>): Reader<T> {
  return value => {
    if (!isRecord(value)) return;
    const found: Record<string, unknown> = {};
    for (const [key, read] of Object.entries<Reader<unknown>>(required)) {
      found[key] = read(value[key]);
      if (found[key] === undefined) return;
    }
    for (const [key, read] of Object.entries<Reader<unknown>>(optional)) {
      const field = read(value[key]);
      if (field !== undefined) found[key] = field;
    }
    return found as T;
  };
}
