import { useEffect, useRef, useState } from 'react';
import type { LienzoDocument } from '../../../../packages/contracts/src/lienzo.ts';
import type { PrototypeStudio, Prototype, ProtoScreen, ProtoElement, PrototypeContent } from '../../../../packages/contracts/src/lienzo-prototype.ts';
import { stripIpcErrorPrefix } from './acp-feedback.ts';
import { edited, fieldNames, rebase, type Draft, type Field, type Values } from './prototype-drafts.ts';
import { PrototypeBrand } from './prototype-brand.tsx';
import { screenFromFrame } from './prototype-wireframe.ts';
import { planConversion, prototypeTarget, withElement, withScreen, type Conversion } from './prototype-model.ts';
import { PrototypeSurface } from './prototype-surface.tsx';
import { prototypeCode } from './prototype-code.ts';
import { ChatSession } from './chat-session.tsx';
import { LienzoIcon } from './lienzo-icons.tsx';
import { ActionIcon } from './ui/icons.tsx';
import { useLiveAnnounce } from './ui/use-live-announce.ts';
import './prototype-workspace.css';

type Stage = Conversion & { revision: number; local: boolean };
type Mode = 'edit' | 'preview' | 'code';
export interface PrototypePractice {
  documentId: string;
  frameId: string;
  projectId: string;
  mobile: boolean;
  checked: boolean;
  reopened: boolean;
  showMobile: () => void;
  reopen: () => void;
}

interface Props {
  doc: LienzoDocument;
  frameId: string | null;
  active: boolean;
  onBack: () => void;
  guided?: boolean;
  onPractice?: (state: PrototypePractice | undefined) => void;
}

