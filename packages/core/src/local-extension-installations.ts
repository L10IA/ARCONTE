import { lstatSync, readdirSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { assertNoSymlinkSegments, isLocalAbsolutePath, readBoundedFileByFd } from './security-primitives.ts';

interface InstalledPackage { path: string; key: string; version: string }
interface ClaudeInstallation extends InstalledPackage { context: string }
interface RegistryEntry { installation: ClaudeInstallation; priority: number; updated: number }
const maxEntries = 4096;
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const segment = (value: string) => /^[a-z0-9][a-z0-9._+-]{0,159}$/i.test(value) &&
  !value.endsWith('.') && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value);
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
const invalidConfig = () => new Error('No se pudo leer la configuración de plugins de OpenCode.');
const invalidRegistry = () => new Error('No se pudo leer el registro de plugins instalados de Claude Code.');

function readText(path: string): string | undefined {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(readBoundedFileByFd(path, 1024 * 1024)); }
  catch (error) { if (missing(error)) return undefined; throw error; }
}

/** Strip JSONC comments and trailing commas without changing quoted strings or expanding {env:…}/{file:…}. */
function parseConfig(raw: string): unknown {
  const chars = raw.split('');
  let comma = -1;
  let previous = '';
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i]!;
    if (/\s/.test(char)) continue;
    if (char === '/' && (chars[i + 1] === '/' || chars[i + 1] === '*')) {
      const block = chars[i + 1] === '*';
      const start = i;
      if (block) {
        i = raw.indexOf('*/', i + 2);
        if (i < 0) throw invalidConfig();
        i += 2;
      } else {
        while (i < chars.length && chars[i] !== '\r' && chars[i] !== '\n') i++;
      }
      chars.fill(' ', start, i);
      i--;
      continue;
    }
    if (char === '"') {
      while (++i < chars.length && chars[i] !== '"') if (chars[i] === '\\') i++;
    }
    if ((char === '}' || char === ']') && comma >= 0) chars[comma] = ' ';
    comma = char === ',' && !['', '[', '{', ',', ':'].includes(previous) ? i : -1;
    previous = char;
  }
  return JSON.parse(chars.join(''));
}

