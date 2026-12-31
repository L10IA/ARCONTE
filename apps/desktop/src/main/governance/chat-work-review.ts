import { resolveModelLogoDataUrl } from '../model-logo.ts';
import * as electron from 'electron';
import { randomUUID } from 'node:crypto';
import { markSessionHardened } from '../web-security-policy.ts';
import { barBounds, barTheme, activeSurface, type SurfacePermission } from '../bar-surface.ts';
import { permissionPreview, renderPush } from '../push-page.ts';
import type { DelegationDecision } from '../../../../../packages/contracts/src/policy-broker.ts';

interface ChatReview {
  /** Main callback. Only the short explanation crosses into the isolated dialog. */
  remember?: { explanation: string; chosen(): void };
  contextNote?: string;
  standalone?: boolean;
  instruction?: string;
  project: string;
  root: string;
  agent: string;
  model: string;
  effort?: string;
  account?: string;
  kind: 'send' | 'write' | 'check' | 'test' | 'json';
  path?: string;
  before?: string | null;
  content: string;
}

interface ReviewPage {
  bar?: boolean;
  theme?: 'light'|'dark';
  remember?: string;
  /** Sin el botón de «esta sesión»: aprobar una vez ya vale para la conversación entera. */
  onceOrAlways?: boolean;
  kind: ChatReview['kind'] | 'delegation';
  title: string;
  action: string;
  note: string;
  label: string;
  rows: [string, string][];
  modelRows?: [number, string][];
  before?: string;
  content: string;
}

const timeoutMs = 300_000;
type Selection = boolean | 'always' | 'session';
const tails = new WeakMap<electron.BrowserWindow, Promise<Selection>>();
const unsafeLabel = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

const readable = (rows: ReviewPage['rows']) =>
  rows.every(([, value]) => typeof value === 'string' && !!value.trim() && value.isWellFormed() && !unsafeLabel.test(value));

function describe(input: ChatReview): ReviewPage | null {
  const { kind, project, root, agent, model, account, path, before, content } = input;
  if (typeof content !== 'string' || !content.isWellFormed()) return null;
  const client = agent==='codex'?'Codex':agent==='claude-code'?'Claude Code':agent;
  const rows: ReviewPage['rows'] = [['Proyecto', project], ['Carpeta', root], ['Agente', client], ['Modelo', model]];
  const modelRows: [number, string][] = [[rows.length - 1, model]];
  if (input.effort) rows.push(['Esfuerzo', input.effort]);
  if (kind==='send' && input.standalone) {
    rows.push(['Contexto','Sin archivos de proyecto. Revisa aquí el mensaje y cualquier contexto añadido.']);
  }
  if (account !== undefined) rows.push(['Cuenta y destino', account]);
  if (input.contextNote) rows.push(['Memoria y ahorro', input.contextNote]);
  if (kind !== 'send') {
    if (!path || (kind !== 'write' && before !== undefined && before !== content)) return null;
    rows.push(['Archivo', path]);
  }
  if (!readable(rows)) return null;
  const base = { kind, rows, content, modelRows };
  switch (kind) {
    case 'send':
      return { ...base, title: '¿Enviar este texto al agente?', action: 'Enviar una vez', label: 'Texto que recibirá',
        ...(input.account && input.remember && {remember:input.remember.explanation}),
        note: 'Se usará tu sesión y puede consumirse cuota. El agente recibe el texto sin herramientas. Cada cambio o ejecución necesita otro permiso.' };
    case 'write':
      if (before === null) return { ...base, title: '¿Crear este archivo?', action: 'Crear una vez', label: 'Contenido nuevo',
        note: 'Se guardará este contenido en la ruta indicada. Si ya existe un archivo, se cancelará la creación.' };
      if (typeof before !== 'string' || !before.isWellFormed()) return null;
      return { ...base, before, title: '¿Reemplazar este archivo?', action: 'Reemplazar una vez', label: 'Contenido propuesto',
        note: 'Se sustituirá el archivo completo. Revisa lo que se perderá antes de autorizar el cambio.' };
    case 'check':
    case 'test': {
      const test = kind === 'test';
      rows.push(['Operación', test ? 'node --test --test-isolation=none' : 'node --check']);
      rows.push(['Entorno', 'Node.js local · copia temporal de este archivo · hasta 10 s']);
      return { ...base, title: test ? '¿Ejecutar esta prueba?' : '¿Comprobar la sintaxis?', label: 'Archivo seleccionado',
        action: test ? 'Ejecutar una vez' : 'Comprobar una vez',
        note: test ? 'Solo para pruebas de confianza. Se ejecuta una copia de este archivo, sin dependencias locales. Las restricciones de Node no aíslan código malicioso.'
          : 'Node.js analizará la sintaxis de la copia sin ejecutar el programa.' };
    }
    case 'json':
      return { ...base, title: '¿Validar este JSON?', action: 'Validar una vez', label: 'Archivo seleccionado',
        note: 'Se comprobará el formato del archivo localmente, sin ejecutar código ni modificarlo.' };
    default: return null;
  }
}

