import type { LanguageCode } from '../../../../packages/contracts/src/language.ts';
import type { NotificationPreferences } from '../../../../packages/contracts/src/preferences.ts';

export type PushKind = Exclude<keyof NotificationPreferences,'enabled'>|'test';
export type PermissionKind='delegation'|'send'|'write'|'test'|'check'|'json';
export type PushContent = {kind:PushKind; title:string; detail:string; action:string; decision?:boolean};
export type PushTheme='light'|'dark'|'system';
export function pushAgent(agent?:string) {
  return agent==='codex'?'Codex':agent==='claude-code'||agent==='claude'?'Claude Code':
    agent==='antigravity'||agent==='gemini'?'Antigravity':'ARCONTE';
}

// Only product copy and closed, normalized metadata can ever appear in a passive alert.
export function permissionPreview(agent:string, kind:PermissionKind):PushContent {
  const descriptions: Record<PermissionKind,string> = {
    send:'Quiere enviar texto y contexto al modelo. Puede consumir cuota.',
    delegation:'Quiere iniciar una tarea con tu cuenta. Comprueba el destino y los permisos.',
    write:'Propone crear o cambiar un archivo. Compara el contenido antes de decidir.',
    test:'Quiere ejecutar una prueba local de Node.js. Revisa el código antes de permitirlo.',
    check:'Quiere comprobar la sintaxis de un archivo sin ejecutarlo.',
    json:'Quiere comprobar si un archivo contiene JSON válido.',
  };
  return {kind:'permission', decision:true, title:pushAgent(agent)+' · '+'Permiso pendiente',
    detail:descriptions[kind],action:'Revisar y decidir'};
}
export function activityPreview(agent:string|undefined, state:string):PushContent {
  const who=pushAgent(agent)+' · ';
  if(state==='question'||state==='waiting-input') return {kind:'question',title:who+'Necesita tu respuesta',
    detail:'Abre la pregunta para continuar la conversación.',action:'Ver pregunta'};
  if(state==='review') return {kind:'permission',title:who+'Propuesta pendiente',
    detail:'Revisa la acción propuesta antes de autorizarla.',action:'Ver propuesta'};
  return {kind:'task',title:who+(state==='succeeded'?'Trabajo terminado':
    state==='cancelled'?'Trabajo cancelado':'El trabajo no se completó'),
    detail:state==='succeeded'?'El resultado está listo para revisar.':'Consulta la actividad antes de volver a intentarlo.',
    action:'Ver actividad'};
}
export const previewTest=():PushContent=>({kind:'test',title:'Notificaciones activadas',
  detail:'Así verás los avisos de ARCONTE mientras trabajas.',action:'Entendido'});
export const previewVersion=(version:string):PushContent=>({kind:'update',title:'Actualización disponible',
  detail:'Hay una nueva versión verificada de ARCONTE'+' · '+version,action:'Ver versión'});

const css=`
  body[data-push] {display:block!important;background:var(--paper,var(--canvas));color:var(--ink,var(--text));margin:0;overflow:auto;min-height:0;height:100dvh;border-top:3px solid var(--accent);font:14px/1.4 "Segoe UI",sans-serif}
  body[data-push] > :not(#push-box){display:none!important}
  #push-box{padding:10px 16px 13px;display:flex;flex-direction:column;gap:6px;min-height:100%;overflow-wrap:anywhere}
  #push-box div {display:flex;align-items:center;gap:8px}
  #push-box strong{display:flex;gap:8px;align-items:center;font-size:12px;letter-spacing:.11em}
  #push-box strong:before{content:"";width:9px;height:9px;background:var(--accent)}
  #push-box h1{font-size:18px;line-height:1.22;letter-spacing:-.02em;margin:0}
  #push-box p{font:14px/1.4 "Segoe UI",sans-serif;margin:0;color:var(--muted)}
  #push-box button{background:transparent;min-height:32px;padding:5px 10px;font:600 14px/1.36 "Segoe UI",sans-serif;border:1px solid transparent;border-radius:6px;color:inherit;cursor:pointer}
  #push-box button:hover{border-color:currentColor}
  #push-box button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
  #push-box .buttons{justify-content:flex-end;margin-top:auto;padding-top:4px;flex-wrap:wrap}
  #push-box #push-close{font-size:20px;margin-left:auto;padding:0;width:32px}
  #push-box #push-deny{color:var(--deny);border-color:currentColor}
  #push-box #push-open{background:var(--accent);color:var(--paper,var(--on));min-height:36px}
  #push-box #push-settings{margin-right:auto;color:var(--muted);padding-left:0}
  @media(forced-colors:active){#push-box strong:before,#push-box button{border:1px solid ButtonText}}
`;
type Labels={close:string;deny:string;settings:string;lang:LanguageCode;theme:PushTheme};
function mount(alert:PushContent,labels:Labels,style:string) {
  const root=document.body;
  document.documentElement.style.colorScheme=labels.theme==='system'?'light dark':labels.theme;
  document.documentElement.lang=labels.lang;
  root.dataset.push=alert.kind;
  const box=document.createElement('div');
  box.id='push-box';
  const make=(parent:HTMLElement,tag:string,text='')=>{
    const node=document.createElement(tag);node.textContent=text;parent.append(node);return node;
  };
  make(box,'style',style);
  root.append(box);
  const top=make(box,'div');
  make(top,'strong','ARCONTE');
  make(box,'h1',alert.title).id='push-title';
  make(box,'p',alert.detail).id='push-detail';
  box.setAttribute('role','dialog');
  box.setAttribute('aria-labelledby','push-title');
  box.setAttribute('aria-describedby','push-detail');
  const bottom=make(box,'div'); bottom.className='buttons';
  return new Promise<string>(resolve=>{
    const button=(parent:HTMLElement,key:string,caption:string)=>{
      const el=make(parent,'button',caption);el.id='push-'+key;
      el.onclick=event=>{
        if(!event.isTrusted || document.hidden || !document.hasFocus()) return;
        resolve(key);
      };
      return el;
    };
    button(top,'close','×').setAttribute('aria-label',labels.close);
    if(alert.decision) button(bottom,'deny',labels.deny);
    else if(alert.kind!=='test') button(bottom,'settings',labels.settings);
    button(bottom,'open',alert.action);
    const escape=(e:KeyboardEvent)=>{
      if(e.key==='Escape' && !e.isComposing) resolve('close');
    };
    document.addEventListener('keydown',escape);
    (window as Window & {clearPush?:()=>void}).clearPush=()=>{
      document.removeEventListener('keydown',escape);
      box.remove();delete root.dataset.push;
    };
  });
}
export function renderPush(alert:PushContent,lang:LanguageCode,theme:PushTheme) {
  const labels:Labels={close:alert.decision?'Cerrar y denegar':'Cerrar aviso',deny:'Denegar',settings:'Configurar',lang,theme};
  return '('+mount.toString()+')('+JSON.stringify(alert)+','+JSON.stringify(labels)+','+JSON.stringify(css)+')';
}
