import type {FreeDoc} from '../../../../../packages/core/src/lienzo-11-free.ts';
import { useRef, useState } from 'react';
import type { BrandKit } from '../../../../../packages/contracts/src/lienzo-prototype.ts';
import type { Copy11 } from '../../../../../packages/core/src/lienzo-11-copy.ts';
import { colors, defaults, fontOptions, type Palette } from '../../../../../packages/core/src/lienzo-11-design.ts';
import {
  combine11, example11, inventory11, label11, readVariables11, type Choice11, type Imported11,
} from '../../../../../packages/core/src/lienzo-11-variables.ts';
import { context, Learn, Modal11 } from './panels.tsx';
import type { Function11 } from './guidance.ts';
import type { Operation } from './professional.tsx';
import './variables.css';

type Props = {
  document11?: FreeDoc;
  data: Copy11; brand: BrandKit; assets: Record<string,string>;
  review: (op: Operation) => void; guide: (k: Function11) => void; close: () => void;
};
type Resource = ReturnType<typeof inventory11>[number] & { alt: string; decorative: boolean };
function localFonts() {
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return [];
  const width = (name: string) => {
    ctx.font = '48px ' + name;
    return ctx.measureText('Viajes Ágil iW42').width;
  };
  return fontOptions.filter(font => ['serif', 'monospace'].some(base =>
    width('"' + font + '", ' + base) !== width(base)));
}
function downloadJson(filename: string, data: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], {type:'application/json'}));
  a.download = filename;
  document.body.append(a);
  try { a.click(); } finally { a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); }
}
function resourcesOf(data: Copy11, brand: BrandKit, assets: Record<string,string>) {
  const present = (path?: string) => !!path && Object.hasOwn(assets, path) && !!assets[path];
  const list = data.prototype.screens.flatMap(s => s.elements.filter(el => el.kind === 'image')
    .map(el => s.name + ' · ' + (present(el.imagePath) ? el.text.trim() || 'Falta descripción' : 'Falta imagen')));
  if (brand.logoPath) list.unshift('Logo · ' + (present(brand.logoPath) ? 'Decorativo junto a ' + brand.name : 'Falta imagen'));
  return list;
}

