import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { CapabilitySourceOriginKind, LicenseIssueKind } from '../../../../../../packages/contracts/src/capability.ts';
import type {
  ForgeAcquisitionRecord, ForgeAcquisitionSnapshot, StartForgeAcquisitionInput,
} from '../../../../../../packages/contracts/src/forge-acquisition.ts';
import { evaluateCapabilityLicensingAndProvenance } from '../../../../../../packages/core/src/license-analyzer.ts';
import { useLiveAnnounce } from '../../ui/use-live-announce.ts';
import type { ProductGuideStep } from '../../ui/product-guide.tsx';
import { useForgeProjectState } from './use-forge-project-state.ts';
import type { PrepareAdapter } from './ForgePackageReview.tsx';

export type ForgeChatRenderer = (args: {
  projectId: string;
  title: string;
  fields: Record<string, string>;
  apply: (changes: Record<string, string>) => void;
  busy?: boolean;
  need?: string;
  open?: boolean;
}) => ReactNode;

export const ForgeGuideContext = createContext<{
  visible: boolean;
  open: () => void;
  render: (steps: ProductGuideStep[]) => ReactNode;
} | null>(null);

const sources: Record<CapabilitySourceOriginKind, { label: string; example: string; hint: string }> = {
  'git-repository': {
    label: 'Repositorio Git', example: 'https://example.org/conversor',
    hint: 'Indica el repositorio y el commit que quieres adaptar. La ficha no clona el código.',
  },
  'archive-file': {
    label: 'Archivo empaquetado', example: 'conversor-1.0.zip',
    hint: 'Anota el nombre del paquete y su huella. Aquí no se abre ni se extrae el archivo.',
  },
  'local-workspace': {
    label: 'Proyecto local', example: 'Biblioteca de conversión',
    hint: 'Usa un nombre de referencia y la revisión de tu copia. Esta ficha no da acceso a carpetas.',
  },
  'imported-untrusted': {
    label: 'Material importado sin verificar', example: 'Entrega del proveedor',
    hint: 'Conserva el autor y la huella de origen. Revisa los derechos y la procedencia antes de reutilizarlo.',
  },
  'built-in-forge': {
    label: 'Desarrollo propio en FORJA', example: 'forja://internal/conversor',
    hint: 'Describe una herramienta nueva con una referencia interna. Documenta la revisión cuando exista.',
  },
};

const statuses: Record<ForgeAcquisitionRecord['status'], string> = {
  running: 'En curso', blocked: 'Bloqueada', 'qa-blocked': 'Pruebas pendientes o fallidas',
  reused: 'Versión existente reutilizada', proposed: 'Propuesta verificada',
};
const issues: Record<LicenseIssueKind, string> = {
  'missing-license': 'Identifica la licencia de origen.',
  'missing-attribution': 'Incluye el aviso original de licencia y atribución.',
  'missing-provenance': 'Completa la referencia y la revisión. Si el material es importado, indica también el autor.',
  'copyleft-unresolved': 'Documenta cómo se cumplirán las condiciones de la licencia copyleft.',
  'unknown-license': 'Comprueba el identificador SPDX y documenta la compatibilidad.',
  'proprietary-or-restricted': 'La licencia declarada restringe la distribución.',
  'dependency-license-blocked': 'Revisa la licencia de las dependencias.',
  'binary-analysis-not-license': 'Hace falta acreditar la licencia del código.',
};

