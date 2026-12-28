import { resolveModelLogoDataUrl } from './model-logo.ts';
import { brandKeys, modelBrand } from '../model-brand.ts';
import type { BarActivity } from './governance/bar-activity.ts';
import type { LanguageCode } from '../../../../packages/contracts/src/language.ts';

// The document has no preload or IPC. All localized copy is passed in as plain
// data by Main. No project content, credentials or identifiers in the URL.
const copy = {
  heading:'Actividad', connected:'Conectada', close:'Cerrar panel', history:'Actividad reciente',
  empty:'Todo al día', guidance:'Aquí aparecerán las respuestas y los avisos de tus agentes mientras trabajas.',
  other:'Agente', chat:'Chat', open:'Abrir en ARCONTE', noProject:'Sin proyecto',
  show:'Ver actividad', answer:'Tu respuesta', placeholder:'Escribe al agente…', send:'Responder',
  keys:'Enter para enviar · Ctrl + Enter para otra línea', review:'Revisar propuesta',
  reviewHint:'Revisa la acción y su alcance antes de decidir.',
  sending:'Esperando al agente…', deciding:'Revisión en curso', refused:'El envío se ha detenido. Revisa el chat antes de continuar.',
  uncertain:'Envío sin confirmar. Revisa el historial antes de repetirlo.', sent:'El agente respondió.',
  stale:'El aviso ha cambiado. Comprueba el estado en ARCONTE.', reviewed:'Revisión finalizada.',
  short:'Solo texto. Para usar comandos o menciones, abre el chat.',
  full:'Abre la conversación para responder con todas las opciones.',
  question:'Espera tu respuesta', succeeded:'Trabajo terminado', running:'En curso', failed:'No se completó',
  cancelled:'Cancelado', pending:'Por revisar',
  limited:'Vista parcial. Abre el chat para leer el resto.', back:'Volver a la actividad',
  newItem:'Hay actividad nueva', unsent:'Tu respuesta anterior',
};
type Notice = 'sending'|'deciding'|'refused'|'uncertain'|'sent'|'stale'|'reviewed'|'';
export type BarUpdate = {
  rows: ReturnType<typeof toRow>[];
  locked: boolean;
  notice: Notice;
  theme: 'dark'|'light'|'system';
  lang: LanguageCode;
};
const printable = (s:string) => s.replace(/[\p{Cf}\p{Zl}\p{Zp}\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]|\r(?!\n)/gu, c =>
  '⟦U+' + c.codePointAt(0)!.toString(16).toUpperCase().padStart(4,'0') + '⟧');
