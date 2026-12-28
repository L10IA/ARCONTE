import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { verifyClaudeAuthOutsideProject } from '../../packages/agents/src/cli-agent-runner.ts';

test('revisión agentes: la comprobación de cuenta de Claude corre en una carpeta vacía fuera del proyecto', async () => {
  let seen = '';
  const account = await verifyClaudeAuthOutsideProject(async (_executable, cwd) => {
    seen = cwd;
    assert.equal(existsSync(cwd), true);
    assert.deepEqual(readdirSync(cwd), []);
    return null;
  }, process.execPath, {});
  assert.equal(account, null);
  assert.equal(resolve(dirname(seen)), resolve(tmpdir()));
  assert.equal(existsSync(seen), false, 'la carpeta temporal se elimina al terminar');

  // También se elimina cuando la comprobación falla, y el fallo llega a quien llama.
  let failedIn = '';
  await assert.rejects(verifyClaudeAuthOutsideProject(async (_executable, cwd) => { failedIn = cwd; throw new Error('sin sesión'); }, process.execPath, {}), /sin sesión/);
  assert.equal(existsSync(failedIn), false);
});

test('revisión agentes: ninguna comprobación de cuenta recibe la carpeta del proyecto', () => {
  const source = readFileSync(join(import.meta.dirname, '../../packages/agents/src/cli-agent-runner.ts'), 'utf8');
  assert.doesNotMatch(source, /verifier\(options\.executable,\s*effectiveCwd/);
  assert.doesNotMatch(source, /verifier\(options\.executable,\s*options\.cwd/);
});
