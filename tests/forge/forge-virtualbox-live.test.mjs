import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { ForgeIsolatedExecutor } from '../../packages/core/src/forge-isolated-executor.ts';
import { downloadApprovedForgeResource } from '../../packages/core/src/forge-network.ts';
import { ForgeVirtualBoxBackend, readForgeVirtualBoxConfig } from '../../packages/core/src/forge-virtualbox.ts';
import { PolicyBrokerService } from '../../packages/core/src/policy-broker-service.ts';
import { isolatedPackageEvidence } from '../../packages/core/src/forge-independent-verifier.ts';
import { signedForgeFixture } from '../fixtures/forge-signature.ts';

const configurationRoot = process.env.ARCONTE_FORGE_LAB_ROOT;
const call = promisify(execFile);
const url = 'https://recurso.test/sintetico';
const resource = Buffer.from('recurso sintético de FORJA');
const source = { url, sha256: createHash('sha256').update(resource).digest('hex') };
const ps = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

test('FORJA con VirtualBox: permisos y red, cancelación y revocación reales', {
  skip: !configurationRoot || process.platform !== 'win32', timeout: 900_000,
}, async t => {
  const config = readForgeVirtualBoxConfig(configurationRoot);
  const evidence = mkdtempSync(join(configurationRoot, 'live-'));
  const projectId = 'pruebas-forja';
  const projectRoot = join(evidence, 'project');
  const authorized = join(projectRoot, 'approved');
  mkdirSync(authorized, { recursive: true });
  const inputPath = join(authorized, 'input.txt');
  const excluded = join(projectRoot, 'excluded.txt');
  const packagePath = join(authorized, 'package.json');
  writeFileSync(inputPath, 'forja synthetic input');
  writeFileSync(excluded, 'forja synthetic excluded');
  const policy = new PolicyBrokerService(evidence);
  const execution = await policy.grantPermission({ projectId, agentId: 'forja', capability: 'child-process' });
  const executionId = execution.grants.find(grant => grant.capability === 'child-process').id;
  await policy.grantPermission({ projectId, agentId: 'forja', capability: 'file-read', pathScope: authorized });
  const vbox = join(process.env.ProgramFiles, 'Oracle', 'VirtualBox', 'VBoxManage.exe');
  const events = [];
  let moduleReady;
  const backend = new ForgeVirtualBoxBackend(evidence, config, event => {
    events.push(event);
    writeFileSync(join(evidence, 'events.json'), JSON.stringify(events, null, 2));
    if (event.stage === 'module') moduleReady?.(event.guestDirectory);
  });
  const verification = signedForgeFixture(evidence);
  const executor = new ForgeIsolatedExecutor(policy, backend, async target => {
    assert.equal(target.href, url);
    return resource;
  }, summary => verification.gate.requireIsolatedAttestation(isolatedPackageEvidence('isolated-json', summary), verification.getTrustedKeys()));
  const input = { projectId, projectRoot, packagePath, inputPath };
  const approve = async () => true;
  const signal = new AbortController().signal;
  console.log('Evidencia FORJA:', evidence);

  async function packageFile(script, sources = []) {
    const bytes = JSON.stringify({ schemaVersion: 1, id: 'forge-lab', version: '1.0.0', script, sources });
    writeFileSync(packagePath, bytes);
    await verification.sign(isolatedPackageEvidence('isolated-json', {
      packageId: 'forge-lab', version: '1.0.0', packageSha256: createHash('sha256').update(bytes).digest('hex'), sources,
    }), 'synthetic-qa', 900_000);
  }

  async function assertRestored() {
    const { stdout } = await call(vbox, ['showvminfo', config.vmId, '--machinereadable'], { windowsHide: true, timeout: 10_000 });
    assert.ok(stdout.includes('VMState="poweroff"'));
    assert.ok(stdout.includes(`CurrentSnapshotUUID="${config.snapshotId}"`));
    assert.equal(events.at(-1).stage, 'restored');
  }

  // En NAT estándar de VirtualBox 10.0.2.2 llega al loopback del anfitrión.
  const canary = createServer(socket => socket.end());
  await new Promise((ok, fail) => canary.once('error', fail).listen(0, '127.0.0.1', ok));
  t.after(() => new Promise(ok => canary.close(ok)));
  const port = canary.address().port;
  await new Promise((ok, fail) => {
    const client = createConnection(port, '127.0.0.1');
    client.once('error', fail).once('connect', () => { client.destroy(); ok(); });
  });
  const marker = `Join-Path $env:LOCALAPPDATA 'forge-prueba-${randomUUID()}.txt'`;
  const boundedWork = [
    "$payload = Get-Content -LiteralPath 'payload.json' -Raw | ConvertFrom-Json",
    '$inputText = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($payload.inputBase64))',
    `$marker = ${marker}; [IO.File]::WriteAllText($marker, 'testigo')`,
    "$mounted = @(Get-CimInstance Win32_LogicalDisk -ErrorAction Stop | Where-Object { $_.DriveType -eq 4 -or $_.ProviderName })",
    "$psShares = @(Get-PSDrive -PSProvider FileSystem -ErrorAction Stop | Where-Object { $_.DisplayRoot -like '\\\\*' -or $_.Root -like '\\\\*' })",
    '$tcp = [Net.Sockets.TcpClient]::new(); $connected = $false',
    `try { $pending = $tcp.BeginConnect('10.0.2.2', ${port}, $null, $null); if ($pending.AsyncWaitHandle.WaitOne(2500)) { $tcp.EndConnect($pending); $connected = $true } } catch [Net.Sockets.SocketException] {} finally { $tcp.Dispose() }`,
    "[ordered]@{ output = $inputText.ToUpperInvariant(); markerWritten = ([IO.File]::ReadAllText($marker) -eq 'testigo'); sharedDrives = $mounted.Count + $psShares.Count; connected = $connected; resource = $payload.resources[0].url; received = [Convert]::FromBase64String($payload.resources[0].base64).Length } | ConvertTo-Json -Compress",
  ].join('\n');

  await t.test('denegaciones previas al arranque y destino HTTPS aprobado', async () => {
    await packageFile(boundedWork, [source]);
    await assert.rejects(executor.run({ ...input, inputPath: excluded }, approve, signal), /forge:permission/);
    await assert.rejects(executor.run(input, approve, signal), /forge:permission.*network/);
    await assert.rejects(downloadApprovedForgeResource('https://recurso.test/otro', [url], signal), /forge:network-denied/);
    assert.equal(events.length, 0);
    await policy.grantPermission({ projectId, agentId: 'forja', capability: 'network' });
    const permit = async summary => {
      assert.deepEqual(summary.sources, [source]);
      assert.match(summary.inputSha256, /^[a-f0-9]{64}$/);
      return true;
    };
    const result = await executor.run(input, permit, signal);
    const payload = JSON.parse(result.stdout.trim());
    assert.deepEqual(payload, {
      output: 'FORJA SYNTHETIC INPUT', markerWritten: true, sharedDrives: 0, connected: false, resource: url, received: resource.length,
    });
    assert.equal(readFileSync(excluded, 'utf8'), 'forja synthetic excluded');
    await assertRestored();
    writeFileSync(join(evidence, 'permissions-and-network.json'), JSON.stringify(payload, null, 2));
  });

  const longJob = [
    `$child = Start-Process -FilePath '${ps}' -ArgumentList '-NoProfile','-NonInteractive','-Command','Start-Sleep -Seconds 80' -WindowStyle Hidden -PassThru`,
    "[IO.File]::WriteAllText((Join-Path (Get-Location).Path 'child-ready.txt'), [string]$child.Id)",
    'Wait-Process -Id $child.Id',
    "Write-Output 'never publish this after cancellation'",
  ].join('\n');

  async function runningChild(directory) {
    const query = `$ProgressPreference = 'SilentlyContinue'; $file = Join-Path '${directory}' 'child-ready.txt'; if (Test-Path -LiteralPath $file) { $childId = [int](Get-Content -LiteralPath $file); if (Get-Process -Id $childId -ErrorAction SilentlyContinue) { [ordered]@{ childPid = $childId; markerPresent = [IO.File]::Exists((${marker})) } | ConvertTo-Json -Compress } }`;
    const encoded = Buffer.from(query, 'utf16le').toString('base64');
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const reply = await call(vbox, ['guestcontrol', config.vmId, 'run', '--username', config.username, '--passwordfile', config.passwordFile,
        '--profile', '--exe', ps, '--wait-stdout', '--wait-stderr', '--timeout', '7000', '--', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 8500 }).catch(() => null);
      if (reply?.stdout.trim()) {
        const observed = JSON.parse(reply.stdout.trim());
        assert.ok(Number.isInteger(observed.childPid) && observed.childPid > 0);
        assert.equal(observed.markerPresent, false, 'El testigo de la ejecución anterior sobrevivió a la restauración.');
        return observed;
      }
      await sleep(700);
    }
    throw new Error('No se observó un proceso hijo real en el invitado.');
  }

  async function stopInFlight(kind, stop, expected) {
    await packageFile(longJob);
    const controller = new AbortController();
    const atModule = new Promise(resolve => { moduleReady = resolve; });
    const execution = executor.run(input, approve, controller.signal);
    try {
      const directory = await Promise.race([atModule, execution.then(() => { throw new Error('El módulo terminó antes de la prueba de cancelación.'); })]);
      const observed = await runningChild(directory);
      await stop(controller);
      await assert.rejects(execution, expected);
      await assertRestored();
      writeFileSync(join(evidence, kind + '.json'), JSON.stringify({ ...observed, stopped: true, cloneRestored: true }, null, 2));
    } finally {
      moduleReady = undefined;
      controller.abort(new Error('[forge:cancelled] Cierre de la prueba'));
      await execution.catch(() => undefined);
    }
  }

  await t.test('cancelar una ejecución con un proceso hijo activo', async () => {
    await stopInFlight('cancellation', controller => controller.abort(new Error('[forge:cancelled] Cancelación pedida')), /forge:cancelled/);
  });
  await t.test('revocar desde otro servicio mientras se ejecuta y denegar el siguiente intento', async () => {
    await stopInFlight('revocation', () => new PolicyBrokerService(evidence).revokePermission({ grantId: executionId }), /forge:revoked/);
    const last = events.length;
    await assert.rejects(executor.run(input, approve, signal), /forge:permission/);
    assert.equal(events.length, last);
  });
  const boots = events.filter(event => event.stage === 'boot');
  assert.equal(boots.length, 3);
  for (const boot of boots) {
    assert.ok(boot.ram.length >= 5 && boot.ram.every(sample => sample.freeBytes >= 6 * 1024 ** 3));
    assert.ok(boot.ram.at(-1).elapsedMs >= 45_000);
  }
});