// La dirección contiene solo la página estática. Nunca incluye el texto del proyecto.
const page = `<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<style>
img.model-mark{width:20px;height:20px;padding:2px;border-radius:3px;background:#fdfcf9;object-fit:contain;display:inline-block;vertical-align:calc((1cap - 20px)/2);flex:none;margin-right:6px}
:root{color-scheme:light dark;--paper:light-dark(#f4f3ef,#202120);--card:light-dark(#fdfcf9,#272826);
 --ink:light-dark(#292824,#f1eee5);--muted:light-dark(#605f58,#bebdb5);--line:light-dark(#cbc9bf,#42443f);
 --accent:light-dark(#9d462f,#eab467);--allow:light-dark(#2f6344,#add0b7);--deny:light-dark(#a23332,#f3aba2)}
*{box-sizing:border-box}
body{margin:0;display:grid;grid-template-rows:minmax(0,1fr) auto;height:100dvh;background:var(--paper);color:var(--ink);font:15px/1.48 "Segoe UI",sans-serif}
main{padding:clamp(14px,3vw,26px);overflow:auto;overflow-wrap:anywhere;scrollbar-gutter:stable}
header{font-weight:700;letter-spacing:.09em;font-size:12px}
header::before{content:"";display:inline-block;width:8px;height:8px;background:var(--accent);margin-right:9px}
h1{margin:12px 0 5px;line-height:1.24;font-size:clamp(21px,4vw,26px)}
p{margin:0 0 16px}
dl,pre{background:var(--card);border:1px solid var(--line);padding:14px;border-radius:7px;margin:0}
dl{display:grid;grid-template-columns:minmax(8em,20%) minmax(0,1fr);gap:6px 12px}
dt,small{color:var(--muted)}
dd,pre{margin:0;white-space:break-spaces;overflow-wrap:anywhere;unicode-bidi:isolate}
.files{display:grid;gap:16px;margin-top:20px}
section{min-width:0}
h2{margin:0;font:600 15px/1.45 "Segoe UI",sans-serif}
small{display:block;margin:2px 0 8px}
pre{font:14px/1.55 "Cascadia Mono",Consolas,monospace;tab-size:4;min-height:3.6em}
#warning{margin-top:12px;font-weight:600;color:var(--deny)}
footer{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:12px;padding:14px 22px;border-top:1px solid var(--line)}
button{min-height:44px;padding:8px 16px;border-radius:6px;border:1px solid var(--deny);color:var(--deny);background:var(--card);font:600 15px/1.4 "Segoe UI",sans-serif;cursor:pointer}
#confirm{background:var(--allow);border-color:var(--allow);color:var(--paper)}
#always{color:var(--ink);border-color:var(--accent)}
#session{color:var(--ink);border-color:var(--line)}
body.bar{font-size:14px;border-top:3px solid var(--accent)}
body.bar main{padding:15px 17px}
body.bar h1{font-size:21px}
body.bar dl{font-size:13px;gap:3px 10px;padding:11px}
body.bar footer{padding:12px;gap:8px}
body.bar button{font-size:14px;padding:8px 12px;min-height:40px}
body.bar #deny{margin-right:auto}
body.bar #duration{font-size:13px;padding:8px 10px}
body.bar .files{margin-top:14px}
@media(max-width:420px){body.bar footer{display:grid;grid-template-columns:1fr 1fr}body.bar #deny{width:100%}#session[hidden]~#always:not([hidden]){grid-column:1/-1}}
#duration{padding:10px 12px;border-left:3px solid var(--accent);background:var(--card)}
button:disabled{opacity:.55;cursor:default}
button:hover:enabled{text-decoration:underline;text-underline-offset:3px}
:focus-visible{outline:3px solid var(--ink);outline-offset:3px}
main:focus-visible{outline-offset:-4px}
@media(min-width:740px){.files.compare{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:470px){dl{grid-template-columns:1fr;gap:1px}dt:not(:first-child){margin-top:7px}footer{padding:10px;gap:10px}button{padding:8px 10px}}
@media(forced-colors:active){header::before{border:1px solid CanvasText}#confirm{border:4px double ButtonText}button{border:1px solid ButtonText}}
</style></head><body>
<main tabindex="0" aria-labelledby="heading">
<header>ARCONTE · PERMISO DE CHAT</header>
<h1 id="heading">Revisar solicitud</h1><p id="note"></p><p id="duration" hidden></p>
<dl id="summary"></dl>
<p id="warning" hidden>El texto contiene caracteres invisibles o de dirección. Se muestran como códigos Unicode para su revisión.</p>
<p id="change" hidden></p>
<div id="files" class="files">
<section id="previous" hidden><h2 id="beforeLabel">Contenido actual</h2><small id="beforeSize"></small><pre id="before" aria-labelledby="beforeLabel"></pre></section>
<section><h2 id="label"></h2><small id="contentSize"></small><pre id="content" aria-labelledby="label"></pre></section>
</div></main>
<footer><button id="deny" type="button">Denegar</button>
<button id="confirm" type="button" aria-describedby="note" disabled>Permitir una vez</button>
<button id="session" type="button" hidden disabled>Permitir durante esta sesión</button>
<button id="always" type="button" aria-describedby="duration" hidden disabled>Permitir siempre</button></footer>
</body></html>`;
const address = 'data:text/html;charset=utf-8;base64,' + Buffer.from(page).toString('base64');

