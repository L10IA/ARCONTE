import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { PairingView } from '../../contracts/src/codex-pairing.ts';
import { readPossiblyEncryptedJsonFile, writePossiblyEncryptedJsonFile, type StoreSecretCipher } from '../../storage/src/store-security.ts';
import { splitCodexInstructions } from './codex-instructions.ts';
import { assertNoSymlinkSegments, isLocalAbsolutePath, readBoundedFileByFd } from './security-primitives.ts';
import { findOutboundPrivateData } from './outbound-privacy.ts';

interface Choice {
  version: 1; sourceHash: string; selected: string[]; home: string; account: string | null;
}
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const hex = (s: unknown) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
export const recheckPairing = 'Revisa las instrucciones en «Emparejar Codex» antes de enviar.';
export const recheckOutsideChat = 'Abre «Emparejar Codex» en el menú «Más» del chat y revisa la selección y la conexión. No se envió nada.';
const changed = () => new Error(recheckPairing);
const maxBytes = 64 * 1024;
function sourceAt(root: string) {
  if (!isLocalAbsolutePath(root)) throw changed();
  for (const source of ['AGENTS.override.md', 'AGENTS.md'] as const) {
    const path = join(root, source);
    assertNoSymlinkSegments(path, { allowMissingSuffix: true });
    if (!lstatSync(path, {throwIfNoEntry:false})) continue;
    const bytes = readBoundedFileByFd(path, maxBytes, { projectRoot: root });
    const text = new TextDecoder('utf-8', {fatal:true}).decode(bytes);
    if (!text.trim()) continue;
    return { source, sections: splitCodexInstructions(text), sourceHash:sha(source + '\0' + text) };
  }
  return { source:null, sections:[], sourceHash:sha('empty') };
}

function selection(view: PairingView, ids: string[]) {
  if (!Array.isArray(ids) || ids.length > 100 || ids.some(id => !hex(id))) throw changed();
  const picked = new Set(ids);
  const sections = view.sections.filter(row => !row.blocked && picked.has(row.id));
  const text = sections.map(row => row.text).join('\n\n');
  if (sections.length !== ids.length || Buffer.byteLength(text) > maxBytes ||
      findOutboundPrivateData([{source:'Codex',text}]).length) throw changed();
  return { text, ids:sections.map(row => row.id) };
}

// Never write the user's instructions to CODEX_HOME. The selection contains only
// authenticated metadata. Text is reconstructed in source order for each review.
export class CodexPairing {
  private readonly path: string;
  private readonly dataRoot: string;
  private readonly userHome: string;
  private readonly cipher: StoreSecretCipher;
  constructor(root: string, cipher: StoreSecretCipher, home = process.env.CODEX_HOME || join(homedir(),'.codex')) {
    this.path = join(root,'codex-choice-v1.json');
    this.dataRoot = root;
    this.cipher = {
      isAvailable() { if (!cipher.isAvailable()) throw changed(); return true; },
      encrypt: text => cipher.encrypt(text), decrypt: bytes => cipher.decrypt(bytes),
    };
    this.userHome = home;
  }

  private read(): Choice | null {
    assertNoSymlinkSegments(this.path, {allowMissingSuffix:true});
    const stat = lstatSync(this.path,{throwIfNoEntry:false});
    if (!stat) return null;
    if (!stat.isFile() || stat.nlink !== 1 || !this.cipher.isAvailable()) throw changed();
    const {raw,wasEncrypted} = readPossiblyEncryptedJsonFile(this.path, {maxBytes:128*1024,cipher:this.cipher});
    if (!wasEncrypted) throw changed();
    const c = JSON.parse(raw) as Choice;
    if (c?.version !== 1 || !hex(c.sourceHash) || !Array.isArray(c.selected) || c.selected.length>100 ||
        c.selected.some(id=>!hex(id)) || (c.account!==null && !hex(c.account)) ||
        typeof c.home!=='string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(c.home)) throw changed();
    return c;
  }
  private write(c: Choice) {
    if (!this.cipher.isAvailable()) throw changed();
    writePossiblyEncryptedJsonFile(this.path,c,{cipher:this.cipher,maxBytes:128*1024,keepBackups:0});
  }
  private session(c: Choice) {
    const home = join(this.dataRoot,'codex-session-'+c.home);
    assertNoSymlinkSegments(home);
    if (!lstatSync(home).isDirectory() || !isLocalAbsolutePath(home)) throw changed();
    for (const file of ['AGENTS.md','AGENTS.override.md','config.toml']) {
      if (lstatSync(join(home,file),{throwIfNoEntry:false})) throw changed();
    }
    return home;
  }
  private sealHome(c: Choice) {
    const home = this.session(c);
    const identity = lstatSync(home,{bigint:true});
    return {home, verify:() => {
      const now = lstatSync(this.session(c),{bigint:true});
      if (now.dev!==identity.dev || now.ino!==identity.ino || !now.isDirectory()) throw changed();
    }};
  }
  private snapshot() {
    const c = this.read();
    const { source, sourceHash, sections } = sourceAt(this.userHome);
    const saved = !!c && c.sourceHash === sourceHash;
    let needsRenewal = false;
    if (c) try { this.session(c); } catch { needsRenewal=true; }
    const revision = sha(JSON.stringify([sourceHash,c,needsRenewal]));
    const view: PairingView = {revision,source,sections,selected:saved ? c.selected:[],
      saved, changed:!!c && !saved, connected:!!c?.account && !needsRenewal, ...(needsRenewal && {needsRenewal:true})};
    return {c,view,sourceHash};
  }
  inspect() { return this.snapshot().view; }
  save(revision:string, selected:string[]) {
    const {c,view,sourceHash} = this.snapshot();
    if (revision !== view.revision) throw changed();
    const {ids} = selection(view,selected);
    const reusable = view.needsRenewal ? null : c;
    const home = reusable?.home ?? randomUUID();
    if (!reusable) mkdirSync(join(this.dataRoot,'codex-session-'+home), {mode:0o700});
    this.write({version:1,sourceHash,home,account:reusable?.account ?? null,selected:ids});
    return this.inspect();
  }
  prepareLogin() {
    const {c,view} = this.snapshot();
    if (!c || !view.saved) throw changed();
    const { home,verify } = this.sealHome(c);
    return { home, verify:() => {
      if (this.inspect().revision !== view.revision) throw changed();
      verify();
    }, complete:(account:string) => {
      if (!hex(account) || this.inspect().revision !== view.revision) throw changed();
      verify();
      this.write({...c,account});
      return this.inspect();
    }};
  }
  bind() {
    const choice = this.read();
    if (!choice) return undefined;
    const {c,view} = this.snapshot();
    if (!c?.account || !view.saved) throw changed();
    const {home,verify} = this.sealHome(c);
    const {text} = selection(view,c.selected);
    return {home,account:c.account,text, verify:() => {
      verify();
      if (this.inspect().revision !== view.revision) throw changed();
    }};
  }
  /** La misma sesión y cuenta para lo que no sale del chat. Las instrucciones elegidas solo acompañan a los mensajes del chat. */
  bindOutsideChat() {
    try { return this.bind(); }
    catch { throw new Error(recheckOutsideChat); }
  }
}
export type PairedCodex = Pick<CodexPairing,'bindOutsideChat'>;
