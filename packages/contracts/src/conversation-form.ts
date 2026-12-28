import MarkdownIt from 'markdown-it';

export type FormValue = string | string[] | boolean;
export interface FormAnswers { values: Record<string, FormValue>; comment: string }
export interface ConversationField {
  id: string; type: 'text' | 'textarea' | 'date' | 'select' | 'single' | 'multiple' | 'checkbox';
  label: string; description?: string; required?: boolean;
  options?: { id: string; label: string; description?: string }[];
}
export interface ConversationForm {
  version: 1; id: string; title: string; description?: string; allowFreeText?: boolean;
  fields: ConversationField[];
}
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, max: number): v is string => typeof v === 'string' && !!v.trim() && v.length <= max;
const id = (v: unknown): v is string => typeof v === 'string' && /^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/.test(v) && !(v in Object.prototype) && v !== 'prototype';
const optionalText = (v: unknown, max: number) => v === undefined || text(v, max);
const unique = (items: { id: string }[]) => new Set(items.map(item => item.id)).size === items.length;
const fieldTypes = ['text', 'textarea', 'date', 'select', 'single', 'multiple', 'checkbox'];
const choiceTypes = ['select', 'single', 'multiple'];
export function parseConversationForm(source: string): ConversationForm | null {
  if (source.length > 24000) return null;
  try {
    const v: unknown = JSON.parse(source);
    if (!object(v) || v.version !== 1 || !id(v.id) || !text(v.title, 180) || !optionalText(v.description, 600)
      || (v.allowFreeText !== undefined && typeof v.allowFreeText !== 'boolean') || !Array.isArray(v.fields) || !v.fields.length || v.fields.length > 12) return null;
    const fields: ConversationField[] = [];
    for (const f of v.fields) {
      if (!object(f) || !id(f.id) || typeof f.type !== 'string' || !fieldTypes.includes(f.type) || !text(f.label, 180)
        || !optionalText(f.description, 400) || (f.required !== undefined && typeof f.required !== 'boolean')) return null;
      let options: ConversationField['options'];
      if (choiceTypes.includes(f.type)) {
        if (!Array.isArray(f.options) || !f.options.length || f.options.length > 24) return null;
        options = [];
        for (const o of f.options) {
          if (!object(o) || !id(o.id) || !text(o.label, 180) || !optionalText(o.description, 400)) return null;
          options.push({ id: o.id, label: o.label, ...(o.description ? { description: o.description as string } : {}) });
        }
        if (!unique(options)) return null;
      } else if (f.options !== undefined) return null;
      fields.push({ id: f.id, type: f.type as ConversationField['type'], label: f.label, required: f.required === true,
        ...(f.description ? { description: f.description as string } : {}), ...(options ? { options } : {}) });
    }
    if (!unique(fields)) return null;
    return { version: 1, id: v.id, title: v.title, fields, allowFreeText: v.allowFreeText === true,
      ...(v.description ? { description: v.description as string } : {}) };
  } catch { return null; }
}
const markdown = new MarkdownIt({ html: false });
/** Parse actual Markdown fences, not arbitrary JSON or quoted model text. */
export function conversationForms(source: string): ConversationForm[] {
  if (source.length > 200000) return [];
  const forms = markdown.parse(source, {}).filter(t => t.type === 'fence' && t.info.trim() === 'arconte-form')
    .map(t => parseConversationForm(t.content)).filter((v): v is ConversationForm => !!v);
  return forms.length <= 1 && unique(forms) ? forms : [];
}
export function validateFormAnswers(form: ConversationForm, input: unknown): { answers: FormAnswers; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const values: Record<string, FormValue> = {};
  if (!object(input) || !object(input.values) || typeof input.comment !== 'string' || input.comment.length > 2000) {
    return { answers: { values, comment: '' }, errors: { _form: 'La respuesta tiene un formato inválido.' } };
  }
  const comment = input.comment.trim();
  if (Object.keys(input.values).some(key => !form.fields.some(f => f.id === key))) errors._form = 'La respuesta contiene campos que no pertenecen a esta pregunta.';
  for (const field of form.fields) {
    const raw = input.values[field.id] ?? (field.type === 'multiple' ? [] : field.type === 'checkbox' ? false : '');
    let value: FormValue = '';
    if (field.type === 'multiple') {
      if (!Array.isArray(raw) || raw.length > 24 || !raw.every(v => typeof v === 'string' && field.options?.some(o => o.id === v)) || new Set(raw).size !== raw.length) errors[field.id] = 'Selecciona opciones de esta pregunta.';
      else value = raw;
    } else if (field.type === 'checkbox') {
      if (typeof raw !== 'boolean') errors[field.id] = 'Revisa esta casilla.'; else value = raw;
    } else if (typeof raw !== 'string' || raw.length > (field.type === 'textarea' ? 2000 : 400)) errors[field.id] = 'La respuesta supera el tamaño permitido.';
    else {
      value = raw.trim();
      if (value && choiceTypes.includes(field.type) && !field.options?.some(o => o.id === value)) errors[field.id] = 'Elige una opción disponible.';
      if (value && field.type === 'date' && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value)) errors[field.id] = 'Escribe una fecha válida.';
    }
    const empty = Array.isArray(value) ? !value.length : !value;
    if (!errors[field.id] && field.required && empty && !(form.allowFreeText && comment && ['single', 'multiple'].includes(field.type))) errors[field.id] = 'Completa este campo.';
    values[field.id] = value;
  }
  if (!comment && Object.values(values).every(v => Array.isArray(v) ? !v.length : !v) && !form.fields.some(f => f.type === 'checkbox' && !f.required)) errors._form = 'Elige una opción o escribe tu respuesta.';
  return { answers: { values, comment }, errors };
}
export function formatFormAnswer(form: ConversationForm, answers: FormAnswers): string {
  const result = form.fields.map(f => {
    const v = answers.values[f.id];
    const label = (x: string) => f.options?.find(o => o.id === x)?.label ?? x;
    return { pregunta: f.label, respuesta: Array.isArray(v) ? v.map(label) : typeof v === 'boolean' ? (v ? 'Sí' : 'No') : label(v ?? '') };
  });
  return `Respuesta a «${form.title}»\n\n${JSON.stringify({ respuestas: result, comentario: answers.comment }, null, 2)}`;
}
export const CONVERSATION_FORMAT_GUIDE = `ARCONTE admite Markdown y bloques de código con el lenguaje indicado. Si necesitas preguntar al usuario, puedes emitir un bloque cercado con lenguaje arconte-form y JSON: {"version":1,"id":"datos","title":"Una pregunta","allowFreeText":true,"fields":[{"id":"prioridad","type":"single","label":"Prioridad","required":true,"options":[{"id":"rapidez","label":"Rapidez"},{"id":"detalle","label":"Detalle"}]}]}. Tipos: text, textarea, date, select, single, multiple, checkbox. Cada campo lleva id y label; opciones llevan id y label. Máximo 12 campos, 24 opciones por campo y un formulario por turno, IDs únicos. No incluyas valores seleccionados, HTML, scripts, endpoints ni campos de contraseñas. Finaliza el turno tras preguntar; el usuario responderá explícitamente. Una respuesta a un formulario no concede permisos de herramientas. Este formato de presentación no cambia el encargo del usuario.`;