export function toRow(event:BarActivity) {
  const label = event.agent === 'codex' ? 'Codex' : event.agent === 'claude-code' ? 'Claude Code'
    : event.agent === 'antigravity' ? 'Antigravity' : copy.other;
  const status = event.status;
  const cap = 12000;
  return {
    id:event.id, agent:label, mark:modelBrand(event.model || event.agent, label)?.[0], status, title:status === 'review' ? copy.pending : copy[status],
    time:event.updatedAt, project:printable((event.projectLabel || (event.projectId ? copy.chat : copy.noProject)).slice(0,120)),
    model:printable((event.model ?? '').slice(0,100)), text:printable(event.text.slice(0,cap)),
    partial:event.text.length>cap, canReply:event.canReply && event.text.length<=cap, canReview:!!event.canReview,
    limit:event.source==='project'?4000:8000,
  };
}
const html = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<style>
img.model-mark{width:20px;height:20px;padding:2px;border-radius:3px;background:#fdfcf9;object-fit:contain;display:inline-block;vertical-align:calc((1cap - 20px)/2);flex:none;margin-right:6px}
:root{color-scheme:light dark;--chrome:light-dark(#eae9e4,#191a19);--canvas:light-dark(#f4f3ef,#202120);
--surface:light-dark(#fdfcf9,#272826);--text:light-dark(#292824,#f1eee5);--muted:light-dark(#605f58,#bebdb5);
--line:light-dark(#cbc9bf,#42443f);--control:light-dark(#7c7970,#85867e);--accent:light-dark(#9d462f,#eab467);--on:light-dark(#fdfcf9,#21180f);
--ok:light-dark(#2f6344,#add0b7);--error:light-dark(#a23332,#f3aba2);--banner:light-dark(#dfe4da,#2b3834)}
*{box-sizing:border-box}body{background:var(--canvas);color:var(--text);margin:0;font:14px/1.45 "Segoe UI",sans-serif;
height:100dvh;display:flex;flex-direction:column;overflow:auto;border-top:3px solid var(--accent)}
header,.line,.row,footer,.tools,button,.path{display:flex;align-items:center;gap:10px}
header{padding:10px 14px;background:var(--chrome);border-bottom:1px solid var(--line)}
header b{font-size:14px;letter-spacing:.08em}header svg{flex:none}
.mark{width:8px;height:8px;background:var(--ok);display:inline-block;margin-right:6px}
#connected{margin-left:auto;color:var(--muted);font-size:13px}
main{padding:16px 18px 8px;min-height:150px;flex:1;overflow:auto;overflow-wrap:anywhere;scrollbar-width:thin}
h1,h2,p{margin:0}h1{font-size:22px;line-height:1.25;letter-spacing:-.025em}h2{font-size:15px}
small,time,.path,#keys,#tip,#empty p{font-size:13px;color:var(--muted)}
#empty{text-align:center;padding:30px 10px}#empty h2{margin:8px 0;font-size:18px}
#empty svg{color:var(--accent)}
button{color:inherit;background:transparent;border:1px solid transparent;border-radius:7px;padding:7px 9px;
font:600 14px/1.35 "Segoe UI",sans-serif;cursor:pointer;min-height:36px;justify-content:center}
button:hover:enabled{background:var(--surface);border-color:var(--line)}
button:focus-visible,textarea:focus-visible,[tabindex]:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
button:disabled{cursor:default;opacity:.6}
button.primary{background:var(--accent);color:var(--on);padding-inline:14px}
button.primary:hover:enabled{color:var(--text);border-color:var(--accent)}
#close{width:34px;padding:6px}#show{font-size:13px;color:var(--accent);margin-left:auto}
#feed{margin-top:9px}#feed button{border:1px solid var(--line);width:100%;margin-bottom:7px;display:grid;
grid-template-columns:12px minmax(0,1fr) auto;text-align:left;gap:1px 10px;background:var(--surface);padding:11px 13px}
#feed button[aria-current=true],#feed button:hover{border-color:var(--accent);background:var(--banner)}
#feed small{grid-column:2/-1;text-overflow:ellipsis;white-space:nowrap;overflow:hidden;font-weight:400}
#feed time{font-weight:400}
#feed button:before{content:"";width:8px;height:8px;background:var(--state,var(--muted))}
[data-status=question],[data-status=review]{--state:var(--accent)}
[data-status=succeeded]{--state:var(--ok)}[data-status=failed]{--state:var(--error)}
#detail{margin:14px 0 6px;background:var(--surface);border:1px solid var(--line);border-radius:9px;overflow:hidden}
#detail .line{background:var(--banner);padding:12px 14px}
#detail time{margin-left:auto}#detail h2{font-size:16px}
.path{padding:12px 14px 0}.path b{color:var(--text)}
#text{white-space:pre-wrap;unicode-bidi:plaintext;line-height:1.55;margin:10px 14px 15px;font-size:15px}
#partial{display:block;margin:0 14px 12px}
#status:empty{display:none}#status{padding:6px 18px;font-weight:600;color:var(--accent)}
footer{padding:10px 16px;flex-wrap:wrap;justify-content:space-between;border-top:1px solid var(--line);background:var(--chrome)}
#compose{width:100%}label{font-weight:600}textarea{width:100%;font:15px/1.4 "Segoe UI",sans-serif;min-height:64px;
max-height:20vh;resize:vertical;margin-top:6px;border-radius:7px;background:var(--surface);color:var(--text);border:1px solid var(--control);padding:9px}
.tools{flex-wrap:wrap;justify-content:flex-end;flex:1}#open-chat{padding-left:4px}
svg{stroke:currentColor;fill:none;stroke-linecap:round;stroke-linejoin:round;stroke-width:1.75;flex:none}
[hidden]{display:none!important}@media(max-width:365px){main,footer{padding:10px}header{gap:6px;padding:6px}#connected{font-size:12px}.tools{flex-basis:100%}}
@media(forced-colors:active){.mark,#feed button:before{border:1px solid CanvasText}button.primary{border:3px double ButtonText}#feed button[aria-current=true]{outline:2px solid Highlight}}
</style></head><body>
<header><svg aria-hidden="true" width="28" height="28" viewBox="0 0 100 100"><path stroke-width="9" stroke-linecap="square" d="M19 15H8v70h11M81 15h11v70H81M29 68l21-36 21 36"/><rect x="43" y="61" width="14" height="14" stroke="none" fill="var(--accent)"/></svg>
<b>ARCONTE</b><span id="connected"><i class="mark"></i><span id="link"></span></span>
<button id="close"><svg width="18" height="18" aria-hidden="true" viewBox="0 0 24 24"><path d="M6 6l12 12M6 18L18 6"/></svg></button></header>
<main tabindex="0" aria-labelledby="title"><div class="line"><h1 id="title"></h1><button id="show" aria-controls="feed"></button></div>
<div id="empty"><svg width="36" height="36" aria-hidden="true" viewBox="0 0 24 24"><path d="M5 4h14a2 2 0 012 2v12a2 2 0 01-2 2H5a2 2 0 01-2-2V6a2 2 0 012-2M4 14h4l2 2h4l2-2h4m-11-5 2 2 4-4"/></svg><h2></h2><p></p></div>
<nav id="feed" hidden></nav>
<article id="detail" hidden><div class="line"><svg width="20" height="20" aria-hidden="true" viewBox="0 0 24 24"><path id="symbol"/></svg>
<h2 tabindex="-1"></h2><time></time></div><div class="path"></div><p id="text"></p><small id="partial" hidden></small></article>
<p id="tip"></p><section id="recovery" hidden><h2></h2><p style="white-space:pre-wrap"></p></section></main>
<div id="status" role="status"></div>
<footer><div id="compose" hidden><label for="reply"></label><textarea id="reply" rows="3" maxlength="8000" aria-describedby="keys"></textarea><small id="keys"></small></div>
<button id="open-chat"><span></span><svg width="16" height="16" aria-hidden="true" viewBox="0 0 24 24"><path d="M6 18L18 6M8 6h10v10"/></svg></button>
<div class="tools"><button class="primary" id="review" hidden></button><button class="primary" id="send" hidden><span></span>
<svg width="17" height="17" aria-hidden="true" viewBox="0 0 24 24"><path d="M5 12h14m-6-6 6 6-6 6"/></svg></button></div></footer></body></html>`;
export const barAddress = 'data:text/html;charset=utf-8;base64,' + Buffer.from(html).toString('base64');

export type PanelCommand = { kind:'send'|'review'|'open'|'close'; id:string; text?:string };
type Panel = Window & { updateBar?:(value:BarUpdate,follow?:string)=>void; waitForBar?:()=>Promise<PanelCommand>; selectBar?:(id:string)=>void };

// This function runs in a sandbox with a restrictive CSP. Keep it self-contained.
function mount(words:typeof copy, initial:BarUpdate, logos:Record<string, string>, ref?:string) {
  function showMark(target: Element, key?: string) {
    const url = key && logos[key];
    if (!url) return;
    const img = document.createElement('img');
    img.alt = '';
    img.className = 'model-mark';
    img.src = url;
    target.prepend(img);
  }
  const panel = window as Panel;
  const el = (id:string)=>document.getElementById(id)!;
  const button = (id:string)=>el(id) as HTMLButtonElement;
  const reply = el('reply') as HTMLTextAreaElement;
  const send = button('send');
  const review = button('review');
  const feed = el('feed');
  const detail = el('detail');
  let selected = '';
  let state = initial;
  let busy = false;
  let pendingText='';
  let dismissed:Notice='';
  let accept:((value:PanelCommand)=>void) | undefined;
  const drafts = new Map<string,string>();
  panel.waitForBar = () => new Promise(resolve => { accept = resolve; });
  const put = (node:Element,value:string)=>{ if(node.textContent!==value) node.textContent=value; };
  document.documentElement.lang=initial.lang;
  put(el('link'),words.connected);
  put(el('title'),words.heading);
  button('close').setAttribute('aria-label',words.close);
  put(el('empty').querySelector('h2')!,words.empty);
  put(el('empty').querySelector('p')!,words.guidance);
  put(el('partial'),words.limited);
  put(el('compose').querySelector('label')!,words.answer);
  put(el('keys'),words.keys);
  put(send.querySelector('span')!,words.send);
  put(review,words.review);
  reply.placeholder=words.placeholder;
  feed.setAttribute('aria-label',words.history);
  const trusted = (e:Event)=>e.isTrusted && !document.hidden && document.hasFocus();
  const current = ()=>state.rows.find(row=>row.id===selected);
  function dispatch(kind:PanelCommand['kind'],event:Event) {
    if (!trusted(event) || !accept || (busy && kind!=='close')) return;
    const text = reply.value.trim();
    if (kind==='send' && (!text || send.disabled || !current()?.canReply)) return;
    if (kind==='review' && (review.disabled || !current()?.canReview)) return;
    const done=accept; accept=undefined;
    if(kind==='send') pendingText=text;
    busy=true;
    send.disabled=review.disabled=reply.readOnly=true;
    done({kind,id:kind==='open'&&!feed.hidden?'':selected,...(kind==='send' && {text})});
  }
  button('close').onclick=e=>dispatch('close',e);
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape' && !e.isComposing) {e.preventDefault();dispatch('close',e);}
  });
  button('open-chat').onclick=e=>dispatch('open',e);
  send.onclick=e=>dispatch('send',e);
  review.onclick=e=>dispatch('review',e);
  reply.oninput=()=>{ drafts.set(selected,reply.value); send.disabled=busy || !reply.value.trim(); };
  reply.onkeydown=e=>{
    if(e.key!=='Enter' || e.isComposing || e.shiftKey || e.altKey || e.metaKey) return;
    e.preventDefault();
    if(e.repeat || reply.readOnly) return;
    if(e.ctrlKey){
      if(reply.textLength - reply.selectionEnd + reply.selectionStart < reply.maxLength) {
        reply.setRangeText('\n',reply.selectionStart,reply.selectionEnd,'end');
        reply.dispatchEvent(new Event('input'));
      }
    } else dispatch('send',e);
  };
  function time(utc:string) {
    const at=new Date(utc);
    return isFinite(+at) ? at.toLocaleTimeString(state.lang,{hour:'2-digit',minute:'2-digit'}) : '';
  }
  function render() {
    const item=current();
    const visible=!!item && feed.hidden;
    el('empty').hidden=!!state.rows.length;
    button('show').hidden=!state.rows.length || (!item && !feed.hidden);
    button('show').disabled=busy;
    button('show').setAttribute('aria-expanded',String(!feed.hidden));
    put(button('show'),feed.hidden ? words.show+' ('+state.rows.length+')' : words.back);
    detail.hidden=!visible;
    el('compose').hidden=send.hidden=!visible || !item?.canReply;
    review.hidden=!visible || !item?.canReview;
    put(button('open-chat').querySelector('span')!, visible ? words.open : words.chat);
    button('open-chat').disabled=busy;
    put(el('tip'),!visible ? '' : item.canReview ? words.reviewHint : item.canReply ? words.short : item.status==='question' ? words.full : '');
    review.disabled=reply.readOnly=busy;
    send.disabled=busy || !reply.value.trim();
    if(!visible) return;
    reply.maxLength=item.limit;
    detail.dataset.status=item.status;
    put(detail.querySelector('h2')!,item.title);
    put(detail.querySelector('time')!,time(item.time));
    el('symbol').setAttribute('d',item.status==='succeeded' ? 'M5 12l4 4 10-10' : item.status==='failed' ? 'M12 5v9m0 4v1' :
      'M4 4h16v13H9l-5 4V4m5 6h6');
    const path = detail.querySelector('.path')!;
    path.textContent = [item.agent,item.model,item.project].filter(Boolean).join(' · ');
    showMark(path, item.mark);
    put(el('text'),item.text);
    el('partial').hidden=!item.partial;
  }
  function choose(id:string) {
    if(!busy && id!==selected) {
      dismissed=state.notice;
      pendingText='';
      el('recovery').hidden=true;
      put(el('recovery').querySelector('p')!,'');
      put(el('status'),'');
    }
    selected=id;
    reply.value=drafts.get(id) ?? '';
    feed.hidden=true;
    render();
    document.querySelector('main')!.scrollTop=0;
  }
  button('show').onclick=()=>{
    if(busy) return;
    feed.hidden=!feed.hidden;render();
    el('recovery').hidden=!feed.hidden || !pendingText;
    if(!feed.hidden) feed.querySelector('button')?.focus();
  };
  panel.updateBar = (next,follow)=>{
    state=next;
    busy=next.locked;
    if(busy || follow || dismissed!==next.notice) dismissed='';
    document.documentElement.style.colorScheme=state.theme==='system'?'light dark':state.theme;
    for(const id of drafts.keys()) if(!next.rows.some(row=>row.id===id)) drafts.delete(id);
    const wasFocused=(document.activeElement as HTMLElement)?.dataset.row;
    const wasSelected=selected;
    if(state.notice==='sent') pendingText='';
    if(wasSelected && !current() && !busy && !pendingText && state.notice!=='sent' && !follow)
      pendingText=reply.value;
    const recover=el('recovery');
    recover.hidden=!pendingText || busy || (!feed.hidden && !!selected) ||
      (!!current() && state.notice!=='refused' && state.notice!=='uncertain');
    put(recover.querySelector('h2')!,words.unsent);
    put(recover.querySelector('p')!,recover.hidden?'':pendingText);
    if(follow && next.rows.some(row=>row.id===follow)) {choose(follow);dismissed='';}
    if(!current()) {
      selected='';reply.value='';
      if(!wasSelected && !busy && !pendingText && !state.notice) {
        const first=next.rows.find(row=>row.status==='question'||row.status==='review') ?? next.rows[0];
        if(first) choose(first.id);
      } else feed.hidden=false;
    }
    feed.replaceChildren();
    for(const row of next.rows){
      const entry=document.createElement('button');
      entry.dataset.status=row.status;
      entry.disabled=busy;
      entry.dataset.row=row.id;
      entry.setAttribute('aria-current',String(selected===row.id));
      const title=document.createElement('span'), meta=document.createElement('small'), at=document.createElement('time');
      put(title,row.title);put(meta,row.agent+' · '+row.project);put(at,time(row.time));
      showMark(meta, row.mark);
      entry.append(title,at,meta);
      entry.onclick=()=>{if(busy) return;choose(row.id);detail.querySelector('h2')!.focus();};
      feed.append(entry);
      if(wasFocused===row.id && !feed.hidden) entry.focus();
    }
    render();
    put(el('status'),state.notice && state.notice!==dismissed ? words[state.notice] : next.rows.length && next.rows[0]!.id!==selected && feed.hidden ? words.newItem : '');
    if(wasSelected && !current()) button('close').focus();
  };
  panel.selectBar=id=>{
    if(busy) return;
    if(state.rows.some(row=>row.id===id)) choose(id);
    else {
      selected='';reply.value='';feed.hidden=false;render();put(el('status'),words.stale);
    }
    button('close').focus();
  };
  panel.updateBar(initial);
  if(ref) panel.selectBar(ref);
  button('close').focus();
  return panel.waitForBar();
}
export function installPanel(state:BarUpdate,ref?:string) {
  const logos = Object.fromEntries(brandKeys.map(id => [id, resolveModelLogoDataUrl(id)]));
  return '('+mount.toString()+')('+JSON.stringify(copy)+','+JSON.stringify(state)+','+JSON.stringify(logos)+','+JSON.stringify(ref)+')';
}
