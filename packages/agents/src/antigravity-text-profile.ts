import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { assertNoSymlinkSegments, validateNativeExecutable } from '../../core/src/security-primitives.ts';
import { rejectedTurn } from './antigravity-text-stream.ts';

function stamp(path: string, directory: boolean) {
  assertNoSymlinkSegments(path);
  const s = lstatSync(path, { bigint: true });
  if (directory ? !s.isDirectory() : !s.isFile() || s.nlink !== 1n) throw rejectedTurn('profile');
  return [s.dev, s.ino, s.birthtimeNs, ...(directory ? [] : [s.size, s.mtimeNs, s.ctimeNs])].join('.');
}

// Identifies the installed client so a change during the turn is noticed. Hashing the
// file that will run does not prove who published it.
export async function hashAntigravityExecutable(path: string, signal?: AbortSignal): Promise<{ executable: string; sha256: string }> {
  const executable = validateNativeExecutable(path, 'agy.exe');
  if (!isAbsolute(path) || !executable) throw rejectedTurn('profile');
  const initial = stamp(executable, false);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(executable, signal ? { signal } : undefined)) hash.update(chunk);
  if (signal?.aborted) throw rejectedTurn('cancelled');
  if (stamp(executable, false) !== initial) throw rejectedTurn('profile');
  return { executable, sha256: hash.digest('hex') };
}

// Only the integration owner supplies the path and the digest taken when the turn was requested.
// Do not search PATH or accept a script, a directory junction or an update mid-approval.
export async function checkAntigravityBinary(path: string, expected: string, signal: AbortSignal) {
  if (!/^[a-f0-9]{64}$/i.test(expected)) throw rejectedTurn('profile');
  const { executable, sha256 } = await hashAntigravityExecutable(path, signal);
  const initial = stamp(executable, false);
  if (sha256 !== expected.toLowerCase()) throw rejectedTurn('profile');
  const verify = () => {
    if (signal.aborted) throw rejectedTurn('cancelled');
    if (stamp(executable, false) !== initial) throw rejectedTurn('profile');
  };
  verify();
  return { executable, verify };
}

const runtimeSettings = {
  agentMode: '', disableSlashCommands: true, toolPermission: 'strict',
  permissions: { deny: ['read_file(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)', 'command(*)', 'mcp(*)'] },
};
const permissions = { ...runtimeSettings, allowNonWorkspaceAccess: false,
  permissions: { ...runtimeSettings.permissions, ask: [], allow: [] } };

function stateFile(path: string): unknown {
  try {
    const before = stamp(path, false);
    if (lstatSync(path).size > 4096) throw rejectedTurn('profile');
    const result = JSON.parse(readFileSync(path, 'utf8'));
    if (before !== stamp(path, false)) throw rejectedTurn('profile');
    return result;
  } catch { throw rejectedTurn('profile'); }
}

function verifyProjects(dir: string) {
  stamp(dir, true);
  const items = readdirSync(dir);
  if (!items.length) return;
  const name = items[0]!;
  if (items.length !== 1 || !/^[a-z0-9-]{1,64}\.json$/.test(name)) throw rejectedTurn('profile');
  const record = stateFile(join(dir, name)) as Record<string, unknown> | null;
  if (!record || typeof record.name !== 'string' || !/^[\p{L}\d -]{1,64}$/u.test(record.name) ||
      !isDeepStrictEqual(record, { id: name.slice(0, -5), name: record.name, projectResources: {} })) {
    throw rejectedTurn('profile');
  }
}

