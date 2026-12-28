import { isDeepStrictEqual } from 'node:util';

type Validator = (value: unknown) => boolean;

const types: Record<string, Validator> = {
  null: value => value === null,
  boolean: value => typeof value === 'boolean',
  object: value => !!object(value),
  array: Array.isArray,
  string: value => typeof value === 'string',
  number: value => typeof value === 'number' && Number.isFinite(value),
  integer: value => Number.isInteger(value),
};

export function object(value: unknown): Record<string, unknown> | undefined {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
}

function invalidSchema(): never {
  throw new Error('Esquema de acción inválido o no soportado.');
}

function schemaPattern(source: unknown): RegExp {
  // Una secuencia de literales, clases y escapes simples. Una sola repetición
  // variable evita el backtracking multiplicativo en el proceso anfitrión.
  if (typeof source !== 'string' || source.length > 128) invalidSchema();
  const body = source.replace(/^\^/, '').replace(/(?<!\\)\$$/, '');
  const atom = /^(?:\[(?:\\.|[^\]\\])*\]|\\[dDsSwW.^$*+?{}\[\]\\/-]|[^\[\]\\()*+?{}|^$])([*+?]|\{\d{1,3}(?:,\d{0,3})?\})?/u;
  let rest = body;
  let variable = 0;
  while (rest) {
    const token = atom.exec(rest);
    if (!token) invalidSchema();
    const quantifier = token[1];
    if (quantifier && !/^\{\d+\}$/.test(quantifier) && ++variable > 1) invalidSchema();
    rest = rest.slice(token[0].length);
  }
  return new RegExp(source, 'u');
}

/**
 * Perfil JSON Schema del host. Las palabras clave desconocidas y los esquemas
 * mal formados fallan antes de ejecutar, incluso dentro de propiedades opcionales.
 */
export function compileModuleSchema(raw: Record<string, unknown>): Validator {
  let nodes = 0;
  function compile(schema: unknown, depth: number): Validator {
    if (++nodes > 512 || depth > 32) invalidSchema();
    if (typeof schema === 'boolean') return () => schema;
    const record = object(schema);
    if (!record) invalidSchema();
    const validators: Validator[] = [];
    for (const [key, rule] of Object.entries(record)) {
      switch (key) {
        case 'title':
        case 'description':
          if (typeof rule !== 'string') invalidSchema();
          break;
        case 'type': {
          const names: unknown[] = Array.isArray(rule) ? rule : [rule];
          if (!names.length || names.some(name => typeof name !== 'string' || !Object.hasOwn(types, name))) invalidSchema();
          const checks = names.map(name => types[name as string]!);
          validators.push(value => checks.some(check => check(value)));
          break;
        }
        case 'const':
          validators.push(value => isDeepStrictEqual(value, rule));
          break;
        case 'enum':
          if (!Array.isArray(rule) || !rule.length) invalidSchema();
          validators.push(value => rule.some(candidate => isDeepStrictEqual(value, candidate)));
          break;
        case 'required':
          if (!Array.isArray(rule) || rule.some(name => typeof name !== 'string')) invalidSchema();
          validators.push(value => {
            const item = object(value);
            return !item || rule.every(name => Object.hasOwn(item, name));
          });
          break;
        case 'properties': {
          const properties = object(rule);
          if (!properties) invalidSchema();
          const checks = Object.entries(properties).map(([name, child]) => [name, compile(child, depth + 1)] as const);
          validators.push(value => {
            const item = object(value);
            return !item || checks.every(([name, check]) => !Object.hasOwn(item, name) || check(item[name]));
          });
          break;
        }
        case 'additionalProperties': {
          const check = compile(rule, depth + 1);
          const properties = object(record.properties) ?? {};
          validators.push(value => {
            const item = object(value);
            return !item || Object.keys(item).every(name => Object.hasOwn(properties, name) || check(item[name]));
          });
          break;
        }
        case 'items': {
          const check = compile(rule, depth + 1);
          validators.push(value => !Array.isArray(value) || value.every(check));
          break;
        }
        case 'pattern': {
          const pattern = schemaPattern(rule);
          validators.push(value => typeof value !== 'string' || (value.length <= 4096 && pattern.test(value)));
          break;
        }
        case 'minimum':
        case 'maximum':
          if (typeof rule !== 'number' || !Number.isFinite(rule)) invalidSchema();
          validators.push(value => typeof value !== 'number' || (key === 'minimum' ? value >= rule : value <= rule));
          break;
        case 'minLength':
        case 'maxLength':
        case 'minItems':
        case 'maxItems': {
          if (typeof rule !== 'number' || !Number.isSafeInteger(rule) || rule < 0) invalidSchema();
          const count = (value: unknown) => key.endsWith('Items')
            ? (Array.isArray(value) ? value.length : undefined)
            : (typeof value === 'string' ? [...value].length : undefined);
          validators.push(value => {
            const size = count(value);
            return size === undefined || (key.startsWith('min') ? size >= rule : size <= rule);
          });
          break;
        }
        default:
          invalidSchema();
      }
    }
    return value => validators.every(check => check(value));
  }
  return compile(raw, 0);
}
