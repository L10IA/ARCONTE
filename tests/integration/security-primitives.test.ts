import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { test, type TestContext } from 'node:test';
import { AGENT_IDS, DELEGATION_AGENT_IDS, POLICY_CAPABILITIES } from '../../packages/contracts/src/agent.ts';
import {
  assertLocalPath, assertNoSymlinkSegments, buildCleanChildEnv, buildCleanGitEnv, copyFileAtomicByFd, ensurePlainDirectory,
  hashAndReadBoundedFileByFd, isPathWithinRoot, isUncOrDevicePath, readBoundedFileByFd,
  resolveAgyExecutable, resolveCodexExecutable, sanitizeProxyUrl, SECRET_RULES, validateNativeExecutable,
  writeBytesAtomic,
} from '../../packages/core/src/security-primitives.ts';
import { ContextMemoryService } from '../../packages/core/src/context-memory-service.ts';
import { DiagnosticsPortableService } from '../../packages/core/src/diagnostics-portable-service.ts';
import { createTestSymlink } from '../fixtures/symlink-helpers.ts';

function workspace(t: TestContext) {
  const root = fs.mkdtempSync(join(tmpdir(), 'arconte-primitives-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  return root;
}

test('A02 detects all six secret families and leaves redaction markers alone', () => {
  const samples = [
    ['AWS Access Key', 'AKIA' + 'A'.repeat(16)],
    ['GitHub Token', 'github_' + 'pat_' + 'a'.repeat(20)],
    ['Provider API Key', 'sk-' + 'a'.repeat(20)],
    ['Private Key PEM', '-----BEGIN ' + 'PRIVATE KEY-----\nbody\n-----END ' + 'PRIVATE KEY-----'],
    ['Bearer Token', 'Bearer ' + 'a'.repeat(8)],
    ...[...'baprs'].map(prefix => ['Slack Token', 'xox' + prefix + '-' + 'a'.repeat(10)] as const),
  ] as const;
  for (const [kind, sample] of samples) {
    const rule = SECRET_RULES.find(rule => rule.kind === kind && rule.pattern.test(sample));
    assert.ok(rule, kind);
    const redacted = sample.replace(rule.pattern, rule.replacement);
    assert.ok(!redacted.includes(sample), kind);
    assert.equal(SECRET_RULES.some(rule => rule.pattern.test(redacted)), false, kind);
  }
  assert.equal(SECRET_RULES.some(rule => rule.pattern.test('Bearer [REDACTED:TOKEN]')), false);
});

test('A06 rejects network and device prefixes and control characters before filesystem access', t => {
  const ordinary = join(workspace(t), 'child', 'missing');
  assert.doesNotThrow(() => assertLocalPath(ordinary));
  assert.equal(isUncOrDevicePath(ordinary), false);
  for (const path of ['\\\\server\\share', '//server/share', '\\\\?\\C:\\file', '\\\\.\\pipe\\test']) {
    assert.equal(isUncOrDevicePath(path), true);
    assert.throws(() => assertLocalPath(path));
  }
  for (const control of ['\0', '\r', '\n']) assert.throws(() => assertLocalPath(ordinary + control));
});

test('A06 memory and diagnostics reject unsafe input before the first filesystem probe', async t => {
  const root = workspace(t);
  const diagnostics = new DiagnosticsPortableService(root);
  let probes = 0;
  const stop = () => { probes++; throw new Error('unexpected filesystem probe'); };
  const methods = ['existsSync', 'lstatSync', 'statSync', 'mkdirSync', 'openSync', 'readFileSync', 'readdirSync'] as const;
  const mocks = methods.map(method => t.mock.method(fs, method, stop));
  syncBuiltinESMExports();
  try {
    for (const path of ['\\\\localhost\\unused-share', join(root, 'file') + '\n']) {
      assert.throws(() => new ContextMemoryService(path));
      assert.throws(() => new DiagnosticsPortableService(path));
      await assert.rejects(diagnostics.exportPortableBundle({ projectId: 'test', projectName: 'Test', outputPath: path }));
      await assert.rejects(diagnostics.verifyPortableBundle(path));
      await assert.rejects(diagnostics.previewPortableImport(path));
    }
    assert.equal(probes, 0);
  } finally {
    for (const mock of mocks) mock.mock.restore();
    syncBuiltinESMExports();
  }
});

test('A07 allows only absent suffixes when requested and rejects non-directories', t => {
  const root = workspace(t);
  assertNoSymlinkSegments(root);
  const missing = join(root, 'missing', 'suffix');
  assert.throws(() => assertNoSymlinkSegments(missing));
  assert.doesNotThrow(() => assertNoSymlinkSegments(missing, { allowMissingSuffix: true }));
  const file = join(root, 'plain');
  fs.writeFileSync(file, '');
  assert.throws(() => assertNoSymlinkSegments(join(file, 'child'), { allowMissingSuffix: true }));
});

test('A07 rejects dangling links even when missing suffixes are allowed', t => {
  const root = workspace(t);
  const link = join(root, 'dangling');
  if (!createTestSymlink(t, join(root, 'absent'), link, 'junction')) return;
  const plain = join(root, 'plain');
  fs.writeFileSync(plain, 'fixture');
  for (const target of [link, join(link, 'nested'), [link, '..', 'plain'].join(sep)]) {
    assert.throws(() => assertNoSymlinkSegments(target, { allowMissingSuffix: true }));
    assert.throws(() => assertNoSymlinkSegments(target));
  }
});

test('A08 reads and hashes exact bytes, enforces limits and refuses hard links', t => {
  const root = workspace(t);
  const path = join(root, 'data');
  const bytes = Buffer.alloc(129 * 1024, 0xc1);
  fs.writeFileSync(path, bytes);
  assert.deepEqual(readBoundedFileByFd(path, bytes.length), bytes);
  const result = hashAndReadBoundedFileByFd(path, bytes.length);
  assert.deepEqual(result.content, bytes);
  assert.equal(result.sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.throws(() => readBoundedFileByFd(path, bytes.length - 1));
  assert.throws(() => hashAndReadBoundedFileByFd(root, bytes.length));
  fs.linkSync(path, join(root, 'alias'));
  assert.throws(() => readBoundedFileByFd(path, bytes.length));
  assert.throws(() => hashAndReadBoundedFileByFd(path, bytes.length));
});

test('A08 rejects a file that grows during descriptor-bound reading', t => {
  const path = join(workspace(t), 'growing');
  const length = 512 * 1024;
  fs.writeFileSync(path, Buffer.alloc(length));
  const read = fs.readSync;
  let bytesRead = 0;
  const mock = t.mock.method(fs, 'readSync', (fd: number, buffer: Buffer, offset: number, size: number, position: number | null) => {
    const count = read(fd, buffer, offset, size, position);
    if (bytesRead === 0) fs.appendFileSync(path, 'x');
    bytesRead += count;
    return count;
  });
  syncBuiltinESMExports();
  try {
    assert.throws(() => hashAndReadBoundedFileByFd(path, length));
    assert.ok(bytesRead > 0 && bytesRead <= length);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
});

test('A10 uses an allowlist for Git and overrides caller configuration', () => {
  const env = buildCleanGitEnv({ GIT_DIR: 'untrusted', GIT_CONFIG_NOSYSTEM: '0', GIT_CONFIG_GLOBAL: 'untrusted',
    GIT_CONFIG_COUNT: '1', GIT_TERMINAL_PROMPT: '1', NODE_OPTIONS: 'untrusted', PRIVATE_TEST: 'ignored' });
  for (const name of ['GIT_DIR', 'GIT_CONFIG_COUNT', 'NODE_OPTIONS', 'PRIVATE_TEST']) assert.equal(env[name], undefined);
  assert.equal(env.GIT_CONFIG_NOSYSTEM, '1');
  assert.notEqual(env.GIT_CONFIG_GLOBAL, 'untrusted');
  assert.equal(env.GIT_TERMINAL_PROMPT, '0');
});

test('A11 resolves only local native Codex and Antigravity executables', async t => {
  const root = workspace(t);
  const codex = join(root, 'codex.exe');
  const agy = join(root, 'agy', 'bin', 'agy.exe');
  fs.mkdirSync(dirname(agy), { recursive: true });
  for (const path of [codex, agy, join(root, 'codex.cmd')]) fs.writeFileSync(path, 'inert');
  assert.equal(validateNativeExecutable(codex, 'codex.exe'), codex);
  assert.equal(validateNativeExecutable(join(root, 'codex.cmd'), 'codex.exe'), null);
  assert.equal(validateNativeExecutable(agy, 'codex.exe'), null);
  assert.equal(validateNativeExecutable(join(root, 'missing', 'codex.exe'), 'codex.exe'), null);
  assert.equal(resolveCodexExecutable({ env: { CODEX_BIN: codex }, homeDir: root }), codex);
  assert.equal(resolveAgyExecutable({ env: { LOCALAPPDATA: root } }), agy);
  await t.test('rejects a linked installation directory', linkTest => {
    const linked = join(root, 'linked');
    if (!createTestSymlink(linkTest, dirname(agy), linked, 'junction')) return;
    assert.equal(validateNativeExecutable(join(linked, 'agy.exe'), 'agy.exe'), null);
  });
});

test('A12 strips credentials in inherited and extra proxy variables case-insensitively', () => {
  const clean = 'https://proxy.invalid:8443/path';
  const input = new URL(clean);
  input.username = 'fixture';
  input.password = 'fixture';
  assert.equal(sanitizeProxyUrl(input.href), clean);
  assert.equal(sanitizeProxyUrl('  ' + input.href + '  '), clean);
  assert.equal(sanitizeProxyUrl(input.href.replace('https', 'ht\ttps')), undefined);
  assert.equal(sanitizeProxyUrl('\t' + input.href), undefined);
  const env = buildCleanChildEnv({
    allowedKeys: ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY'],
    baseEnv: { http_proxy: input.href, HTTPS_PROXY: input.href, no_proxy: 'localhost', PRIVATE_TEST: 'ignored' },
    extraEnv: { All_Proxy: input.href },
    stripProxyCredentials: true,
  });
  assert.deepEqual(env, { http_proxy: clean, HTTPS_PROXY: clean, no_proxy: 'localhost', All_Proxy: clean });
});

test('A17 writes exact binary bytes, retries a locked rename and cleans up a failed replacement', t => {
  const dir = workspace(t);
  const path = join(dir, 'state');
  writeBytesAtomic(path, 'before');
  const bytes = Buffer.from([0, 255, 2]);
  let attempts = 0;
  writeBytesAtomic(path, bytes, { replaceFile(temp, target) {
    attempts++;
    if (attempts === 1) throw Object.assign(new Error('sharing violation'), { code: 'EBUSY' });
    fs.renameSync(temp, target);
  } });
  assert.equal(attempts, 2);
  assert.deepEqual(fs.readFileSync(path), bytes);
  const fail = Object.assign(new Error('storage error'), { code: 'EIO' });
  assert.throws(() => writeBytesAtomic(path, 'after', { replaceFile() { throw fail; } }), error => error === fail);
  assert.deepEqual(fs.readFileSync(path), bytes);
  assert.deepEqual(fs.readdirSync(dir), ['state']);
  assert.throws(() => writeBytesAtomic(dir, 'invalid'));
});

test('A17 restores a multi-block binary atomically and preserves previous bytes on overflow', t => {
  const dir = workspace(t);
  const source = join(dir, 'source');
  const target = join(dir, 'target');
  const bytes = Buffer.alloc(192 * 1024 + 1);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
  fs.writeFileSync(source, bytes);
  const previous = Buffer.from('previous');
  fs.writeFileSync(target, previous);
  assert.throws(() => copyFileAtomicByFd(source, target, bytes.length - 1));
  assert.deepEqual(fs.readFileSync(target), previous);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['source', 'target']);
  copyFileAtomicByFd(source, target, bytes.length);
  assert.deepEqual(fs.readFileSync(target), bytes);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['source', 'target']);
});

test('A17 rejects linked destination paths before modifying their targets', t => {
  const root = workspace(t);
  const dir = join(root, 'dir');
  fs.mkdirSync(dir);
  const link = join(root, 'link');
  if (!createTestSymlink(t, dir, link, 'junction')) return;
  assert.throws(() => ensurePlainDirectory(join(link, 'redirected')));
  assert.equal(fs.existsSync(join(dir, 'redirected')), false);
  assert.throws(() => writeBytesAtomic(join(link, 'outside'), 'invalid'));
  assert.throws(() => writeBytesAtomic(link, 'invalid'));
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('A22 handles root equality, normalized descendants, missing suffixes and sibling prefixes', t => {
  const root = workspace(t);
  assert.equal(isPathWithinRoot(root, root), false);
  assert.equal(isPathWithinRoot(root, root, { allowRoot: true }), true);
  assert.equal(isPathWithinRoot(root, join(root, 'missing', 'child')), true);
  assert.equal(isPathWithinRoot(root, join(root, '..', 'sibling')), false);
  assert.equal(isPathWithinRoot(root, root + '-sibling'), false);
  if (process.platform === 'win32') assert.equal(isPathWithinRoot(root, join(root.toUpperCase(), 'child')), true);
});

test('A22 resolves an existing alias before testing a missing descendant', t => {
  const base = workspace(t);
  const root = join(base, 'root');
  const outside = join(base, 'outside');
  fs.mkdirSync(root);
  fs.mkdirSync(outside);
  const link = join(root, 'redirect');
  if (!createTestSymlink(t, outside, link, 'junction')) return;
  assert.equal(isPathWithinRoot(root, join(link, 'missing')), false);
});

test('A25/B16 share the ordered agent, delegation and capability tuples', () => {
  assert.deepEqual(AGENT_IDS, ['antigravity', 'codex', 'claude-code', 'opencode', 'kimi', 'deepseek', 'forja']);
  assert.deepEqual(DELEGATION_AGENT_IDS, AGENT_IDS.filter(id => id !== 'forja'));
  assert.deepEqual(POLICY_CAPABILITIES, ['file-read', 'file-write', 'child-process', 'network']);
});