// Only Main has the language runtime. Serialize every label as data so that
// the isolated document evaluates a self-contained function in both languages.
function displayData(info: ReviewPage) {
  const size = (text: string) => {
    const bytes = Buffer.byteLength(text, 'utf8');
    return bytes ? bytes.toLocaleString('es-MX') + ' bytes' : 'Vacío · 0 bytes';
  };
  let change = '';
  if (info.before !== undefined) {
    const previous=info.before;
    let offset=0, line=1;
    while(offset<previous.length && previous[offset]===info.content[offset]) {
      if(previous[offset]==='\n') line++;
      offset++;
    }
    change=previous===info.content ? 'Las dos versiones son idénticas.' :
      'El primer cambio está en la línea '+line+'. Compara las dos versiones completas.';
  }
  const marks = Object.fromEntries((info.modelRows ?? []).map(([index, model]) => [index, resolveModelLogoDataUrl(model)]));
  return { ...info, marks, change, contentSize:size(info.content), beforeSize:size(info.before ?? '') };
}

// Se ejecuta en la ventana sin preload. Los datos externos siempre se insertan como texto.
function interact(info: ReturnType<typeof displayData>): Promise<Selection> {
  const el = (id: string) => document.getElementById(id)!;
  const allow = el('confirm') as HTMLButtonElement;
  const deny = el('deny') as HTMLButtonElement;
  if (info.bar) document.body.classList.add('bar');
  if (info.theme) document.documentElement.style.colorScheme=info.theme;
  document.body.dataset.kind = info.kind;
  el('heading').textContent = info.title;
  el('note').textContent = info.note;
  el('label').textContent = info.label;
  for (const [index, [label, value]] of info.rows.entries()) {
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = label;
    dd.textContent = value;
    const source = info.marks[index];
    if (source) {
      const img = document.createElement('img');
      img.className = 'model-mark';
      img.alt = '';
      img.src = source;
      dd.prepend(img);
    }
    el('summary').append(dt, dd);
  }
  const show = (name: string, value: string) => {
    el(name + 'Size').textContent = name === 'before' ? info.beforeSize : info.contentSize;
    el(name).textContent = value.replace(/[\p{Cf}\p{Zl}\p{Zp}\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]|\r(?!\n)/gu, char => {
      el('warning').hidden = false;
      return '⟦U+' + char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0') + '⟧';
    });
  };
  if (info.before !== undefined) {
    el('change').textContent=info.change;
    el('change').hidden=false;
    el('previous').hidden = false;
    el('files').classList.add('compare');
    show('before', info.before);
  }
  show('content', info.content);
  allow.textContent = info.action;
  deny.focus();
  return new Promise<Selection>(resolve => {
    deny.addEventListener('click', () => resolve(false));
    document.addEventListener('keydown', event => { if (event.key === 'Escape') resolve(false); });
    if ((info.kind === 'send' || info.kind === 'delegation') && info.remember) {
      if (info.kind === 'delegation' && !info.onceOrAlways) {
        const session = el('session') as HTMLButtonElement;
        session.addEventListener('click', event => {
          if (event.isTrusted && document.hasFocus() && !document.hidden && !session.disabled) resolve('session');
        });
        session.hidden = session.disabled = false;
      }
      const always = el('always') as HTMLButtonElement;
      el('duration').textContent = info.remember;
      el('duration').hidden = always.hidden = false;
      always.addEventListener('click', event => {
        if (!event.isTrusted || !document.hasFocus() || document.hidden || always.disabled) return;
        always.disabled = allow.disabled = true;
        resolve('always');
      });
      always.disabled = false;
    }
    allow.addEventListener('click', event => {
      if (!event.isTrusted || !document.hasFocus() || document.hidden || allow.disabled) return;
      allow.disabled = true;
      resolve(true);
    });
    allow.disabled = false;
  });
}

