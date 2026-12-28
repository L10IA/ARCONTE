import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createAssignmentLedger, type AssignmentBudget, type AssignmentGrant,
  type AssignmentMember, type AssignmentRequest,
} from '../../packages/core/src/lienzo-11-assignment.ts';

const author: AssignmentMember = {
  agentId:'a', clientId:'editor', providerId:'local', model:'alfa',
  access:'session', connectionId:'uno', role:'Diseño', location:'local',
};
const reviewer: AssignmentMember = {
  agentId:'b', clientId:'analisis', providerId:'remoto', model:'beta',
  access:'api', connectionId:'dos', role:'Control de calidad', location:'remote',
};
const budget: AssignmentBudget = {
  projectId:'p', limit:10, tasks:{uno:10,dos:10}, agents:{a:10,b:10}, providers:{local:10,remoto:10},
};
const grant = (id:string, member=author, taskId='uno'): AssignmentGrant => ({
  id, projectId:'p', taskId, member, capabilities:['consult','plan','propose-copy'], expiresAt:200,
});
const request = (id:string, edit: Partial<AssignmentRequest> = {}): AssignmentRequest => ({
  id, grantId:'g', projectId:'p', taskId:'uno', intent:'propose-copy', units:6, ...edit,
});
const verify = (id:string, member=reviewer): AssignmentGrant => ({...grant(id,member),capabilities:['verify']});
const review = (id:string, grantId='v') => request(id,{grantId, intent:'verify',reviewOf:'x',units:2});
const fixed = () => 100;

test('dos solicitudes simultáneas comparten el límite del proyecto aunque cambien tarea, agente y proveedor', async () => {
  const l=createAssignmentLedger(budget,[grant('g'),grant('otra',reviewer,'dos')],fixed);
  const results=await Promise.allSettled([request('x'),request('y',{grantId:'otra',taskId:'dos'})]
    .map(r=>Promise.resolve().then(()=>l.reserve(r))));
  assert.deepEqual(results.map(r=>r.status),['fulfilled','rejected']);
  assert.equal(l.snapshot().reserved,6);
  l.confirm('x',author);
  l.reconcile('x',3,true);
  l.reserve(request('y',{grantId:'otra',taskId:'dos',units:7}));
  assert.equal(l.snapshot().available,0);
  assert.equal(l.snapshot().spent,3);
  assert.throws(()=>l.reconcile('x',0,true),/conciliación/);
  l.cancel('y');
  assert.equal(l.snapshot().available,7);
  assert.throws(()=>l.reserve(request('y')),/identificador/);
});

test('los topes de tarea, agente y proveedor cubren reservas y consumo, sin redondear', () => {
  const reduced: Partial<AssignmentBudget>[] = [{tasks:{uno:7}},{agents:{a:7}},{providers:{local:7}},{providers:{}}];
  for(const patch of reduced){
    const l=createAssignmentLedger({...budget,...patch},[grant('g')],fixed);
    if(patch.providers && !Object.keys(patch.providers).length){
      assert.throws(()=>l.reserve(request('x')),/proveedor/);
      continue;
    }
    l.reserve(request('x')); l.confirm('x',author);
    assert.throws(()=>l.reserve(request('y',{units:2})),/límite/);
    l.reconcile('x',5,false);
    assert.throws(()=>l.reserve(request('y',{units:3})),/límite/);
    l.reserve(request('y',{units:2}));
  }
  const l=createAssignmentLedger(budget,[grant('g')],fixed);
  for(const units of [0,-1,0.1,Infinity,NaN,Number.MAX_SAFE_INTEGER+1]) {
    assert.throws(()=>l.reserve(request('x',{units})),/entero/);
  }
  assert.equal(l.snapshot().reserved,0);
});

