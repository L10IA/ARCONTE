import type { BrandKit, ProtoElement, ProtoScreen, Prototype } from '../../../../packages/contracts/src/lienzo-prototype.ts';
import { computeWcagContrastRatio } from '../../../../packages/contracts/src/visual-studio.ts';

/**
 * El editor, el reproductor y la descarga recorren este mismo árbol declarativo.
 * Solo los constructores de este archivo eligen etiquetas, atributos y estilos.
 * Los textos de maquetas/agentes nunca son HTML, rutas de navegación ni scripts.
 */
type Tag = 'section' | 'header' | 'div' | 'span' | 'p' | 'img' | 'h1' | 'button' | 'label' | 'input' | 'small' | 'strong';
type Attributes = Record<string, string | boolean | number>;
type Vars = Record<string, string>;
type Child = SurfaceNode | string;
export type SurfaceNode = { tag: Tag; attrs: Attributes; children: Child[]; vars?: Vars };
type Assets = Record<string, string>;

function el(tag: Tag, cls: string, children: Child[] = [], attrs: Attributes = {}, vars?: Vars): SurfaceNode {
  return { tag, attrs: { class: cls, ...attrs }, children, vars };
}

const cssColor = (value: string | undefined, fallback: string) =>
  typeof value === 'string' && /^#[a-f\d]{6}$/i.test(value) ? value : fallback;