const blank = {
  name: '', goal: '', location: '', revision: '', author: '', id: '', version: '1.0.0',
  license: '', attribution: '', compatibility: '', example: '', result: '', method: '',
};
type Draft = typeof blank;
const practiceDraft: Draft = {
  ...blank,
  id: 'csv-json',
  name: 'Conversor de CSV a JSON',
  goal: 'Convertir una tabla CSV en JSON en mi equipo y conservar el archivo original.',
  location: 'Conversor de tablas de ejemplo',
  example: 'Una tabla CSV de tres filas con la columna «Fruta» y los valores pera, manzana y uva.',
  result: 'Tres objetos JSON, uno por fila, con la clave «Fruta» y los valores en el orden original.',
  method: 'Contar los tres objetos, comparar cada valor con el CSV y comprobar que el original no cambió.',
};
type Field = keyof Draft;
const chatKeys = {
  name: 'Nombre de la herramienta', goal: 'Objetivo', example: 'Ejemplo de uso',
  result: 'Resultado esperado', method: 'Método de verificación',
};
const limits: Record<Field, number> = {
  name: 120, goal: 600, location: 1024, revision: 128, author: 160, id: 64, version: 64,
  license: 256, attribution: 2000, compatibility: 1000, example: 600, result: 600, method: 600,
};
const steps = ['Herramienta y origen', 'Pruebas y licencia', 'Revisar ficha'];
const ids: Record<Field, string> = {
  name: 'name', goal: 'goal', id: 'cap-id', version: 'version', example: 'example', result: 'crit-title',
  method: 'crit-method', location: 'location', revision: 'commit', author: 'author', license: 'spdx',
  attribution: 'attribution', compatibility: 'compatibility',
};

function errorMessage(error: unknown): string {
  if (!(error instanceof Error)) return 'No se pudo completar la operación. Vuelve a intentarlo.';
  if (/prototypeRunner|qaRunner|falta el ejecutor/i.test(error.message)) {
    return 'Esta instalación no puede generar ni probar el adaptador automáticamente. Copia la ficha para trabajar en el proyecto.';
  }
  return error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}

export function isPublicDescription(text: string) {
  return !/(?:[a-z]:[\\/]|\\\\|(?:^|\s)\/\S+\/|file:|:\/\/|[<>{}]+|\x60|(?:api[-_ ]?key|password|token|secret|clave|contraseña)\s*[:=]|bearer\s|(?:sk|ghp)[-_][\w-]{8,})/i.test(text);
}

function suggestedId(name: string) {
  return name.trim().toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '')
    .replace(/[^a-z0-9]+/g, '-').slice(0, 64).replace(/^-|-$/g, '');
}