interface PackageSpec { name: string; revision: string }
const exactVersion = /^v?\d+\.\d+\.\d+(?:-[a-z\d.-]+)?(?:\+[a-z\d.-]+)?$/i;
function packageSpec(value: unknown): PackageSpec | undefined {
  const spec = object(value) ? value.package : Array.isArray(value) ? value[0] : value;
  if (typeof spec !== 'string' || spec.length > 340) return;
  const match = /^((?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*)(?:@([a-z0-9._^~+*<>=| -]{1,100}))?$/i.exec(spec);
  if (!match) return;
  const name = match[1]!;
  const revision = match[2] ?? 'latest';
  if (!name.split('/').every(part => segment(part.replace(/^@/, ''))) || revision !== revision.trim() || revision.endsWith('.')) return;
  return { name, revision };
}

function readInstalledVersion(path: string, spec: PackageSpec): string | undefined {
  try {
    const raw = readText(join(path, 'package.json'));
    if (!raw) return;
    const manifest: unknown = JSON.parse(raw);
    if (!object(manifest) || manifest.name !== spec.name || typeof manifest.version !== 'string') return;
    const version = manifest.version;
    if (version.length > 128 || !exactVersion.test(version)) return;
    if (exactVersion.test(spec.revision) && version.replace(/^v/, '') !== spec.revision.replace(/^v/, '')) return;
    return version;
  } catch { return; }
}

function currentGeneration(directory: string): string | undefined {
  try {
    assertNoSymlinkSegments(directory);
    const entries = readdirSync(directory);
    if (entries.length > maxEntries) throw invalidConfig();
    const names = new Set(entries);
    let current = '';
    for (const name of names) {
      if (/^\d{1,16}$/.test(name) && !names.has(name + '.rejected') && Number(name) > Number(current)) current = name;
    }
    return current ? join(directory, current) : directory;
  } catch (error) { if (missing(error)) return undefined; throw error; }
}

function openCodePackagePath(cache: string, spec: PackageSpec): InstalledPackage | undefined {
  const revision = process.platform === 'win32' ? spec.revision.replace(/[<>|*]/g, '_') : spec.revision;
  const cacheKey = spec.name + '@' + revision;
  // V2 chooses the most recent completed, non-rejected generation. V1 used an isolated or a flat cache.
  let newest: string | undefined;
  try { newest = currentGeneration(join(cache, 'npm', cacheKey)); } catch { return; }
  const roots = newest ? [newest] : [join(cache, 'packages', cacheKey)];
  // A shared V1 tree cannot identify which non-default tag or range supplied a package.
  if (!newest && (spec.revision === 'latest' || spec.revision === '*' || exactVersion.test(spec.revision))) roots.push(cache);
  for (const root of roots) {
    const path = join(root, 'node_modules', spec.name);
    const version = readInstalledVersion(path, spec);
    if (version) return { path, key: 'npm/' + spec.name, version };
  }
}

/** Directories are supplied by Desktop, never by an entry in a config. Only npm identities are extracted. */
export function openCodePackageInstallations(configDirectories: readonly string[], cacheDirectory: string): InstalledPackage[] {
  const specs = new Map<string, PackageSpec>();
  try {
    if (!isLocalAbsolutePath(cacheDirectory) || !configDirectories.every(isLocalAbsolutePath)) throw invalidConfig();
    for (const directory of configDirectories) {
      for (const file of ['opencode.json', 'opencode.jsonc']) {
        const raw = readText(join(directory, file));
        if (raw === undefined) continue;
        const config = parseConfig(raw);
        if (!object(config)) throw invalidConfig();
        for (const entries of [config.plugin, config.plugins]) {
          if (entries === undefined) continue;
          if (!Array.isArray(entries) || entries.length > maxEntries) throw invalidConfig();
          for (const item of entries) {
            const parsed = packageSpec(item);
            if (parsed) specs.set(parsed.name, parsed);
          }
        }
      }
    }
    return [...specs.values()].flatMap(spec => openCodePackagePath(cacheDirectory, spec) ?? []);
  } catch { throw invalidConfig(); }
}

function comparablePath(value: unknown): string | undefined {
  if (!isLocalAbsolutePath(value) || value.split(/[\\/]/).includes('..')) return;
  const path = resolve(value);
  return process.platform === 'win32' ? path.toLowerCase() : path;
}

/** Null identifies an absent registry; an existing empty registry is authoritative over orphaned cache directories. */
export function claudeCacheInstallations(cacheDirectory: string, projects: readonly { id: string; root: string }[]): ClaudeInstallation[] | null {
  try {
    if (!isLocalAbsolutePath(cacheDirectory)) throw invalidRegistry();
    const raw = readText(join(dirname(cacheDirectory), 'installed_plugins.json'));
    if (raw === undefined) return null;
    const registry: unknown = JSON.parse(raw);
    if (!object(registry) || !object(registry.plugins) ||
        (registry.version !== undefined && registry.version !== 1 && registry.version !== 2)) throw invalidRegistry();
    const knownProjects = new Map<string, string[]>();
    for (const project of projects) {
      const path = comparablePath(project.root);
      if (path) knownProjects.set(path, [...(knownProjects.get(path) ?? []), project.id]);
    }
    const selected = new Map<string, RegistryEntry>();
    let count = 0;
    for (const [key, value] of Object.entries(registry.plugins)) {
      const parts = key.split('@');
      if (parts.length !== 2 || !parts.every(segment)) continue;
      const [name, market] = parts as [string, string];
      const parent = join(cacheDirectory, market, name);
      const records = Array.isArray(value) ? value : registry.version === 1 ? [value] : [];
      for (const row of records) {
        if (++count > maxEntries) throw invalidRegistry();
        if (!object(row) || !comparablePath(row.installPath)) continue;
        const installedPath = row.installPath as string;
        const versionDirectory = basename(installedPath);
        if (!segment(versionDirectory) || relative(parent, dirname(installedPath)) !== '') continue;
        const path = join(parent, versionDirectory);
        try { assertNoSymlinkSegments(path); if (!lstatSync(path).isDirectory()) continue; } catch { continue; }
        const scope = row.scope ?? (registry.version === 1 && !row.projectPath ? 'user' : undefined);
        const personal = scope === 'user' || scope === 'managed';
        if (!personal && scope !== 'local' && scope !== 'project') continue;
        const contexts = personal ? ['personal'] : knownProjects.get(comparablePath(row.projectPath) ?? '') ?? [];
        const priority = scope === 'local' ? 2 : scope === 'project' ? 1 : 0;
        const updatedText = row.lastUpdated ?? row.installedAt;
        const updated = typeof updatedText === 'string' ? Date.parse(updatedText) || 0 : 0;
        const version = typeof row.version === 'string' && segment(row.version) ? row.version : versionDirectory;
        for (const context of contexts) {
          const id = JSON.stringify([key, context]);
          const prior = selected.get(id);
          if (prior && (prior.priority > priority || (prior.priority === priority && prior.updated >= updated))) continue;
          selected.set(id, { priority, updated, installation: { key: market + '/' + name, path, version, context } });
        }
      }
    }
    return [...selected.values()].map(row => row.installation);
  } catch { throw invalidRegistry(); }
}
