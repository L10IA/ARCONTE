/**
 * F1. Simulación local, sin ejecutores, permisos de escritura, cuentas ni IPC.
 * El anfitrión aporta la política, identidades canónicas y referencias opacas de
 * conexión. Debe compartir una sola instancia por proyecto y proceso.
 */
const intents = ['consult', 'plan', 'propose-copy', 'verify'] as const;
type Intent = typeof intents[number];
export type AssignmentMember = {
  agentId: string; role: string; clientId: string; providerId: string; model: string;
  access: 'session' | 'api'; connectionId: string; location: 'local' | 'remote';
};
export type AssignmentGrant = {
  id: string; projectId: string; taskId: string; member: AssignmentMember;
  capabilities: readonly Intent[]; expiresAt: number;
};
export type AssignmentBudget = {
  projectId: string; limit: number;
  tasks: Record<string, number>; agents: Record<string, number>; providers: Record<string, number>;
};
export type AssignmentRequest = {
  id: string; grantId: string; projectId: string; taskId: string;
  intent: Intent; units: number; reviewOf?: string;
};
type Entry = AssignmentRequest & {
  member: AssignmentMember; state: 'reserved' | 'confirmed' | 'pending' | 'released' | 'settled' | 'stopped';
  spent: number; disputed: boolean;
};
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
const units = (n: number) => Number.isSafeInteger(n) && n >= 0;
const valid = (s: string) => typeof s === 'string' && s.length > 0 && s.length <= 200 &&
  s.trim() === s && !/[\u0000-\u001f\u007f]/.test(s);
const keys = ['agentId','role','clientId','providerId','model','access','connectionId','location'] as const;

// Admitir únicamente datos declarados. Un mensaje no puede ampliar su permiso.
function data(value: object, allowed: readonly string[]) {
  check(value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value)),
    'El encargo debe ser un objeto de datos.');
  for (const key of Reflect.ownKeys(value)) {
    const field = Object.getOwnPropertyDescriptor(value, key);
    check(typeof key === 'string' && allowed.includes(key) && field?.enumerable && 'value' in field,
      'El encargo incluye campos no admitidos.');
  }
}