const clamp = (value: number | undefined, min: number, max: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : min;
const fontName = (value: string) =>
  typeof value === 'string' && /^[\p{L}\p{N} .-]{1,64}$/u.test(value) ? '"' + value + '"' : '"Segoe UI"';

function readable(bg: string, preferred?: string) {
  if (preferred && computeWcagContrastRatio(preferred, bg).aaNormal) return preferred;
  return computeWcagContrastRatio('#000000', bg).ratio > computeWcagContrastRatio('#ffffff', bg).ratio
    ? '#000000' : '#ffffff';
}

function palette(brand: BrandKit): Vars {
  const bg = cssColor(brand.background, '#F5F6FA');
  const primary = cssColor(brand.primary, '#204B8C');
  const ink = readable(bg, cssColor(brand.ink, '#192332'));
  const light = readable(bg) === '#000000';
  return {
    bg, primary, ink,
    accent: cssColor(brand.accent, '#D96638'),
    link: readable(bg, primary),
    danger: readable(bg, light ? '#a21324' : '#ffb4bc'),
    paper: light ? '#ffffff' : '#101116',
    on: readable(primary),
    radius: clamp(brand.radius, 0, 64) + 'px',
    font: fontName(brand.font),
    heading: fontName(brand.headingFont),
  };
}

function localImage(assets: Assets, path?: string) {
  if (!path || !Object.hasOwn(assets, path)) return;
  const source = assets[path];
  if (typeof source !== 'string' || !/^data:image\/(?:png|jpeg|webp|gif);base64,[a-z\d+/]+={0,2}$/i.test(source)) return;
  return source;
}

function scene() {
  return el('div', 'pt-scene', [el('span', 'pt-orbit'), el('span', 'pt-sun')], { 'aria-hidden': 'true' });
}

function masthead(brand: BrandKit, assets: Assets, login: boolean) {
  const logo = localImage(assets, brand.logoPath);
  const mark = logo ? el('img', 'pt-logo', [], { src: logo, alt: '' }) : el('span', 'pt-sign', [], { 'aria-hidden': 'true' });
  return el('header', 'pt-mast', [
    el('div', 'pt-brand', [mark, el('span', 'pt-brand-name', [brand.name])]),
    ...(login ? [scene()] : []),
  ]);
}

function inputFor(item: ProtoElement, index: string, editing: boolean): SurfaceNode {
  const email = item.kind === 'email';
  const password = item.kind === 'password';
  const caption = item.text.trim() || (email ? 'Correo electrónico' : password ? 'Contraseña' : 'Campo de prueba');
  const placeholder = email ? 'nombre@example.org' : password ? 'Mínimo 8 caracteres' : 'Escribe un ejemplo';
  const message = email ? `Usa un correo de ejemplo como ${placeholder}.`
    : password ? 'Escribe una contraseña ficticia de al menos 8 caracteres.' : 'Completa este campo con un dato de ejemplo.';
  const visibleLabel = el('span', 'pt-caption', [caption]);
  if (editing) return el('div', 'pt-field', [visibleLabel, el('span', 'pt-input pt-demo', [placeholder])]);
  const errorId = 'pt-error-' + index;
  // Sin formulario nativo ni atributo name. Los valores de prueba no se serializan.
  const attrs: Attributes = {
    type: email ? 'email' : password ? 'password' : 'text',
    placeholder, autocomplete: password ? 'new-password' : 'off', maxlength: 200,
    spellcheck: 'false', autocapitalize: 'none', 'aria-label': caption, 'aria-errormessage': errorId,
    ...(item.required ? { required: true } : {}),
    ...(password ? { minlength: 8, pattern: '(?=.*\\S).{8,}' } : email ? { pattern: '.+@.+[.].+' } : { pattern: '.*\\S.*' }),
  };
  return el('label', 'pt-field', [
    visibleLabel,
    el('input', 'pt-input', [], attrs),
    el('small', 'pt-error', [message], { id: errorId, role: 'alert', 'data-proto-error': '', hidden: true }),
  ]);
}

function content(item: ProtoElement, assets: Assets, index: string, editing: boolean, destinations: Set<string>) {
  switch (item.kind) {
    case 'heading': return el(editing ? 'div' : 'h1', 'pt-heading', [item.text]);
    case 'text': return el('p', 'pt-text', [item.text]);
    case 'button':
      return el('button', 'pt-button', [item.text || 'Continuar'], {
        type: 'button', 'data-proto-target': item.targetId && destinations.has(item.targetId) ? item.targetId : '',
      });
    case 'email': case 'password': case 'input': return inputFor(item, index, editing);
    case 'card': {
      const [value, ...label] = item.text.split('\n');
      return el('div', 'pt-card', label.length
        ? [el('strong', 'pt-value', [value ?? '']), el('span', 'pt-caption', [label.join('\n')])]
        : [el('span', 'pt-caption', [item.text])]);
    }
    case 'shape': return el('div', 'pt-shape', [], editing ? {} : { 'aria-hidden': 'true' });
    case 'image': {
      const source = localImage(assets, item.imagePath);
      return el('div', 'pt-image', source
        ? [el('img', 'pt-photo', [], { src: source, alt: item.text || 'Imagen' })]
        : [el('span', 'pt-image-missing', [item.text || 'Imagen no disponible'])]);
    }
  }
}

function positioned(item: ProtoElement): boolean {
  return [item.x, item.y, item.width, item.height].every(Number.isFinite);
}

function elementVars(item: ProtoElement, base: Vars, outline: boolean, plane: boolean, onBand: boolean): Vars {
  const vars: Vars = {};
  const fill = cssColor(item.fill, '');
  const ink = cssColor(item.color, '');
  if (fill) vars.fill = fill;
  if (ink || fill) {
    const background = fill || ((item.kind === 'button' && !outline) || onBand ? base.primary! : base.bg!);
    vars.fg = readable(background, ink || undefined);
  }
  if (item.fontSize !== undefined) vars.size = clamp(item.fontSize, 12, 144) + 'px';
  if (plane) {
    const x = clamp(item.x, 0, 99);
    const y = clamp(item.y, 0, 99);
    vars.x = x + '%';
    vars.y = y + '%';
    vars.w = clamp(item.width, 1, 100 - x) + '%';
    vars.h = clamp(item.height, 1, 100 - y) + '%';
  }
  return vars;
}

export function prototypePage(
  prototype: Prototype, screen: ProtoScreen, brand: BrandKit, assets: Assets,
  options: { editing?: boolean; selectedId?: string | null; readOnly?: boolean } = {},
): SurfaceNode {
  const readOnly = !!options.readOnly;
  const editing = !!options.editing && !readOnly;
  const login = screen.kind === 'login';
  const dashboard = screen.kind === 'dashboard';
  const outline = brand.buttonStyle === 'outline';
  const base = palette(brand);
  const destinations = new Set(prototype.screens.map(item => item.id));
  const pageIndex = prototype.screens.indexOf(screen);
  const elements = screen.elements;
  const body: SurfaceNode[] = [];
  const band: SurfaceNode[] = [];
  const placed: SurfaceNode[] = [];
  let cards: SurfaceNode[] = [];
  const finishCards = () => {
    if (cards.length) body.push(el('div', 'pt-cards', cards));
    cards = [];
  };
  const firstBlock = elements.findIndex(item => item.kind !== 'heading' && item.kind !== 'text');
  for (const [i, item] of elements.entries()) {
    // En revisión no se monta ningún control, ni siquiera deshabilitado. El texto
    // sigue en el árbol de accesibilidad y el flujo no puede activarse por error.
    const field = ['email', 'password', 'input'].includes(item.kind);
    const node = content(item, assets, pageIndex + '-' + i, editing || (readOnly && field), destinations);
    if (!node) continue;
    if (readOnly && item.kind === 'button') {
      const destination = prototype.screens.find(target => target.id === item.targetId);
      node.tag = 'div';
      node.attrs = { class: 'pt-button', role: 'group', 'aria-label': destination ? 'Botón hacia ' + destination.name : 'Botón sin enlace' };
    }
    if (readOnly && field) {
      node.attrs.role = 'group';
      node.attrs['aria-label'] = item.required ? 'Campo obligatorio' : 'Campo opcional';
    }
    const plane = screen.kind === 'custom' && positioned(item);
    const onBand = dashboard && (firstBlock < 0 || i < firstBlock);
    node.attrs['data-proto-element'] = item.id;
    node.vars = elementVars(item, base, outline, plane, onBand);
    if (editing) {
      const chosen = options.selectedId === item.id;
      Object.assign(node.attrs, {
        'data-edit': '', role: 'button', tabindex: 0, 'aria-pressed': String(chosen),
        'aria-label': 'Editar ' + (item.text || (item.kind === 'shape' ? 'forma' : 'elemento')),
        ...(chosen ? { 'data-selected': '' } : {}),
      });
    }
    if (plane) placed.push(node);
    else if (onBand) band.push(node);
    else if (dashboard && item.kind === 'card') cards.push(node);
    else { finishCards(); body.push(node); }
  }
  finishCards();
  if (band.length) body.unshift(el('div', 'pt-band', [scene(), ...band]));
  const inputPresent = elements.some(item => ['email', 'input', 'password'].includes(item.kind));
  const children: SurfaceNode[] = screen.kind === 'custom'
    ? [...(placed.length ? [el('div', 'pt-plane', placed)] : []), ...(body.length ? [el('div', 'pt-free', body)] : [])]
    : body;
  if (inputPresent) {
    const explained = elements.some(item => item.kind === 'text' && /datos (de ejemplo|ficticios)/i.test(item.text));
    children.push(el('p', 'pt-disclaimer', [explained
      ? 'Los datos de prueba no se envían ni se guardan.'
      : 'Usa solo datos ficticios. No se envían ni se guardan.']));
  }
  if (!editing && !readOnly) children.push(el('p', 'pt-alert', ['Este botón aún no tiene una pantalla de destino.'], {
    role: 'alert', hidden: true, 'data-proto-error': '',
  }));
  const layout = login ? 'pt-login' : dashboard ? 'pt-dashboard' : 'pt-custom';
  return el('section', 'pt-page ' + layout + (outline ? ' pt-outline' : ''), [
    masthead(brand, assets, login),
    el('div', 'pt-main', children, inputPresent && !editing && !readOnly ? { role: 'form', 'aria-label': 'Formulario de prueba' } : {}),
  ], { 'data-proto-screen': screen.id, 'aria-label': screen.name, tabindex: -1 }, base);
}

function html(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function markup(node: Child, level: number): string {
  if (typeof node === 'string') return html(node);
  const attrs = { ...node.attrs };
  if (node.vars && Object.keys(node.vars).length) attrs['data-proto-vars'] = JSON.stringify(node.vars);
  const attributes = Object.entries(attrs).map(([key, value]) => value === true
    ? ' ' + key : ' ' + key + '="' + html(String(value)) + '"').join('');
  const indent = '  '.repeat(level);
  const open = indent + '<' + node.tag + attributes + '>';
  if (node.tag === 'input' || node.tag === 'img') return open;
  const nested = node.children.some(child => typeof child !== 'string');
  const content = node.children.map(child => markup(child, level + 1)).join(nested ? '\n' : '');
  return open + (nested ? '\n' + content + '\n' + indent : content) + '</' + node.tag + '>';
}

// El navegador ejecuta únicamente esta rutina fija. Los datos de marca validados
// viajan como atributos escapados. Los hashes se verifican contra la salida final.
export const prototypeStyles = `body { margin: 0; }
body > .pt-root > .pt-page { min-height: 100dvh; }
/* Hoja compartida por el visor local y el documento autónomo. */
.pt-root, .pt-root * { box-sizing: border-box; }
.pt-root {
  color-scheme: light;
  container: proto / inline-size;
  isolation: isolate;
  position: relative;
  width: 100%;
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: 16px;
  line-height: 1.45;
  letter-spacing: normal;
  text-align: left;
}
.pt-root [hidden] { display: none !important; }
.pt-page {
  background: var(--pt-bg);
  color: var(--pt-ink);
  font-family: var(--pt-font), system-ui, sans-serif;
  --pt-line: color-mix(in srgb, var(--pt-ink) 26%, var(--pt-bg));
  --pt-border: color-mix(in srgb, var(--pt-ink) 63%, var(--pt-bg));
  --pt-tint: color-mix(in srgb, var(--pt-primary) 8%, var(--pt-bg));
  --pt-soft: color-mix(in srgb, var(--pt-ink) 82%, var(--pt-bg));
  --pt-surface: color-mix(in srgb, var(--pt-bg) 36%, var(--pt-paper));
  min-width: 0;
  outline: 0;
}
.pt-page :is(h1,h2,p,figure) { margin: 0; }
.pt-page :is(button,input) { font: inherit; line-height: inherit; color: inherit; }
.pt-page :is(button,[role=button]) { cursor: pointer; }
.pt-page :is(button,[role=button],input):focus-visible, .pt-page [data-selected] {
  outline: 3px solid var(--pt-link);
  outline-offset: 3px;
  box-shadow: 0 0 0 3px var(--pt-bg);
}
.pt-page [data-edit]:hover { outline: 2px dashed var(--pt-link); outline-offset: 2px; }
.pt-mast { display: flex; align-items: center; gap: 12px; }
.pt-brand { display: flex; min-width: 0; align-items: center; gap: 10px; color: inherit; font-weight: 700; font-size: 18px; letter-spacing: -.025em; }
.pt-logo { display: block; object-fit: contain; max-width: 106px; height: 36px; }
.pt-sign { flex: none; position: relative; width: 30px; height: 30px; border: 7px solid currentColor; border-radius: 50% 50% 50% 4px; }
.pt-sign::after { content: ""; position: absolute; width: 10px; height: 10px; right: -9px; top: -9px; background: var(--pt-accent); border-radius: 100%; }
.pt-scene { position: absolute; overflow: hidden; inset: 0; pointer-events: none; }
.pt-scene::before, .pt-scene::after, .pt-orbit, .pt-sun { content: ""; position: absolute; display: block; }
.pt-orbit { width: 118%; aspect-ratio: 1; border: 1px solid color-mix(in srgb, var(--pt-on) 37%, transparent); left: 14%; bottom: -15%; border-radius: 50%; }
.pt-orbit::after, .pt-orbit::before { content: ""; position: absolute; inset: 9%; border: inherit; border-radius: 50%; }
.pt-orbit::after { inset: 18%; }
.pt-sun { bottom: 29%; right: 10%; width: 41%; aspect-ratio: 1; border-radius: 100%; background: var(--pt-accent); }
.pt-scene::before { width: 135%; height: 50%; left: -59%; bottom: -15%; border-radius: 100% 100% 0 0; background: color-mix(in srgb, var(--pt-primary) 65%, var(--pt-on)); transform: rotate(27deg); z-index: 1; }
.pt-scene::after { width: 159%; height: 46%; right: -62%; bottom: -25%; border-radius: 100% 100% 0 0; background: color-mix(in srgb, var(--pt-primary) 54%, #051330); transform: rotate(-24deg); z-index: 2; }
.pt-login { display: grid; grid-template-columns: minmax(0, .93fr) minmax(0, 1.2fr); min-height: max(488px, 59cqi); }
.pt-login .pt-mast { overflow: hidden; position: relative; isolation: isolate; display: block; padding: clamp(24px, 4cqi, 58px); color: var(--pt-on); background: var(--pt-primary); }
.pt-login .pt-brand { position: relative; z-index: 3; }
.pt-main { display: grid; min-width: 0; align-content: center; }
.pt-login .pt-main { padding: clamp(28px, 5cqi, 72px); width: 100%; max-width: 600px; justify-self: center; gap: 16px; }
.pt-page [data-proto-element] { min-width: 0; max-width: 100%; }
.pt-page [data-proto-element]:not(.pt-button, .pt-card, .pt-shape) { background-color: var(--pt-fill, transparent); color: var(--pt-fg, inherit); }
.pt-page :is(.pt-heading, .pt-text) { white-space: pre-wrap; }
.pt-page .pt-heading {
  font-family: var(--pt-heading), var(--pt-font), serif;
  font-weight: 700;
  font-size: var(--pt-size, clamp(28px, 4.35cqi, 50px));
  letter-spacing: -.033em;
  line-height: 1.12;
  text-wrap: balance;
}
.pt-page .pt-text { font-size: var(--pt-size, 15px); line-height: 1.55; }
.pt-login .pt-heading + .pt-text { margin-top: -6px; }
.pt-page .pt-field { display: grid; gap: 6px; font-size: var(--pt-size, 14px); font-weight: 600; }
.pt-page .pt-input {
  margin: 0;
  display: block;
  color: var(--pt-ink);
  background: var(--pt-surface);
  border: 1px solid var(--pt-border);
  border-radius: var(--pt-radius);
  font-size: max(15px, var(--pt-size, 15px));
  padding: 11px 13px;
  min-height: 44px;
  min-width: 0;
  width: 100%;
  font-weight: 400;
}
.pt-page .pt-demo, .pt-input::placeholder { color: var(--pt-ink); opacity: .88; }
.pt-error, .pt-alert { font-size: 14px; color: var(--pt-danger); font-weight: 600; }
.pt-alert { margin: 14px 0 0; }
.pt-page .pt-input[aria-invalid=true] { border: 2px solid var(--pt-danger); }
.pt-page .pt-button {
  text-align: center;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 46px;
  min-width: 0;
  font-size: var(--pt-size, 15px);
  font-weight: 650;
  border-radius: var(--pt-radius);
  background: var(--pt-fill, var(--pt-primary));
  color: var(--pt-fg, var(--pt-on));
  border: 2px solid var(--pt-fill, var(--pt-primary));
  padding: 10px 20px;
  line-height: 1.3;
}
.pt-outline .pt-button { background: var(--pt-fill, transparent); color: var(--pt-fg, var(--pt-link)); border-color: currentColor; }
button.pt-button:hover { box-shadow: 0 0 0 3px color-mix(in srgb, var(--pt-primary) 22%, transparent); }
button.pt-button:active { transform: translateY(1px); }
.pt-login .pt-button { margin-top: 4px; }
.pt-disclaimer { font-size: 13px; color: var(--pt-soft); line-height: 1.45; }
.pt-page .pt-image { margin: 0; border-radius: var(--pt-radius); display: grid; place-items: center; min-height: 70px; overflow: hidden; }
.pt-image img { display: block; width: 100%; max-height: 340px; object-fit: contain; }
.pt-shape:not([data-edit]) { pointer-events: none; }
.pt-shape { min-height: 48px; border-radius: var(--pt-radius); background: var(--pt-fill, var(--pt-tint)); }
.pt-page .pt-card {
  display: grid;
  gap: 6px;
  align-content: center;
  font-size: var(--pt-size, 15px);
  background: var(--pt-fill, var(--pt-surface));
  color: var(--pt-fg, var(--pt-ink));
  border: 1px solid var(--pt-line);
  border-radius: var(--pt-radius);
  padding: clamp(14px, 2.8cqi, 28px);
}
.pt-card::before { content: ""; width: 22px; height: 4px; border-radius: 9px; background: var(--pt-accent); margin-bottom: 6px; }
.pt-card strong { font-size: 2em; font-variant-numeric: tabular-nums; line-height: 1.15; }
.pt-card span { white-space: pre-wrap; }
.pt-dashboard, .pt-custom { min-height: 410px; }
.pt-dashboard .pt-mast, .pt-custom .pt-mast {
  min-height: 68px;
  border-bottom: 1px solid var(--pt-line);
  padding: 16px clamp(20px, 5cqi, 60px);
  background: var(--pt-surface);
  color: var(--pt-link);
}
.pt-dashboard .pt-main { gap: 20px; padding: clamp(20px, 5cqi, 60px); }
.pt-band {
  position: relative;
  isolation: isolate;
  padding: clamp(24px, 4cqi, 40px);
  padding-right: 28%;
  overflow: hidden;
  color: var(--pt-on);
  background: var(--pt-primary);
  border-radius: var(--pt-radius);
  display: grid;
  gap: 10px;
}
.pt-band .pt-scene { left: auto; min-width: 130px; width: 28%; opacity: .86; z-index: -1; }
.pt-band .pt-scene::before, .pt-band .pt-scene::after { display: none; }
.pt-band .pt-sun { bottom: -13%; width: 62%; }
.pt-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 145px), 1fr)); gap: clamp(12px, 2cqi, 24px); }
.pt-dashboard .pt-button { justify-self: start; }
.pt-custom .pt-main { display: block; }
.pt-plane { position: relative; width: 100%; aspect-ratio: 16/10; }
.pt-plane [data-proto-element] {
  position: absolute;
  left: var(--pt-x);
  top: var(--pt-y);
  width: var(--pt-w);
  height: var(--pt-h);
  min-height: 0;
  max-height: calc(100% - var(--pt-y));
  overflow: auto;
}
.pt-plane .pt-image img { width: 100%; height: 100%; object-fit: contain; }
.pt-plane :is(.pt-heading,.pt-text) { line-height: 1.15; }
.pt-plane .pt-card, .pt-plane .pt-button { padding: 3px 6px; }
.pt-plane .pt-card::before { display: none; }
.pt-plane .pt-field { gap: 2px; font-size: var(--pt-size, 13px); }
.pt-plane .pt-input { min-height: 32px; padding: 6px; }
.pt-free { display: grid; gap: 16px; padding: 22px; }
.pt-custom .pt-disclaimer, .pt-custom .pt-alert { margin: 12px 22px; }
@container proto (max-width: 570px) {
  .pt-login { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto 1fr; min-height: 0; }
  .pt-login .pt-mast { padding: 18px 22% 18px 20px; min-height: 78px; display: flex; align-items: center; }
  .pt-login .pt-scene { left: auto; width: 25%; }
  .pt-login .pt-main { padding: 24px 20px; }
  .pt-brand { font-size: 17px; }
  .pt-main .pt-button { width: 100%; }
  .pt-cards { grid-template-columns: 1fr; }
  .pt-main .pt-card { padding: 18px; }
  .pt-band { padding-inline: 18px; }
  .pt-band .pt-scene { display: none; }
  .pt-plane { aspect-ratio: auto; display: grid; gap: 16px; padding: 22px; }
  .pt-plane [data-proto-element] { position: relative; inset: auto; width: 100%; height: auto; max-height: none; min-height: 40px; overflow: visible; }
  .pt-plane .pt-input { padding: 11px; }
}
@media (forced-colors: active) {
  .pt-page [data-selected], .pt-page [data-edit]:focus-visible { outline-color: Highlight; }
  .pt-scene { display: none; }
}`;

const behavior = `(() => {
  'use strict';
  const pages = Array.from(document.querySelectorAll('[data-proto-screen]'));
  for (const node of document.querySelectorAll('[data-proto-vars]')) {
    for (const [name, value] of Object.entries(JSON.parse(node.dataset.protoVars))) {
      node.style.setProperty('--pt-' + name, value);
    }
  }
  function reset(page) {
    for (const field of page.querySelectorAll('input')) {
      field.value = '';
      field.removeAttribute('aria-invalid');
      field.nextElementSibling.hidden = true;
    }
    page.querySelector('.pt-alert').hidden = true;
  }
  for (const page of pages) {
    page.addEventListener('input', event => {
      const field = event.target;
      if (field instanceof HTMLInputElement && field.validity.valid) {
        field.removeAttribute('aria-invalid');
        field.nextElementSibling.hidden = true;
      }
    });
    page.addEventListener('keydown', event => {
      if (!event.isComposing && event.key === 'Enter' && event.target instanceof HTMLInputElement) {
        event.preventDefault();
        page.querySelector('button[data-proto-target]')?.click();
      }
    });
    page.addEventListener('click', event => {
      const button = event.target.closest('button[data-proto-target]');
      if (!button) return;
      let first;
      for (const field of page.querySelectorAll('input')) {
        if (field.validity.valid) continue;
        field.setAttribute('aria-invalid', 'true');
        field.nextElementSibling.hidden = false;
        first ??= field;
      }
      if (first) return first.focus();
      const target = pages.find(item => item.dataset.protoScreen === button.dataset.protoTarget);
      if (!target) {
        page.querySelector('.pt-alert').hidden = false;
        return;
      }
      reset(page);
      page.hidden = true;
      target.hidden = false;
      target.focus();
    });
  }
  window.addEventListener('pagehide', () => pages.forEach(reset));
})();`;

export const prototypePolicy = [
  "default-src 'none'", "base-uri 'none'", "form-action 'none'", "connect-src 'none'",
  "object-src 'none'", "frame-src 'none'", "img-src data:",
  "style-src 'sha256-Q62AQmFEqaORefqqyhp25/+Uvr+tfPYIvXmVQ7D4EIo='",
  "script-src 'sha256-Gs50Jf8BDQLUy1FoQyJBjnIwqHS9EVPgLn+4Mk5Lif0='",
].join('; ');

export function prototypeCode(prototype: Prototype, brand: BrandKit, assets: Assets): string {
  const selected = prototype.screens.find(screen => screen.id === prototype.startId) ?? prototype.screens[0];
  const pages = prototype.screens.map(screen => {
    const page = prototypePage(prototype, screen, brand, assets);
    if (screen !== selected) page.attrs.hidden = true;
    return markup(page, 2);
  }).join('\n');
  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="${prototypePolicy}">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${html(prototype.name)}</title>
  <style>${prototypeStyles}</style>
</head>
<body>
  <main class="pt-root">
${pages}
  </main>
  <script>${behavior}</script>
</body>
</html>`;
}
