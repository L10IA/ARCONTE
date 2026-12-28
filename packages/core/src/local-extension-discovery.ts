import { createHash } from 'node:crypto';
import { type Dirent, lstatSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative } from 'node:path';
import type { ExtensionDescriptor, LocalExtensionKind } from '../../contracts/src/local-extensions.ts';
import { assertNoSymlinkSegments, hashBoundedFileByFd, isLocalAbsolutePath, readBoundedFileByFd } from './security-primitives.ts';
import { redactSensitiveText } from './privacy-redaction.ts';
import { exactProgramJson, parseProgram, programNotice } from './local-extension-program.ts';
import { claudeCacheInstallations, openCodePackageInstallations } from './local-extension-installations.ts';

export interface DiscoveryProject { id: string; name: string; root: string }
export interface DiscoveryLocation {
  directory: string;
  layout: 'skills' | 'plugins' | 'cache' | 'opencode';
  source: string;
  context: string;
  manual?: boolean;
  sourceKey?: string;
  npm?: { config: string[]; cache: string };
  claudeProjects?: DiscoveryProject[];
}
export interface ExtensionOrigin { root: DiscoveryLocation; path: string; key: string; version?: string; registered?: boolean; npm?: boolean }
export interface ExtensionPackage { descriptor: ExtensionDescriptor; instructions: string }
type Metadata = Record<string, unknown>;

const MAX_FILE = 512 * 1024;
const MAX_DOCUMENTS = 128;
const MAX_PACKAGE = 2 * 1024 * 1024;
const MAX_DISCOVERY = 4000;
const portable = (path: string) => path.replaceAll('\\', '/');
const order = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const versionOrder = new Intl.Collator('en', { numeric: true });
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const metadata = (value: unknown): Metadata => value && typeof value === 'object' && !Array.isArray(value) ? value as Metadata : {};
const scalar = (value: unknown, limit: number) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, limit) : '';

export function extensionLocations(projects: DiscoveryProject[], home = homedir(), env = process.env): DiscoveryLocation[] {
  const locations: DiscoveryLocation[] = [];
  const configured = (value: string | undefined, fallback: string) => isLocalAbsolutePath(value) ? value.trim() : fallback;
  const codex = configured(env.CODEX_HOME, join(home, '.codex'));
  const claude = configured(env.CLAUDE_CONFIG_DIR, join(home, '.claude'));
  const opencode = configured(env.OPENCODE_CONFIG_DIR, join(configured(env.XDG_CONFIG_HOME, join(home, '.config')), 'opencode'));
  const npmCache = join(configured(env.XDG_CACHE_HOME, join(home, '.cache')), 'opencode');
  function add(base: string, source: string, context = 'personal', pluginLayout: 'plugins' | 'opencode' = 'plugins', projectRoot?: string) {
    locations.push({ directory: join(base, 'skills'), source, context, layout: 'skills' },
      { directory: join(base, 'plugins'), source, context, layout: pluginLayout,
        ...(pluginLayout === 'opencode' ? { npm: { config: projectRoot ? [projectRoot, base] : [base], cache: npmCache } } : {}) });
  }
  add(codex, 'Codex');
  add(claude, 'Claude Code');
  add(join(home, '.agents'), 'Agent Skills');
  add(join(home, '.gemini', 'config'), 'Antigravity');
  for (const suffix of ['skills', 'antigravity/skills', 'antigravity-cli/skills']) {
    locations.push({ directory: join(home, '.gemini', suffix), source: 'Antigravity', sourceKey: 'Antigravity/' + suffix, context: 'personal', layout: 'skills' });
  }
  add(opencode, 'OpenCode', 'personal', 'opencode');
  locations.push({ directory: join(codex, 'plugins', 'cache'), source: 'Codex', context: 'personal', layout: 'cache' },
    { directory: join(claude, 'plugins', 'cache'), source: 'Claude Code', context: 'personal', layout: 'cache', claudeProjects: projects });
  for (const project of projects) {
    if (!isLocalAbsolutePath(project.root)) continue;
    for (const [folder, source] of [['.agents', 'Agent Skills'], ['.agent', 'Antigravity'], ['.claude', 'Claude Code'], ['.codex', 'Codex'], ['.opencode', 'OpenCode']] as const) {
      add(join(project.root, folder), source + ' · ' + project.name, project.id, folder === '.opencode' ? 'opencode' : 'plugins', project.root);
    }
  }
  return locations;
}

