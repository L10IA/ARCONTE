import { defaultBrand, type PrototypeStudio } from '../../../../../packages/contracts/src/lienzo-prototype.ts';
import { exampleTexts } from '../../../../../packages/core/src/lienzo-11-example.ts';

const { name, screens: { acceso, viajes } } = exampleTexts('es');
const from = (screen: typeof acceso, id: string) => ({ id, text: screen.text[id]! });

// Ejemplo editable de LIENZO 1.1 en formato 1.0. El texto del viaje representa una edición humana anterior.
export const bruma: PrototypeStudio = {
  projectId:'bruma-laboratorio', revision:7, canUndo:false, canRedo:false,
  brand:{ ...defaultBrand, name:'Bruma', primary:'#21594C', accent:'#F5B77F', ink:'#173D36', background:'#FFFCF6',
    logoPath:'recursos/marca.webp', logoSha256:'b1fc90b83a45774064aa596676344fdd591986873a36b0fec74dd396f84ee076' },
  prototypes:[{id:'refugios',name,startId:'acceso',screens:[
    {id:'acceso',name:acceso.name,kind:'login',sourceDocumentId:'bruma',sourceFrameId:'inicio',sourceRevision:3,
      elements:[
        {...from(acceso,'saludo'),kind:'heading'},
        {...from(acceso,'intro'),kind:'text'},
        {...from(acceso,'correo'),kind:'email',required:true},
        {...from(acceso,'clave'),kind:'password',required:true},
        {...from(acceso,'entrar'),sourceNodeId:'continuar',kind:'button',targetId:'viajes'}
      ]},
    {id:'viajes',name:viajes.name,kind:'dashboard',sourceDocumentId:'bruma',sourceFrameId:'panel',sourceRevision:5,
      elements:[
        {...from(viajes,'saludo'),kind:'heading'},
        {...from(viajes,'detalle'),kind:'text'},
        {...from(viajes,'lago'),kind:'image',imagePath:'recursos/lago.webp',
          imageSha256:'3ac620937a25b4b07fc58cd2b0d4c061cc4bceb36ba9f486b7016d35f064c147'},
        {...from(viajes,'volver'),kind:'button',targetId:'acceso'}
      ]},
  ]}],
};
