import type {Prototype} from '../../contracts/src/lienzo-prototype.ts';

// Los textos de Bruma son contenido del documento, no interfaz. Un diseño creado en español
// se abre igual con ARCONTE en inglés: el idioma del ejemplo se reconoce por su nombre.
export type Language11='es'|'en';
type Message=readonly [title:string,info:string];
type Example={
  name:string;blank:string;
  screens:Record<'acceso'|'viajes'|'reserva',{name:string;text:Record<string,string>}>;
  art:{logo:string;mark:string;brand:string;cover:string;photo:string};
  bookings:Record<'lago'|'bosque'|'mirador',string>;
  messages:Record<'empty'|'denied'|'error'|'offline'|'loading',Message>;
  nights:string;confirmed:string;pending:string;arrival:string;trips:string;
  long:(n:number)=>string;
};
const es:Example={
  name:'Bruma · Refugios',blank:'Inicio',
  screens:{
    acceso:{name:'Acceso',text:{saludo:'Hola de nuevo',intro:'Entra para gestionar tus próximas escapadas.',
      correo:'Correo electrónico',clave:'Contraseña',entrar:'Iniciar sesión'}},
    viajes:{name:'Mis viajes',text:{saludo:'Mis viajes',detalle:'Cabaña del lago · Llegada a las 15:00',
      lago:'Refugio junto al lago, en la Patagonia',volver:'Cerrar sesión',reserva:'Ver reserva'}},
    reserva:{name:'Mi reserva',text:{saludo:'Tu estancia',fechas:'Cabaña del lago · 2 noches para dos personas',
      llegada:'Llegada a las 15:00 · Salida a las 11:00',regresar:'Volver a mis viajes'}},
  },
  art:{logo:'Logotipo',mark:'Marca gráfica',brand:'Marca',cover:'Portada',photo:'Refugio junto al lago, en la Patagonia'},
  bookings:{lago:'Cabaña del lago',bosque:'Refugio del bosque',mirador:'Casa del mirador'},
  messages:{
    empty:['Todavía no tienes viajes','Elige una fecha para tu próxima escapada.'],
    denied:['No tienes acceso a esta reserva','Solicita acceso a quien organizó el viaje.'],
    error:['No pudimos consultar los viajes','Vuelve a intentarlo más tarde.'],
    offline:['Estás sin conexión','Comprueba tu conexión para consultar los viajes.'],
    loading:['Buscando tus viajes…','Espera un momento.'],
  },
  nights:' noches',confirmed:'Confirmada',pending:'Por confirmar',arrival:' · Llegada a las ',trips:' viajes · ',
  long:n=>'Refugio '+n+' en el sendero de los antiguos alerces y la laguna escondida',
};
const en:Example={
  name:'Bruma · Lodges',blank:'Start',
  screens:{
    acceso:{name:'Access',text:{saludo:'Hello again',intro:'Sign in to manage your next getaways.',
      correo:'Email address',clave:'Password',entrar:'Sign in'}},
    viajes:{name:'My trips',text:{saludo:'My trips',detalle:'Lake cabin · Arrival at 15:00',
      lago:'Lodge by the lake, in Patagonia',volver:'Sign out',reserva:'View booking'}},
    reserva:{name:'My booking',text:{saludo:'Your stay',fechas:'Lake cabin · 2 nights for two people',
      llegada:'Arrival at 15:00 · Departure at 11:00',regresar:'Back to my trips'}},
  },
  art:{logo:'Logo',mark:'Graphic mark',brand:'Brand',cover:'Cover',photo:'Lodge by the lake, in Patagonia'},
  bookings:{lago:'Lake cabin',bosque:'Forest lodge',mirador:'Lookout house'},
  messages:{
    empty:['You have no trips yet','Choose a date for your next getaway.'],
    denied:['You don’t have access to this booking','Ask whoever organized the trip for access.'],
    error:['We couldn’t check your trips','Try again later.'],
    offline:['You’re offline','Check your connection to see your trips.'],
    loading:['Looking for your trips…','Wait a moment.'],
  },
  nights:' nights',confirmed:'Confirmed',pending:'Unconfirmed',arrival:' · Arrival at ',trips:' trips · ',
  long:n=>'Lodge '+n+' on the trail of the ancient larches and the hidden lagoon',
};
const examples={es,en};

/** Idioma con el que se crea el contenido nuevo. El catálogo lo cambia en la edición en inglés. */
export const contentLanguage='es' as Language11;
export const exampleTexts=(language:Language11)=>examples[language];
export const exampleOf=(p:{name:string})=>p.name===en.name?en:es;
export const isBlankName=(name?:string)=>name===es.blank||name===en.blank;

/** La plantilla con los textos de otro idioma. La estructura y los identificadores no cambian. */
export function exampleIn(p:Prototype,texts:Example):Prototype{
  if(p.name===texts.name)return p;
  return {...p,name:texts.name,screens:p.screens.map(s=>{
    const screen=texts.screens[s.id as keyof Example['screens']];
    return screen?{...s,name:screen.name,elements:s.elements.map(e=>({...e,text:screen.text[e.id]??e.text}))}:s;
  })};
}
