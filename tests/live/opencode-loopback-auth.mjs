import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const executable = process.argv[2] ?? (process.platform === 'win32'
  ? join(process.env.APPDATA, 'npm', 'node_modules', '@opencode', 'cli', 'bin', 'opencode.exe')
  : 'opencode');
const root = mkdtempSync(join(tmpdir(), 'arconte-opencode-auth-'));
const env = {};
for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'PATHEXT', 'LANG']) {
  if (process.env[key]) env[key] = process.env[key];
}
for (const key of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME',
  'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'OPENCODE_CONFIG_DIR', 'TEMP', 'TMP', 'TMPDIR']) {
  env[key] = join(root, key);
  mkdirSync(env[key]);
}
env.OPENCODE_PASSWORD = randomBytes(32).toString('base64url');
env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ policies: [{ action: 'plugin.use', resource: '*', effect: 'deny' }] });

try {
  const server = spawn(executable, ['serve', '--stdio', '--hostname', '127.0.0.1', '--port', '0'],
    { cwd: root, env, windowsHide: true, stdio: 'pipe' });
  const closed = once(server, 'close');
  server.stderr.resume();
  server.stdin.on('error', () => {});
  const lines = createInterface({ input: server.stdout });
  try {
    const timeout = AbortSignal.timeout(20_000);
    const [line] = await Promise.race([once(lines, 'line', { signal: timeout }),
      closed.then(() => { throw new Error('OpenCode terminó antes de publicar su dirección local.'); })]);
    const { url } = JSON.parse(line);
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d{1,5}\/?$/);
    const endpoint = new URL('/api/experimental/voice/models', url);
    for (const [label, headers] of [
      ['Sin credenciales', {}],
      ['Credenciales incorrectas', { Authorization: 'Basic ' + Buffer.from('opencode:invalid-probe-password').toString('base64') }],
    ]) {
      const response = await fetch(endpoint, { headers, redirect: 'error', signal: timeout });
      await response.body?.cancel();
      console.log(label + ' — HTTP ' + response.status);
      assert.equal(response.status, 401);
    }
  } finally {
    lines.close();
    server.stdin.end();
    const kill = setTimeout(() => server.kill('SIGKILL'), 5000);
    try { await closed; } finally { clearTimeout(kill); }
  }
  console.log('Servidor local cerrado.');
} finally { rmSync(root, { recursive: true, force: true }); }