export function ForgeAcquisitionSection({ active, projectId = '', renderChat, prepareAdapter, preparing }: {
  prepareAdapter?: PrepareAdapter; preparing?: boolean;
  active: boolean; projectId?: string; renderChat?: ForgeChatRenderer;
}) {
  const api = typeof window === 'undefined' ? undefined : window.arconte?.forgeAcquisition;
  const announce = useLiveAnnounce();
  const [snapshot, setSnapshot] = useState<ForgeAcquisitionSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const guide = useContext(ForgeGuideContext);
  const [practice, setPractice] = useForgeProjectState(projectId, false);
  // Mantener separados los cambios de la práctica y la ficha, incluso al cambiar de proyecto.
  const scope = JSON.stringify([projectId, practice]);
  const [error, setError] = useForgeProjectState(scope, '', 'latest');
  const [notice, setNotice] = useForgeProjectState(scope, '', 'latest');
  const [stage, setStage] = useForgeProjectState(scope, 0);
  const [invalid, setInvalid] = useForgeProjectState<Field | null>(scope, null);
  const currentStep = useRef<HTMLLIElement>(null);
  const preview = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useForgeProjectState(scope, practice ? practiceDraft : blank);
  const [sourceKind, setSourceKind] = useForgeProjectState<CapabilitySourceOriginKind>(scope, practice ? 'local-workspace' : 'git-repository');
  const [confirmed, setConfirmed] = useForgeProjectState(scope, false);
  const reference = sources[sourceKind];
  const identifier = draft.id.trim() || suggestedId(draft.name);
  const canPackage = /^[a-z0-9][a-z0-9.-]{0,63}$/.test(identifier) && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(draft.version.trim());
  const provenance = {
    sourceKind, location: draft.location.trim(), commitOrHash: draft.revision.trim(),
    authors: draft.author.trim() ? [draft.author.trim()] : [],
    adaptationMethod: sourceKind === 'built-in-forge' ? 'Desarrollo propio' : 'Adaptación controlada',
  };
  const licensing = {
    spdxExpression: draft.license.trim(), notices: draft.attribution.trim() ? [draft.attribution.trim()] : [],
    attributionPreserved: !!draft.attribution.trim(), dependencies: [],
    compatibilityResolved: confirmed, compatibilityNotes: draft.compatibility.trim(),
  };
  const review = evaluateCapabilityLicensingAndProvenance(provenance, licensing);
  const pending = [...new Set(review.issues.map(issue => issues[issue.kind]))];
  const plan = [
    ...(practice ? ['Ficha de práctica · Datos de ejemplo'] : []),
    'Adaptación local de ' + draft.name.trim() + ' (' + identifier + ' · ' + draft.version.trim() + ')',
    'Objetivo · ' + draft.goal.trim(), 'Origen · ' + reference.label,
    'Referencia · ' + (provenance.location || 'Pendiente'), 'Revisión · ' + (provenance.commitOrHash || 'Pendiente'),
    'Autor · ' + (draft.author.trim() || 'Pendiente'), 'Licencia · ' + (licensing.spdxExpression || 'Pendiente'),
    'Atribución · ' + (draft.attribution.trim() || 'Pendiente'),
    'Compatibilidad · ' + (confirmed ? draft.compatibility.trim() : 'Por verificar'),
    'Ejemplo · ' + draft.example.trim(), 'Resultado esperado · ' + draft.result.trim(),
    'Verificación · ' + draft.method.trim(), ...pending.map(item => 'Pendiente · ' + item),
    'Antes de activar, revisa los permisos, la prueba aislada y cómo revertir los cambios.',
  ].join('\n');

  useEffect(() => {
    if (!active || !api) return;
    let current = true;
    void api.getSnapshot().then(next => { if (current) setSnapshot(next); })
      .catch(reason => { if (current) setError(errorMessage(reason)); });
    return () => { current = false; };
  }, [active, api]);

  function go(step: number) {
    setStage(step);
    setInvalid(null);
    setError('');
    setNotice('');
    requestAnimationFrame(() => currentStep.current?.focus());
  }

  function reject(field: Field, message: string) {
    setInvalid(field);
    setError(message);
    document.getElementById('forge-acq-' + ids[field])?.focus();
  }

  function next() {
    if (stage === 0) {
      if (!draft.name.trim()) return reject('name', 'Escribe el nombre de la herramienta.');
      if (!draft.goal.trim()) return reject('goal', 'Describe qué tarea quieres resolver en tu equipo.');
      if (!/^[a-z0-9][a-z0-9._-]{1,63}$/.test(identifier)) {
        return reject('id', 'Usa entre 2 y 64 caracteres. Empieza con una letra minúscula o un número. También se admiten punto, guion y guion bajo.');
      }
      if (!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(draft.version.trim())) return reject('version', 'Indica la versión del adaptador, por ejemplo 1.0.0.');
      if (/^(?:[a-z]:[\\/]|[/\\]|file:)|:\/\/[^/]*@|[?#]/i.test(provenance.location)) {
        return reject('location', 'Usa una referencia sin rutas privadas, credenciales, consultas ni fragmentos.');
      }
    } else {
      if (!draft.example.trim()) return reject('example', 'Incluye un ejemplo de entrada que puedas usar en una prueba.');
      if (!draft.result.trim()) return reject('result', 'Describe el resultado que esperas al probar el ejemplo.');
      if (!draft.method.trim()) return reject('method', 'Indica cómo comprobarás el resultado.');
      if (confirmed && draft.compatibility.trim().length < 10) return reject('compatibility', 'Documenta la compatibilidad en al menos 10 caracteres.');
    }
    go(stage + 1);
  }

  function update(changes: Partial<Draft>, originChanged = false) {
    const invalidatesReview = originChanged || (['location', 'revision', 'author', 'license', 'attribution'] as const)
      .some(key => key in changes && draft[key] !== changes[key]);
    setDraft(previous => ({ ...previous, ...changes, ...(invalidatesReview ? { compatibility: '' } : {}) }));
    setInvalid(null);
    setNotice('');
    setError('');
    if (invalidatesReview) setConfirmed(false);
  }

  // Deliberately exclude source locations, project paths, authors and legal declarations.
  const editable = Object.keys(chatKeys) as (keyof typeof chatKeys)[];
  const chatFields: Record<string, string> = {};
  for (const field of editable) {
    if (isPublicDescription(draft[field])) chatFields[chatKeys[field]] = draft[field];
  }

  function applyDescription(changes: Record<string, string>) {
    const patch: Partial<Draft> = {};
    for (const [label, value] of Object.entries(changes)) {
      const field = editable.find(item => chatKeys[item] === label);
      if (!field || !Object.hasOwn(chatFields, label) || !value.trim() || !isPublicDescription(value)) {
        throw new Error('Usa solo descripciones sin rutas, credenciales ni código.');
      }
      if (value.length > limits[field]) throw new Error(label + ' admite hasta ' + limits[field] + ' caracteres.');
      patch[field] = value;
    }
    update(patch);
    if (patch.name && !draft.id.trim() && suggestedId(patch.name).length < 2) go(0);
  }

  async function copy() {
    setError('');
    setNotice('');
    try {
      await navigator.clipboard.writeText(plan);
      setNotice('Ficha copiada. Pégala en tu proyecto para continuar con la adaptación.');
    } catch {
      preview.current?.focus();
      preview.current?.select();
      setError('No se pudo copiar la ficha. Usa Ctrl+C para copiar el texto seleccionado.');
    }
  }

  async function requestEvaluation() {
    if (practice || !api || busy || pending.length || stage !== 2 || !snapshot?.runnersAvailable) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const request: StartForgeAcquisitionInput = {
        capabilityId: identifier, version: draft.version.trim(), name: draft.name.trim(), goal: draft.goal.trim(),
        examples: [draft.example.trim()],
        acceptanceCriteria: [{ id: 'crit-1', title: draft.result.trim(), mandatory: true, verificationMethod: draft.method.trim() }],
        source: {
          ...provenance, licensing,
          runtime: {
            entrypoint: 'index.mjs', engine: 'node', platforms: ['win32-x64'],
            runtimeVersionRange: '>=24.0.0', compatibleDependencies: {},
          },
          actions: [{
            id: 'run', description: draft.goal.trim(), inputSchema: { type: 'object' },
            outputSchema: { type: 'object' }, effects: ['read-project-files'],
          }],
          permissions: {
            files: [], processes: [], network: [], accounts: [], allowPrivilegeEscalation: false, allowPowerControl: false,
          },
          uiExtensions: { extensionPoints: ['panel'], associatedDocuments: [], injectsIntoPrivilegedRenderer: false },
          lifecycle: {
            migrations: [], disableStrategy: 'Deshabilitar la capacidad y revocar los permisos.',
            rollbackStrategy: 'Volver a la versión anterior validada.', previousSafeVersion: null,
          },
        },
      };
      const record = await api.startAcquisition(request);
      if (record.status === 'blocked' || record.status === 'qa-blocked') {
        setError(statuses[record.status] + '. ' + (record.error ?? 'Revisa el historial de adquisiciones.'));
      } else {
        setNotice('Solicitud registrada. ' + statuses[record.status] + '.');
      }
      await refresh();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  }

  async function refresh() {
    if (!api) return;
    try {
      setSnapshot(await api.getSnapshot());
    } catch {
      setError('No se pudo actualizar el historial. Compruébalo antes de repetir una solicitud.');
    }
  }

  function field(key: Field, label: string, placeholder: string, required = false, multiline = false) {
    const id = 'forge-acq-' + ids[key];
    const props = {
      id, placeholder, required, autoComplete: 'off', disabled: busy, value: draft[key], maxLength: limits[key],
      'aria-invalid': invalid === key, 'aria-describedby': invalid === key ? 'forge-acq-error' : undefined,
      onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => update({ [key]: event.target.value }),
    };
    return (
      <div className={multiline ? 'acp-field forge-wide' : 'acp-field'}>
        <label htmlFor={id}>{label}{required && ' *'}</label>
        {multiline ? <textarea {...props} rows={2} /> : <input {...props} />}
      </div>
    );
  }

  const hasDraft = sourceKind !== 'git-repository' || (Object.keys(blank) as Field[]).some(key => draft[key] !== blank[key]);
  const inForm = !!guide?.visible;

  function openDraft(example: boolean) {
    if (busy) return;
    guide?.open();
    setPractice(example);
    requestAnimationFrame(() => currentStep.current?.focus());
  }

  function guideAction(expected: number) {
    if (busy) return;
    if (!inForm) return openDraft(practice);
    if (stage <= expected && stage < 2) return next();
    if (stage === 2) document.getElementById('forge-acq-review')?.focus();
    else currentStep.current?.focus();
  }

  const advanceLabel = !inForm ? 'Volver a la ficha' : stage === 0 ? 'Pasar a las pruebas' : stage === 1 ? 'Comprobar ficha en local' : 'Leer el resultado';
  const guideSteps: ProductGuideStep[] = [
    {
      id: 'draft', title: 'Elige una ficha de adaptación',
      body: practice
        ? 'El ejemplo es editable y está separado de tu trabajo. Puedes volver a tu ficha cuando quieras.'
        : hasDraft
          ? 'Tienes un borrador en esta sesión. Puedes seguir con él o abrir el ejemplo por separado en «Preparar adaptación».'
          : 'Prepara una ficha para convertir CSV en JSON. Puedes usar el ejemplo editable o empezar tu propia ficha. La guía recuerda el paso, pero los borradores son temporales.',
      done: inForm && (practice || hasDraft),
      action: busy ? undefined : {
        label: practice ? 'Ver ejemplo' : hasDraft ? 'Retomar mi ficha' : 'Abrir ejemplo de CSV a JSON',
        run: () => openDraft(practice || !hasDraft),
      },
    },
    {
      id: 'origin', title: 'Define el origen y el objetivo',
      body: 'Revisa el nombre, el origen de la herramienta y la tarea que quieres resolver. En el ejemplo, un conversor local conserva la tabla original. Deja en blanco los datos de origen que desconozcas.',
      done: inForm && stage >= 1,
      action: busy ? undefined : { label: inForm && stage >= 1 ? 'Ver mi avance' : advanceLabel, run: () => guideAction(0) },
    },
    {
      id: 'check', title: 'Describe una prueba y comprueba la ficha',
      body: 'Define la entrada, el resultado y cómo revisarlo. Por ejemplo, tres filas deben dar tres objetos JSON. La licencia indica qué puedes reutilizar y distribuir. Si la desconoces, déjala en blanco.',
      done: inForm && stage === 2,
      action: busy ? undefined : { label: advanceLabel, run: () => guideAction(1) },
    },
    {
      id: 'result', title: 'Revisa qué falta para probar la herramienta',
      body: stage < 2 ? 'Vuelve a comprobar la ficha actual antes de revisar el resultado.'
        : (pending.length ? 'Revisa los datos pendientes de origen o licencia. ' : 'Los datos declarados han pasado la comprobación local. ')
          + 'La ficha describe la adaptación. Aún hace falta un paquete compatible y una prueba aislada. Para conservar el texto, usa «Copiar ficha» antes de cerrar ARCONTE.',
      done: false, manual: inForm && stage === 2,
      action: busy ? undefined : { label: advanceLabel, run: () => guideAction(2) },
    },
  ];

  const acquisitions = snapshot?.acquisitions ?? [];
  return (
    <section className="forge-workbench forge-adapt" aria-labelledby="forge-adapt-title" data-testid="forge-acquisition-section">
      {guide?.render(guideSteps)}
      <div className="forge-cap-head">
        <h2 id="forge-adapt-title">Preparar adaptación</h2>
        <div className="acp-actions">
          {guide && <button type="button" className="button" disabled={busy} data-testid="forge-toggle-example"
            onClick={() => openDraft(!practice)}>{practice ? 'Volver a mi ficha' : 'Usar ejemplo de CSV a JSON'}</button>}
          {!practice && <>
            <button type="button" className="button" onClick={() => document.getElementById('forge-isolated-title')?.focus()}>Probar paquete</button>
            <button type="button" className="button" onClick={() => document.getElementById('forge-external-title')?.focus()}>Revisar catálogo</button>
          </>}
        </div>
      </div>
      {practice ? <p role="status" className="status-banner is-notice" data-testid="forge-practice">
        <strong>Ficha de práctica.</strong> Puedes modificar este ejemplo sin cambiar tu ficha. El ejercicio es local y no envía datos al agente ni a los ejecutores.
        {(identifier !== 'csv-json' || draft.version.trim() !== '1.0.0') && ' Los valores editados solo sirven para practicar. La prueba local requiere el paquete original csv-json 1.0.0 con su huella exacta.'}
      </p> : <p className="acp-note">
        Describe la herramienta y cómo debería funcionar en local. Puedes copiar la ficha incluso si faltan datos.
        Prepararla no descarga, instala ni ejecuta la herramienta.
      </p>}
      <div className="forge-desk">
      {!practice && renderChat?.({ projectId, title: 'Adaptación de herramienta', fields: chatFields, apply: applyDescription, busy })}
      <div className="forge-fields">
      <ol className="forge-steps" aria-label="Pasos de la adaptación">
        {steps.map((step, index) => (
          <li key={step} aria-current={stage === index ? 'step' : undefined}
            ref={stage === index ? currentStep : undefined} tabIndex={stage === index ? -1 : undefined}>
            <span>{index + 1}</span>{step}
          </li>
        ))}
      </ol>
      {stage !== 2 && <p className="acp-note">Los campos con * son obligatorios. Usa ejemplos sin datos privados, credenciales ni código.</p>}
      <div hidden={stage !== 0} className="forge-form-grid">
        {field('name', 'Nombre de la herramienta', 'Conversor de tablas', true)}
        {field('goal', 'Objetivo', 'Convertir CSV a JSON en local', true)}
        <div className="acp-field">
          <label htmlFor="forge-acq-source-kind">Origen de la herramienta</label>
          <select id="forge-acq-source-kind" value={sourceKind} disabled={busy} aria-describedby="forge-acq-source-hint"
            onChange={event => {
              setSourceKind(event.target.value as CapabilitySourceOriginKind);
              update({}, true);
            }}>
            {Object.entries(sources).map(([kind, source]) => <option value={kind} key={kind}>{source.label}</option>)}
          </select>
        </div>
        {field('location', 'Referencia de origen', reference.example)}
        <p className="acp-note forge-wide" id="forge-acq-source-hint">{reference.hint} Evita rutas privadas y enlaces con claves.</p>
        {field('revision', sourceKind === 'git-repository' ? 'Commit de referencia' : 'Revisión o huella', 'Revisión o SHA-256')}
        {field('author', 'Autor o entidad responsable', 'Proyecto o equipo de origen')}
        {field('id', 'Identificador del adaptador', suggestedId(draft.name) || 'Automático según el nombre')}
        {field('version', 'Versión del adaptador', '1.0.0', true)}
      </div>
      <div hidden={stage !== 1} className="forge-form-grid">
        {field('example', 'Ejemplo de uso', 'Convertir una tabla de tres filas', true)}
        {field('result', 'Resultado esperado', 'Tres objetos JSON', true)}
        {field('method', 'Método de verificación', 'Comparar fila por fila', true)}
        {field('license', 'Licencia de origen (SPDX)', 'Identificador original')}
        {field('attribution', 'Aviso de licencia y atribución', 'Conserva el aviso original y los créditos.', false, true)}
        <div className="forge-wide">
          <label htmlFor="forge-acq-compat">
            <input type="checkbox" id="forge-acq-compat" checked={confirmed} disabled={busy || practice} aria-describedby="forge-acq-compat-hint"
              onChange={event => { setConfirmed(event.target.checked); update({}); }} />
            {' '}Compatibilidad de licencia verificada
          </label>
          <p className="acp-note" id="forge-acq-compat-hint">{practice
            ? 'La licencia del ejemplo está pendiente. No puedes certificarla en una práctica.'
            : 'Marca esta opción solo si comprobaste los derechos de uso y distribución y puedes documentarlos. Deja en blanco la licencia si la desconoces.'}</p>
        </div>
        {confirmed && field('compatibility', 'Justificación de compatibilidad', 'Explica las condiciones y cómo las cumplirás.', true, true)}
      </div>

      {stage === 2 && <>
        <div className="forge-check-result">
          <h3 id="forge-acq-review" tabIndex={-1}>{pending.length ? 'Datos pendientes para la evaluación' : 'Comprobación local completada'}</h3>
          {pending.length > 0 && <ul>{pending.map(item => <li key={item}>{item}</li>)}</ul>}
          <p className="acp-note">
            Esta comprobación revisa los datos declarados de origen y licencia. Aún debes validar el código,
            las dependencias y la compatibilidad en una prueba aislada.
          </p>
        </div>
        <div className="acp-field">
          <label htmlFor="forge-acq-plan">Ficha de adaptación</label>
          <textarea ref={preview} id="forge-acq-plan" value={plan} readOnly rows={10} />
        </div>
        <p className="acp-note">El borrador es temporal. Puedes copiarlo antes de salir si quieres conservarlo. La ficha no es un paquete ejecutable.</p>
        <details className="forge-advanced">
          <summary>Cómo pasar de la ficha a una herramienta activa</summary>
          <ol>
            <li>Para mejorar una ficha propia, elige un proyecto y abre «Chat de FORJA». Revisa qué compartirás antes de enviar y aprueba solo los cambios que quieras aplicar.</li>
            <li>Para probar CSV a JSON 1.0.0, abre «Probar paquete». Para CRC-32 1.2.0, abre «Revisar catálogo». Ambos requieren un proyecto, un paquete con la huella exacta, una firma válida y permisos.</li>
            <li>Revisa la salida de la prueba aislada. Activar una capacidad del catálogo requiere otra aprobación. Usa «Revertir incorporación» cuando esté disponible.</li>
          </ol>
        </details>
      </>}
      {error && <p className="status-banner is-error" id="forge-acq-error" role="alert">{error}</p>}
      {notice && <p className="status-banner is-notice" role="status" aria-live={announce ? 'polite' : 'off'}>{notice}</p>}
      <div className="acp-actions">
        {stage > 0 && <button type="button" className="button" disabled={busy} onClick={() => go(stage - 1)}>Atrás</button>}
        {stage === 2
          ? <button type="button" className="button primary" onClick={() => void copy()}>Copiar ficha</button>
          : <button type="button" className="button primary" disabled={busy} onClick={next}>
            {stage === 0 ? 'Definir pruebas y licencia' : 'Comprobar ficha en local'}
          </button>}
      </div>
      {stage === 2 && !practice && prepareAdapter && <div className="forge-proof">
        <h3>Empaquetar un adaptador local</h3>
        <p>Usa el identificador <code>{identifier}</code> y la versión <code>{draft.version}</code> de la ficha. Elige un adaptador PowerShell (.ps1 en UTF-8). FORJA lo guarda en un JSON v1 para revisión. Coincidir en nombre y versión no basta para ejecutarlo. La huella debe corresponder al paquete original csv-json 1.0.0.</p>
        <p className="acp-note">El script completo se incluirá en el paquete. Revisa que no contenga datos privados. Guarda ambos archivos dentro del proyecto y autoriza su lectura y la escritura del archivo nuevo.</p>
        {!projectId ? <p>Selecciona un proyecto de FORJA para crear el paquete.</p>
          : pending.length > 0 && <p>Resuelve los datos pendientes antes de empaquetar.</p>}
        {!canPackage && <p>Para crear un paquete v1, vuelve al primer paso. Usa un identificador sin guion bajo y una versión de tres números de hasta seis dígitos cada uno, como 1.0.0.</p>}
        <button type="button" className="button" disabled={busy || preparing || !projectId || !!pending.length || !canPackage}
          onClick={() => prepareAdapter(identifier, draft.version.trim())}>Elegir adaptador y crear paquete</button>
      </div>}
      {stage === 2 && !practice && <details className="forge-advanced">
        <summary>Evaluación con ejecutores configurados</summary>
        <p className="acp-note">
          Esta evaluación opcional es independiente de la prueba local de CSV y CRC-32. Si tu entorno incluye ejecutores de prototipos y pruebas,
          puedes solicitar un adaptador de lectura para Node.js 24 o posterior en Windows x64. El envío no activa la herramienta.
        </p>
        {!snapshot?.runnersAvailable ? <p className="acp-note">Los ejecutores de Node.js no están disponibles en esta instalación. Puedes preparar un paquete local o revisar uno existente.</p>
          : pending.length > 0 && <p className="acp-note">Completa los datos pendientes para habilitar el envío.</p>}
        <button type="button" className="button" data-testid="forge-acq-submit"
          disabled={busy || !api || !snapshot?.runnersAvailable || !!pending.length} onClick={() => void requestEvaluation()}>
          {busy ? 'Solicitando evaluación…' : 'Enviar a los ejecutores'}
        </button>
      </details>}
      <details className="forge-advanced">
        <summary>Adquisición de capacidades</summary>
        <div data-testid="forge-acq-list">
          <h3>Historial de solicitudes ({acquisitions.length})</h3>
          {!api && <p className="acp-note">El servicio de adquisición no está disponible.</p>}
          {api && acquisitions.length === 0 && <p className="acp-note">Aún no hay solicitudes registradas.</p>}
          <ul>
            {acquisitions.map(item => (
              <li key={item.id}>
                <strong>{item.request.name}</strong> · {item.request.version} · {statuses[item.status]}
                {item.duplicateCheck.found && ' · Ya existe una versión registrada'}
                {item.licenseEvaluation && (item.licenseEvaluation.canDistribute ? ' · Licencia revisada' : ' · Distribución bloqueada')}
                {' · Criterios de aceptación '}{item.request.acceptanceCriteria.length}{' · Evidencias de prueba '}{item.qaEvidence.length}
                {item.proposal && <div>SHA-256 de la propuesta <code>{item.proposal.digests.packageSha256}</code></div>}
                {item.error && <div>{item.error}</div>}
              </li>
            ))}
          </ul>
        </div>
        <button type="button" className="button" disabled={busy || !api} data-testid="forge-acq-refresh" onClick={() => void refresh()}>
          Actualizar historial
        </button>
      </details>
      </div>
      </div>
    </section>
  );
}
