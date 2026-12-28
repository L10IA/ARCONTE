import { ModelChoice, ModelLabel, ModelPicker } from '../ui/model-identity.tsx';
import {useEffect,useRef,useState} from 'react';
import type {Client11,StudioPort11} from '../../../../../packages/core/src/lienzo-11-direct.ts';
import {teamBudget11,type Focus11,type Ledger11,type Task11,type Turn11} from '../../../../../packages/core/src/lienzo-11-team.ts';
import {keyNames11} from '../../../../../packages/core/src/lienzo-11-code.ts';
import type {Taste11} from '../../../../../packages/core/src/lienzo-11-taste.ts';
import './team-studio.css';

const roles=['Dirección','Creación','Revisión independiente'];
const stages=['Define qué cambiar y por qué.','Prepara valores para esta pieza.','Comprueba el resultado y puede rechazarlo.'];
const action=['Enviar a dirección','Enviar a creación','Solicitar revisión'];
const designLabels: Record<string,string>={'Texto 1':'Texto','Color 1':'Color','Fondo 1':'Fondo','Tamaño 1':'Tamaño'};
const fieldName=(k:string)=>Object.hasOwn(keyNames11,k)?keyNames11[k as keyof typeof keyNames11]:designLabels[k]??k;
const describe=(e:unknown)=>e instanceof Error?e.message:'No se pudo preparar el equipo.';

