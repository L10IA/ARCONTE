import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { RemoteListing, SlashEntry } from '../../contracts/src/extension-review.ts';
import type { StoreSecretCipher } from '../../storage/src/store-security.ts';
import { approvalSnapshot, approved, changed, digest, ExtensionError, protectedStore, requireReviews, type ExtensionGuard, type Material } from './extension-review.ts';
import { normalizeEndpoint, RemoteMcpTransport, validateRemoteArguments, type RemoteTool } from './remote-mcp-transport.ts';

type Installed = { endpoint: string; tool: RemoteTool; generation: string };
type Grant = { id: string; proof: string; nonce: string };
function material({endpoint,tool}: Installed): Material {
  return { kind:'remote', source:endpoint, name:tool.name, description:tool.description,
    scope:'global', version:JSON.stringify(tool.server),
    content:JSON.stringify({readOnlyHint:true,inputSchema:tool.inputSchema}) };
}
function entry(row: Installed): SlashEntry {
  return {kind:'remote',id:'remote:'+digest([row.endpoint,row.tool.name]),revision:digest(row),
    command:'',endpoint:row.endpoint,name:row.tool.name,description:row.tool.description,
    serverVersion:row.tool.server?.version,inputSchema:row.tool.inputSchema};
}
export type ConfirmRemote = (title: string, detail: string, action: string, offerAlways?: true) => Promise<boolean|'always'>;
export class RemoteRegistry {
  private readonly store;
  private readonly permissions;
  private preview?: { listing: RemoteListing; expires: number; verify():void };
  private busy = false;
  private readonly root:string;
  private readonly guard:ExtensionGuard;
  private readonly confirm:ConfirmRemote;
  private readonly transport:Pick<RemoteMcpTransport,'list'|'call'>;
  constructor(root: string, cipher: StoreSecretCipher, guard: ExtensionGuard,
    confirm: ConfirmRemote, transport: Pick<RemoteMcpTransport,'list'|'call'> = new RemoteMcpTransport()) {
    this.root=root; this.guard=guard; this.confirm=confirm; this.transport=transport;
    // Local to this profile. Never retain arguments, results, executable instructions
    // or grants in the tool catalog, review receipts, backups or exported servers.
    this.permissions = protectedStore<Grant>(root,'remote-permissions-v1.json',cipher, value=>{
      if (!Array.isArray(value) || value.length>64 || !value.every(row=>row && Object.keys(row).length===3 &&
        typeof row.id==='string' && /^remote:[a-f0-9]{64}$/.test(row.id) &&
        typeof row.proof==='string' && /^[a-f0-9]{64}$/.test(row.proof) &&
        typeof row.nonce==='string' && /^[a-f0-9-]{36}$/.test(row.nonce)) ||
        new Set(value.map(row=>row.id)).size!==value.length) throw changed();
      return value;
    },32*1024);
    this.store = protectedStore<Installed>(root,'remote-tools-v1.json',cipher, value=>{
      if (!Array.isArray(value) || value.length>64 || !value.every(row=>row && normalizeEndpoint(row.endpoint)===row.endpoint &&
          row.tool && typeof row.tool.name==='string' && typeof row.generation==='string')) throw changed();
      return value;
    });
  }

  private proof(id:string, revision:string, batch:string) {
    // revision seals the endpoint, generation, server, protocol and entire reviewed tool.
    return digest(['manual-public-mcp-v1',resolve(this.root),id,revision,batch]);
  }
  private forget(ids: string[]) {
    if (!ids.length) return;
    const saved=this.permissions.read();
    const next=saved.filter(row=>!ids.includes(row.id));
    if (next.length!==saved.length) this.permissions.write(next);
  }
  private async catalog(endpoint:string, verify:()=>void) {
    const tools=await this.transport.list(endpoint,undefined,verify);
    verify();
    const stale=this.store.read().filter(row=>row.endpoint===endpoint &&
      !isDeepStrictEqual(tools.find(t=>t.name===row.tool.name),row.tool));
    this.forget(stale.map(row=>entry(row).id));
    return tools;
  }