export function PrototypeWorkspace({ doc, frameId, active, onBack, onPractice, guided = false }: Props) {
  const { projectId } = doc;
  const api = window.arconte.lienzo;
  const [studio, setStudio] = useState<PrototypeStudio>();
  const [prototypeId, setPrototypeId] = useState('');
  const [screenId, setScreenId] = useState('');
  const [selection, select] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('edit');
  const [mobile, setMobile] = useState(false);
  const [kit, setKit] = useState(false);
  const [chat, setChat] = useState(false);
  const [stage, setStage] = useState<Stage>();
  const [chosen, setChosen] = useState(frameId);
  const [name, setName] = useState('');
  const [assets, setAssets] = useState<{ key: string; data: Record<string,string> }>();
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [retry, setRetry] = useState(0);
  const announce = useLiveAnnounce();
  const [checked, setChecked] = useState('');
  const [reopened, setReopened] = useState('');
  const [history, setHistory] = useState<{ revision: number; undo?: string; redo?: string }>();
  const undoLabel = studio?.revision === history?.revision ? history?.undo : undefined;
  const redoLabel = studio?.revision === history?.revision ? history?.redo : undefined;
  const saved = studio?.prototypes.find(p => p.id === prototypeId) ?? studio?.prototypes.at(-1);
  const current = stage?.prototype ?? saved;
  const screen = stage?.screen ?? current?.screens.find(s => s.id === screenId) ??
    current?.screens.find(s => s.id === current.startId);
  const frame = doc.frames.find(f => f.id === chosen);
  const existing = saved?.screens.find(s => s.sourceFrameId === frame?.id && s.sourceDocumentId === doc.id);
  const selected = screen?.elements.find(el => el.id === selection);
  const practiceKey = active && !stage && !kit && studio && saved && existing && screen?.id === existing.id &&
    screen.kind === 'login' && frameId && frame?.id === frameId &&
    (screen.sourceRevision === doc.revision || screen.elements.some(item => item.kind === 'heading' &&
      doc.nodes.some(node => node.frameId === frameId && node.id === item.sourceNodeId && node.text === item.text))) &&
    screen.elements.some(item => item.kind === 'button') &&
    ['email', 'password'].every(kind => screen.elements.find(item => item.kind === kind)?.required)
      ? JSON.stringify([projectId, doc.id, frameId, doc.revision, studio.revision, saved.id, screen.id]) : '';
  const livePractice = useRef('');
  useEffect(() => { setChecked(''); setReopened(''); }, [practiceKey]);
  const assetKey = JSON.stringify([projectId, saved?.id, studio?.revision]);
  const files = assets?.key === assetKey ? assets.data : {};
  const loadingAssets = !!saved && assets?.key !== assetKey;
  const blocked = !!stage && (stage.revision !== studio?.revision || stage.screen.sourceRevision !== doc.revision ||
    stage.screen.sourceDocumentId !== doc.id);

  useEffect(() => {
    let live = true;
    if (!active) return;
    api.getPrototypeStudio(projectId).then(next => {
      if (live) setStudio(previous => previous && previous.revision >= next.revision ? previous : next);
    }).catch(cause => { if (live) setError(stripIpcErrorPrefix(cause, 'No se pudo abrir el estudio de este proyecto.')); });
    return () => { live = false; };
  }, [active, api, projectId, retry]);

  useEffect(() => {
    setChosen(frameId);
    setStage(undefined);
    setNotice('');
    setError('');
  }, [doc.id, frameId]);

  useEffect(() => {
    if (!saved || !studio || !active) return;
    let live = true;
    api.getPrototypeAssets({ projectId, expectedRevision: studio.revision, prototypeId: saved.id }).then(data => {
      if (live) setAssets({ key: assetKey, data });
    }).catch(cause => {
      if (live) {
        setAssets({ key: assetKey, data: {} });
        setError(stripIpcErrorPrefix(cause, 'No se pudieron comprobar las imágenes de esta versión.'));
      }
    });
    return () => { live = false; };
  }, [api, projectId, active, assetKey, saved, studio]);

  function pickScreen(id: string) {
    setScreenId(id); select(null); setChat(false); setNotice(''); setError('');
  }
  function reviewMode(next: Mode) {
    setMode(next); setChat(false); select(null); setNotice('');
  }

  useEffect(() => {
    if (!onPractice || !practiceKey || !studio || !frameId) return;
    livePractice.current = practiceKey;
    const version = studio.revision;
    const inMobile = mode === 'preview' && mobile;
    const open = () => {
      if (saving.current || livePractice.current !== practiceKey) return;
      reviewMode('preview');
      setMobile(true);
    };
    async function reopen() {
      if (saving.current || livePractice.current !== practiceKey || checked !== practiceKey) return;
      saving.current = true;
      setBusy(true);
      setError('');
      try {
        const next = await api.getPrototypeStudio(projectId);
        if (livePractice.current !== practiceKey) return;
        if (next.projectId !== projectId || next.revision !== version) {
          setError('Cambió la versión guardada. Vuelve a cargarla y repite la prueba del formulario.');
          return;
        }
        setStudio(next);
        setReopened(practiceKey);
        setNotice('Prototipo reabierto desde el proyecto. Los campos de prueba vuelven a estar vacíos.');
      } catch (cause) {
        if (livePractice.current === practiceKey) setError(stripIpcErrorPrefix(cause, 'No se pudo volver a abrir el prototipo. Inténtalo otra vez.'));
      } finally {
        saving.current = false;
        setBusy(false);
      }
    }
    onPractice({ projectId, documentId: doc.id, frameId, mobile: inMobile, checked: checked === practiceKey,
      reopened: reopened === practiceKey, showMobile: open, reopen: () => void reopen() });
    return () => { livePractice.current = ''; onPractice(undefined); };
  }, [onPractice, practiceKey, studio, frameId, mode, mobile, checked, reopened, projectId, doc.id, api]);

  async function commit(action: 'save'|'undo'|'redo', success: string, content?: PrototypeContent, change?: string) {
    if (saving.current || !studio || blocked) throw new Error('Actualiza el estudio y vuelve a intentarlo.');
    const ref = { projectId, expectedRevision: studio.revision };
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      const next = action === 'save' ? await api.savePrototypeStudio({ ...ref, content: content! })
        : action === 'undo' ? await api.undoPrototypeStudio(ref) : await api.redoPrototypeStudio(ref);
      if (next.revision !== ref.expectedRevision) {
        setHistory({ revision: next.revision, undo: action === 'save' ? change : action === 'redo' ? redoLabel : undefined,
          redo: action === 'undo' ? undoLabel : undefined });
      }
      setStudio(next);
      setNotice(success);
      setStage(undefined);
      if (action !== 'save') { select(null); setChat(false); }
    } catch (cause) {
      const message = stripIpcErrorPrefix(cause, 'No se pudo guardar esta edición. Revisa los valores e inténtalo otra vez.');
      setError(message); throw new Error(message);
    } finally {
      saving.current = false; setBusy(false);
    }
  }
  function save(next: Prototype, focusId: string, message: string) {
    const prototypes = studio!.prototypes;
    const updated = prototypes.some(p => p.id === next.id) ? prototypes.map(p => p.id === next.id ? next : p) : [...prototypes, next];
    const operation = stage?.newPrototype ? 'crear' : stage ? 'integrar una pantalla en' : 'editar';
    return commit('save', message, { brand: studio!.brand, prototypes: updated }, `${operation} «${next.name}»`).then(() => {
      setPrototypeId(next.id);
      setScreenId(focusId);
      if (stage) { setChat(false); setMode('edit'); select(null); }
    });
  }

  function prepare(integrate: boolean) {
    try {
      if (!frame || !studio) throw new Error('Elige un marco con capas para continuar.');
      const plan = planConversion(screenFromFrame(doc, frame.id), integrate ? saved : undefined, screen?.id);
      setStage({ ...plan, revision: studio.revision, local: guided });
      setName(plan.newPrototype ? doc.name : plan.prototype.name);
      setMode('edit'); setChat(false); select(null); setError(''); setNotice('');
    } catch (cause) {
      setError(stripIpcErrorPrefix(cause, 'Comprueba las capas del marco elegido.'));
    }
  }

  if (!studio) return <div role="status" className="acp-note">{error || 'Abriendo prototipos…'}
    {error && <button className="button" type="button" onClick={() => setRetry(v => v+1)}>Reintentar</button>}</div>;
  const { brand, revision } = studio;
  const missing = !stage && saved && !loadingAssets &&
    [brand.logoPath, ...saved.screens.flatMap(s => s.elements.map(el => el.imagePath))].some(path => path && !files[path]);
  const stageReady = !blocked && !busy && (!stage?.newPrototype || !!name.trim());
  function accept(next: Prototype) {
    if (!stageReady || !screen) return Promise.reject(new Error('Los datos cambiaron. Prepara una propuesta nueva.'));
    return save(stage?.newPrototype ? { ...next, name: name.trim() } : next, screen.id,
      stage ? (stage.newPrototype ? 'Prototipo creado. Selecciona un elemento para editarlo.' : 'Pantalla integrada. Prueba los enlaces en Vista previa.')
        : 'Cambios guardados en la pantalla.');
  }
  const target = (stage || chat) && current && screen ? prototypeTarget(studio, current, screen, selected?.id ?? null,
    !!stage, !stageReady, accept) : undefined;
  if (target && stage) {
    target.initialPrompt = target.example;
    target.sendLabel = stage.newPrototype ? 'Crear con agente' : 'Integrar con agente';
    target.stamp += JSON.stringify([name, stage.links]);
  }
  const source = mode === 'code' && saved && !loadingAssets ? prototypeCode(saved, brand, files) : '';
  async function isolated() {
    if (!saved || saving.current) return;
    setError('');
    try {
      await api.openPrototypePreview({projectId, prototypeId:saved.id, expectedRevision:revision, width:mobile ? 390 : 1120});
    } catch (cause) {
      setError(stripIpcErrorPrefix(cause, 'No se pudo abrir la vista aislada.'));
    }
  }

  return <section className="prototype-workspace" aria-busy={busy} inert={busy} aria-label="Prototipos del proyecto">
    <div className="proto-toolbar">
      <button className="button" data-testid="prototype-back" type="button" disabled={busy} onClick={onBack}>Volver a la maqueta</button>
      <h2>{kit ? 'Kit de marca' : 'Prototipo'}</h2>
      {saved && !kit && <select aria-label="Prototipo del proyecto" data-testid="prototype-select" value={saved.id} disabled={!!stage || busy}
        onChange={e => { setPrototypeId(e.target.value); pickScreen(''); reviewMode('edit'); }}>
        {studio.prototypes.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>}
      <div className="proto-actions">
        <button className="button" type="button" data-testid="prototype-kit" aria-pressed={kit} disabled={busy || !!stage}
          onClick={() => { setKit(!kit); setNotice(''); setError(''); }}>
          <span className="proto-swatch" style={{ background:brand.primary }} />{kit ? 'Cerrar kit' : 'Kit de marca'}</button>
        {!kit && !stage && <>
          <button className="lienzo-action" type="button" data-testid="prototype-undo" aria-describedby="prototype-history" aria-label="Deshacer el último cambio de prototipos del proyecto" title="Deshacer el último cambio del proyecto, incluida la marca"
            disabled={busy || !studio.canUndo} onClick={() => void commit('undo', 'Cambio deshecho.').catch(() => {})}><LienzoIcon name="undo" /></button>
          <button className="lienzo-action" type="button" data-testid="prototype-redo" aria-describedby="prototype-history" aria-label="Rehacer el último cambio de prototipos del proyecto" title="Rehacer el último cambio del proyecto, incluida la marca"
            disabled={busy || !studio.canRedo} onClick={() => void commit('redo', 'Cambio recuperado.').catch(() => {})}><LienzoIcon name="redo" /></button>
        </>}
      </div>
    </div>
    {error && <div role="alert" className="status-banner is-error">{error} <button className="button" type="button" onClick={() => {
      setError(''); setRetry(v => v+1); setStage(undefined);
    }}>Volver a cargar</button></div>}
    {!kit && !stage && <p id="prototype-history" className="lienzo-notice">
      Deshacer y rehacer abarcan la marca y todos los prototipos del proyecto.
      {studio.canUndo && undoLabel && <> Último cambio · {undoLabel}.</>}
      {studio.canRedo && redoLabel && <> Puedes rehacer la acción de {redoLabel}.</>}
    </p>}
    {notice && <p role="status" aria-live={announce ? 'polite' : 'off'} className="lienzo-notice">{notice}</p>}
    {missing && <p className="acp-warning">Falta una imagen o cambió su contenido. Se conserva la referencia original. Puedes seguir editando.</p>}
    {kit ? <>
      <PrototypeBrand projectId={projectId} brand={brand} busy={busy} onSave={async next => {
        await commit('save','Kit guardado para todos los prototipos del proyecto.', { brand:next, prototypes:studio.prototypes }, 'actualizar el kit de marca del proyecto');
        setKit(false);
      }} />
    </> : <>
      {!stage && <div className="proto-origin">
        <label>Marco de origen
          <select data-testid="prototype-frame" value={frame?.id ?? ''} disabled={busy} onChange={e=>{ setChosen(e.target.value); setError(''); }}>
            {!frame && <option disabled value="">Elige un marco</option>}
            {doc.frames.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select>
        </label>
        {saved && (existing ? <button type="button" className="button" data-testid="prototype-existing" onClick={() => {
          pickScreen(existing.id); reviewMode('edit'); setNotice('Este marco ya está integrado. Puedes editar la pantalla existente.');
        }}>Editar pantalla existente</button> :
          <button type="button" className="button primary" disabled={!frame || busy} data-testid="prototype-integrate"
            onClick={() => prepare(true)}>Integrar en prototipo existente</button>)}
        <button type="button" className={'button' + (saved ? '' : ' primary')} disabled={!frame || busy}
          data-testid="prototype-create" onClick={() => prepare(false)}>{saved ? 'Crear otro prototipo' : 'Crear prototipo'}</button>
        <span className="proto-version">Marca · {brand.name} · Versión {revision}</span>
      </div>}
      {!current && <div className="proto-start">
        <h3>Convierte tu maqueta en una pantalla interactiva</h3>
        <p>Elige un marco con capas y pulsa Crear prototipo. Puedes usar la marca actual y revisar el diseño antes de guardarlo.</p>
        <p>Para probar el recorrido completo, inserta la maqueta de Acceso y después integra la de Panel.</p>
      </div>}
      {stage && <section className="proto-plan" aria-label="Revisar conversión">
        {stage.newPrototype && <label>Nombre del prototipo<input data-testid="prototype-name" value={name} maxLength={120} onChange={e => setName(e.target.value)} /></label>}
        <div><strong>{stage.newPrototype ? 'Nueva pantalla' : 'Añadir pantalla'} · {stage.screen.name}</strong>
          <p>{stage.screen.elements.length} elementos · {brand.name}. La maqueta original se conserva.</p>
          {stage.links.map(line => <p key={line}>{line}</p>)}
          {!stage.newPrototype && !stage.links.length && <p>Los enlaces actuales se conservan. Elige un botón para asignar el destino tras la integración.</p>}
          {blocked && <p role="alert">La selección cambió. Cancela y vuelve a preparar la propuesta.</p>}
        </div>
        <div className="proto-actions">
          <button type="button" data-testid="prototype-local" className="button" disabled={!stageReady}
            onClick={() => void accept(stage.prototype).catch(() => {})}>Guardar diseño local</button>
          <button type="button" className="button" disabled={busy} onClick={() => { setStage(undefined); setError(''); }}>Cancelar</button>
        </div>
      </section>}
      {current && screen && <>
        {!stage && <div className="proto-toolbar proto-tools">
          <label className="proto-screen">Pantalla<select aria-label="Pantalla" data-testid="prototype-screen" value={screen.id} disabled={busy}
            onChange={e => pickScreen(e.target.value)}>
            {current.screens.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></label>
          <div role="group" className="proto-switch" aria-label="Modo del prototipo">
            {([['edit','Editar'],['preview','Vista previa'],['code','Código del prototipo']] as const).map(([key,title]) =>
              <button key={key} type="button" data-testid={'prototype-'+key} className="lienzo-action" aria-pressed={mode===key}
                onClick={() => reviewMode(key)}>{title}</button>)}
          </div>
          {mode==='edit' && <button className="button" type="button" data-testid="prototype-chat" aria-pressed={chat}
            onClick={() => setChat(!chat)}><ActionIcon name="chat" />Chat de LIENZO</button>}
          <div className="proto-actions">
            <div className="proto-switch" role="group" aria-label="Ancho de prototipo">
              <button className="lienzo-action" type="button" data-testid="prototype-desktop" aria-pressed={!mobile}
                onClick={() => setMobile(false)}>Escritorio</button>
              <button className="lienzo-action" type="button" data-testid="prototype-mobile" aria-pressed={mobile}
                onClick={() => setMobile(true)}>Móvil</button>
            </div>
            <button type="button" className="button" data-testid="prototype-window" disabled={busy}
              onClick={() => void isolated()}>Abrir vista aislada</button>
          </div>
        </div>}
        {mode === 'code' && !stage ? <div className="proto-code">
          <div className="proto-toolbar">
            <strong>index.html · Versión {revision}</strong>
            <button className="button" type="button" disabled={!source} onClick={async () => {
              try { await navigator.clipboard.writeText(source); setNotice('Código copiado.'); }
              catch { setError('Selecciona el código y cópialo con Ctrl + C.'); }
            }}>Copiar código</button>
          </div>
          <pre data-testid="prototype-source" tabIndex={0}>{source}</pre>
        </div> : <div className={'proto-body' + (mode==='preview' && !stage ? ' playing' : '')}>
          <div className="proto-stage">
            <PrototypeSurface key={reopened} prototype={current} brand={brand} screenId={screen.id} readOnly={!!stage}
              onEmptyLogin={() => { if (practiceKey && mobile && mode === 'preview') setChecked(practiceKey); }}
              onNavigate={pickScreen} editing={mode==='edit' && !stage} selectedId={selected?.id ?? null} onSelect={id => {
                select(id); setNotice('');
              }} assets={files} mobile={mobile} />
            {stage && <details className="proto-reading">
              <summary>Leer los elementos y sus destinos</summary>
              <ol>{screen.elements.map(element => {
                const destination = current.screens.find(item => item.id === element.targetId);
                return <li key={element.id}><strong>{roles[element.kind]}</strong> · {element.text || 'Sin texto'}
                  {element.kind === 'button' && (destination ? ` · Abre «${destination.name}»` : ' · Sin enlace')}
                  {['email','password','input'].includes(element.kind) && (element.required ? ' · Obligatorio' : ' · Opcional')}
                </li>;
              })}</ol>
            </details>}
            <p className="acp-note">{stage ? 'Propuesta estática. Al guardarla se verifican las imágenes y se habilita la navegación.'
              : mode === 'preview' ? 'Prueba los enlaces con datos ficticios. El formulario valida los campos en este equipo.'
              : 'Selecciona un elemento aquí o en la lista para ajustar sus propiedades.'}</p>
          </div>
          {target ? <div data-open="true" className="studio-chat proto-chat">
            <h3>{stage ? 'Conversión con agente' : 'Editar con el agente'}</h3>
            <p className="acp-note">{selected ? selected.text : screen.name} · {brand.name}</p>
            {stage?.local && !chat ? <>
              <p>La práctica se guarda en tu equipo. Si prefieres trabajar con un agente, puedes consultar los modelos disponibles y revisar el envío.</p>
              <button type="button" className="button" data-testid="prototype-enable-agent" onClick={() => setChat(true)}>
                Consultar modelos para esta propuesta
              </button>
            </> : <ChatSession active={active} projectId={projectId} studio={target} />}
          </div> : mode === 'edit' && <PrototypeInspector key={JSON.stringify([revision,screen.id,selected?.id])}
            projectId={projectId} revision={revision} prototype={current} screen={screen} element={selected} select={select} busy={busy} save={accept} />}
        </div>}
      </>}
    </>}
  </section>;
}

const roles = { text:'Texto', heading:'Título', button:'Botón', email:'Correo', password:'Contraseña', input:'Campo',
  shape:'Forma', card:'Tarjeta', image:'Imagen' };

const unsaved = new Map<string, Draft>();

function PrototypeInspector({ projectId, revision, prototype, screen, element, select, busy, save }: {
  projectId:string; revision:number;
  prototype:Prototype; screen:ProtoScreen; element?:ProtoElement; select:(id:string|null)=>void;
  busy:boolean; save:(next:Prototype)=>Promise<void>;
}) {
  const key = JSON.stringify([projectId, prototype.id, screen.id, element?.id]);
  const base: Values = element ?? { title:screen.name, startId:prototype.startId, label:prototype.name };
  const [initial] = useState(() => {
    const previous = unsaved.get(key);
    return { previous, ...rebase(base, previous) };
  });
  const [review, setReview] = useState(!!initial.previous && (initial.previous.revision !== revision ||
    initial.conflicts.length > 0) && Object.keys(edited(base, initial.values)).length > 0);
  const [values, setValues] = useState(initial.values);
  const [conflicts, setConflicts] = useState(initial.conflicts);
  const title = values.title ?? screen.name;
  const label = values.label ?? prototype.name;
  const first = (values.startId ?? prototype.startId) === screen.id;
  const draft = element ? { ...element, ...values } : undefined;
  const dirty = Object.keys(edited(base,values)).length > 0;
  useEffect(() => {
    if (!dirty) { unsaved.delete(key); return; }
    // Until the decision, keep the old comparison so leaving and returning cannot silently accept it.
    if (review) return;
    unsaved.set(key, { revision, base, changes:edited(base,values) });
    if (unsaved.size > 100) unsaved.delete(unsaved.keys().next().value!);
  }, [dirty, key, revision, values, review, base]);

  function discard() {
    unsaved.delete(key);
    setValues(base); setReview(false); setConflicts([]);
  }
  function patch(value: Values) {
    if (busy || review) return;
    setValues(current => ({...current,...value}));
  }
  function resolve(field:Field, useDraft:boolean) {
    if (!useDraft) {
      const next = { ...values, [field]:base[field] };
      if (field === 'kind' || (field === 'targetId' && base.targetId) || (field === 'required' && base.required)) {
        next.kind = base.kind;
        next.targetId = base.targetId;
        next.required = base.required;
      }
      setValues(next);
      if (!Object.keys(edited(base, next)).length) setReview(false);
    }
    setConflicts(fields=>fields.filter(item=>item!==field));
  }
  function displayValue(field:Field, value:Values[Field]) {
    if (value === undefined) return 'Sin asignar';
    if (field === 'startId' || field === 'targetId') return prototype.screens.find(item => item.id === value)?.name ?? 'Pantalla no disponible';
    if (typeof value === 'boolean') return value ? 'Sí' : 'No';
    if (field === 'kind') return roles[value as ProtoElement['kind']];
    return String(value);
  }
  function describe(field:Field, source:Values) {
    const value = displayValue(field,source[field]);
    if (field !== 'kind') return value;
    if (source.kind === 'button') return value + ' → ' + displayValue('targetId',source.targetId);
    if (source.kind && ['input','email','password'].includes(source.kind)) {
      return value + (source.required ? ' · obligatorio' : ' · opcional');
    }
    return value;
  }
  function commit() {
    if (busy || review || conflicts.length || !dirty) return;
    const next = draft && { ...draft };
    if (next) {
      if (!next.targetId || next.kind !== 'button') delete next.targetId;
      if (!['input','email','password'].includes(next.kind)) delete next.required;
    }
    const page = { ...(next ? withElement(screen, next) : screen), name: title.trim() };
    void save({ ...withScreen(prototype, page), name: label.trim(), startId: first ? screen.id : prototype.startId })
      .then(() => { unsaved.delete(key); }).catch(() => {});
  }
  return <aside className="proto-inspector" aria-label="Editar pantalla">
    <h3>Propiedades</h3>
    <label>Elemento<select data-testid="prototype-element" disabled={busy} value={element?.id ?? ''} onChange={e=>select(e.target.value || null)}>
      <option value="">Pantalla completa</option>
      {screen.elements.map((el,i) => <option key={el.id} value={el.id}>{i+1}. {roles[el.kind]} · {el.text}</option>)}
    </select></label>
    <fieldset disabled={review || busy} className="proto-fields">
    {draft ? <>
      {draft.kind !== 'image' && draft.kind !== 'shape' && <>
        <label>Función<select value={draft.kind} onChange={e => patch({kind:e.target.value as ProtoElement['kind']})}>
          {(['heading','text','card','button','input','email','password'] as const).map(value => <option key={value} value={value}>{roles[value]}</option>)}
        </select></label>
        <label>Texto<textarea data-testid="prototype-text" rows={3} maxLength={2000} value={draft.text} onChange={e => patch({text:e.target.value})}/></label>
        {draft.kind === 'button' && <label>Ir a<select data-testid="prototype-link" value={draft.targetId ?? ''} onChange={e=>patch({targetId:e.target.value})}>
          <option value="">Sin enlace</option>
          {prototype.screens.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
        </select></label>}
        {['input','email','password'].includes(draft.kind) && <label className="proto-check"><input type="checkbox"
          checked={!!draft.required} onChange={e=>patch({required:e.target.checked})}/>Obligatorio</label>}
        <label>Tamaño de letra<input type="number" placeholder="Del kit de marca" min={10} max={120} value={draft.fontSize ?? ''}
          onChange={e => patch({fontSize:e.target.value ? Number(e.target.value) : undefined})} /></label>
      </>}
      {draft.kind !== 'image' && <div className="proto-colors">
        {(['color','fill'] as const).map(key => <label key={key}>{key==='color' ? 'Texto' : 'Fondo'}
          <input type="color" value={draft[key] ?? (key==='color'?'#192332':'#ffffff')} onChange={e=>patch({[key]:e.target.value})} /></label>)}
        <button className="button" type="button" onClick={()=>patch({color:undefined,fill:undefined,fontSize:undefined})}>Usar marca</button>
      </div>}
      {screen.kind === 'custom' && <div className="proto-coordinates">
        {([['x','X'],['y','Y'],['width','Ancho'],['height','Alto']] as const).map(([key,caption]) => <label key={key}>{caption} %
          <input type="number" min={0} max={100} value={draft[key] ?? ''} onChange={e => patch({[key]:Number(e.target.value)})} /></label>)}
      </div>}
    </> : <>
      <label>Nombre del prototipo<input maxLength={120} value={label} onChange={e=>patch({ label:e.target.value })}/></label>
      <label>Nombre de pantalla<input maxLength={120} value={title} onChange={e=>patch({ title:e.target.value })}/></label>
      <label className="proto-check"><input type="checkbox" disabled={prototype.startId===screen.id} checked={first}
        onChange={e=>patch({ startId:e.target.checked ? screen.id : prototype.startId })}/>Pantalla inicial</label>
      <h4>Conexiones</h4>
      {screen.elements.filter(item=>item.kind==='button').map(button=><button key={button.id} type="button"
        className="button" onClick={()=>select(button.id)}>{button.text} → {prototype.screens.find(s=>s.id===button.targetId)?.name ?? 'Sin enlace'}</button>)}
    </>}
    </fieldset>
    <button type="button" className="button primary" data-testid="prototype-apply" onClick={commit}
      disabled={busy || review || !dirty || !title.trim() || !label.trim()}>Guardar cambios</button>
    {dirty && <>
      {review && <div role="alert" className="proto-conflict">
        <strong>Hay una versión más reciente.</strong>
        {conflicts.map(field => <div key={field}>
          <strong>{fieldNames[field]}</strong>
          <p>Guardado · {describe(field, base)}</p>
          <p>Borrador · {describe(field, values)}</p>
          <button type="button" className="button" data-testid={'prototype-current-'+field} onClick={()=>resolve(field,false)}>Usar valor guardado</button>
          <button type="button" className="button" data-testid={'prototype-draft-'+field} onClick={()=>resolve(field,true)}>Usar mi cambio</button>
        </div>)}
        {!conflicts.length && <><p>Solo se aplicarán tus cambios. Se respetan las demás propiedades guardadas.</p>
          <button type="button" className="button" data-testid="prototype-keep" onClick={()=>setReview(false)}>Conservar mi borrador</button></>}
      </div>}
      <button type="button" className="button" disabled={busy} onClick={discard}>Descartar borrador</button>
      <p className="acp-note">Borrador disponible durante esta sesión.</p>
    </>}
  </aside>;
}