test('una consulta o un plan no autorizan propuestas, escritura ni cambios de proyecto o tarea', () => {
  const g=grant('g'); g.capabilities=['consult','plan'];
  const l=createAssignmentLedger(budget,[g],fixed);
  g.capabilities=['propose-copy'];
  for(const patch of [{projectId:'otro'},{taskId:'otra'},{intent:'propose-copy'},{intent:'write'},{reviewOf:'otro'},{approve:true}]) {
    assert.throws(()=>l.reserve({...request('x',{intent:'consult'}),...patch} as AssignmentRequest));
  }
  l.reserve(request('x',{intent:'consult',units:2}));
  l.reserve(request('y',{intent:'plan',units:8}));
  assert.deepEqual(l.snapshot().entries.map(e=>e.intent),['consult','plan']);
});

test('la confirmación exige el mismo cliente, canal, conexión, modelo, entorno y rol elegidos', () => {
  const l=createAssignmentLedger(budget,[grant('g')],fixed);
  l.reserve(request('x'));
  const visible=l.snapshot();
  visible.entries[0]!.member.clientId='distinto';
  for(const change of [{clientId:'distinto'},{model:'otro'},{access:'api'},{connectionId:'otra'},
    {agentId:'b'},{role:'Otro'},{location:'remote'},{providerId:'remoto'}] as Partial<AssignmentMember>[]) {
    assert.throws(()=>l.confirm('x',{...author,...change}),/reserva/);
  }
  l.confirm('x',author);
  assert.throws(()=>l.confirm('x',author));
});

test('revocar o caducar libera lo no confirmado y retiene lo pendiente hasta conciliarlo', () => {
  for(const revoke of [true,false]) {
    let now=100;
    const l=createAssignmentLedger(budget,[grant('g'),{...verify('v'),expiresAt:300}],()=>now);
    l.reserve(request('x')); l.reserve(request('y',{units:4}));
    l.confirm('x',author);
    if(revoke) l.revoke('g'); else now=200;
    assert.deepEqual(l.snapshot().entries.map(e=>e.state),['pending','released']);
    assert.equal(l.snapshot().reserved,6);
    assert.throws(()=>l.confirm('y',author));
    now=100;
    assert.throws(()=>l.reserve(request('z',{units:1})),/permiso/);
    l.reconcile('x',2,true);
    assert.equal(l.snapshot().available,8);
    assert.throws(()=>l.reserve(review('z')),/completada/);
  }
});

test('la discrepancia de consumo pausa el libro y una cancelación no borra el gasto', () => {
  const l=createAssignmentLedger(budget,[grant('g')],fixed);
  l.reserve(request('x')); l.confirm('x',author); l.cancel('x');
  assert.throws(()=>l.reconcile('x',1.5,false),/entero/);
  assert.throws(()=>l.reconcile('x',7,true),/supera/);
  assert.equal(l.snapshot().available,0);
  assert.throws(()=>l.reserve(request('y',{units:1})),/pendiente/);
  l.reconcile('x',4,true);
  assert.equal(l.snapshot().available,6);
  assert.equal(l.snapshot().entries[0]!.state,'stopped');
});

test('la verificación exige una propuesta completada y un tercero independiente incluso tras cambiar roles', () => {
  const l=createAssignmentLedger(budget,[grant('g'),verify('v'),grant('v2',reviewer),
    verify('alias',{...reviewer,agentId:'a'}),verify('cuenta',{...reviewer,connectionId:'uno'})],fixed);
  l.reserve(request('x')); l.confirm('x',author);
  assert.throws(()=>l.reserve(review('y')),/completada/);
  l.reconcile('x',3,true);
  for(const grantId of ['alias','cuenta']) assert.throws(()=>l.reserve(review('y',grantId)),/independientes/);
  l.reserve(review('y'));
  assert.throws(()=>l.reserve(request('z',{grantId:'v2',units:1})),/independientes/);
  l.confirm('y',reviewer); l.reconcile('y',2,true);
  assert.deepEqual(l.snapshot().entries.map(e=>e.state),['settled','settled']);
  assert.equal(l.snapshot().spent,5);
});
