import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { LiveProvider, LiveRemembered } from '../../contracts/src/live-chat.ts';
import { readPossiblyEncryptedJsonFile, writePossiblyEncryptedJsonFile, type StoreSecretCipher } from '../../storage/src/store-security.ts';

/**
 * Lo que la persona permitió «siempre en este proyecto». Vale para esa carpeta y, si es un agente, para esa cuenta:
 * con otra carpeta, aunque ocupe la misma ruta, u otra cuenta se vuelve a preguntar. Todo se puede retirar.
 */

interface Entry extends LiveRemembered { root: string; key: string }
export interface RememberedPlace { id: string; root: string }
/** `route`: el proveedor del modelo, para los clientes que no dicen con qué cuenta trabajan. */
export interface RememberedAgent { provider: LiveProvider; account: string | null; route?: string }

const maxEntries = 2000;
/** La carpeta física. `null` si ya no está: entonces nada de lo guardado vale. */
function rootOf(root: string): string | null {
  try {
    const { dev, ino } = statSync(root, { bigint: true });
    return createHash('sha256').update(JSON.stringify([process.platform === 'win32' ? root.toLowerCase() : root, String(dev), String(ino)])).digest('hex');
  } catch { return null; }
}
/** Sube si lo que se aprueba al empezar pasa a incluir algo más: lo permitido antes deja de valer. */
const startScope = 1;
const agentKey = ({ provider, account, route }: RememberedAgent) =>
  `${startScope} ${provider} ${createHash('sha256').update(account !== null ? account : JSON.stringify([route ?? ''])).digest('hex')}`;

export class LiveRememberedStore {
  private readonly path: string;
  private readonly cipher: StoreSecretCipher;
  private entries: Entry[];

  constructor(root: string, cipher: StoreSecretCipher) {
    this.path = join(root, 'permisos.json');
    this.cipher = cipher;
    this.entries = this.read();
  }

  /** Un archivo que no se puede leer no concede nada: se vuelve a preguntar. */
  private read(): Entry[] {
    try {
      if (!existsSync(this.path)) return [];
      const { raw, wasEncrypted } = readPossiblyEncryptedJsonFile(this.path, { cipher: this.cipher });
      // ARCONTE siempre lo cifra: uno sin cifrar lo escribió otro programa.
      if (!wasEncrypted) return [];
      const saved = JSON.parse(raw) as { version: number; entries: Entry[] };
      return saved.version === 1 && Array.isArray(saved.entries)
        ? saved.entries.filter(entry => [entry?.id, entry?.projectId, entry?.root, entry?.key, entry?.label, entry?.at].every(value => typeof value === 'string') && ['agent', 'check', 'action'].includes(entry.kind)) : [];
    } catch { return []; }
  }

  private write(entries: Entry[]) {
    if (!this.cipher.isAvailable()) throw new Error('Windows no ofrece ahora el cifrado de la cuenta.');
    // El primer permiso puede llegar antes que la primera conversación, que es quien crea la carpeta.
    mkdirSync(dirname(this.path), { recursive: true });
    writePossiblyEncryptedJsonFile(this.path, { version: 1, entries }, { cipher: this.cipher, keepBackups: 0 });
    this.entries = entries;
  }

  private has({ id, root }: RememberedPlace, kind: Entry['kind'], key: string) {
    const place = rootOf(root);
    return place !== null && this.entries.some(entry => entry.projectId === id && entry.root === place && entry.kind === kind && entry.key === key);
  }

  private add(place: RememberedPlace, wanted: { kind: Entry['kind']; key: string; label: string }[]) {
    const fresh = wanted.filter(({ kind, key }) => !this.has(place, kind, key));
    if (!fresh.length) return;
    const at = new Date().toISOString(), root = rootOf(place.root);
    if (root === null) throw new Error('No se encontró la carpeta de este proyecto. Vuelve a añadirlo en Proyectos.');
    this.write([...this.entries, ...fresh.map(entry => ({ ...entry, id: randomUUID(), projectId: place.id, root, at }))].slice(-maxEntries));
  }

  allowsAgent(place: RememberedPlace, agent: RememberedAgent) { return this.has(place, 'agent', agentKey(agent)); }
  allowsCheck(place: RememberedPlace, command: string) { return this.has(place, 'check', command); }
  allowsAction(place: RememberedPlace, key: string) { return this.has(place, 'action', key); }

  allow(place: RememberedPlace, agents: (RememberedAgent & { client: string })[], check: string | null) {
    this.add(place, [
      ...agents.map(agent => ({ kind: 'agent' as const, key: agentKey(agent), label: [agent.client, agent.account ?? agent.route].filter(Boolean).join(' · ') })),
      ...(check ? [{ kind: 'check' as const, key: check, label: check }] : []),
    ]);
  }
  allowActions(place: RememberedPlace, keys: readonly string[], label: (key: string) => string) {
    this.add(place, keys.map(key => ({ kind: 'action' as const, key, label: label(key) })));
  }

  list(projectId: string): LiveRemembered[] {
    return this.entries.filter(entry => entry.projectId === projectId).map(({ id, kind, label, at }) => ({ id, projectId, kind, label, at }));
  }
  forget(id: string) { if (this.entries.some(entry => entry.id === id)) this.write(this.entries.filter(entry => entry.id !== id)); }
}
