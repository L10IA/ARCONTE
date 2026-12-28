import { join } from 'node:path';
import { draftVaultLimits, type DraftChange, type DraftEntry, type DraftReceipt, type DraftSnapshot } from '../../contracts/src/draft-vault.ts';
import {
  quarantineCorruptJsonStore, readPossiblyEncryptedJsonFile, StoreDecryptionError, writePossiblyEncryptedJsonFile,
  type StoreSecretCipher,
} from '../../storage/src/store-security.ts';

export class DraftVaultError extends Error {}

const options = { maxBytes: 64 * 1024 * 1024, keepBackups: 0 };

function checked(changes: unknown, removable: boolean, limits: typeof draftVaultLimits): DraftChange[] {
  const text = (value: unknown, max: number) => typeof value === 'string' && value.length <= max && value.isWellFormed();
  if (!Array.isArray(changes) || changes.length > limits.entries || !Array.from(changes).every(change =>
    Array.isArray(change) && change.length === 2 && change[0] && text(change[0], limits.key) && !/[\x00-\x1f\x7f]/.test(change[0]) &&
    (removable && change[1] === null || text(change[1], limits.value)))) {
    throw new DraftVaultError('El borrador no tiene un formato o un tamaño admitido.');
  }
  return changes;
}

/**
 * Lo escrito y todavía no enviado, cifrado y entre reinicios. Solo la ventana interpreta los valores.
 * Nunca impide usar ARCONTE: si no se puede guardar, sigue en memoria y `kept` lo dice.
 */
export class DraftVault {
  private readonly path: string;
  private readonly cipher: StoreSecretCipher;
  private readonly delay: number;
  private readonly limits: typeof draftVaultLimits;
  /** De lo menos a lo más reciente. */
  private entries = new Map<string, string>();
  private size = 0;
  /** Retiradas pedidas antes de poder leer el archivo. */
  private readonly removed = new Set<string>();
  private opened = false;
  private dirty = false;
  private failed = false;
  private timer?: NodeJS.Timeout;

  constructor(dataRoot: string, cipher: StoreSecretCipher, delay = 800, { file = 'drafts-v1.json', ...limits }: { file?: string; value?: number; total?: number } = {}) {
    this.path = join(dataRoot, file);
    this.delay = delay;
    this.limits = { ...draftVaultLimits, ...limits };
    // El almacén común escribe en claro cuando no hay cifrado. Los borradores no lo admiten.
    this.cipher = {
      isAvailable() {
        if (!cipher.isAvailable()) throw new DraftVaultError('El cifrado del equipo no está disponible.');
        return true;
      },
      encrypt: text => cipher.encrypt(text),
      decrypt: bytes => cipher.decrypt(bytes),
    };
  }

  load(): DraftSnapshot {
    this.open();
    return { entries: [...this.entries], kept: this.kept };
  }

  read(key: string): string | undefined {
    this.open();
    return this.entries.get(key);
  }

  save(input: DraftChange[]): DraftReceipt {
    const changes = checked(input, true, this.limits);
    this.open();
    for (const [key, value] of changes) {
      if (value === null) this.remove(key);
      else this.put(key, value);
    }
    if (this.dirty) this.schedule(this.delay);
    return { kept: this.kept };
  }

  /** Escribe ya lo pendiente. Devuelve si lo escrito quedó a salvo. */
  flush(): boolean {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.open()) return false;
    if (this.dirty) {
      try {
        writePossiblyEncryptedJsonFile(this.path, { format: 'arconte-drafts', version: 1, entries: [...this.entries] },
          { ...options, cipher: this.cipher });
        this.dirty = false;
        this.failed = false;
      } catch {
        this.failed = true;
        this.schedule(this.delay * 10);
      }
    }
    return this.kept;
  }

  private get kept() {
    return this.opened && !this.failed;
  }

  private schedule(delay: number) {
    this.timer ??= setTimeout(() => this.flush(), delay).unref();
  }

  private put(key: string, value: string) {
    if (this.entries.get(key) === value) return;
    this.remove(key);
    this.removed.delete(key);
    this.entries.set(key, value);
    this.size += key.length + value.length;
    this.dirty = true;
    for (const oldest of this.entries.keys()) {
      if (this.entries.size <= this.limits.entries && this.size <= this.limits.total) break;
      this.remove(oldest);
    }
  }

  private remove(key: string) {
    const value = this.entries.get(key);
    if (!this.opened) this.removed.add(key);
    if (value === undefined) return;
    this.entries.delete(key);
    this.size -= key.length + value.length;
    this.dirty = true;
  }

  private open(): boolean {
    if (this.opened) return true;
    const stored = this.readFile();
    if (!stored) return false;
    const typed = this.entries;
    const pending = this.dirty || typed.size > 0 || this.removed.size > 0;
    this.entries = new Map();
    this.size = 0;
    this.opened = true;
    for (const [key, value] of [...stored.filter(([key]) => !this.removed.has(key)), ...typed]) this.put(key, value);
    this.removed.clear();
    this.dirty = pending;
    return true;
  }

  /** `null` si ahora no se puede leer. El archivo queda como estaba y se volverá a intentar. */
  private readFile(): DraftEntry[] | null {
    try {
      const { raw, wasEncrypted } = readPossiblyEncryptedJsonFile(this.path, { ...options, cipher: this.cipher });
      const stored = wasEncrypted ? JSON.parse(raw) : null;
      if (stored?.format !== 'arconte-drafts' || stored.version !== 1) throw new SyntaxError();
      return checked(stored.entries, false, this.limits) as DraftEntry[];
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      try {
        if (!this.cipher.isAvailable()) return null;
        if (code === 'ENOENT') return [];
        if (!(error instanceof SyntaxError || error instanceof DraftVaultError || error instanceof StoreDecryptionError ||
          code === 'ERR_FILE_TOO_LARGE')) return null;
        quarantineCorruptJsonStore(this.path, { criticality: 'cache' });
        return [];
      } catch {
        return null;
      }
    }
  }
}
