import {useState} from 'react';
import {createAssignmentLedger,type AssignmentMember,type AssignmentGrant} from '../../../../../packages/core/src/lienzo-11-assignment.ts';
import {context,Learn,Modal11} from './panels.tsx';
import type {Function11} from './guidance.ts';

// Deliberately separate from Chat and real permissions. Neither credentials nor project text enter this exercise.
const agents:AssignmentMember[]=[
  {agentId:'editor',role:'Diseño',model:'Lago',providerId:'equipo',clientId:'mesa',connectionId:'uno',access:'session',location:'local'},
  {agentId:'analista',role:'Análisis',model:'Nube',providerId:'estudio',clientId:'taller',connectionId:'dos',access:'api',location:'remote'},
  {agentId:'revision',role:'Revisión',model:'Prisma',providerId:'equipo',clientId:'mesa',connectionId:'tres',access:'session',location:'local'}
];
const intentions={consult:'Consultar',plan:'Planificar','propose-copy':'Proponer un cambio'};
type Intent=keyof typeof intentions;
const projectId='bruma',taskId='prueba';
function reserve(member:AssignmentMember,intent:Intent,amount:number){
  const grants:AssignmentGrant[]=[
    {member,id:'work',projectId,taskId,capabilities:[intent],expiresAt:600_000},
    ...agents.map((member,i):AssignmentGrant=>({member,id:'verify-'+i,projectId,taskId,capabilities:['verify'],expiresAt:600_000}))
  ];
  const ledger=createAssignmentLedger({projectId,limit:10,tasks:{prueba:10},
    agents:{editor:8,analista:8,revision:8},providers:{equipo:10,estudio:10}},grants,()=>0);
  ledger.reserve({id:'one',grantId:'work',projectId,taskId,intent,units:amount});
  return ledger;
}

export function AssignmentPanel({guide,close}:{guide:(k:Function11)=>void;close:()=>void}){
  const [who,choose]=useState(0),[reviewer,assign]=useState(2);
  const [intent,change]=useState<Intent>('propose-copy');
  const [amount,request]=useState(4);
  const [ledger,keep]=useState<ReturnType<typeof reserve>>();
  const [status,announce]=useState('');
  const [complete,finish]=useState(false);
  const [verified,mark]=useState(false);
  const [warning,fail]=useState('');
  const active=!!ledger,proposal=intent==='propose-copy';
  const member=agents[who]!,checker=agents[reviewer]!;
  const balance=ledger?.snapshot()??{available:10,reserved:0,spent:0};
  function act(action:()=>void){
    fail('');
    try{action();}catch(e){fail((e as Error).message);}
  }
  function reset(message:string){
    ledger?.revoke('work');agents.forEach((_,i)=>ledger?.revoke('verify-'+i));
    keep(undefined);finish(false);mark(false);fail('');announce(message);
  }
  const options=agents.map((m,i)=><option key={m.agentId} value={i}>{m.model} · {m.location==='local'?'Local':'Remoto'} · {m.access==='api'?'API':'Sesión'}</option>);
  return <Modal11 topic="assignment" title="Simular encargo" close={close}>
    <div className="le-modal-body le-assignment">
      <div className="le-row"><h3>Práctica con agentes ficticios</h3><Learn topic="assignment" guide={guide}/></div>
      <p>Solo se simulan permisos y consumo. El diseño permanece en tu equipo. La práctica funciona sin conexión y deja intacta la copia. Al cerrar se borra este ensayo.</p>
      <label>Permiso para esta tarea<select value={intent} disabled={active} onChange={e=>change(e.target.value as Intent)}>
        {Object.entries(intentions).map(([id,name])=><option value={id} key={id}>{name}</option>)}
      </select></label>
      <label>Agente responsable<select value={who} disabled={active} onChange={e=>choose(Number(e.target.value))}>{options}</select></label>
      <section {...context('budget')}>
        <div className="le-row"><h3>Presupuesto de práctica</h3><Learn topic="budget" guide={guide}/></div>
        <p>10 unidades para el proyecto · Hasta 8 por agente{proposal?' · 2 para la verificación':''}</p>
        <div className="le-balance">
          <span>Disponibles <b>{balance.available}</b></span><span>Reservadas <b>{balance.reserved}</b></span><span>Usadas <b>{balance.spent}</b></span>
        </div>
        <label className="le-row">Unidades a reservar<input type="number" min={1} max={8} disabled={active} value={amount}
          onChange={e=>request(Number(e.target.value))}/></label>
        <div className="le-buttons">
          {!ledger?<button className="le-action" onClick={()=>act(()=>{
            keep(reserve(member,intent,amount));announce('Reserva lista. Puedes retirar el permiso antes de confirmar.');
          })}>Reservar</button>:complete?<button className="le-secondary" onClick={()=>reset('Comienza otro ensayo con 10 unidades.')}>Nuevo ensayo</button>:<>
            <button className="le-action" onClick={()=>act(()=>{
              ledger.confirm('one',member);
              const spent=Math.max(1,amount-1);
              ledger.reconcile('one',spent,true);finish(true);
              announce('Consumo simulado de '+spent+' unidades. El sobrante vuelve al saldo.');
            })}>Confirmar simulación</button>
            <button onClick={()=>reset('Permiso retirado. La reserva se liberó.')}>Retirar permiso</button>
          </>}
        </div>
      </section>
      {proposal&&<section {...context('verification')}>
        <div className="le-row"><h3>Verificación independiente</h3><Learn topic="verification" guide={guide}/></div>
        <p>Selecciona otro agente y otra conexión. La verificación se puede ensayar después de confirmar.</p>
        <label>Quien verifica<select value={reviewer} disabled={verified} onChange={e=>{assign(Number(e.target.value));fail('');}}>{options}</select></label>
        <button className="le-secondary" disabled={!complete||verified} onClick={()=>act(()=>{
          if(!ledger)return;
          ledger.reserve({id:'two',grantId:'verify-'+reviewer,projectId,taskId,intent:'verify',units:2,reviewOf:'one'});
          ledger.confirm('two',checker);ledger.reconcile('two',2,true);mark(true);
          announce('Permiso de verificación independiente comprobado. Se usaron 2 unidades simuladas.');
        })}>Simular verificación</button>
      </section>}
      {warning?<p role="alert">{warning}</p>:<div role="status">{status}</div>}
    </div>
  </Modal11>;
}
