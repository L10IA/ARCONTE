import type { LienzoDocument } from '../../../../packages/contracts/src/lienzo.ts';
import type { PrototypePractice } from './prototype-workspace.tsx';
import { loginExercise } from './prototype-wireframe.ts';

type GuideLocalState = {
  projectId: string;
  doc: LienzoDocument | null;
  frameId?: string;
  busy: boolean;
  inPrototype: boolean;
  practice?: PrototypePractice;
  openProjects?: () => void;
  newDocument: () => void;
  addLogin: () => void;
  selectTitle: (id: string) => void;
  openPrototype: () => void;
};

export function lienzoSteps(state: GuideLocalState) {
  const { projectId, frameId, inPrototype, busy } = state;
  const doc = projectId && state.doc?.projectId === projectId ? state.doc : null;
  const exercise = loginExercise(doc, frameId);
  const practice = inPrototype && doc && exercise?.renamed && state.practice?.projectId === projectId
    && state.practice.documentId === doc.id && state.practice.frameId === frameId
    ? state.practice : undefined;
  const action = (label: string, run?: () => void) => !busy && run ? { label, run } : undefined;
  return [
    {
      id: 'document',
      title: 'Elige dónde practicar',
      body: !projectId ? 'Registra una carpeta en Proyectos. Vuelve a LIENZO y elige ese proyecto para guardar la práctica.'
        : doc ? `Puedes continuar en «${doc.name}» con Siguiente o preparar otro documento. Tus capas actuales se conservan.`
          : 'Elige un nombre y pulsa Crear documento. La práctica se guarda en el proyecto que aparece arriba.',
      done: !!doc,
      action: !projectId ? action('Ir a Proyectos', state.openProjects) : action('Preparar documento de práctica', state.newDocument),
    },
    {
      id: 'heading',
      title: 'Personaliza el acceso',
      body: !doc ? 'Elige Anterior para preparar un documento de práctica en este proyecto.'
        : !exercise ? 'Añade la plantilla Acceso. Se crea un marco independiente con campos de correo y contraseña, un título y un botón.'
        : exercise.renamed ? 'El título ya está guardado. También puedes seleccionar esa capa desde Capas y modificarla en Propiedades.'
          : 'En Capas, selecciona Título de acceso. Escribe tu propio título en Propiedades, en el campo Texto. Sal del campo con Tab para guardar.',
      done: !!exercise?.renamed,
      action: !doc ? undefined : exercise ? action('Editar título', () => state.selectTitle(exercise.heading))
        : action('Añadir marco Acceso', state.addLogin),
    },
    {
      id: 'prototype',
      title: 'Guarda tu primer prototipo',
      body: !exercise?.renamed ? 'Elige Anterior para comprobar el título del acceso en este documento.'
        : practice ? 'La pantalla está guardada con la marca del proyecto. Ya puedes probar el formulario sin enviar datos.'
          : 'Abre Prototipo y revisa el marco. Puedes usar la marca actual. Elige Crear prototipo o Crear otro prototipo y después Guardar diseño local. Si ya lo guardaste, abre su pantalla. El agente es opcional.',
      done: !!practice,
      action: exercise?.renamed && !inPrototype ? action('Abrir Prototipo', state.openPrototype) : undefined,
    },
    {
      id: 'mobile',
      title: 'Prueba el formulario en móvil',
      body: !practice ? 'Elige Anterior para abrir el prototipo guardado del marco Acceso. Si estás en Kit de marca, ciérralo para volver a la pantalla.'
        : practice.reopened ? 'El formulario detectó los campos vacíos y el prototipo volvió a abrirse. Puedes seguir con una segunda pantalla.'
        : practice?.checked ? 'El formulario rechazó los campos vacíos. Reabre la versión guardada para comprobar que se conserva.'
          : 'En Vista previa, elige Móvil y pulsa Entrar sin escribir nada. Comprueba los dos avisos. Usa solo datos ficticios.',
      done: !!practice?.reopened && practice.checked,
      action: !practice || practice.reopened ? undefined : practice.checked ? action('Reabrir prototipo', practice.reopen)
        : !practice.mobile ? action('Probar en móvil', practice.showMobile) : undefined,
    },
  ];
}