// Las particiones de Electron sobreviven a sus ventanas. Usar solo una en
// memoria, exclusiva de la página estática y sin descargas ni tráfico externo.
let partition: electron.Session | undefined;
function reviewSession() {
  if (partition) return partition;
  const isolated = electron.session.fromPartition('arconte-chat-review-' + randomUUID(), { cache: false });
  isolated.setPermissionRequestHandler((_sender, _permission, answer) => answer(false));
  isolated.setPermissionCheckHandler(() => false);
  isolated.setDevicePermissionHandler(() => false);
  isolated.on('will-download', event => event.preventDefault());
  isolated.webRequest.onBeforeRequest((details, answer) => {
    answer({ cancel: details.resourceType !== 'mainFrame' || details.url !== address });
  });
  markSessionHardened(isolated);
  partition = isolated;
  return partition;
}

async function present(parent: electron.BrowserWindow, info: ReviewPage, signal: AbortSignal, anchor?: SurfacePermission, agent=''): Promise<Selection> {
  if (signal.aborted || parent.isDestroyed() || parent.webContents.isDestroyed()) return false;
  const { BrowserWindow, screen } = electron;
  const area = (anchor ? screen.getDisplayNearestPoint(screen.getCursorScreenPoint()) : screen.getDisplayMatching(parent.getBounds())).workArea;
  const width = Math.min(info.before !== undefined ? 986 : 720, area.width);
  const height = Math.min(784, area.height);
  const win = new BrowserWindow({
    show: false, autoHideMenuBar: true, title: 'Permiso de chat · ARCONTE',
    ...(anchor ? { ...barBounds(area, info.before !== undefined ? 820 : 504, 740), skipTaskbar:true, alwaysOnTop:true,
        ...(anchor.previewLanguage && {frame:false}) }
      : { parent, modal:true, width, height }),
    minWidth: Math.min(300, width), minHeight: Math.min(anchor?.previewLanguage?160:300, height),
    minimizable: false, fullscreenable: false,
    webPreferences: {
      session: reviewSession(), contextIsolation: true, nodeIntegration: false, sandbox: true,
      nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false, webviewTag: false,
      webSecurity: true, allowRunningInsecureContent: false, spellcheck: false, devTools: false,
    },
  });
  const contents = win.webContents;
  const deadline = performance.now() + timeoutMs;
  const closed = Promise.withResolvers<false>();
  let invalid = false;
  const cancel = () => { invalid = true; closed.resolve(false); };
  const timer = setTimeout(cancel, timeoutMs);
  const live = () => !invalid && !signal.aborted && performance.now() < deadline &&
    !parent.isDestroyed() && !parent.webContents.isDestroyed() && !win.isDestroyed() &&
    !contents.isDestroyed() && contents.getURL() === address;
  try {
    signal.addEventListener('abort', cancel, { once: true });
    win.setMenu(null);
    anchor?.shown(win);
    if (win.isDestroyed()) return false;
    win.setContentProtection(true);
    win.once('closed', cancel);
    win.once('unresponsive', cancel);
    contents.once('destroyed', cancel);
    contents.once('render-process-gone', cancel);
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', event => event.preventDefault());
    contents.on('will-frame-navigate', event => event.preventDefault());
    contents.on('will-redirect', event => event.preventDefault());
    contents.on('will-attach-webview', event => event.preventDefault());
    contents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape') {
        event.preventDefault();
        cancel();
      }
    });
    await Promise.race([win.loadURL(address), closed.promise]);
    if (!live()) return false;
    contents.once('did-start-navigation', cancel);
    if(anchor) {
      const theme=await Promise.race([barTheme(parent),closed.promise]);
      if(!live()) return false;
      info={ ...info, bar:true, ...(theme==='dark'||theme==='light'?{theme}:{}),
        ...(info.kind==='send' && {action:'Permitir'}) };
    }
    if (anchor?.previewLanguage) {
      // No message, account or project details are injected until the person
      // opens this exact request. Expanding it cannot grant a permission.
      win.setBounds(barBounds(area,408,204));
      const preview=contents.executeJavaScript(renderPush(permissionPreview(agent,info.kind),anchor.previewLanguage,info.theme??'system'));
      win.showInactive();
      const response=await Promise.race([preview,closed.promise]);
      if(response!=='open'||!live()||!win.isVisible()||!win.isFocused()) return false;
      await Promise.race([contents.executeJavaScript('window.clearPush()'),closed.promise]);
      if(!live() || !win.isVisible() || !win.isFocused()) return false;
      win.setBounds(barBounds(area,info.before!==undefined?820:504,740));
    }
    if(anchor?.beforeDetail?.()===false) return false;
    const script = '(' + interact.toString() + ')(' + JSON.stringify(displayData(info)) + ')';
    win.show();
    win.focus();
    const answer: unknown = await Promise.race([contents.executeJavaScript(script), closed.promise]);
    if (!live() || !win.isVisible() || !win.isFocused()) return false;
    anchor?.decided?.();
    if (info.kind === 'delegation' && info.remember && (answer === 'session' || answer === 'always')) return answer;
    if (answer === 'always' && info.kind === 'send' && info.remember) return 'always';
    return answer === true;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
    if (!win.isDestroyed()) win.destroy();
  }
}

