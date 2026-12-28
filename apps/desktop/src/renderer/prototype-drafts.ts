import type { ProtoElement } from '../../../../packages/contracts/src/lienzo-prototype.ts';

type EditorFields = Pick<ProtoElement, 'kind' | 'text' | 'required' | 'targetId' | 'color' | 'fill' | 'fontSize' | 'x' | 'y' | 'width' | 'height'>;
export type Values = Partial<EditorFields> & { title?:string; startId?:string; label?:string };
export type Field = keyof Values;
export type Draft = { revision:number; base:Values; changes:Values };

export const fieldNames: Record<Field,string> = {
  kind:'Función', text:'Texto', required:'Obligatorio', targetId:'Destino', color:'Color de texto',
  fill:'Fondo', fontSize:'Tamaño de letra', x:'X', y:'Y', width:'Ancho', height:'Alto',
  title:'Nombre de pantalla', label:'Nombre del prototipo', startId:'Pantalla inicial',
};

// An absent property means "inherit the new value". An explicit undefined removes a previous override.
export function edited(base: Values, current: Values): Values {
  const changes: Values = {};
  for (const key of Object.keys(fieldNames) as Field[]) {
    if (base[key] !== current[key]) Object.assign(changes, { [key]:current[key] });
  }
  return changes;
}

export function rebase(current: Values, previous?: Draft) {
  const changes = { ...previous?.changes };
  const conflicts: Field[] = [];
  if (previous) {
    // Undo may restore a role that cannot carry a pending link or validation.
    // Recover its compatible role too, so saving cannot silently strip the edit.
    const formField = (kind: Values['kind']) => kind === 'input' || kind === 'email' || kind === 'password';
    if (!changes.kind && current.kind !== previous.base.kind &&
        ((changes.targetId && previous.base.kind === 'button') ||
         (changes.required !== undefined && formField(previous.base.kind) && !formField(current.kind)))) {
      changes.kind = previous.base.kind;
    }
    // A concurrent connection must be reviewed before changing a button into another kind of element.
    if (changes.kind && changes.kind !== 'button' && current.targetId) changes.targetId = undefined;
    if (changes.kind && !formField(changes.kind) && current.required) changes.required = undefined;
    const roleConflict = changes.kind && changes.kind !== current.kind && previous.base.kind !== current.kind;
    for (const key of Object.keys(changes) as Field[]) {
      if (changes[key] === current[key]) delete changes[key];
      else if (roleConflict && (key === 'targetId' || key === 'required')) continue;
      else if (current[key] !== previous.base[key]) conflicts.push(key);
    }
  }
  return { values:{ ...current, ...changes }, conflicts };
}
