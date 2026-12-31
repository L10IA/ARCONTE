import { useEffect, useRef, useState, type FormEvent } from 'react';
import { extensionError } from '../../ui/local-extension-scope.tsx';
import { isPublicDescription, type ForgeChatRenderer } from './ForgeAcquisitionSection.tsx';
import { installSkill, type SkillDraft } from './forge-skill.ts';
import { useForgeProjectState } from './use-forge-project-state.ts';

const blank: SkillDraft = { name: '', description: '', instructions: '' };
const labels = { name: 'Nombre', description: 'Para qué sirve', instructions: 'Instrucciones' };
const parts = Object.keys(labels) as (keyof SkillDraft)[];
const limits = { name: 160, description: 800, instructions: 40_000 };

/** Siempre montada: una instalación en curso conserva su resultado aunque se mire otro proyecto. */
export function ForgeMaker({ active, open, byHand, projectId, projectName, need, renderChat, close, onUseInChat }: {
  active: boolean; open: boolean; byHand: boolean;
  projectId: string; projectName: string; need: string;
  renderChat?: ForgeChatRenderer;
  close: () => void;
  onUseInChat?: (projectId: string, command: string) => void;
}) {
  const [draft, setDraft] = useForgeProjectState(projectId, blank);
  /** Lo que se rellenó solo. Si la persona lo cambió, ya no se toca. */
  const [seed, setSeed] = useForgeProjectState(projectId, '');
  const [saved, setSaved] = useForgeProjectState(projectId, '');
  const [ready, setReady] = useForgeProjectState<{ name: string; command: string } | null>(projectId, null);
  const [error, setError] = useForgeProjectState(projectId, '');
  const [busy, setBusy] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const done = !!ready;
  useEffect(() => { if (active && open) title.current?.focus(); }, [active, open, done]);
  useEffect(() => {
    if (!open) { setReady(null); return; }
    if (draft.name || draft.instructions || draft.description !== seed || !need) return;
    setDraft({ ...blank, description: need });
    setSeed(need);
    // Solo al abrirla: escribir en los campos no debe volver a rellenarlos.
  }, [open, projectId]);
  const valid = parts.every(part => draft[part].trim());

  function clear() {
    setDraft(blank);
    setSeed('');
    setSaved('');
    setError('');
  }
  async function install(event: FormEvent) {
    event.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError('');
    let stored = saved;
    try {
      const command = await installSkill(window.arconte, projectId, draft, saved, id => { stored = id; setSaved(id); });
      clear();
      setReady({ name: draft.name.trim(), command });
    } catch (cause) {
      setError(extensionError(cause, 'No se pudo confirmar la instalación. Revisa la biblioteca antes de repetirla.'));
    } finally {
      setBusy(false);
      if (stored) window.dispatchEvent(new Event('arconte:local-extensions-changed'));
    }
  }

  if (!open || !projectId) return null;
  if (ready) return <section className="fs-step" data-testid="forge-ready" aria-labelledby="forge-maker-title">
    <h2 id="forge-maker-title" ref={title} tabIndex={-1}><bdi>{ready.name}</bdi> ya se puede usar</h2>
    <p>La tienen tus agentes en el chat de <bdi>{projectName}</bdi>. Llámala con <code translate="no">/{ready.command}</code></p>
    <div className="fs-actions">
      {onUseInChat && <button type="button" className="button primary" data-testid="forge-use-in-chat"
        onClick={() => { close(); onUseInChat(projectId, ready.command); }}>Usar en el chat</button>}
      <button type="button" className="button" onClick={close}>Crear otra</button>
    </div>
  </section>;

  // Lo que parezca una ruta, código o un dato de acceso no llega al chat, igual que en la ficha de adaptación.
  const fields = Object.fromEntries(parts.filter(part => isPublicDescription(draft[part])).map(part => [labels[part], draft[part]]));
  const shareable = isPublicDescription(need);
  function apply(changes: Record<string, string>) {
    const patch: Partial<SkillDraft> = {};
    for (const part of parts) {
      const value = changes[labels[part]];
      if (value === undefined) continue;
      if (!isPublicDescription(value)) throw new Error('Usa solo descripciones sin rutas, credenciales ni código.');
      if (value.length > limits[part]) throw new Error(`${labels[part]} admite hasta ${limits[part]} caracteres.`);
      // El nombre y la descripción van en una sola línea.
      patch[part] = part === 'instructions' ? value : value.replace(/\s+/g, ' ').trim();
    }
    setDraft(current => ({ ...current, ...patch }));
  }
  const locked = busy || !!saved;
  const field = (part: keyof SkillDraft, example: string) => {
    const props = { value: draft[part], maxLength: limits[part], readOnly: locked, required: true, placeholder: example,
      'data-testid': 'forge-maker-' + part, autoComplete: 'off',
      onChange: (event: { target: { value: string } }) => { const { value } = event.target; setDraft(current => ({ ...current, [part]: value })); } };
    return <label>{labels[part]}{part === 'instructions' ? <textarea rows={8} {...props}/> : <input {...props}/>}</label>;
  };
  const helper = !saved && <div key="agent">
    {!shareable && <p>Quita rutas, direcciones y datos de acceso de lo que pediste para que un agente pueda redactarla.</p>}
    {renderChat?.({ projectId, title: 'Nueva herramienta', fields, apply, busy, need: shareable ? need : '', open: !byHand })}
  </div>;
  return <section className="fs-step fs-maker" data-testid="forge-maker" aria-labelledby="forge-maker-title">
    <h2 id="forge-maker-title" ref={title} tabIndex={-1}>Tu nueva herramienta</h2>
    <p>Son instrucciones que tus agentes siguen cuando la llamas desde el chat de <bdi>{projectName}</bdi>.</p>
    <div className="fs-maker-desk">
      {!byHand && helper}
      <form key="fields" onSubmit={event => void install(event)}>
        {field('name', 'Resumen de reunión')}
        {field('description', 'Convierte unas notas en acuerdos.')}
        {field('instructions', 'Enumera los acuerdos, los responsables y las fechas. Indica qué datos faltan.')}
        {error && <p className="form-error" role="alert">{error}</p>}
        <p>{saved ? 'Ya está guardada en tu biblioteca. Solo falta activarla.'
          : 'Un agente la revisa antes de instalarla y tú decides. La revisión gasta algo de tu cuota. No escribas datos privados.'}</p>
        <div className="fs-actions">
          <button type="submit" className="button primary" data-testid="forge-install" disabled={!valid || busy}>
            {busy ? 'Revisando…' : saved ? 'Activar' : 'Revisar e instalar'}</button>
          <button type="button" className="button" disabled={busy} onClick={close}>Cerrar</button>
          {(saved || parts.some(part => draft[part])) &&
            <button type="button" className="button" disabled={busy} onClick={clear}>Empezar de cero</button>}
        </div>
      </form>
      {byHand && helper}
    </div>
  </section>;
}
