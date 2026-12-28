import {deliveryHelp} from './delivery-guidance.ts';
import {contentHelp} from './content-guidance.ts';

export const protectionHelp={
  recovery:{
    title:'Recuperar el diseño',hint:'El escritorio guarda una copia local cifrada de los cambios aplicados.',
    instructions:['Modifica una capa y espera a que aparezca Copia protegida.',
      'Si el editor se interrumpe, al abrirlo retomará la última copia válida como documento independiente.',
      'Revisa el diseño y elige Proyecto para conservarlo. El chat y los permisos se quedan fuera.'],
    question:'¿Qué recupera el estudio tras una interrupción?',
    options:['La última copia local verificada','El hilo y sus autorizaciones'],correct:0,
    explanation:'Las ediciones posteriores al último aviso de protección pueden perderse. Si la copia falla, se intenta la anterior.',
    exercise:'Cambia un texto y localiza la hora de la copia sin interrumpir el programa.'
  },
  saveSafety:{
    title:'Conservar una versión',hint:'La copia de emergencia solo protege el trabajo en curso.',
    instructions:['Antes de cerrar o abrir otro archivo, elige Proyecto para conservar la versión.',
      'Comprueba el nombre y el número de versión. Si descargas un editable, verifica el archivo.',
      'La copia local se conserva al cerrar y se retira al abrir otro documento. Una descarga por sí sola no confirma el guardado en un proyecto.'],
    question:'¿Dónde puedes retomar una versión que quieras conservar?',
    options:['En el indicador de recuperación','En Proyecto, con Abrir versión'],correct:1,
    explanation:'Las versiones verificadas quedan vinculadas al proyecto. La protección temporal se retira al confirmar el guardado.',
    exercise:'Guarda dos revisiones en un proyecto de prueba y localiza la primera.'
  }
} as const;

export const webHelp={
  ...deliveryHelp,...contentHelp,
  profiles:{
    title:'Probar en tres tamaños',hint:'Ensaya el HTML del documento en una vista temporal dentro de este equipo.',
    instructions:['Abre Bruma y pulsa Prueba web. Elige móvil, tableta o escritorio.',
      'Abre la vista y prueba los controles con Tab y Enter. Usa datos ficticios.',
      'Cambia de tamaño para empezar de nuevo. Pulsa Revocar vista para retirar el prototipo.'],
    question:'¿Qué prueba el perfil móvil?',
    options:['El tamaño simulado en este equipo','El funcionamiento en un teléfono físico'],correct:0,
    explanation:'La vista usa HTML local. No publica el diseño ni crea un enlace compartido.',
    exercise:'Comprueba el acceso y el regreso en dos tamaños y revoca la vista.'
  }
} as const;
