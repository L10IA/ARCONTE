import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import dns from 'node:dns/promises';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { downloadForgeHttps, FORGE_MAX_RESOURCE_BYTES } from '../../packages/core/src/forge-network.ts';

test('HTTPS valida TLS, usa una dirección fijada y corta redirecciones, exceso en tránsito y esperas', async t => {
  const host = 'recurso.test';
  const pinned = '93.184.216.34';
  const root = mkdtempSync(join(tmpdir(), 'forge-local-tls-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bundled = process.platform === 'win32'
    ? resolve(execFileSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).trim(), '../../../usr/bin/openssl.exe')
    : null;
  const openssl = bundled && existsSync(bundled) ? bundled : 'openssl';
  const cert = join(root, 'fixture.pem'), key = join(root, 'private.pem');
  execFileSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=' + host, '-addext', 'subjectAltName=DNS:' + host, '-keyout', key, '-out', cert],
  { windowsHide: true, stdio: 'pipe' });
  const ca = readFileSync(cert);
  const paths = [];
  const server = https.createServer({ cert: ca, key: readFileSync(key) }, (req, res) => {
    paths.push(req.url);
    if (req.url === '/redirect') res.writeHead(302, { Location: '/otro' }).end();
    else if (req.url === '/large') {
      res.write(Buffer.alloc(FORGE_MAX_RESOURCE_BYTES));
      res.write(Buffer.from([1])); // Sin Content-Length ni final: debe cortar mientras recibe.
    } else if (req.url === '/stall') res.flushHeaders();
    else res.end('local');
  });
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(ok => server.close(ok));
  });

  let resolutions = 0, pinnedConnections = 0;
  const resolveHost = t.mock.method(dns, 'lookup', async (name, options) => {
    assert.equal(name, host);
    assert.deepEqual(options, { all: true, family: 4 });
    resolutions++;
    return [{ address: pinned, family: 4 }];
  });
  const original = https.request;
  const transport = t.mock.method(https, 'request', (url, options, listener) => {
    assert.equal(url.hostname, host);
    // Verifica qué dirección usaría TLS y dirige solo ese destino al servidor local.
    return original(url, { ...options, ca, lookup: (name, lookupOptions, done) => {
      options.lookup(name, lookupOptions, (error, address, family) => {
        assert.ifError(error);
        assert.equal(address, pinned);
        assert.equal(family, 4);
        pinnedConnections++;
        done(null, '127.0.0.1', 4);
      });
    } }, listener);
  });
  syncBuiltinESMExports();
  t.after(() => { resolveHost.mock.restore(); transport.mock.restore(); syncBuiltinESMExports(); });
  const get = path => downloadForgeHttps(new URL('https://' + host + ':' + server.address().port + path), new AbortController().signal);
  assert.equal((await get('/ok')).toString(), 'local');
  await assert.rejects(get('/redirect'), /\[forge:network-response\]/);
  await assert.rejects(get('/large'), /\[forge:network-size\]/);
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', duration => { assert.equal(duration, 15_000); return timeout(2000); });
  await assert.rejects(get('/stall'), error => error.name === 'AbortError' || error.name === 'TimeoutError');
  assert.deepEqual(paths, ['/ok', '/redirect', '/large', '/stall']);
  assert.equal(resolutions, 4);
  assert.equal(pinnedConnections, 4);
});
