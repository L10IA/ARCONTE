import { useId, useRef, useState } from 'react';
import { ActionIcon } from './ui/icons.tsx';
import './conversation.css';
import { validateFormAnswers, type ConversationForm as FormSchema, type FormAnswers, type FormValue } from '../../../../packages/contracts/src/conversation-form.ts';

export interface FormContext {
  composeOnly?: boolean;
  deferred?: boolean;
  onDefer?: (deferred: boolean) => void;
  active: boolean; blockedReason: string; streaming: boolean;
  forms: FormSchema[];
  answered: Set<string>;
  drafts: Record<string, FormAnswers>;
  change: (formId: string, answers: FormAnswers) => void;
  submit: (formId: string, answers: FormAnswers) => Promise<void>;
}
export function ConversationForm({ form, context }: { form: FormSchema; context: FormContext }) {
  const prefix = useId();
  const node = useRef<HTMLFormElement>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [paused, setPaused] = useState(false);
  const deferred = context.deferred ?? paused;
  const setDeferred = context.onDefer ?? setPaused;
  const resume = useRef<HTMLButtonElement>(null);
  const composing = context.composeOnly === true;
  const answers = context.drafts[form.id] ?? { values: {}, comment: '' };
  const answered = context.answered.has(form.id);
  const inactive = !context.active || answered;
  const editable = !inactive && !deferred;
  function change(id: string, value: FormValue) {
    context.change(form.id, { ...answers, values: { ...answers.values, [id]: value } });
    setErrors(current => ({ ...current, [id]: '', _form: '' }));
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (submitting || !editable || context.blockedReason) return;
    const result = validateFormAnswers(form, answers);
    setErrors(result.errors);
    if (Object.keys(result.errors).length) {
      requestAnimationFrame(() => node.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()); return;
    }
    setSubmitting(true);
    try { await context.submit(form.id, result.answers); }
    catch (error) { setErrors({ _form: error instanceof Error ? error.message : String(error) }); }
    finally { setSubmitting(false); }
  }
  return <section className="conversation-form" data-state={inactive ? 'closed' : deferred ? 'deferred' : 'active'} aria-labelledby={`${prefix}-title`}>
    <div className="form-intro">
      <div className="question-source"><ActionIcon name={answered ? 'check' : 'chat'} size={18} />
        {answered ? 'Pregunta respondida' : 'Pregunta del agente'}
      </div>
      <h3 id={`${prefix}-title`}>{form.title}</h3>
      {editable && form.description && <p>{form.description}</p>}
    </div>
    {answered ? <p className="form-status">Tu respuesta está registrada en el historial. El estado de la tarea indica si el agente pudo continuar.</p>
      : inactive ? <p className="form-status">Esta pregunta ya no está activa. Consulta la última respuesta del agente.</p>
      : deferred ? <button type="button" ref={resume} className="button" onClick={() => {
        setDeferred(false);
        requestAnimationFrame(() => node.current?.querySelector<HTMLElement>('input, select, textarea')?.focus());
      }}><ActionIcon name="undo" />Retomar respuesta</button>
      : <form ref={node} onSubmit={event => void submit(event)} noValidate>
        <div className="conversation-form-grid">{form.fields.map(field => {
          const value = answers.values[field.id];
          const fieldId = `${prefix}-${field.id}`;
          const error = errors[field.id];
          const common = { id: fieldId, 'aria-invalid': !!error, 'aria-required': field.type === 'multiple' || (field.type === 'single' && form.allowFreeText) ? undefined : field.required, 'aria-describedby': [field.description && fieldId + '-hint', error && fieldId + '-error'].filter(Boolean).join(' ') || undefined, disabled: submitting };
          const alternative = form.allowFreeText && (field.type === 'single' || field.type === 'multiple');
          const hint = field.type === 'multiple' ? 'Elige una o varias' : 'Elige una';
          const label = <><span>{field.label}</span><small>{field.required
            ? alternative ? hint + ' o escribe tu respuesta' : field.type === 'multiple' ? hint : 'Obligatorio'
            : 'Opcional'}</small></>;
          return <div className={`conversation-form-field field-${field.type}`} key={field.id}>
            {['single', 'multiple'].includes(field.type) ? <fieldset disabled={submitting}><legend>{label}</legend><div className="conversation-options">{field.options!.map((option, i) => <label className="conversation-option" key={option.id}>
              <input {...common} id={i ? `${fieldId}-${i}` : fieldId} name={fieldId} type={field.type === 'single' ? 'radio' : 'checkbox'} value={option.id}
                checked={field.type === 'single' ? value === option.id : Array.isArray(value) && value.includes(option.id)}
                onChange={event => change(field.id, field.type === 'single' ? option.id : event.target.checked ? [...(Array.isArray(value) ? value : []), option.id] : (Array.isArray(value) ? value : []).filter(v => v !== option.id))} />
              <span><strong>{option.label}</strong>{option.description && <small>{option.description}</small>}</span></label>)}</div></fieldset>
              : field.type === 'checkbox' ? <label className="conversation-checkbox"><input {...common} type="checkbox" checked={value === true} onChange={e => change(field.id, e.target.checked)} />{label}</label>
                : <><label htmlFor={fieldId}>{label}</label>{field.type === 'textarea' ? <textarea {...common} rows={3} maxLength={2000} value={typeof value === 'string' ? value : ''} onChange={e => change(field.id, e.target.value)} />
                  : field.type === 'select' ? <select {...common} value={typeof value === 'string' ? value : ''} onChange={e => change(field.id, e.target.value)}><option value="">Elige una opción</option>{field.options!.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}</select>
                    : <input {...common} type={field.type === 'date' ? 'date' : 'text'} maxLength={400} autoComplete="off" value={typeof value === 'string' ? value : ''} onChange={e => change(field.id, e.target.value)} />}</>}
            {field.description && <p className="acp-note" id={`${fieldId}-hint`}>{field.description}</p>}
            {error && <p id={`${fieldId}-error`} className="form-error">{error}</p>}
          </div>;
        })}</div>
        <div className="conversation-form-field form-comment"><label htmlFor={`${prefix}-comment`}>{form.allowFreeText ? 'También puedes responder con tus palabras' : 'Comentario adicional'}<small>Opcional</small></label>
          <textarea id={`${prefix}-comment`} rows={2} maxLength={2000} value={answers.comment} disabled={submitting}
            onChange={e => { context.change(form.id, { ...answers, comment: e.target.value }); setErrors(current => ({ ...current, _form: '' })); }} /></div>
        {errors._form && <p className="form-error" role="alert">{errors._form}</p>}
        {context.blockedReason && <p className="form-status">{context.blockedReason}</p>}
        <p className="acp-note question-privacy">{composing
          ? 'Revisa tu respuesta en el mensaje antes de enviarla. Los permisos se deciden por separado.'
          : 'Tu respuesta se enviará al agente de esta conversación. Los permisos se deciden por separado.'}</p>
        <div className="form-actions">
          <button type="button" className="button" disabled={submitting} onClick={() => {
            setDeferred(true);
            requestAnimationFrame(() => resume.current?.focus());
          }}><ActionIcon name="history" />Responder después</button>
          <button type="submit" className="button primary" disabled={submitting || !!context.blockedReason}>
            <ActionIcon name={composing ? 'rename' : 'send'} />
            {composing ? 'Pasar al mensaje' : submitting ? 'Enviando respuesta…' : 'Enviar respuesta'}
          </button>
        </div>
      </form>}
  </section>;
}