  private async exclusive<T>(verify:()=>void, operation:()=>Promise<T>) {
    if (this.busy) throw new ExtensionError('Hay otra consulta MCP pendiente. Espera a que termine.');
    this.busy=true;
    try { verify(); const result = await operation(); verify(); return result; }
    finally { this.busy=false; }
  }
  discover(url: string, verify:()=>void) {
    return this.exclusive(verify,async()=>{
      this.preview = undefined;
      let endpoint;
      try { endpoint=normalizeEndpoint(url); }
      catch { throw new ExtensionError('Usa una URL HTTPS pública sin claves, direcciones IP, parámetros ni fragmentos.'); }
      if (await this.confirm('Consultar el catálogo MCP',endpoint+'\n\nEl servidor verá tu IP. ARCONTE solicitará la lista y volverá a comprobarla antes de instalar. No incluyas enlaces privados.','Consultar')!==true) throw new ExtensionError('Consulta cancelada.');
      verify();
      const tools = await this.catalog(endpoint,verify);
      verify();
      if (!tools.length) throw new ExtensionError('Este servidor no ofrece herramientas de lectura compatibles.');
      const listing = {endpoint, tools, revision:randomUUID()};
      this.preview={listing,expires:Date.now()+600_000,verify};
      return structuredClone(listing);
    });
  }
  install(revision: string, names: string[], verify:()=>void) {
    return this.exclusive(verify,async()=>{
      const preview=this.preview;
      if (!preview || revision!==preview.listing.revision || !Array.isArray(names) || !names.length ||
          names.length>8 || names.some(name=>typeof name!=='string') || new Set(names).size!==names.length) throw changed();
      const {endpoint,tools}=preview.listing;
      const selected=tools.filter(t=>names.includes(t.name));
      if (selected.length!==names.length) throw changed();
      const rows = selected.map(tool=>({endpoint,tool,generation:randomUUID()}));
      const before = this.store.read();
      const next = [...before.filter(row=>row.endpoint!==endpoint || !names.includes(row.tool.name)),...rows];
      if (next.length>64) throw new ExtensionError('El catálogo admite hasta 64 herramientas. Quita alguna antes de continuar.');
      const check=()=>{
        verify(); preview.verify();
        if (this.preview!==preview || Date.now()>preview.expires || !isDeepStrictEqual(this.store.read(),before)) throw changed();
      };
      let prepared = false;
      try {
        await this.guard.run(async()=>{
          check();
          if (prepared) {
            const live = await this.catalog(endpoint,check);
            check();
            if (selected.some(t=>!isDeepStrictEqual(live.find(row=>row.name===t.name),t))) throw changed();
          }
          prepared = true;
          requireReviews(this.root, rows.map(material), true);
          this.forget(rows.map(row=>entry(row).id));
          this.store.write(next);
        },check);
      } finally { this.preview=undefined; }
    });
  }
  list() {
    return this.management().filter(row=>!row.needsReview);
  }
  management() {
    const ok=approvalSnapshot(this.root);
    const review=this.guard.reviewBatches();
    const saved=this.permissions.read();
    const rows=this.store.read().map(row=>{
      const item=entry(row);
      // Installations predating server version pinning must be reviewed again.
      const batch=row.tool.server && ok(material(row)) && review(material(row));
      const alwaysAllowed=!!batch && saved.some(grant=>grant.id===item.id &&
        grant.proof===this.proof(item.id,item.revision,batch));
      return {...item,needsReview:!batch,alwaysAllowed};
    });
    // Discard observed withdrawals, including a missing review. Restoring the
    // previous catalog or receipt alone cannot turn the grant back on.
    const active=new Set(rows.filter(row=>row.alwaysAllowed).map(row=>row.id));
    if (saved.some(grant=>!active.has(grant.id))) this.permissions.write(saved.filter(grant=>active.has(grant.id)));
    return rows;
  }
  revoke(id: string, revision: string) {
    if (!this.store.read().some(row=>entry(row).id===id && entry(row).revision===revision)) throw changed();
    this.forget([id]);
  }
  remove(id: string, revision: string) {
    const before=this.store.read();
    const next=before.filter(r=>entry(r).id!==id || entry(r).revision!==revision);
    if (next.length!==before.length-1) throw changed();
    this.forget([id]);
    this.store.write(next);
  }
  invoke(id: string, revision: string, input: string, verify:()=>void) {
    return this.exclusive(verify,async()=>{
      const row=this.store.read().find(r=>entry(r).id===id && entry(r).revision===revision);
      if (!row?.tool.server) throw changed();
      const batch=this.guard.reviewBatches()(material(row));
      if (!batch) throw changed();
      const proof=this.proof(id,revision,batch);
      const saved=()=>this.permissions.read().find(grant=>grant.id===id && grant.proof===proof);
      const grant=saved();
      const current=()=>{
        verify();
        if (!this.store.read().some(r=>entry(r).id===id && entry(r).revision===revision) ||
            !approved(this.root,material(row)) || this.guard.reviewBatches()(material(row))!==batch ||
            saved()?.nonce!==grant?.nonce) throw changed();
      };
      current();
      const {endpoint,tool}=row;
      let args;
      try {
        if (typeof input!=='string' || input.length>1500) throw changed();
        args=validateRemoteArguments(tool,JSON.parse(input.trim() || '{}'));
      } catch { throw new ExtensionError('Revisa el JSON, los campos y los datos privados. El máximo es de 1 500 caracteres.'); }
      const decision=grant ? true : await this.confirm('Autorizar una consulta MCP',endpoint+
        '\nHerramienta · '+tool.name+'\nVersión del servidor · '+tool.server.version+
        '\n\nPermitir siempre autoriza las consultas manuales a esta herramienta y versión en todos los chats y proyectos de este perfil. Los datos pueden cambiar en cada consulta. Puedes revocarlo en /mcp → Conectar servidor HTTPS.'+
        '\n\nUsa solo datos públicos. El proveedor declara solo lectura y puede conservar lo que envíes.\nDatos completos\n'+JSON.stringify(args),
        'Permitir una vez',true);
      if (decision!==true && decision!=='always')
        throw new ExtensionError('Consulta cancelada antes de enviar los datos.');
      current();
      try {
        const text=await this.transport.call(endpoint,tool,args,undefined,current);
        current();
        if (decision==='always') {
          const others=this.permissions.read().filter(g=>g.id!==id);
          this.permissions.write([...others,{id,proof,nonce:randomUUID()}]);
        }
        return text;
      } catch (error) {
        // Never revive a grant after observing a changed or unverified live contract.
        if (grant && saved()?.nonce===grant.nonce) this.forget([id]);
        throw error;
      }
    });
  }
}