// Una sola decisión visible por ventana. Cancelar una solicitud en cola no
// permite a su sucesora adelantar el permiso que ya está en pantalla.
export async function reviewChatWork(parent: electron.BrowserWindow, input: ChatReview, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted || parent.isDestroyed() || parent.webContents.isDestroyed()) return false;
  const info = describe(input);
  if (!info) return false;
  // Short, human-readable preview in the companion. Never replace or abbreviate
  // the exact outbound payload or the account/permission scope in the review.
  const instruction=input.instruction;
  if (activeSurface(parent) && info.kind==='send' && instruction?.trim() &&
      instruction.length<=320 && instruction.isWellFormed() &&
      !unsafeLabel.test(instruction.replace(/\r?\n/g,''))) {
    info.rows.unshift(['Tu mensaje',instruction]);
    info.modelRows = info.modelRows?.map(([index, id]) => [index + 1, id]);
  }
  const accepted = await queueReview(parent, input.agent, info, signal);
  if (!accepted || signal.aborted || accepted === 'session') return false;
  if (accepted === 'always') {
    if (input.kind !== 'send' || !input.remember) return false;
    input.remember.chosen();
  }
  return true;
}

/** Los permisos de proyectos comparten el control de identidad y la cola. */
export async function reviewBarDelegation(parent: electron.BrowserWindow, agent: string, view: {
  question: string; detail: string; client: string; action: string;
}, reusable: boolean, signal: AbortSignal): Promise<DelegationDecision> {
  if (!activeSurface(parent)) return 'deny';
  const accepted = await queueReview(parent, agent, {
    kind:'delegation', title:view.question, label:'Alcance del permiso', content:view.detail,
    note:view.action, rows:[['Agente',view.client]], action:'Permitir una vez',
    ...(reusable && {remember:'Puedes retirar el permiso en Política. Solo cubre la cuenta y el alcance indicados.'}),
  }, signal);
  if (signal.aborted || !accepted) return 'deny';
  if (accepted === true) return 'allow-once';
  return !reusable ? 'deny' : accepted === 'session' ? 'allow-session' : 'allow-always';
}

