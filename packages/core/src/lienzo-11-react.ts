import {parseFree,type FreeDoc} from './lienzo-11-free.ts';
import {freeStyles,piece11} from './lienzo-11-free-export.ts';

// Proyecto React del documento combinado. Usa la misma descripción de piezas que el HTML, sin dependencias de LIENZO.
const app = String.raw`import { createElement, useEffect, useRef, useState, type ReactNode } from 'react';
import data from './datos.json';

type Piece = { tag: string; attrs: Record<string, string | true>; style: Record<string, string>; text: string; path?: string };
type Page = { id: string; name: string; background: string; pieces: Piece[] };
const pages = data.pages as unknown as Page[];
const tags = new Set(['h2', 'p', 'button', 'input', 'img', 'div', 'svg']);
const names: Record<string, string> = { autocomplete: 'autoComplete', spellcheck: 'spellCheck' };
const attributes = new Set(['data-free-layer', 'data-to', 'data-skip', 'type', 'placeholder', 'aria-label', 'aria-hidden',
  'autocomplete', 'spellcheck', 'required', 'disabled', 'title', 'role', 'alt', 'viewBox']);
const camel = (name: string) => name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());

// Los textos se muestran como texto. Solo las etiquetas y propiedades conocidas llegan a React.
function render(piece: Piece): ReactNode {
  if (!tags.has(piece.tag)) throw new Error('Elemento desconocido.');
  const props: Record<string, unknown> = { key: piece.attrs['data-free-layer'] };
  for (const [name, value] of Object.entries(piece.attrs)) {
    if (attributes.has(name)) props[names[name] ?? name] = value;
    else if (name === 'src' && typeof value === 'string' && /^recursos\/imagen-\d+\.(?:png|jpg|webp)$/.test(value)) props.src = value;
    else throw new Error('Atributo desconocido.');
  }
  props.style = Object.fromEntries(Object.entries(piece.style).map(([name, value]) => [camel(name), value]));
  if (piece.tag === 'svg') return createElement('svg', props, createElement('path', { d: piece.path }));
  return piece.tag === 'input' || piece.tag === 'img' ? createElement(piece.tag, props) : createElement(piece.tag, props, piece.text);
}

export default function App() {
  const [active, open] = useState(data.start);
  const [notice, warn] = useState('');
  const host = useRef<HTMLElement>(null);
  const moved = useRef(false);
  const page = pages.find(item => item.id === active) ?? pages[0]!;
  useEffect(() => {
    document.title = data.title;
    if (!moved.current) return;
    host.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [active]);

  function go(button: HTMLButtonElement) {
    const target = button.dataset.to;
    if (!target || !pages.some(item => item.id === target)) return;
    if (button.dataset.skip === undefined) {
      const wrong = [...host.current!.querySelectorAll('input')].filter(field => !field.validity.valid);
      for (const field of wrong) field.setAttribute('aria-invalid', 'true');
      if (wrong[0]) {
        warn(wrong[0].validity.valueMissing ? 'Completa el campo obligatorio.' : 'Revisa el formato del correo.');
        wrong[0].focus();
        return;
      }
    }
    moved.current = true;
    warn('');
    open(target);
  }

  return <>
    <main aria-label={data.title}>
      <section key={page.id} ref={host} tabIndex={-1} aria-label={page.name} data-free-page={page.id} style={{ background: page.background }}
        onClick={event => {
          const button = event.target instanceof Element && event.target.closest('button');
          if (button instanceof HTMLButtonElement) go(button);
        }}
        onInput={event => {
          if (event.target instanceof HTMLInputElement && event.target.validity.valid) {
            event.target.removeAttribute('aria-invalid');
            warn('');
          }
        }}
        onKeyDown={event => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing || !(event.target instanceof HTMLInputElement)) return;
          event.preventDefault();
          event.currentTarget.querySelector<HTMLButtonElement>('button[data-to]:not([data-skip])')?.click();
        }}>
        {page.pieces.map(render)}
      </section>
    </main>
    <div id="notice" role="alert" hidden={!notice}>{notice}</div>
  </>;
}
`;
const index = (language: string, title: string) => `<!doctype html>
<html lang="${language}">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'; img-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${title}</title>
  <link rel="stylesheet" href="./estilos.css">
  <script src="./app.js" defer></script>
</head>
<body><div id="app"></div></body>
</html>
`;
const main = `import { createRoot } from 'react-dom/client';
import App from './App';

createRoot(document.getElementById('app')!).render(<App />);
`;
const readme = `# Proyecto React de LIENZO 1.1

1. Abre una terminal en esta carpeta con Node.js 24 o posterior y npm.
2. Revisa package.json y ejecuta npm install. Necesitarás conexión o una caché local completa.
3. Ejecuta npm run build para comprobar los tipos y generar app.js.
4. Abre index.html. Mantén juntos index.html, app.js, estilos.css y recursos.

## Cómo editarlo

- datos.json contiene las pantallas visibles y sus piezas. data-free-layer identifica cada pieza y data-to indica su destino.
- App.tsx dibuja las pantallas y comprueba los formularios. main.tsx inicia React.
- estilos.css define la base común. Las medidas son relativas al ancho de la pantalla.

Los formularios se comprueban en el navegador con datos ficticios. No hay autenticación, servidor ni datos guardados. Las capas ocultas quedan fuera.
Conserva el editable de LIENZO por separado.
`;
const packageInfo = {
  name: 'prototipo-lienzo', private: true, version: '1.0.0', type: 'module',
  scripts: { build: 'tsc --noEmit && esbuild main.tsx --bundle --jsx=automatic --target=es2022 --minify --outfile=app.js' },
  dependencies: { react: '19.3.1', 'react-dom': '19.3.1' },
  devDependencies: { '@types/react': '19.3.0', '@types/react-dom': '19.3.0', esbuild: '0.28.2', typescript: '7.0.2' },
};
const config = {
  compilerOptions: {
    target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', jsx: 'react-jsx',
    strict: true, noUncheckedIndexedAccess: true, resolveJsonModule: true, noEmit: true,
    skipLibCheck: true, types: ['react', 'react-dom'],
  },
  include: ['*.tsx'],
};
const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

