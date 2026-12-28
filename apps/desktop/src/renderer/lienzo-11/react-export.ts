import type { BrandKit, Prototype } from '../../../../../packages/contracts/src/lienzo-prototype.ts';
import { prototypePage, prototypeStyles, type SurfaceNode } from '../prototype-code.ts';

const app = String.raw`import { createElement, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import data from './datos.json';

type Piece = {
  tag: string;
  attrs: Record<string, string | number | boolean>;
  vars?: Record<string, string>;
  children: (Piece | string)[];
};
const pages = data.pages as unknown as Piece[];
const tags = new Set('section header div span p img h1 button label input small strong'.split(' '));
const attributes = new Set((
  'class id type alt placeholder required autocomplete autocapitalize maxlength minlength spellcheck ' +
  'pattern hidden role tabindex aria-label aria-hidden aria-errormessage data-proto-screen ' +
  'data-proto-element data-proto-target data-proto-error'
).split(' '));
const names: Record<string, string> = {
  class: 'className', tabindex: 'tabIndex', maxlength: 'maxLength', minlength: 'minLength',
  autocomplete: 'autoComplete', spellcheck: 'spellCheck', autocapitalize: 'autoCapitalize',
};

// Los textos se muestran como texto. Solo las etiquetas y propiedades conocidas llegan a React.
function render(piece: Piece | string, key: number): ReactNode {
  if (typeof piece === 'string') return piece;
  if (!tags.has(piece.tag)) throw new Error('Elemento desconocido.');
  const props: Record<string, unknown> = { key };
  for (const [name, value] of Object.entries(piece.attrs)) {
    if (attributes.has(name)) props[names[name] ?? name] = value;
    else if (name === 'src' && piece.tag === 'img' && typeof value === 'string' &&
      /^recursos\/[a-z0-9-]+\.(?:png|jpg|webp)$/.test(value)) props.src = value;
    else throw new Error('Atributo desconocido.');
  }
  if (piece.vars) {
    props.style = Object.fromEntries(Object.entries(piece.vars).map(([k, v]) => ['--pt-' + k, v]));
  }
  return createElement(piece.tag, props, ...piece.children.map(render));
}

function mark(input: HTMLInputElement, invalid: boolean) {
  if (invalid) input.setAttribute('aria-invalid', 'true');
  else input.removeAttribute('aria-invalid');
  const error = input.nextElementSibling;
  if (error instanceof HTMLElement) error.hidden = !invalid;
}

export default function App() {
  const [active, open] = useState(data.startId);
  const root = useRef<HTMLElement>(null);
  const index = pages.findIndex(page => page.attrs['data-proto-screen'] === active);
  useLayoutEffect(() => {
    const host = root.current!;
    document.title = data.title;
    host.querySelector<HTMLElement>('[data-proto-screen]')?.focus();
    function clear() {
      for (const field of host.querySelectorAll('input')) field.value = '';
    }
    window.addEventListener('pagehide', clear);
    return () => window.removeEventListener('pagehide', clear);
  }, [active]);

  function go(button: HTMLButtonElement) {
    const host = root.current!;
    const fields = [...host.querySelectorAll('input')];
    for (const field of fields) mark(field, !field.validity.valid);
    const first = fields.find(field => !field.validity.valid);
    if (first) return first.focus();
    const id = button.dataset.protoTarget;
    if (!id || !pages.some(page => page.attrs['data-proto-screen'] === id)) {
      host.querySelector<HTMLElement>('.pt-alert')!.hidden = false;
      return;
    }
    for (const field of fields) field.value = '';
    host.querySelector<HTMLElement>('.pt-alert')!.hidden = true;
    open(id);
  }

  return <main ref={root} className="pt-root"
    onClick={event => {
      const button = event.target instanceof Element && event.target.closest('button');
      if (button instanceof HTMLButtonElement) go(button);
    }}
    onInput={event => {
      if (event.target instanceof HTMLInputElement && event.target.validity.valid) mark(event.target, false);
    }}
    onKeyDown={event => {
      if (event.key !== 'Enter' || event.nativeEvent.isComposing || !(event.target instanceof HTMLInputElement)) return;
      event.preventDefault();
      event.currentTarget.querySelector('button')?.click();
    }}>
    {render(pages[index]!, index)}
  </main>;
}
`;
const index = `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'; img-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Mi prototipo</title>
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
const readme = `# Prototipo React de LIENZO 1.1

