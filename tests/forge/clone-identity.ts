import { createHash } from 'node:crypto';
import { win32 } from 'node:path';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
function localPath(value?: string) {
  if (!value || !/^[A-Za-z]:[\\/]/.test(value) || /[\x00-\x1f"<>|?*:]/.test(value.slice(2))) {
    throw new Error('Se necesita una ruta local absoluta del clon.');
  }
  return win32.normalize(value);
}

function pathDigest(path: string) {
  return createHash('sha256').update(path.toLowerCase()).digest('hex');
}

// Limit inspection to the fields used for the test. VBoxManage's quoted output is not JSON.
export function inspectColdClone(config: { vmId: string; snapshotId: string }, directory: string,
  readInfo: (vmId: string) => string) {
  if (!config || ![config.vmId, config.snapshotId].every(value => typeof value === 'string' && uuid.test(value))) {
    throw new Error('Se requieren UUID válidos del clon y la instantánea.');
  }
  const vmId = config.vmId.toLowerCase();
  const snapshotId = config.snapshotId.toLowerCase();
  const expected = localPath(directory);
  const fields = new Map<string, string>();
  for (const line of readInfo(vmId).split(/\r?\n/)) {
    const match = /^"?(UUID|CurrentSnapshotUUID|VMState|CfgFile|LogFldr)"?=(.*)$/.exec(line);
    if (!match?.[1] || match[2] === undefined) continue;
    const key = match[1];
    const raw = match[2];
    if (fields.has(key)) throw new Error('VirtualBox repitió un dato de identidad del clon.');
    fields.set(key, raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1).replace(/\\([\\"])/g, '$1') : raw);
  }
  if (fields.get('UUID')?.toLowerCase() !== vmId) throw new Error('VirtualBox devolvió otro clon.');
  if (fields.get('CurrentSnapshotUUID')?.toLowerCase() !== snapshotId) throw new Error('La instantánea activa no coincide.');
  if (fields.get('VMState') !== 'poweroff') throw new Error('El clon debe estar apagado.');
  const configPath = localPath(fields.get('CfgFile'));
  const actual = win32.dirname(configPath);
  if (win32.relative(expected, actual) !== '') throw new Error('La carpeta indicada no corresponde al CfgFile del clon.');
  const logs = win32.join(actual, 'Logs');
  if (fields.has('LogFldr') && win32.relative(logs, localPath(fields.get('LogFldr'))) !== '') {
    throw new Error('La carpeta de registros no corresponde al clon.');
  }
  const logPath = win32.join(logs, 'VBox.log');
  return {
    configPath, logPath, lockPath: win32.join(actual, '.arconte-forge.lock'),
    identity: { vmId, snapshotId, configPathSha256: pathDigest(configPath), logPathSha256: pathDigest(logPath) },
  };
}