export function VariablesPanel({ data, document11, brand, assets, review, guide, close }: Props) {
  const available = document11 ? document11.pages.flatMap(p => p.layers.filter(l => l.kind==='image').map(l =>
    p.name+' · '+(l.src?l.text.trim()||'Falta descripción':'Falta imagen')+(l.hidden?' · Oculta':''))) : resourcesOf(data,brand,assets);
  const current = data.design ?? defaults(brand);
  const [loaded, setLoaded] = useState<Imported11>();
  const [choice, decide] = useState<Choice11>();
  const [busy, wait] = useState(false);
  const [error, warn] = useState('');
  const [resources, showResources] = useState(false);
  const [rows, inventory] = useState<Resource[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const plan = loaded && combine11(current, data.library, loaded, choice);
  const library = plan?.library ?? data.library;
  const shown = plan?.design ?? current;
  const repeat = !!plan && !plan.changes.length && data.library?.sha256 === plan.library.sha256;
  const missing = rows.filter(r => r.visual && !r.alt.trim() && !r.decorative).length;
  const problem = (e: unknown) => warn(e instanceof Error ? e.message : 'No se pudo leer la selección.');
  async function load(source: File | string) {
    wait(true); warn(''); decide(undefined); setLoaded(undefined);
    try {
      if (typeof source !== 'string' && source.size > 131072) throw Error('Usa un JSON de hasta 128 KiB.');
      const text = typeof source === 'string' ? source :
        new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(await source.arrayBuffer());
      setLoaded(await readVariables11(text, current, localFonts()));
    } catch (e) { problem(e); } finally { wait(false); }
  }
  function compare() {
    if (!plan || plan.error || repeat) return;
    const after = {...data, design:plan.design, library:plan.library};
    const detail = [
      'JSON local · ' + plan.library.schema + ' · SHA-256 ' + plan.library.sha256.slice(0,12),
      ...plan.changes, ...plan.warnings,
    ];
    if (plan.retained.length) detail.push('Se conserva tu edición en ' + plan.retained.join(', '));
    if (plan.conflicts.length) detail.push(choice === 'file' ? 'Conflictos resueltos con el archivo' : 'Se conservan tus cambios en conflicto');
    review({ after, topic:'importDesign', title:'Importar estilos', detail });
  }
  function saveInventory() {
    const files = rows.map(({name, size, kind, visual, decorative, alt}) => ({
      name, size, kind, ...(visual ? {decorative, alt:decorative ? '' : alt.trim()} : {}),
    }));
    downloadJson('Inventario-LIENZO.json', JSON.stringify({schema:'lienzo-inventario/1', missing, files}, null, 2));
  }
  function changeRow(index: number, patch: Partial<Resource>) {
    inventory(values => values.map((r, i) => i === index ? {...r, ...patch} : r));
  }
  return <Modal11 title="Importar estilos" topic="importDesign" close={close} busy={busy}>
    <div className="le-modal-body lv-panel">
      <div className="le-row">
        <nav className="le-buttons" aria-label="Contenido de la biblioteca">
          <button aria-pressed={!resources} disabled={busy} onClick={() => { showResources(false); warn(''); }}>Variables</button>
          <button {...context('resources')} aria-pressed={resources} disabled={busy}
            onClick={() => { showResources(true); warn(''); }}>Recursos</button>
        </nav>
        <Learn topic={resources ? 'resources' : 'importDesign'} guide={guide}/>
      </div>
      {error && <p role="alert">{error}</p>}
      {resources ? <section {...context('resources')}>
        <h3>Recursos en la copia</h3>
        {!available.length&&<p>Aún no hay imágenes en el documento.</p>}
        <ul>{available.map((line,i) => <li key={i}>{line}</li>)}</ul>
        <h3>Revisar una carpeta</h3>
        <p>Se leen nombres y tamaños de hasta 256 archivos. Para conservar las descripciones, descarga el inventario antes de cerrar o elegir otra carpeta.</p>
        <input type="file" ref={folder} multiple hidden {...{webkitdirectory:''}} aria-label="Carpeta de recursos"
          onChange={e => {
            const list = e.currentTarget.files;
            if (!list?.length) return;
            warn(''); inventory([]);
            try {
              if (list.length > 256) throw Error('Elige una carpeta de hasta 256 archivos.');
              inventory(inventory11(Array.from(list)).map(r => ({...r, alt:'', decorative:false})));
            } catch (cause) { problem(cause); } finally { e.currentTarget.value = ''; }
          }}/>
        <button className="le-secondary" onClick={() => folder.current?.click()}>Inventariar carpeta</button>
        {!!rows.length && <>
          <div className="le-row">
            <p aria-live="polite">{rows.length} archivos · {missing} sin alternativa</p>
            <button className="le-action" onClick={saveInventory}>Descargar inventario</button>
          </div>
          <small>El JSON incluye nombres, tamaños, categorías y descripciones. Se guarda aparte de tu proyecto, sin rutas ni archivos adjuntos.</small>
        </>}
        {rows.map((r,i) => <div key={i} className="lv-resource">
          <b>{r.name}</b><small>{r.kind} · {r.size.toLocaleString('es-MX')} bytes</small>
          {r.visual && <>
            <label><input type="checkbox" checked={r.decorative} onChange={e => changeRow(i,{decorative:e.target.checked})}/>Decorativo</label>
            <label>Texto alternativo<input aria-label={'Texto alternativo de ' + r.name} type="text" maxLength={160}
              value={r.alt} disabled={r.decorative} onChange={e => changeRow(i,{alt:e.target.value})}/></label>
          </>}
        </div>)}
      </section> : <>
        <section {...context('importDesign')}>
          <h3>Variables de marca</h3>
          <p>Elige un JSON de LIENZO con los temas claro y oscuro. Revisa las diferencias antes de aplicar.</p>
          <input type="file" hidden ref={input} accept=".json,application/json" aria-label="Archivo de variables"
            onChange={e => {const f = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (f) void load(f);}}/>
          <div className="le-buttons">
            <button className="le-action" disabled={busy} onClick={() => input.current?.click()}>Elegir JSON</button>
            <button className="le-secondary" disabled={busy} onClick={() => void load(example11())}>Usar ejemplo</button>
            <button onClick={() => downloadJson('Ejemplo-variables-LIENZO.json', example11())}>Descargar ejemplo</button>
            {data.library && <button disabled={busy} onClick={() => void load(example11(true))}>Probar segunda versión</button>}
          </div>
          {busy && <p role="status">Leyendo estilos…</p>}
        </section>
        {library && <section {...context('aliases')}>
          <div className="le-row"><h3>{plan ? 'Vista previa' : 'Biblioteca actual'}</h3><Learn topic="aliases" guide={guide}/></div>
          <small title={library.sha256}>JSON local · {library.schema} · SHA-256 {library.sha256.slice(0,12)}</small>
          <div className="lv-palettes">
            {(['light','dark'] as const).map(mode => <div key={mode}>
              <b>{mode === 'light' ? 'Claro' : 'Oscuro'}{mode === shown.mode ? ' · activo' : ''}</b>
              {(Object.keys(colors) as (keyof Palette)[]).map(key => {
                const target = library.aliases[mode + '.' + key];
                return <div className="lv-color" key={key}><i style={{backgroundColor:shown[mode][key]}}/>
                  <span>{colors[key]} <small>{shown[mode][key]}</small>
                    {target && <small>Alias de {label11(target)}</small>}
                  </span></div>;
              })}
            </div>)}
          </div>
          <p>Cuerpo · {shown.font} · Títulos · {shown.headingFont} · Radio · {shown.radius} px</p>
          {plan?.warnings.map(line => <p key={line} className="lv-notice">{line}</p>)}
        </section>}
        {plan && <section {...context('conflicts')}>
          <div className="le-row"><h3>{plan.conflicts.length ? 'Cambios en conflicto' : 'Cambios de estilo'}</h3>
            <Learn topic="conflicts" guide={guide}/></div>
          {!!plan.conflicts.length && <>
            <p>Tu valor / valor del archivo</p>
            <ul>{plan.conflicts.map(c => <li key={c}>{c}</li>)}</ul>
            <div className="le-buttons">
              <button aria-pressed={choice === 'local'} onClick={() => decide('local')}>Conservar mis cambios</button>
              <button aria-pressed={choice === 'file'} onClick={() => decide('file')}>Usar cambios del archivo</button>
            </div>
          </>}
          {!!plan.retained.length && <p>Se conserva tu edición en {plan.retained.join(', ')}.</p>}
          <p aria-live="polite">{plan.error || (repeat ? 'Este archivo ya está aplicado.' :
            plan.changes.length ? 'Propiedades por cambiar · ' + plan.changes.length : 'Solo se actualizará el registro del origen.')}</p>
          <button className="le-action" disabled={!!plan.error || repeat} onClick={compare}>Revisar importación</button>
        </section>}
      </>}
    </div>
  </Modal11>;
}