1. Abre una terminal en esta carpeta con Node.js 24 o posterior y npm.
2. Revisa package.json y ejecuta npm install para obtener las dependencias. Necesitarás conexión o una caché local completa.
3. Ejecuta npm run build para comprobar los tipos y generar app.js.
4. Abre index.html en el navegador. Mantén juntos index.html, app.js, estilos.css y recursos.

## Cómo editarlo

- datos.json contiene el título, la pantalla inicial y las pantallas. Busca data-proto-element para localizar un elemento y data-proto-target para cambiar su destino.
- App.tsx dibuja las pantallas y controla las interacciones. main.tsx inicia React.
- estilos.css define la presentación. recursos incluye las imágenes originales utilizadas. Las fuentes dependen del equipo.

Vuelve a ejecutar npm run build tras editar los datos o el código. El formulario comprueba los campos localmente con datos ficticios. No incluye autenticación, persistencia ni conexión a un servidor. Conserva el proyecto editable de LIENZO por separado. Revisa permisos y metadatos de las imágenes antes de compartir.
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

/** El anfitrión valida el prototipo y las huellas antes de pasar los originales de confianza. */
export function reactFiles(prototype: Prototype, brand: BrandKit, assets: Record<string, string>): Record<string, Uint8Array> {
  const files: Record<string, Uint8Array> = {};
  const local = new Map<string, string>();
  const screens = new Set(prototype.screens.map(s => s.id));
  if (!screens.has(prototype.startId) || screens.size !== prototype.screens.length) {
    throw new Error('Revisa el identificador de las pantallas y el punto de entrada.');
  }
  let remaining = 32 * 1024 ** 2;
  function include(path?: string) {
    const uri = path && Object.hasOwn(assets, path) ? assets[path] : undefined;
    if (!uri) throw new Error('Recupera los originales antes de exportar el proyecto React.');
    if (local.has(uri)) return;
    const match = uri.length < 12 * 1024 ** 2 && /^data:image\/(png|jpeg|webp);base64,([a-zA-Z0-9+/]+={0,2})$/.exec(uri);
    if (!match || local.size >= 32) throw new Error('Usa hasta 32 imágenes PNG, JPEG o WebP del proyecto.');
    const binary = atob(match[2]!);
    if (!binary.length || binary.length > Math.min(remaining, 8 * 1024 ** 2)) {
      throw new Error('Cada imagen admite hasta 8 MiB y el conjunto hasta 32 MiB.');
    }
    remaining -= binary.length;
    const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
    const name = ext === 'webp' && (path === 'recursos/marca.webp' || path === 'recursos/lago.webp')
      ? path : 'recursos/imagen-' + (local.size + 1) + '.' + ext;
    files[name] = Uint8Array.from(binary, c => c.charCodeAt(0));
    local.set(uri, name);
  }
  if (brand.logoPath) include(brand.logoPath);
  for (const screen of prototype.screens) {
    for (const item of screen.elements) if (item.kind === 'image') include(item.imagePath);
  }
  function replaceImages(node: SurfaceNode) {
    if (node.tag === 'img') {
      const path = local.get(String(node.attrs.src));
      if (!path) throw new Error('Falta una imagen en la entrega.');
      node.attrs.src = path;
    }
    for (const child of node.children) if (typeof child !== 'string') replaceImages(child);
  }
  const pages = prototype.screens.map(screen => {
    const page = prototypePage(prototype, screen, brand, assets);
    replaceImages(page);
    return page;
  });
  const text = new TextEncoder();
  const json = (data: unknown) => text.encode(JSON.stringify(data, null, 2) + '\n');
  files['index.html'] = text.encode(index);
  files['estilos.css'] = text.encode(prototypeStyles + '\n#app > .pt-root > .pt-page { min-height: 100dvh; }\n');
  files['main.tsx'] = text.encode(main);
  files['App.tsx'] = text.encode(app);
  files['package.json'] = json(packageInfo);
  files['tsconfig.json'] = json(config);
  files['datos.json'] = json({ title: prototype.name, startId: prototype.startId, pages });
  files['README.md'] = text.encode(readme);
  return files;
}
