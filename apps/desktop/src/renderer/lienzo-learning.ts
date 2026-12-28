// Practice is independent of the current project and of the desktop 1.0 product guide.
export const lessonKey = 'arconte.lienzo.learning.1.1.v1';
export type Milestone = 'edit' | 'try' | 'export' | 'finish';
export type Practice = Readonly<{ label: string; tested: boolean; exported: boolean }>;
export const initialPractice: Practice = { label: 'Iniciar sesión', tested: false, exported: false };
export type RecordState = 'new' | 'skipped' | 'paused' | 'done';
export type LessonRecord = Readonly<{ state: RecordState; step: Milestone }>;
export const freshRecord: LessonRecord = { state: 'new', step: 'edit' };

export function readLesson(value: string | null): LessonRecord {
  try {
    const r = JSON.parse(value ?? 'null');
    if (r?.state === 'done' && r.step === 'finish') return {state:'done', step:'finish'};
    if (r?.state === 'skipped') return {state:'skipped', step:'edit'};
    if (r?.state === 'paused' && ['edit','try','export'].includes(r.step)) return {state:'paused', step:r.step};
  } catch { /* A damaged record should never prevent opening the studio. */ }
  return freshRecord;
}

export function currentMilestone(p: Practice): Milestone {
  if (!p.label.trim() || p.label.trim() === initialPractice.label) return 'edit';
  return !p.tested ? 'try' : !p.exported ? 'export' : 'finish';
}

export type LessonAction =
  | {type:'edit'; label:string}
  | {type:'navigate'; label:string; from:string; button:string; to:string}
  | {type:'download'; label:string; format:string; start:string}
  | {type:'reset'};

export function progress(p: Practice, a: LessonAction): Practice {
  if (a.type === 'reset') return initialPractice;
  if (a.type === 'edit') {
    return p.label === a.label ? p : { label:a.label, tested:false, exported:false };
  }
  if (a.label !== p.label) return p;
  const step = currentMilestone(p);
  if (a.type === 'navigate' && step === 'try' && a.from === 'acceso' && a.button === 'entrar' && a.to === 'viajes') {
    return {...p, tested:true};
  }
  if (a.type === 'download' && step === 'export' && a.format === 'html' && a.start === 'acceso') {
    return {...p, exported:true};
  }
  return p;
}

// Only step and status are persisted. Reopening a tab does not imply evidence of prior actions.
export function checkpoint(p: Practice): LessonRecord {
  const step = currentMilestone(p);
  return {state: step === 'finish' ? 'done' : 'paused', step};
}