// A fresh CLI home prevents loading the user's extensions, workspace settings or saved chats.
// This is a provider tool policy, not a system-level sandbox for an untrusted executable.
export function createAntigravityProfile() {
  const system = process.env.SystemRoot;
  if (process.platform === 'win32' && (!system || !/^[a-z]:[\\/]Windows$/i.test(system))) throw rejectedTurn('profile');
  const temporary = tmpdir();
  if (!isAbsolute(temporary)) throw rejectedTurn('profile');
  assertNoSymlinkSegments(temporary);
  const base = realpathSync.native(temporary);
  assertNoSymlinkSegments(base);
  const root = mkdtempSync(join(base, 'arconte-text-'));
  const rootId = stamp(root, true);
  let removed = false;
  function dispose() {
    if (removed) return;
    if (stamp(root, true) !== rootId || relative(base, dirname(realpathSync.native(root))) !== '') throw rejectedTurn('profile');
    rmSync(root, { recursive: true, maxRetries: 4, retryDelay: 100 });
    removed = true;
  }
  try {
    const agent = 'arconte-' + randomUUID().replaceAll('-', '');
    const home = join(root, 'home');
    const cwd = join(root, 'work');
    const gemini = join(home, '.gemini');
    const config = join(gemini, 'config');
    const agents = join(config, 'agents');
    const cli = join(home, '.gemini', 'antigravity-cli');
    const temp = join(root, 'tmp');
    const local = join(root, 'local');
    const roaming = join(root, 'roaming');
    // Stop repository-relative customization discovery before it can walk up
    // through the OS temp directory into a real user's .agents folder.
    const git = join(cwd, '.git');
    const objects = join(git, 'objects');
    const refs = join(git, 'refs');
    const folders = [cwd, git, objects, refs, home, gemini, config, agents, cli, temp, local, roaming].map(dir => {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      return { dir, identity: stamp(dir, true) };
    });
    // agy normalizes its settings on startup. Keep --settings immutable and
    // separate from that managed copy. Both must enforce the same strict policy.
    const policy = join(root, 'policy.json');
    const managed = join(cli, 'settings.json');
    writeFileSync(managed, JSON.stringify(runtimeSettings), { flag: 'wx', mode: 0o600 });
    const files = [
      { path: join(agents, agent + '.md'), content: `---
name: ${agent}
description: Analiza una única ficha de texto autorizada por la persona.
mainAgent: true
subagent: false
model: inherit
excludeDefaultComponents: true
inheritCustomizations: false
inheritMcp: false
tools: []
mcpServers: []
skills: []
plugins: []
rules: []
agents: []
hooks: []
commandExecutionPolicy: "off"
---
Responde únicamente con el análisis solicitado a partir del texto del mensaje.` },
      { path: policy, content: JSON.stringify(permissions) },
      { path: join(config, 'config.json'), content: '{"plugins":{"swarm":{"enabled":false}}}' },
      { path: join(config, 'mcp_config.json'), content: '{"mcpServers":{}}' },
      { path: join(git, 'HEAD'), content: 'ref: refs/heads/main\n' },
    ].map(file => {
      writeFileSync(file.path, file.content, { flag: 'wx', mode: 0o600 });
      return { ...file, identity: stamp(file.path, false) };
    });
    const env: NodeJS.ProcessEnv = {
      HOME: home, USERPROFILE: home, APPDATA: roaming, LOCALAPPDATA: local,
      TEMP: temp, TMP: temp, TMPDIR: temp, XDG_CONFIG_HOME: roaming, XDG_DATA_HOME: local,
      AGY_CLI_DISABLE_AUTO_UPDATE: 'true', NO_COLOR: '1', CI: '1',
      ...(system && { SystemRoot: system, WINDIR: system, PATH: join(system, 'System32') }),
    };
    function verify() {
      if (removed || rootId !== stamp(root, true) || folders.some(f => f.identity !== stamp(f.dir, true)) ||
          readdirSync(cwd).length !== 1 || readdirSync(git).length !== 3 || readdirSync(objects).length ||
          readdirSync(refs).length || readdirSync(agents).length !== 1 || !isDeepStrictEqual(stateFile(managed), runtimeSettings) ||
          files.some(f => f.identity !== stamp(f.path, false) || readFileSync(f.path, 'utf8') !== f.content)) {
        throw rejectedTurn('profile');
      }
      // Fail closed if a rule, server, extension or hook appeared in this otherwise empty home.
      const inventory = (path: string, dirs: string[], ordinary: string[]) => {
        for (const item of readdirSync(path, { withFileTypes: true })) {
          if (item.isSymbolicLink() || !(item.isDirectory() ? dirs.includes(item.name) :
              item.isFile() && ordinary.includes(item.name))) throw rejectedTurn('profile');
        }
      };
      inventory(home, ['.gemini'], []);
      inventory(root, ['home', 'local', 'roaming', 'tmp', 'work'], ['policy.json']);
      inventory(gemini, ['config', 'antigravity-cli'], []);
      inventory(config, ['agents', 'projects'], ['.migrated', 'config.json', 'mcp_config.json']);
      // Only the runtime's own state and cache may appear in the temporary home.
      inventory(cli, ['brain', 'builtin', 'cache', 'conversations', 'crashes', 'implicit', 'log', 'media_cas', 'presence'], [
        'settings.json', 'cli.log', 'installation_id', 'jetski_state.pbtxt', 'jetbox_summaries_proto.pb',
        'conversation_summaries.db', 'conversation_summaries.db-shm', 'conversation_summaries.db-wal',
        'conversation_summaries.db-journal',
      ]);
      if (readdirSync(config).includes('projects')) verifyProjects(join(config, 'projects'));
    }
    verify();
    return { cwd, agent, env, verify, dispose,
      argv: (model: string, effort?: string) => ['--input-format', 'stream-json', '--output-format', 'stream-json',
        '--disable-slash-commands', '--sandbox', '--agent', agent, '--model', model,
        ...(effort ? ['--effort', effort] : []), '--settings', policy] };
  } catch (error) {
    dispose();
    throw error;
  }
}
