import type { SlashEntry } from '../../contracts/src/extension-review.ts';
import { ExtensionError, changed, digest } from './extension-review.ts';
import type { RemoteRegistry } from './remote-mcp.ts';
import type { LocalMcpService } from './local-mcp.ts';
import { resolveActiveExtensionSet } from './local-extension-runtime.ts';
import { runTextProgram } from './local-extension-program.ts';
import { findOutboundPrivateData } from './outbound-privacy.ts';

const reserved = 'instrucciones skills plugins mcp lienzo forja proyecto historial memoria grupo delegar ayuda instructions project history memory group delegate help';
export function labelCommands(entries: SlashEntry[]) {
  const used = new Set(reserved.split(' '));
  for (const entry of entries) {
    const slug=entry.name.normalize('NFKD').toLowerCase().replace(/\p{M}/gu,'')
      .replace(/[^a-z0-9_-]+/g,'-').slice(0,48).replace(/^[-_]+|[-_]+$/g,'') || entry.kind;
    let token = slug;
    for (let i=2; used.has(token); i++) token=slug+'-'+i;
    used.add(token);
    entry.command=token;
  }
  return entries;
}

export class SlashCatalog {
  private readonly root:string;
  private readonly project:(id:string)=>{root:string;id:string};
  private readonly local:LocalMcpService;
  private readonly remote:RemoteRegistry;
  constructor(root:string, project:(id:string)=>{root:string;id:string}, local:LocalMcpService, remote:RemoteRegistry) {
    this.root=root; this.project=project; this.local=local; this.remote=remote;
  }
  private snapshot(id:string|null) {
    if (id!==null && (typeof id!=='string' || !id.trim() || id.length>256)) throw changed();
    const project=id===null ? null : this.project(id);
    if (project && project.id!==id) throw changed();
    const scope=project ? {projectId:project.id,projectRoot:project.root} : {};
    const {editions,sha256}=resolveActiveExtensionSet(this.root,scope,'commands');
    const entries: SlashEntry[]=[
      ...this.remote.list(),
      ...this.local.list().filter(row=>row.enabled).map(row=>({
        kind:'mcp' as const,id:'mcp:'+row.id,command:'',name:row.name,description:row.description,revision:row.revision,
      })),
      ...editions.map(({descriptor:d,instructions})=>({
        kind:d.kind,id:d.kind+':'+d.id,command:'',name:d.name,description:d.description,
        revision:digest([scope,sha256,d.id,d.capability]),
        ...(d.capability === 'text-v1' && {program:instructions}),
      })),
    ];
    return {entries:labelCommands(entries),editions,scope};
  }
  commands(project:string|null) { return this.snapshot(project).entries; }
  async invoke(project:string|null,id:string,revision:string,input:string,admit:()=>void) {
    if (typeof input!=='string' || input.length>4000) throw new ExtensionError('Revisa los datos del comando.');
    admit();
    const {entries,editions,scope}=this.snapshot(project);
    const row=entries.find(x=>x.id===id && x.revision===revision);
    if (!row) throw changed();
    if (row.kind==='remote') return this.remote.invoke(id,revision,input,()=>{
      admit();
      const next=this.snapshot(project);
      if (digest(scope)!==digest(next.scope) ||
          !next.entries.some(x=>x.id===id && x.revision===revision && x.command===row.command)) throw changed();
    });
    if (row.kind==='mcp') return this.local.call(id.slice(4),revision,input);
    const found=editions.find(({descriptor:d})=>d.kind+':'+d.id===id);
    if (!found) throw changed();
    if (found.descriptor.capability === 'text-v1') {
      let result: string;
      try { result = runTextProgram(found.instructions, input); }
      catch { throw new ExtensionError('Revisa la entrada y los pasos. El plugin admite texto legible, hasta 4000 caracteres por paso y 50 ms por ejecución.'); }
      if (findOutboundPrivateData([{source:'input', text:input}, {source:'result', text:result}]).length) {
        throw new ExtensionError('Se detectaron posibles datos privados en la entrada o el resultado del plugin.');
      }
      // Even an embedded mention could become a dispatch in the Menciones composer.
      if (/(?:^|[\s,;:])@/.test(result)) throw new ExtensionError('El resultado contiene una mención. Revisa el texto para evitar asignar tareas desde un plugin.');
      admit();
      return result;
    }
    if (input!=='' || found.descriptor.capability !== 'instructions') throw changed();
    return found.instructions;
  }
}
