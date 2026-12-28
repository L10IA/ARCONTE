import { useState } from 'react';
import type { AcpProjectEntry } from '../../../../packages/contracts/src/acp-workspace.ts';
import { stripIpcErrorPrefix } from './acp-feedback.ts';
import { LocalDialog, type ProjectRequest } from './chat-requests.tsx';
import { ActionIcon } from './ui/icons.tsx';
type Props = {
  ask: ProjectRequest; projects:AcpProjectEntry[]; labels:Map<string,string>;
  current?:string; local:boolean; close:()=>void; created:(project:AcpProjectEntry)=>void;
  confirm:(project:AcpProjectEntry|null)=>Promise<void>;
};

export function ChatProjectDialog({ask,projects,labels,current,local,close,created,confirm}:Props) {
  const [creating,setCreating]=useState(ask.kind==='create'|| (!projects.length && !(current && local && ask.kind==='move')));
  const matches = projects.filter(p=>p.name.toLowerCase()===ask.name?.toLowerCase());
  const [selected,setSelected]=useState(matches.length===1 ? matches[0]!.id : '');
  const [name,setName]=useState(ask.name||'');
  const [folder,setFolder]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const existing=projects.find(p=>p.id===selected);
  const moving=ask.kind==='move' || ((ask.kind==='create'||ask.kind==='choose') && (local||!!ask.imported));
  const canDetach=moving && local && !!current;
  const title=creating?'Crear proyecto':ask.kind==='work'?'¿Dónde quieres trabajar?':moving?'Mover chat':'Elegir proyecto';
  async function choose() {
    if (busy) return;
    setBusy(true);setError('');
    try {
      const chosen=await window.arconte.acp.chooseFolder();
      if (!chosen) return;
      const found=projects.find(p=>p.root===chosen);
      if (found) { setSelected(found.id); setCreating(false); setError('Esta carpeta ya tiene un proyecto. Confirma si quieres usarlo.'); return; }
      setFolder(chosen);
      if (!name.trim()) setName((chosen.split(/[\\/]/).filter(Boolean).at(-1)??'').slice(0,100));
    } catch (err) { setError(stripIpcErrorPrefix(err,'No se pudo elegir la carpeta.')); }
    finally {setBusy(false);}
  }
  const available=creating?!!folder && !!name.trim():(!!existing && (!moving || existing.id!==current)) || (canDetach && selected==='-');
  async function save() {
    if (!available || busy) return;
    setBusy(true);setError('');
    let added=false;
    try {
      let target=existing??null;
      if (creating) {
        target=await window.arconte.acp.createProject(name.trim(),folder);
        created(target);setCreating(false);setSelected(target.id);added=true;
      }
      await confirm(target);
    } catch(err) {
      setError((added?'El proyecto se guardó. ':'')+stripIpcErrorPrefix(err,'No se completó el cambio. Revisa el proyecto e inténtalo de nuevo.'));
    } finally {setBusy(false);}
  }
  return <LocalDialog title={title} busy={busy} close={close}>
    {ask.kind==='work' && <p>{ask.mode==='live'?'Elige el proyecto en el que trabajará el equipo.':'Elige una carpeta para preparar el encargo.'} El mensaje quedará como borrador.</p>}
    {creating ? <>
      <label>Nombre del proyecto<input data-initial-focus value={name} placeholder="Por ejemplo, Atlas" maxLength={100} disabled={busy}
        onChange={e=>setName(e.target.value)} /></label>
      <button type="button" disabled={busy} className="button" onClick={choose}><ActionIcon name="folder"/>{folder?'Cambiar carpeta':'Elegir carpeta'}</button>
      <p>{folder || 'En el selector puedes crear una carpeta o elegir una que ya tienes.'}</p>
    </> : <>
      <label>Proyecto de destino<select data-initial-focus value={selected} disabled={busy} onChange={e=>setSelected(e.target.value)}>
        <option value="">Elige un proyecto</option>
        {canDetach && <option value="-">Sin proyecto</option>}
        {projects.map(p=><option key={p.id} value={p.id} disabled={moving && p.id===current}>{labels.get(p.id)}</option>)}
      </select></label>
      {existing && <p>{existing.root}</p>}
      {!existing && ask.name && !matches.length && <p>No hay un proyecto llamado «{ask.name}». Puedes crearlo aquí.</p>}
    </>}
    {moving && <p>{ask.imported ? `Se copiarán al chat local los intercambios completos más recientes (${ask.imported.length} de ${ask.imported.length+(ask.omitted??0)}, máximo 20). El original quedará en el historial de su agente.` :
      'El historial seguirá en tu equipo. El próximo envío empezará sin el contexto anterior.'} No se trasladan archivos, sesiones ni permisos.</p>}
    {error && <p role="alert" className="acp-warning">{error}</p>}
    <div className="ci-line">
      {(!creating || !!projects.length || canDetach) && <button type="button" className="ci-link" disabled={busy}
        onClick={()=>{setCreating(!creating);setError('');}}>{creating?(projects.length?'Usar uno existente':'Volver a Sin proyecto'):'Crear proyecto'}</button>}
      <button type="button" className="button primary ci-end" data-testid="chat-project-confirm" onClick={save} disabled={!available||busy}>
        {busy?'Un momento…':creating?moving?'Crear y mover chat':'Crear y abrir':moving?'Confirmar traslado':'Usar proyecto'}</button>
    </div>
  </LocalDialog>;
}
