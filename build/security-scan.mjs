import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';

const NON_HUMAN_OWNERS_WORD = /\b(?:claude(?:\s+code)?|codex|antigravity|gpt(?:-[a-z0-9.-]+)?|llm|bot|agent|agente|auto|system|sistema|unknown|desconocido)\b/i;
const NON_HUMAN_OWNERS_EXACT = /^(?:ai|none|n\/a|todo|tbd)$/i;

export function exceptionKeys(policy, today = new Date().toISOString().slice(0, 10)) {
  const keys = new Set();
  if (!policy || typeof policy !== 'object' || Array.isArray(policy) || !Array.isArray(policy.exceptions)) {
    throw new Error('Lista de excepciones inválida.');
  }
  const maxExpires = new Date(today + 'T00:00:00Z');
  maxExpires.setUTCDate(maxExpires.getUTCDate() + 365);
  for (const entry of policy.exceptions) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('Excepción de seguridad inválida.');
    }
    const { scanner, finding, owner, reason, expires } = entry;
    const date = new Date(expires + 'T00:00:00Z');
    if (!['osv', 'gitleaks'].includes(scanner) || ![finding, owner, reason].every(v => typeof v === 'string' && v.trim()) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(expires) || !Number.isFinite(+date) || !date.toISOString().startsWith(expires)) {
      throw new Error('Excepción de seguridad inválida.');
    }
    const cleanOwner = owner.trim();
    if (NON_HUMAN_OWNERS_WORD.test(cleanOwner) || NON_HUMAN_OWNERS_EXACT.test(cleanOwner)) {
      throw new Error(`La excepción requiere un responsable humano válido (${owner}): ${finding}`);
    }
    if (date > maxExpires) {
      throw new Error(`Excepción supera el TTL máximo de 365 días (${owner}): ${finding}`);
    }
    if (expires <= today) throw new Error(`Excepción caducada (${owner}): ${finding}`);
    keys.add(scanner + ':' + finding);
  }
  return keys;
}

// Usar los bytes actuales de los archivos seguidos, incluso con cambios locales.
// Un checkout-index copiaría la versión preparada en lugar de esos cambios.
export function copyTrackedTree(repo, target) {
  const files = execFileSync('git', ['ls-files', '--cached', '-z'], { cwd: repo, encoding: 'utf8' }).split('\0').filter(Boolean);
  if (!files.length) throw new Error('El índice Git está vacío.');
  const root = realpathSync(repo);
  for (const name of files) {
    const source = join(root, name);
    const stat = lstatSync(source, { throwIfNoEntry: false });
    if (!stat) continue; // Baja local todavía sin preparar.
    if (!stat.isFile() || relative(root, realpathSync(source)) !== relative(root, source)) {
      throw new Error(`Ruta versionada no regular: ${name}`);
    }
    const dest = join(target, name);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(source, dest);
  }
}

export function checkReport(scanner, report, status, exceptions) {
  const found = scanner === 'osv'
    ? (report.results === null ? [] : report.results).flatMap(source => source.packages.flatMap(entry =>
      (entry.vulnerabilities ?? []).map(v => `${entry.package.name}@${entry.package.version}:${v.id}`)))
    : (report === null ? [] : report).map(hit => hit.Fingerprint);
  if (found.some(id => typeof id !== 'string' || !id.trim()) ||
      (status !== 0 && found.length === 0)) throw new Error(`Informe incompleto de ${scanner}.`);
  const blocked = found.filter(id => !exceptions.has(scanner + ':' + id));
  if (blocked.length) throw new Error(`${scanner}: ${blocked.length} hallazgo(s) sin excepción:\n${blocked.join('\n')}`);
  console.log(`${scanner}: ${found.length} hallazgo(s) con excepción vigente, cero pendientes.`);
}

export function scan(mode, repo = process.cwd(), exceptions = exceptionKeys(
  JSON.parse(readFileSync(new URL('./security-exceptions.json', import.meta.url), 'utf8')))) {
  repo = resolve(repo);
  const temp = mkdtempSync(join(tmpdir(), 'arconte-scan-'));
  try {
    const report = join(temp, 'report.json');
    let cwd = repo, command, args, findingsStatus;
    if (mode === 'osv') {
      const config = join(temp, 'osv.toml');
      writeFileSync(config, '');
      command = 'osv-scanner';
      args = ['scan', 'source', '--config', config, '--format', 'json', '--output', report, '--lockfile', 'package-lock.json'];
      findingsStatus = 1;
    } else {
      const config = join(temp, 'gitleaks.toml'), ignore = join(temp, '.gitleaksignore');
      writeFileSync(config, '[extend]\nuseDefault = true\n');
      writeFileSync(ignore, '');
      command = 'gitleaks';
      args = ['--config', config, '--gitleaks-ignore-path', ignore, '--ignore-gitleaks-allow',
        '--redact=100', '--report-format=json', '--report-path', report, '--exit-code=42'];
      findingsStatus = 42;
      if (mode === 'history') {
        if (execFileSync('git', ['rev-parse', '--is-shallow-repository'], { cwd, encoding: 'utf8' }).trim() !== 'false') {
          throw new Error('Se requiere el historial completo para Gitleaks.');
        }
        args.push('git', '--log-opts=--all --full-history -m', '.');
      } else if (mode === 'tree') {
        cwd = join(temp, 'tree');
        mkdirSync(cwd);
        copyTrackedTree(repo, cwd);
        args.push('dir', '.');
      } else throw new Error('Modo de escaneo desconocido.');
      // Gitleaks 8 también carga el fichero del directorio fuente aun pasando -i.
      const implicit = join(cwd, '.gitleaksignore');
      const stat = lstatSync(implicit, { throwIfNoEntry: false });
      if (stat && (!stat.isFile() || readFileSync(implicit, 'utf8').split(/\r?\n/).some(line =>
        line.trim() && !line.trim().startsWith('#')))) {
        throw new Error('Declare las excepciones de Gitleaks con responsable y caducidad en build/security-exceptions.json.');
      }
    }
    const run = spawnSync(command, args, { cwd, stdio: 'inherit', windowsHide: true });
    if (run.error) throw run.error;
    if (run.status !== 0 && run.status !== findingsStatus) throw new Error(`${command} terminó con ${run.status ?? run.signal}.`);
    checkReport(mode === 'osv' ? 'osv' : 'gitleaks', JSON.parse(readFileSync(report, 'utf8')), run.status, exceptions);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

if (import.meta.main) scan(process.argv[2]);