async function entries(path: string): Promise<Dirent[]> {
  try {
    assertNoSymlinkSegments(path);
    const result = await readdir(path, { withFileTypes: true });
    if (result.length > MAX_DISCOVERY) throw new Error('La carpeta supera el límite de elementos.');
    return result.sort((a, b) => order(a.name, b.name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}
const directory = (entry: Dirent) => entry.isDirectory() && !entry.name.startsWith('.') && !['node_modules', 'cache', 'marketplaces'].includes(entry.name);
const regular = (path: string) => lstatSync(path, { throwIfNoEntry: false })?.isFile() === true;
const portableManifest = 'plugin.json';
const codexManifest = '.codex-plugin/plugin.json';
const claudeManifest = '.claude-plugin/plugin.json';
const antigravityManifest = '.antigravity-plugin/plugin.json';
function manifest(path: string, root: DiscoveryLocation): string | undefined {
  const client = root.source.split(' · ')[0];
  const names = client === 'Antigravity' ? [antigravityManifest, portableManifest]
    : client === 'Claude Code' ? [claudeManifest, portableManifest]
    : client === 'Codex' ? [portableManifest, codexManifest]
    : [portableManifest, codexManifest, claudeManifest, antigravityManifest];
  return names.map(name => join(path, name)).find(regular);
}

/** Recheck the Desktop grant before using a reviewed path, including registry-backed installations. */
export function authorizedDiscoveryOrigins(roots: DiscoveryLocation[]) {
  const claude = new Map<string, ReturnType<typeof claudeCacheInstallations>>();
  const npm = new Map<DiscoveryLocation, ReturnType<typeof openCodePackageInstallations>>();
  return (origin: ExtensionOrigin): boolean => {
    const root = roots.find(candidate => candidate.directory === origin.root.directory && candidate.layout === origin.root.layout &&
      candidate.sourceKey === origin.root.sourceKey && (candidate.context === origin.root.context || origin.registered && candidate.claudeProjects));
    if (!root) return false;
    if (root.claudeProjects) {
      if (!claude.has(root.directory)) claude.set(root.directory, claudeCacheInstallations(root.directory, root.claudeProjects));
      const records = claude.get(root.directory);
      if (records) return records.some(record => record.context === origin.root.context && record.path === origin.path &&
        record.key === origin.key && record.version === origin.version);
      if (origin.registered) return false;
    }
    if (origin.npm) {
      if (!root.npm) return false;
      if (!npm.has(root)) npm.set(root, openCodePackageInstallations(root.npm.config, root.npm.cache));
      return npm.get(root)!.some(record => record.path === origin.path && record.key === origin.key && record.version === origin.version);
    }
    return true;
  };
}

export async function discoverOrigins(roots: DiscoveryLocation[], kind: LocalExtensionKind): Promise<{origins: ExtensionOrigin[]; warnings: string[]}> {
  const origins: ExtensionOrigin[] = [];
  const warnings = new Set<string>();
  let visited = 0;
  for (const root of roots) {
    if ((kind === 'skill') !== (root.layout === 'skills')) continue;
    const add = (path: string, key: string, version?: string) => { origins.push({ root, path, key, version }); };
    try {
      if (root.claudeProjects) {
        const registered = claudeCacheInstallations(root.directory, root.claudeProjects);
        if (registered) {
          for (const entry of registered) {
            const project = root.claudeProjects.find(p => p.id === entry.context);
            const source = project ? 'Claude Code · ' + project.name : root.source;
            origins.push({ ...entry, root: { ...root, context: entry.context, source }, registered: true });
          }
          continue;
        }
      }
      if (root.npm) {
        try { for (const entry of openCodePackageInstallations(root.npm.config, root.npm.cache)) origins.push({ ...entry, root, npm: true }); }
        catch { warnings.add('No se pudieron verificar los paquetes instalados de ' + root.source + '.'); }
      }
      if (root.manual && root.layout === 'plugins' && manifest(root.directory, root)) {
        add(root.directory, basename(root.directory));
        continue;
      }
      const queue: { path: string; depth: number }[] = [{ path: root.directory, depth: 0 }];
      for (let next = 0; next < queue.length; next++) {
        if (++visited > MAX_DISCOVERY * 3 || origins.length >= MAX_DISCOVERY) {
          warnings.add('El inventario llegó al límite de esta búsqueda. Se muestran los elementos revisados.');
          return { origins, warnings: [...warnings] };
        }
        const { path, depth } = queue[next]!;
        const items = await entries(path);
        if (root.layout === 'cache' && depth === 2) {
          const versions = items.filter(directory).sort((a, b) => versionOrder.compare(b.name, a.name));
          for (const item of versions) {
            const candidate = join(path, item.name);
            if (manifest(candidate, root)) { add(candidate, portable(relative(root.directory, path)), item.name); break; }
          }
          continue;
        }
        if (root.layout === 'skills' && (depth || root.manual) && items.some(item => item.name === 'SKILL.md' && item.isFile())) {
          add(join(path, 'SKILL.md'), portable(relative(root.directory, path)) || basename(path));
          continue;
        }
        for (const item of items) {
          const candidate = join(path, item.name);
          if (item.isFile() && !depth && root.layout === 'skills' && /\.md$/i.test(item.name) && !/^(README|LICENSE|SKILL)\.md$/i.test(item.name)) {
            add(candidate, item.name);
          } else if (item.isFile() && root.layout === 'opencode' && /\.(?:[cm]?js|ts)$/i.test(item.name)) {
            add(candidate, item.name);
          } else if (directory(item) || (item.isDirectory() && item.name === '.system' && root.layout === 'skills' && !depth)) {
            if (root.layout === 'skills' && depth < 6 || root.layout === 'cache' && depth < 2) {
              queue.push({ path: candidate, depth: depth + 1 });
            } else if (root.layout === 'plugins' || root.layout === 'opencode') {
              if (manifest(candidate, root) || root.layout === 'opencode' && regular(join(candidate, 'package.json'))) add(candidate, item.name);
            }
          }
        }
      }
    } catch { warnings.add('No se pudo revisar una carpeta de ' + root.source + '.'); }
  }
  return { origins, warnings: [...warnings] };
}

function readText(path: string): string {
  const bytes = readBoundedFileByFd(path, MAX_FILE);
  const result = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replaceAll('\r\n', '\n');
  if (result.includes('\0')) throw new Error('Formato de texto no compatible.');
  return result;
}

function frontmatter(text: string): { fields: Metadata; body: string } {
  const header = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text);
  const fields: Metadata = {};
  if (!header) return { fields, body: text.trim() };
  const lines = header[1]!.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const field = /^(name|description|version):[ \t]*(.*)$/.exec(lines[i]!);
    if (!field) continue;
    let value = field[2]!.trim();
    if (/^[>|][-+]?$/.test(value)) {
      const parts: string[] = [];
      while (i + 1 < lines.length && /^\s/.test(lines[i + 1]!)) parts.push(lines[++i]!.trim());
      value = parts.join(' ');
    }
    fields[field[1]!] = value.replace(/^(["'])(.*)\1$/, '$2');
  }
  return { fields, body: text.slice(header[0].length).trim() };
}

function relativeFolder(base: string, path: unknown): string | null {
  if (typeof path !== 'string' || isAbsolute(path) || /[:\\\0]/.test(path)) return null;
  const parts = path.replace(/^\.\//, '').replace(/\/$/, '').split('/');
  if (parts.some(part => !part || part.startsWith('.') || part === 'node_modules')) return null;
  return join(base, ...parts);
}

export async function readExtensionPackage(origin: ExtensionOrigin): Promise<ExtensionPackage> {
  const { path, root } = origin;
  const kind = root.layout === 'skills' ? 'skill' : 'plugin';
  const stats = { redactionCount: 0, summary: {} };
  const clean = (text: string) => redactSensitiveText(text, stats);
  let info: Metadata = {};
  let name = basename(origin.key, extname(origin.key));
  let native = false;
  let partial = false;
  let nativeFingerprint = '';
  let bytes = 0;
  const docs: { name: string; body: string }[] = [];
  const record = (title: string, body: string) => {
    if (!body.trim()) return;
    bytes += Buffer.byteLength(body);
    if (bytes > MAX_PACKAGE || docs.length >= MAX_DOCUMENTS) throw new Error('Paquete demasiado grande.');
    docs.push({ name: clean(title), body: clean(body) });
  };
  const readDocs = async (dir: string, label: string, skillFolder: boolean) => {
    const queue = [{ dir, label, depth: 0 }];
    for (let i = 0; i < queue.length; i++) {
      if (queue.length > MAX_DOCUMENTS) throw new Error('Demasiadas carpetas.');
      const current = queue[i]!;
      for (const item of await entries(current.dir)) {
        const file = join(current.dir, item.name);
        const title = current.label + '/' + item.name;
        if (directory(item) && current.depth < 4 && (!skillFolder || !['scripts', 'assets'].includes(item.name))) {
          queue.push({ dir: file, label: title, depth: current.depth + 1 });
        } else if (item.isFile() && !item.name.startsWith('.') && /\.md$/i.test(item.name)) {
          const { body } = frontmatter(readText(file));
          record(title, body);
        } else { partial = true; }
      }
    }
  };
  if (kind === 'skill') {
    const parsed = frontmatter(readText(path));
    info = parsed.fields;
    // OpenCode explicitly treats loose Markdown inside its skills directory as a skill.
    if (basename(path) !== 'SKILL.md' && root.source.split(' · ')[0] !== 'OpenCode' && (!info.name || !info.description)) {
      throw new Error('Falta la declaración de skill.');
    }
    record('SKILL.md', parsed.body);
    if (basename(path) === 'SKILL.md') {
      const folder = dirname(path);
      for (const item of await entries(folder)) {
        if (item.isDirectory() && item.name === 'references') await readDocs(join(folder, item.name), 'references', true);
        else if (item.name !== 'SKILL.md' && !['LICENSE', 'LICENSE.txt'].includes(item.name)) partial = true;
      }
    }
  } else if (root.layout === 'opencode' && regular(path)) {
    // Native JS/TS modules are catalogued without importing, evaluating or returning their code.
    native = true;
    nativeFingerprint = hashBoundedFileByFd(path, MAX_PACKAGE).sha256;
  } else if (origin.npm || (root.layout === 'opencode' && !manifest(path, root))) {
    const pkg = metadata(JSON.parse(readText(join(path, 'package.json'))));
    info = { name: pkg.name, description: pkg.description, version: pkg.version };
    name = scalar(info.name, 160) || basename(origin.key);
    native = true;
  } else {
    const file = manifest(path, root);
    if (!file && !origin.registered) throw new Error('El manifiesto ya no existe.');
    const raw = file ? readText(file) : '';
    info = file ? metadata(JSON.parse(raw)) : {};
    if (Object.hasOwn(info, 'arconteTextV1')) {
      // A portable program has its own closed manifest. Never combine it with
      // instruction discovery or a provider's entry point, hooks or assets.
      const { name, description, version, arconteTextV1 } = info;
      const field = (value: unknown, max: number): value is string =>
        typeof value === 'string' && !!value.trim() && value === value.trim() && value.length <= max &&
        value.isWellFormed() && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);
      if (file !== join(path, portableManifest) || raw.length > 12288 || Object.keys(info).length !== 4 ||
          !field(name,160) || !/[\p{L}\p{N}]/u.test(name) || !field(description,800) || !field(version,80) ||
          !Array.isArray(arconteTextV1) || arconteTextV1.length > 16 ||
          (await entries(path)).some(e => e.name !== portableManifest || !e.isFile())) {
        throw new Error('El plugin de texto requiere una carpeta exclusiva con plugin.json.');
      }
      const instructions = JSON.stringify(arconteTextV1);
      parseProgram(instructions);
      if (!exactProgramJson(raw, info) || clean(raw) !== raw) throw new Error('Revisa los datos del plugin de texto.');
      const id = digest(JSON.stringify([root.context, root.sourceKey ?? root.source.split(' · ')[0], root.layout, origin.key]));
      return { descriptor: { id, kind, name, description, version, source:root.source,
        digest:digest(raw), capability:'text-v1', notice:programNotice }, instructions };
    }
    let platform = metadata(info.extensions)['com.openai'];
    if (platform === undefined && file === join(path, portableManifest) && root.source.split(' · ')[0] === 'Codex' && regular(join(path, codexManifest))) {
      platform = metadata(JSON.parse(readText(join(path, codexManifest))));
    }
    const display = metadata(metadata(platform).interface).displayName ?? metadata(info.interface).displayName ?? info.displayName;
    name = scalar(display, 160) || scalar(info.name, 160) || basename(origin.key);
    const dirs = new Set<string>([join(path, 'skills'), join(path, 'commands')]);
    for (const field of [info.skills, info.commands]) {
      for (const custom of Array.isArray(field) ? field : field ? [field] : []) {
        const dir = relativeFolder(path, custom);
        if (dir) dirs.add(dir); else partial = true;
      }
    }
    for (const dir of dirs) {
      if (regular(dir) && /\.md$/i.test(dir)) record(portable(relative(path, dir)), frontmatter(readText(dir)).body);
      else await readDocs(dir, portable(relative(path, dir)), true);
    }
    const resources = await entries(path);
    native = Boolean(origin.npm || info.mcpServers || info.apps || info.hooks || info.main || info.exports ||
      resources.some(item => ['.mcp.json', 'mcp.json', 'mcp_config.json', '.app.json', 'hooks', 'hooks.json', 'agents', 'rules', 'scripts'].includes(item.name)));
  }
  if (kind === 'skill') name = scalar(info.name, 160) || (basename(path) === 'SKILL.md' ? basename(join(path, '..')) : basename(path, extname(path)));
  const summary = clean(scalar(info.description, 800));
  const description = summary || (kind === 'plugin' ? 'Plugin local de ' + root.source + '.' : '');
  const version = clean((origin.registered && origin.version) || scalar(info.version, 80) || origin.version || 'Local');
  const instructions = docs.sort((a, b) => order(a.name, b.name)).map(doc => '## ' + doc.name + '\n' + doc.body).join('\n\n');
  const capability = instructions ? 'instructions' : 'catalog';
  const notices = [];
  if (!instructions) notices.push('Solo catálogo. Este elemento necesita las herramientas de su aplicación de origen.');
  else if (native || partial) notices.push('ARCONTE usa las instrucciones Markdown. Los scripts, conexiones y demás recursos nativos quedan en la aplicación de origen.');
  if (stats.redactionCount) notices.push('Se ocultaron datos sensibles en la copia.');
  // The installation identity excludes the cache version and the editable project name.
  const identitySource = root.sourceKey ?? root.source.split(' · ')[0];
  const id = digest(JSON.stringify([root.context, identitySource, root.layout, origin.key]));
  const cleanName = clean(name) || (kind === 'skill' ? 'Skill local' : 'Plugin local');
  const notice = notices.join(' ');
  // Separate native packages with coincident display metadata from different publishers.
  const hash = digest(JSON.stringify([kind, cleanName, summary, version, notice, instructions, nativeFingerprint, native ? id : '']));
  return { descriptor: { id, kind, name: cleanName, description, source: root.source, version, digest: hash, capability, notice }, instructions };
}