/** El chat en vivo se aprueba entero antes de que un agente vea el proyecto. */
export async function reviewLiveChat(parent: electron.BrowserWindow, agent: string, view: Pick<ReviewPage, 'title' | 'action' | 'note' | 'rows' | 'content' | 'modelRows' | 'remember'>,
  signal: AbortSignal): Promise<boolean | 'always'> {
  if (!readable(view.rows) || !view.content.isWellFormed()) return false;
  const answer = await queueReview(parent, agent, { ...view, kind: 'delegation', label: 'Qué apruebas', onceOrAlways: true }, signal);
  return !signal.aborted && answer !== 'session' && answer;
}

async function queueReview(parent: electron.BrowserWindow, agent: string, info: ReviewPage, signal: AbortSignal): Promise<Selection> {
  if (signal.aborted || parent.isDestroyed() || parent.webContents.isDestroyed()) return false;
  const owner = parent.webContents;
  const controller = new AbortController();
  const interrupted = Promise.withResolvers<false>();
  const stop = () => { controller.abort(); interrupted.resolve(false); };
  signal.addEventListener('abort', stop, { once: true });
  parent.once('closed', stop);
  owner.once('destroyed', stop);
  owner.once('did-start-navigation', stop);
  owner.once('render-process-gone', stop);
  const prior = tails.get(parent) ?? Promise.resolve(false);
  const surface = activeSurface(parent);
  const decision = prior.then(async () => {
    if (controller.signal.aborted || (surface && activeSurface(parent) !== surface)) return false;
    const anchor = surface?.permission(agent, controller.signal);
    try {
      if (anchor && !await anchor.beforeShow()) return false;
      return await present(parent, info, controller.signal, anchor, agent);
    } finally { anchor?.end(); }
  }).catch(() => false);
  tails.set(parent, decision);
  void decision.then(() => { if (tails.get(parent) === decision) tails.delete(parent); });
  try {
    const accepted = await Promise.race([decision, interrupted.promise]);
    return !controller.signal.aborted && !signal.aborted ? accepted : false;
  } finally {
    signal.removeEventListener('abort', stop);
    parent.removeListener('closed', stop);
    owner.removeListener('destroyed', stop);
    owner.removeListener('did-start-navigation', stop);
    owner.removeListener('render-process-gone', stop);
  }
}