export function createAssignmentLedger(policy: AssignmentBudget, grants: readonly AssignmentGrant[], clock = Date.now) {
  const budget = structuredClone(policy);
  check(valid(budget.projectId) && units(budget.limit), 'Revisa el proyecto y su límite de consumo.');
  const permits = new Map<string, AssignmentGrant>();
  for (const grant of structuredClone(grants)) {
    const m = grant.member;
    data(m, keys);
    check(valid(grant.id) && !permits.has(grant.id) && grant.projectId === budget.projectId &&
      valid(grant.taskId) && units(grant.expiresAt) && keys.every(k => valid(m[k])) &&
      ['session','api'].includes(m.access) && ['local','remote'].includes(m.location) &&
      Array.isArray(grant.capabilities) && grant.capabilities.every(c => intents.includes(c)),
      'Revisa la vigencia, la identidad y el alcance del permiso.');
    permits.set(grant.id, grant);
  }
  const entries = new Map<string, Entry>();
  const held = (e: Entry) => e.state === 'reserved' || e.state === 'confirmed' || e.state === 'pending';
  const all = () => Array.from(entries.values());
  function stop(e: Entry) {
    if (e.state === 'reserved') e.state = 'released';
    else if (e.state === 'confirmed') e.state = 'pending';
  }
  function revoke(id: string) {
    permits.delete(id);
    for (const e of entries.values()) if (e.grantId === id) stop(e);
  }
  function refresh() {
    const now = clock();
    check(units(now), 'No se pudo comprobar la vigencia del permiso.');
    for (const grant of permits.values()) if (grant.expiresAt <= now) revoke(grant.id);
  }
  function entry(id: string) {
    const e = entries.get(id);
    check(e, 'La reserva no existe en este proyecto.');
    return e;
  }
  function ready() {
    refresh();
    check(!all().some(e => e.disputed), 'Hay una diferencia de consumo pendiente de conciliación.');
  }

  // Una sección síncrona, sin esperas entre comprobar los cuatro límites y reservar.
  function reserve(input: AssignmentRequest) {
    data(input, ['id','grantId','projectId','taskId','intent','units','reviewOf']);
    const r = { ...input };
    ready();
    check(valid(r.id) && !entries.has(r.id), 'Elige un identificador nuevo para la reserva.');
    check(units(r.units) && r.units > 0, 'Reserva un número entero positivo de unidades.');
    const g = permits.get(r.grantId);
    check(g && r.projectId === g.projectId && r.taskId === g.taskId &&
      intents.includes(r.intent) && g.capabilities.includes(r.intent),
      'No hay permiso vigente para esta tarea, proyecto y capacidad.');
    const m = g.member;
    if (r.intent === 'verify') {
      const target = r.reviewOf && entries.get(r.reviewOf);
      check(target && target.intent === 'propose-copy' && target.state === 'settled' && target.taskId === r.taskId,
        'Selecciona una propuesta completada de esta tarea.');
    } else check(r.reviewOf === undefined, 'Revisar una propuesta requiere permiso de verificación.');
    // Bloquear también el orden inverso y un cambio de puesto en la misma tarea.
    if (r.intent === 'verify' || r.intent === 'propose-copy') {
      const other = r.intent === 'verify' ? 'propose-copy' : 'verify';
      check(!all().some(e => e.taskId === r.taskId && e.intent === other && e.state !== 'released' &&
        (e.member.agentId === m.agentId || e.member.connectionId === m.connectionId)),
        'La verificación necesita un agente y una conexión independientes de quienes prepararon la propuesta.');
    }
    const total = (match: (e: Entry) => boolean) =>
      all().reduce((sum, e) => sum + (match(e) ? (held(e) ? e.units : e.spent) : 0), 0);
    const fits = (max: number | undefined, used: number) => max !== undefined && units(max) && r.units <= max - used;
    check(fits(budget.limit, total(() => true)), 'Se agotaría el límite del proyecto.');
    check(fits(budget.tasks[g.taskId], total(e => e.taskId === g.taskId)), 'Revisa el límite de la tarea.');
    check(fits(budget.agents[m.agentId], total(e => e.member.agentId === m.agentId)), 'Revisa el límite del agente.');
    check(fits(budget.providers[m.providerId], total(e => e.member.providerId === m.providerId)),
      'Revisa el límite del proveedor.');
    entries.set(r.id, { ...r, member:m, state:'reserved', spent:0, disputed:false });
  }
  // Confirma únicamente la identidad efectiva. No se inicia una llamada.
  function confirm(id: string, actual: AssignmentMember) {
    data(actual, keys);
    ready();
    const e = entry(id);
    check(e.state === 'reserved' && keys.every(k => actual[k] === e.member[k]),
      'La reserva no está vigente o cambió la conexión, el cliente, el modelo o el rol. Revisa el encargo.');
    e.state = 'confirmed';
  }
  function cancel(id: string) { stop(entry(id)); }
  function reconcile(id: string, consumed: number, completed: boolean) {
    refresh();
    const e = entry(id);
    check(e.state === 'confirmed' || e.state === 'pending', 'Esta reserva no admite otra conciliación.');
    check(units(consumed) && typeof completed === 'boolean', 'Indica un consumo entero y el resultado del encargo.');
    if (consumed > e.units) {
      e.disputed = true;
      e.state = 'pending';
      throw new Error('El consumo supera la reserva. Verifica el dato antes de continuar.');
    }
    e.spent = consumed;
    e.disputed = false;
    e.state = completed && e.state === 'confirmed' ? 'settled' : 'stopped';
  }
  function snapshot() {
    refresh();
    const rows = all();
    const reserved = rows.reduce((sum, e) => sum + (held(e) ? e.units : 0), 0);
    const spent = rows.reduce((sum, e) => sum + e.spent, 0);
    const disputed = rows.some(e => e.disputed);
    return { reserved, spent, disputed, available: disputed ? 0 : budget.limit - reserved - spent,
      entries: structuredClone(rows) };
  }
  return {reserve, confirm, cancel, revoke, reconcile, snapshot};
}