export function reactProject11(value: FreeDoc, language = 'es'): Record<string, Uint8Array> {
  const doc = parseFree(JSON.stringify(value)), files: Record<string, Uint8Array> = {}, images = new Map<string, string>();
  function image(uri: string) {
    const known = images.get(uri);
    if (known) return known;
    const match = /^data:image\/(png|jpeg|webp);base64,(.+)$/.exec(uri)!;
    if (images.size >= 32) throw Error('El proyecto React admite hasta 32 imágenes distintas. Reutiliza algunas o entrega el paquete de revisión.');
    const name = 'recursos/imagen-' + (images.size + 1) + '.' + (match[1] === 'jpeg' ? 'jpg' : match[1]);
    files[name] = Uint8Array.from(atob(match[2]!), c => c.charCodeAt(0));
    images.set(uri, name);
    return name;
  }
  const pages = doc.pages.map(p => ({ id: p.id, name: p.name, background: p.bg, pieces: p.layers.filter(l => !l.hidden).map(l => {
    const piece = piece11(l, doc);
    return typeof piece.attrs.src === 'string' ? { ...piece, attrs: { ...piece.attrs, src: image(piece.attrs.src) } } : piece;
  }) }));
  const text = new TextEncoder(), json = (data: unknown) => text.encode(JSON.stringify(data, null, 2) + '\n');
  files['index.html'] = text.encode(index(language, escape(doc.name)));
  files['estilos.css'] = text.encode(freeStyles(doc) + '\n');
  files['main.tsx'] = text.encode(main);
  files['App.tsx'] = text.encode(app);
  files['package.json'] = json(packageInfo);
  files['tsconfig.json'] = json(config);
  files['datos.json'] = json({ title: doc.name, start: doc.start, pages });
  files['README.md'] = text.encode(readme);
  return files;
}
