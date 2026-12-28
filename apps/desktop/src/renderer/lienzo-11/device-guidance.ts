export const deviceHelp={
  shareQR:{
    title:'Crear un QR temporal',hint:'Comparte la vista del prototipo durante cinco minutos en una red de confianza.',
    instructions:['En el escritorio, abre Bruma → Prueba web → Probar en dispositivo.',
      'Elige una Wi-Fi privada y autorizada. Revisa todas las pantallas y las imágenes completas, incluso fuera del recorte.',
      'Usa solo datos ficticios. Autoriza la conexión por HTTP sin cifrado y genera el QR.'],
    question:'¿Qué puedes mostrar por esta conexión?',
    options:['Datos privados si el enlace caduca','Un ejemplo sin información sensible'],correct:1,
    explanation:'La vista HTML excluye el editable y las capas ocultas. Quien vea el contenido puede copiarlo.',
    exercise:'Revisa las imágenes y los textos de Bruma antes de generar el QR.'
  },
  pairDevice:{
    title:'Abrir en el dispositivo',hint:'Usa la cámara del teléfono o la tableta para abrir la vista en el navegador.',
    instructions:['Conecta el dispositivo a la misma Wi-Fi privada que la computadora.',
      'Escanea el QR desde la pantalla de LIENZO y abre el enlace mientras siga vigente.',
      'Comprueba que aparece tu prototipo. Usa datos de prueba y evita el autocompletado.'],
    question:'Si no se abre la vista, ¿qué compruebas primero?',
    options:['La red y la vigencia del QR','La contraseña de tu cuenta'],correct:0,
    explanation:'La vista funciona sin cuenta. Algunas redes impiden la comunicación entre equipos.',
    exercise:'Abre Bruma en el dispositivo e identifica la pantalla Acceso.'
  },
  testDevice:{
    title:'Probar en pantalla táctil',hint:'Una conexión registrada solo indica que el navegador llegó a la vista.',
    instructions:['En Bruma, usa un correo sin arroba y una contraseña ficticia. Comprueba el aviso al entrar.',
      'Corrige el correo y llega a Mis viajes. Gira el dispositivo y revisa el texto.',
      'Toca Cerrar sesión y anota si pudiste volver a Acceso sin perder de vista los controles.'],
    question:'¿Qué confirma una prueba física completa?',
    options:['El recorrido observado en el equipo real','Una conexión detectada en LIENZO'],correct:0,
    explanation:'Registra las acciones y el resultado en cada orientación. El tamaño simulado se evalúa por separado.',
    exercise:'Repite el recorrido en horizontal y anota si el teclado tapa el botón.'
  },
  revokeQR:{
    title:'Revocar el acceso',hint:'Retira el acceso desde el escritorio antes de que venza el enlace.',
    instructions:['Deja abierta la vista en el dispositivo y pulsa Revocar acceso en LIENZO.',
      'Comprueba que la vista deja de responder. Intenta abrir otra vez el enlace anterior.',
      'Para otra prueba genera un QR nuevo. Evita reenviar o guardar los enlaces.'],
    question:'¿Qué efecto tiene revocar el acceso?',
    options:['Borra las capturas guardadas','Impide volver a cargar el prototipo'],correct:1,
    explanation:'El enlace vence a los cinco minutos. Revocarlo antes no borra capturas ni copias ya obtenidas.',
    exercise:'Verifica que el enlace anterior sigue sin servir aunque generes otro QR.'
  }
} as const;
export type DeviceTopic=keyof typeof deviceHelp;