export function TeamStudio({port,label,focus,finish,taste}:{taste?:Taste11;port:StudioPort11;label:string;focus:Focus11;finish:(result:Turn11,mode:Task11['mode'])=>void}){
  const team=port.team!;
  const [clients,list]=useState<Client11[]>([]),[ledger,update]=useState<Ledger11>();
  const [goal,edit]=useState(''),[choice,pick]=useState(['','','']),[mode,select]=useState<Task11['mode']>('propose');
  const [total,limit]=useState(0),[each,cap]=useState(0),[result,show]=useState<Turn11>({});
  const [busy,wait]=useState(false),[problem,fail]=useState(''),[step,advance]=useState(0),[paused,pause]=useState(false);
  const goalField=useRef<HTMLTextAreaElement>(null);
  const id=useRef(''),turn=useRef(0);
  useEffect(()=>{
    let live=true;
    team.ledger().then(v=>{if(live){update(v);limit(v.total);cap(v.each);}},e=>{if(live)fail(describe(e));});
    port.clients().then(v=>{if(live)list(v);},e=>{if(live)fail(describe(e));});
    return ()=>{live=false;turn.current++;if(id.current)void team.stop(id.current).catch(()=>{});};
  },[team,port]);
  const options=clients.filter(c=>c.available).flatMap(c=>c.models.map(m=>({provider:c.id,model:m.id,label:c.name+' · '+m.name})));
  const members=choice.flatMap(s=>{const m=s===''?undefined:options[Number(s)];return m?[{provider:m.provider,model:m.model}]:[];});
  const [selectedRules,setRules]=useState<string[]>([]);
  const rules=(taste?.rules??[]).filter(rule=>selectedRules.includes(rule.id)).map(rule=>rule.text);
  const task={focus,goal,members,total,each,mode,rules};
  const used=ledger?.counts.reduce((n,m)=>n+m.calls,0)??0;
  const conflict=choice[1]!==''&&choice[1]===choice[2];
  const budget=ledger&&members.length===3&&teamBudget11(ledger,task);
  const tooManyRules=rules.length>30||JSON.stringify(rules).length>4000;
  const ready=!tooManyRules&&budget&&!conflict&&!!goal.trim()&&Number.isInteger(total)&&Number.isInteger(each)&&each>0&&total<=1000000&&each<=1000000;
  const locked=busy||step>0;
  async function catalog(){
    wait(true);fail('');
    try{const models=await port.models();list(items=>items.map(c=>c.id==='codex'?{...c,models}:c));pick(['','','']);}
    catch(e){fail(describe(e));}finally{wait(false);}
  }
  function refresh(){void team.ledger().then(update,e=>fail(describe(e)));}
  async function stop(){
    turn.current++;
    const old=id.current;id.current='';
    if(old)await team.stop(old).catch(e=>fail(describe(e)));
    if(result.draft)await port.project?.codeDiscard(result.draft.id).catch(e=>fail(describe(e)));
    wait(false);show({});advance(0);pause(false);refresh();
  }
  async function send(){
    if(busy||paused||step>2||(!step&&!ready))return;
    const mine=++turn.current;
    wait(true);fail('');
    try{
      const key=id.current||await team.begin(task);
      if(mine!==turn.current){await team.stop(key);return;}
      id.current=key;
      const answer=await team.turn(key,step,true);
      if(mine!==turn.current)return;
      show(answer);advance(step+1);
      if(step===2)id.current='';
    }catch(e){
      if(mine===turn.current){await stop();fail(describe(e));}
    }finally{if(mine===turn.current){wait(false);refresh();}}
  }
  if(!Object.keys(focus.fields).length)return <p role="status">{focus.surface==='code'?
    'Elige una pieza con valores editables que no se compartan con otras pantallas.':
    'Selecciona una capa visible y desbloqueada con texto o fondo. Para trabajar sobre archivos, entra en Código y abre Proyecto.'}</p>;
  return <div className="cn-stack lt-team" aria-busy={busy} data-testid="lienzo-team-panel">
    <div><small>{focus.surface==='code'?'Código del proyecto':'Capa seleccionada'}</small><h3>{label}</h3>
      <p>Elige quién dirige, quién crea y quién revisa. Cada envío necesita tu permiso. Puedes detenerte entre pasos.</p></div>
    <label>Objetivo del cambio<textarea ref={goalField} rows={2} maxLength={800} disabled={locked} value={goal}
      placeholder="Por ejemplo, acorta el texto y mejora el contraste" onChange={e=>edit(e.target.value)}/></label>
    {!goal.trim()&&!locked&&<div className="lt-examples" role="group" aria-label="Ejemplos de objetivos">
      {['Simplifica esta pieza sin cambiar su función.', 'Mejora la legibilidad y conserva el estilo del proyecto.'].map(example=>
        <button key={example} type="button" onClick={()=>{edit(example);goalField.current?.focus();}}>{example}</button>)}
    </div>}
    {tooManyRules&&<p role="alert">Selecciona menos reglas para que quepan en el encargo.</p>}
    {!!taste?.rules.length&&<details className="cn-card">
      <summary>Reglas para este encargo · {rules.length} de {taste.rules.length}</summary>
      <p>Selecciona las reglas que pueden leer los tres participantes. Las demás se quedan en este equipo.</p>
      {taste.rules.map(rule=><label className="lt-rule" key={rule.id}><input type="checkbox" disabled={locked}
        checked={selectedRules.includes(rule.id)} onChange={e=>setRules(e.target.checked?[...selectedRules,rule.id]:selectedRules.filter(x=>x!==rule.id))}/>{rule.text}</label>)}
    </details>}
    <ol className="lt-stages">{roles.map((role,i)=><li key={role} aria-current={step===i?'step':undefined}>
      <label><b>{i+1} · {role}</b><ModelPicker value={choice[i]} disabled={locked} onChange={e=>pick(choice.map((v,n)=>n===i?e.target.value:v))}>
        <option value="">Elegir modelo</option>{options.map((m,n)=><ModelChoice key={n} value={String(n)} model={m.model}>{m.label}</ModelChoice>)}</ModelPicker></label>
      <small>{stages[i]}</small>
      {choice[i]!==''&&<small>{ledger?.counts.find(c=>c.provider===options[Number(choice[i])]?.provider&&c.model===options[Number(choice[i])]?.model)?.calls??0} envíos en este proyecto</small>}
      {i<step&&<strong>Completado</strong>}</li>)}</ol>
    {clients.some(c=>c.id==='codex'&&c.available&&!c.models.length)&&<button disabled={locked} onClick={()=>void catalog()}>Consultar modelos de Codex</button>}
    {options.length<2&&<p role="status">Necesitas dos modelos distintos. Comprueba las sesiones en Ajustes o consulta el catálogo disponible.</p>}
    {conflict&&<p role="alert">Asigna la revisión a un modelo distinto del que crea.</p>}
    {ledger&&<details className="cn-card"><summary>Presupuesto del proyecto · {used} de {total} envíos</summary>
      <p>Se reserva un envío por turno. Una solicitud enviada cuenta aunque la detengas. El proveedor determina el costo.</p>
      <div className="lt-limits"><label>Límite total<input type="number" min={3} max={1000000} disabled={locked} value={total} onChange={e=>limit(Number(e.target.value))}/></label>
        <label>Por cliente y modelo<input type="number" min={1} max={1000000} disabled={locked} value={each} onChange={e=>cap(Number(e.target.value))}/></label></div>
      {!!ledger.events.length&&<ol>{ledger.events.slice(0,9).map((event,i)=><li key={i}>
        {roles[event.step]} · <ModelLabel id={event.member.model}>{event.member.model}</ModelLabel> · {event.state==='received'?'Respuesta recibida':event.state==='interrupted'?'Interrumpido':event.state==='sent'?'Enviado':'Reservado'}
      </li>)}</ol>}
    </details>}
    {members.length===3&&!budget&&!step&&<p role="alert">Revisa los límites. Deben alcanzar para las tres intervenciones.</p>}
    <div className="cn-card"><strong>Datos que se enviarán</strong>
      <p>Cada participante recibe el objetivo, estos valores y las respuestas de los pasos anteriores. El equipo solo propone cambios en esta pieza.</p>
      {rules.length>0&&<ul>{rules.map((rule,index)=><li key={index}>{rule}</li>)}</ul>}
      <dl>{Object.entries(focus.fields).map(([key,value])=><div key={key}><dt>{fieldName(key)}</dt>
        <dd>{result.changes&&Object.hasOwn(result.changes,key)?<><del>{value}</del> → <ins>{result.changes[key]}</ins></>:value}</dd></div>)}</dl>
      {result.plan&&<p><b>Dirección · </b>{result.plan}</p>}
      {result.review&&<p role="status"><b>{result.accepted?'Revisión favorable':'Hay que corregir la propuesta'}</b> · {result.review}</p>}
    </div>
    {focus.surface==='design'&&<div className="cn-buttons">
      <button disabled={locked} aria-pressed={mode==='propose'} onClick={()=>select('propose')}>Proponer y previsualizar</button>
      <button disabled={locked} aria-pressed={mode==='execute'} onClick={()=>select('execute')}>Aplicar con mi confirmación</button></div>}
    {focus.surface==='code'&&<p>Revisa las diferencias y elige los cambios que quieres escribir en los archivos.</p>}
    {problem&&<p role="alert">{problem}</p>}
    <div className="cn-buttons">
      {step<3&&!paused&&<button className="fs-primary" disabled={busy||(!step&&!ready)} onClick={()=>void send()}>{busy?'Esperando respuesta…':action[step]}</button>}
      {step>0&&step<3&&!busy&&<button onClick={()=>pause(!paused)}>{paused?'Reanudar':'Pausar'}</button>}
      {(busy||step>0)&&<button onClick={()=>void stop()}>{step===3?'Descartar y empezar de nuevo':'Detener y retirar permisos'}</button>}
      {result.accepted&&<button className="fs-primary" onClick={()=>{try{finish(result,mode);}catch(e){fail(describe(e));}}}>
        {focus.surface==='code'?'Revisar cambios en archivos':mode==='execute'?'Confirmar y aplicar a la capa':'Ver propuesta en el diseño'}</button>}
    </div>
  </div>;
}
