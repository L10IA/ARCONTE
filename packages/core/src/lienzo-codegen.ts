import { createHash } from 'node:crypto';
import {
  lienzoExportTargets,
  lienzoNodeAccessibleName,
  LienzoError,
  type LienzoButtonVariant,
  type LienzoCompiledFile,
  type LienzoCompileResult,
  type LienzoCompileWarning,
  type LienzoDesignToken,
  type LienzoDocument,
  type LienzoExportTarget,
  type LienzoFrame,
  type LienzoNode,
} from '../../contracts/src/lienzo.ts';
import { buildIsolatedPreviewDocument } from './isolated-preview-policy.ts';

function sha256Text(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function escapeJsxText(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('{', '&#123;')
    .replaceAll('}', '&#125;');
}

function escapeAttr(raw: string): string {
  return escapeHtml(raw).replaceAll('\n', ' ');
}

function slugifyToken(name: string): string {
  const clean = name
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return clean || 'token';
}

function toComponentName(raw: string | undefined, fallbackName: string): string {
  const base = (raw && raw.trim() ? raw.trim() : fallbackName)
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(part => part[0]!.toUpperCase() + part.slice(1))
    .join('');
  if (!base || /^\d/.test(base)) return 'LienzoScreen';
  return base.slice(0, 64);
}

function safeHref(href: string | undefined): string | null {
  if (!href) return null;
  const trimmed = href.trim();
  if (!trimmed || /^(?:javascript|vbscript|data|file|http|https):/i.test(trimmed)) return null;
  return trimmed;
}

function headingTagForNode(node: LienzoNode): 'h1' | 'h2' | 'h3' | 'p' {
  const size = node.style?.fontSize ?? 16;
  const weight = node.style?.fontWeight ?? 400;
  if (size >= 28 || (size >= 24 && weight >= 600)) return 'h1';
  if (size >= 20) return 'h2';
  if (size >= 17 && weight >= 600) return 'h3';
  return 'p';
}

function sortNodesVisually(nodes: readonly LienzoNode[]): LienzoNode[] {
  return [...nodes].sort((a, b) => (a.y !== b.y ? a.y - b.y : a.x !== b.x ? a.x - b.x : a.id.localeCompare(b.id)));
}

function buildTokensCss(tokens: readonly LienzoDesignToken[]): string {
  const lines = [':root {'];
  const sorted = [...tokens].sort((a, b) => a.id.localeCompare(b.id));
  for (const token of sorted) {
    lines.push(`  --lienzo-${slugifyToken(token.name)}: ${token.value};`);
  }
  lines.push('  --lienzo-font-sans: "Segoe UI", system-ui, sans-serif;');
  lines.push('  --lienzo-font-display: "Bahnschrift", "Segoe UI", sans-serif;');
  lines.push('  --lienzo-font-mono: "Cascadia Mono", Consolas, monospace;');
  lines.push('}');
  return lines.join('\n') + '\n';
}

function buttonClassForVariant(variant: LienzoButtonVariant | undefined): string {
  switch (variant ?? 'primary') {
    case 'secondary':
      return 'lz-btn lz-btn-secondary';
    case 'outline':
      return 'lz-btn lz-btn-outline';
    case 'text':
      return 'lz-btn lz-btn-text';
    case 'icon-only':
      return 'lz-btn lz-btn-icon';
    case 'primary':
    default:
      return 'lz-btn lz-btn-primary';
  }
}

function tailwindForButtonVariant(variant: LienzoButtonVariant | undefined): string {
  switch (variant ?? 'primary') {
    case 'secondary':
      return 'inline-flex items-center justify-center rounded px-4 py-2 text-sm font-medium bg-[#304b49] text-[#f1e6d4]';
    case 'outline':
      return 'inline-flex items-center justify-center rounded px-4 py-2 text-sm font-medium border border-[#86b1cf] text-[#f1e6d4]';
    case 'text':
      return 'inline-flex items-center justify-center rounded px-3 py-1.5 text-sm font-medium text-[#86b1cf] underline-offset-4 hover:underline';
    case 'icon-only':
      return 'inline-flex items-center justify-center rounded w-10 h-10 border border-[#86b1cf] text-[#f1e6d4]';
    case 'primary':
    default:
      return 'inline-flex items-center justify-center rounded px-4 py-2 text-sm font-semibold bg-[#e7ad58] text-[#1b1815]';
  }
}

function renderHtmlNode(node: LienzoNode, warnings: LienzoCompileWarning[]): string {
  const idAttr = `data-lienzo-node="${escapeAttr(node.id)}"`;
  const styleParts: string[] = [];
  if (node.style?.fill && node.style.fill !== 'transparent') styleParts.push(`background:${node.style.fill}`);
  if (node.style?.stroke) styleParts.push(`border:${node.style.strokeWidth ?? 1}px solid ${node.style.stroke}`);
  if (node.style?.radius !== undefined) styleParts.push(`border-radius:${node.style.radius}px`);
  if (node.style?.opacity !== undefined && node.style.opacity !== 1) styleParts.push(`opacity:${node.style.opacity}`);
  if (node.style?.fontSize) styleParts.push(`font-size:${node.style.fontSize}px`);
  if (node.style?.fontWeight) styleParts.push(`font-weight:${node.style.fontWeight}`);
  if (node.style?.textAlign) styleParts.push(`text-align:${node.style.textAlign}`);
  const styleAttr = styleParts.length > 0 ? ` style="${escapeAttr(styleParts.join(';'))}"` : '';

  switch (node.kind) {
    case 'text': {
      const tag = headingTagForNode(node);
      const body = escapeHtml(node.text ?? node.name);
      return `      <${tag} ${idAttr} class="lz-text"${styleAttr}>${body}</${tag}>`;
    }
    case 'button': {
      const cls = buttonClassForVariant(node.buttonVariant);
      const label = node.buttonVariant === 'icon-only' ? '●' : escapeHtml(node.text ?? node.name);
      const aria = escapeAttr(lienzoNodeAccessibleName(node));
      const href = safeHref(node.buttonHref);
      if (href) {
        return `      <a ${idAttr} class="${cls}" href="${escapeAttr(href)}" aria-label="${aria}"${styleAttr}>${label}</a>`;
      }
      return `      <button ${idAttr} type="button" class="${cls}" aria-label="${aria}"${styleAttr}>${label}</button>`;
    }
    case 'image': {
      const alt = escapeAttr(lienzoNodeAccessibleName(node));
      if (!node.imageRelativePath) {
        warnings.push({
          code: 'missing-image-asset',
          nodeId: node.id,
          frameId: node.frameId ?? undefined,
          message: `La capa de imagen «${node.name}» no tiene archivo local asignado; se generó un marcador accesible.`,
        });
        return `      <figure ${idAttr} class="lz-image-placeholder" aria-label="${alt}"${styleAttr}><figcaption>${escapeHtml(node.name)}</figcaption></figure>`;
      }
      return `      <figure ${idAttr} class="lz-figure"><img src="${escapeAttr(node.imageRelativePath)}" alt="${alt}" width="${Math.round(node.width)}" height="${Math.round(node.height)}" loading="lazy" /></figure>`;
    }
    case 'line':
      return `      <hr ${idAttr} class="lz-line"${styleAttr} />`;
    case 'arrow':
      return `      <div ${idAttr} class="lz-arrow" role="presentation" aria-hidden="true"${styleAttr}>→</div>`;
    case 'ellipse':
      return `      <div ${idAttr} class="lz-shape lz-ellipse" role="img" aria-label="${escapeAttr(lienzoNodeAccessibleName(node))}"${styleAttr}></div>`;
    case 'rect':
    default:
      return `      <div ${idAttr} class="lz-shape lz-rect" role="region" aria-label="${escapeAttr(lienzoNodeAccessibleName(node))}"${styleAttr}>${escapeHtml(node.name)}</div>`;
  }
}

function renderReactNode(node: LienzoNode): string {
  const aria = escapeAttr(lienzoNodeAccessibleName(node));
  switch (node.kind) {
    case 'text': {
      const tag = headingTagForNode(node);
      const tw = tag === 'h1' ? 'text-3xl font-bold tracking-tight' : tag === 'h2' ? 'text-xl font-semibold' : tag === 'h3' ? 'text-lg font-medium' : 'text-sm leading-relaxed';
      return `          <${tag} data-lienzo-node="${escapeAttr(node.id)}" className="${tw}">${escapeJsxText(node.text ?? node.name)}</${tag}>`;
    }
    case 'button': {
      const tw = tailwindForButtonVariant(node.buttonVariant);
      const label = node.buttonVariant === 'icon-only' ? '●' : escapeJsxText(node.text ?? node.name);
      const href = safeHref(node.buttonHref);
      if (href) {
        return `          <a data-lienzo-node="${escapeAttr(node.id)}" href="${escapeAttr(href)}" aria-label="${aria}" className="${tw}">${label}</a>`;
      }
      return `          <button data-lienzo-node="${escapeAttr(node.id)}" type="button" aria-label="${aria}" className="${tw}">${label}</button>`;
    }
    case 'image': {
      if (!node.imageRelativePath) {
        return `          <figure data-lienzo-node="${escapeAttr(node.id)}" aria-label="${aria}" className="flex items-center justify-center rounded border border-dashed border-[#86b1cf]/50 p-6 text-xs text-[#d5c5a8]">${escapeJsxText(node.name)}</figure>`;
      }
      return `          <figure data-lienzo-node="${escapeAttr(node.id)}" className="overflow-hidden rounded"><img src="${escapeAttr(node.imageRelativePath)}" alt="${aria}" width={${Math.round(node.width)}} height={${Math.round(node.height)}} loading="lazy" className="h-auto max-w-full" /></figure>`;
    }
    case 'line':
      return `          <hr data-lienzo-node="${escapeAttr(node.id)}" className="border-t border-[#d5c5a8]/30 my-2" />`;
    case 'arrow':
      return `          <div data-lienzo-node="${escapeAttr(node.id)}" aria-hidden="true" className="text-[#e7ad58] text-sm">→</div>`;
    case 'ellipse':
      return `          <div data-lienzo-node="${escapeAttr(node.id)}" role="img" aria-label="${aria}" className="rounded-full border border-[#86b1cf]/60 bg-[#2e2b27]" style={{ width: ${Math.round(node.width)}, height: ${Math.round(node.height)} }} />`;
    case 'rect':
    default:
      return `          <div data-lienzo-node="${escapeAttr(node.id)}" role="region" aria-label="${aria}" className="rounded border border-[#d5c5a8]/25 bg-[#2e2b27] p-4 text-sm">${escapeJsxText(node.name)}</div>`;
  }
}

function buildBaseStylesCss(frames: readonly LienzoFrame[]): string {
  const frameRules = frames.map(
    frame => `.lz-frame[data-frame-id="${frame.id}"] { max-width: ${Math.round(frame.width)}px; min-height: ${Math.min(720, Math.round(frame.height))}px; background: ${frame.background}; }`,
  );
  return [
    '*, *::before, *::after { box-sizing: border-box; }',
    'body { margin: 0; padding: 24px; background: #1b1815; color: #f1e6d4; font-family: var(--lienzo-font-sans, "Segoe UI", sans-serif); }',
    '.lz-page { display: flex; flex-direction: column; gap: 24px; align-items: center; }',
    '.lz-frame { width: 100%; padding: 24px; border: 1px solid rgba(213, 197, 168, 0.28); border-radius: 6px; display: flex; flex-direction: column; gap: 16px; }',
    '.lz-frame-header { font-family: var(--lienzo-font-mono, monospace); font-size: 12px; color: #86b1cf; letter-spacing: 0.04em; text-transform: uppercase; }',
    '.lz-text { margin: 0; line-height: 1.4; }',
    '.lz-btn { display: inline-flex; align-items: center; justify-content: center; width: fit-content; padding: 8px 16px; border-radius: 4px; font-weight: 600; text-decoration: none; cursor: pointer; border: 1px solid transparent; }',
    '.lz-btn-primary { background: #e7ad58; color: #1b1815; }',
    '.lz-btn-secondary { background: #304b49; color: #f1e6d4; }',
    '.lz-btn-outline { background: transparent; border-color: #86b1cf; color: #f1e6d4; }',
    '.lz-btn-text { background: transparent; color: #86b1cf; padding-inline: 4px; }',
    '.lz-btn-icon { width: 40px; height: 40px; padding: 0; border-color: #86b1cf; color: #f1e6d4; background: transparent; }',
    '.lz-figure { margin: 0; }',
    '.lz-figure img { max-width: 100%; height: auto; display: block; border-radius: 4px; }',
    '.lz-image-placeholder { margin: 0; padding: 20px; border: 1px dashed rgba(134, 177, 207, 0.5); border-radius: 4px; color: #86b1cf; font-size: 13px; }',
    '.lz-shape { padding: 14px; border-radius: 4px; border: 1px solid rgba(213, 197, 168, 0.25); }',
    '.lz-ellipse { border-radius: 9999px; width: 96px; height: 96px; }',
    '.lz-line { width: 100%; border: 0; border-top: 1px solid rgba(213, 197, 168, 0.35); margin: 4px 0; }',
    '.lz-arrow { color: #e7ad58; font-size: 18px; }',
    ...frameRules,
    '@media (max-width: 768px) { body { padding: 12px; } .lz-frame { padding: 16px; } }',
    '',
  ].join('\n');
}

/**
 * Compilador determinista de LIENZO (L2b): transforma un documento declarativo
 * en archivos listos para trabajar (`html-css` o `react-tailwind`) más una
 * vista previa aislada saneada mediante E4-4 (`buildIsolatedPreviewDocument`).
 */
export function compileLienzoDocument(
  doc: LienzoDocument,
  options: { target: LienzoExportTarget; frameId?: string | null; componentName?: string },
): LienzoCompileResult {
  if (!(lienzoExportTargets as readonly string[]).includes(options.target)) {
    throw new LienzoError('invalid-input', 'Formato de exportación de LIENZO inválido.');
  }

  const selectedFrames = options.frameId
    ? doc.frames.filter(frame => frame.id === options.frameId)
    : [...doc.frames];

  if (options.frameId && selectedFrames.length === 0) {
    throw new LienzoError('not-found', 'El marco seleccionado para compilar no existe.');
  }

  const warnings: LienzoCompileWarning[] = [];
  const visibleNodes = doc.nodes.filter(node => !node.hidden);
  const frameIdSet = new Set(selectedFrames.map(frame => frame.id));
  const orphanNodes = visibleNodes.filter(node => node.frameId === null || !frameIdSet.has(node.frameId));
  if (!options.frameId && orphanNodes.length > 0) {
    for (const orphan of orphanNodes) {
      warnings.push({
        code: 'orphan-node',
        nodeId: orphan.id,
        message: `La capa «${orphan.name}» está fuera de marco; se incluyó en un bloque libre.`,
      });
    }
  }

  const tokensCss = buildTokensCss(doc.tokens);
  const stylesCss = buildBaseStylesCss(selectedFrames);

  const frameSectionsHtml: string[] = [];
  for (const frame of selectedFrames) {
    const frameNodes = sortNodesVisually(visibleNodes.filter(node => node.frameId === frame.id));
    if (frameNodes.length === 0) {
      warnings.push({
        code: 'empty-frame',
        frameId: frame.id,
        message: `El marco «${frame.name}» no contiene capas visibles.`,
      });
    }
    const inner = frameNodes.map(node => renderHtmlNode(node, warnings)).join('\n');
    frameSectionsHtml.push(
      [
        `    <section class="lz-frame" data-frame-id="${escapeAttr(frame.id)}" aria-label="${escapeAttr(frame.name)}">`,
        `      <header class="lz-frame-header">${escapeHtml(frame.name)} · ${Math.round(frame.width)}×${Math.round(frame.height)}</header>`,
        inner || '      <p class="lz-text">Marco vacío</p>',
        '    </section>',
      ].join('\n'),
    );
  }

  if (!options.frameId && orphanNodes.length > 0) {
    const inner = sortNodesVisually(orphanNodes).map(node => renderHtmlNode(node, warnings)).join('\n');
    frameSectionsHtml.push(
      [
        '    <section class="lz-frame" data-frame-id="free-canvas" aria-label="Capas libres">',
        '      <header class="lz-frame-header">Capas libres</header>',
        inner,
        '    </section>',
      ].join('\n'),
    );
  }

  const htmlBody = ['  <main class="lz-page">', ...frameSectionsHtml, '  </main>'].join('\n');
  const previewBundle = buildIsolatedPreviewDocument({
    title: doc.name,
    htmlBody,
    css: `${tokensCss}\n${stylesCss}`,
  });

  if (previewBundle.blockedPatterns.length > 0) {
    warnings.push({
      code: 'sanitized-preview',
      message: `La vista previa aislada bloqueó patrones no seguros: ${previewBundle.blockedPatterns.join(', ')}.`,
    });
  }

  const files: LienzoCompiledFile[] = [];
  const pushFile = (path: string, language: LienzoCompiledFile['language'], content: string) => {
    files.push({ path, language, content, sha256: sha256Text(content) });
  };

  if (options.target === 'html-css') {
    const indexHtml = [
      '<!doctype html>',
      '<html lang="es">',
      '<head>',
      '  <meta charset="utf-8">',
      '  <meta name="viewport" content="width=device-width, initial-scale=1">',
      `  <title>${escapeHtml(doc.name)}</title>`,
      '  <link rel="stylesheet" href="./tokens.css">',
      '  <link rel="stylesheet" href="./styles.css">',
      '</head>',
      '<body>',
      htmlBody,
      '</body>',
      '</html>',
      '',
    ].join('\n');
    pushFile('index.html', 'html', indexHtml);
    pushFile('styles.css', 'css', stylesCss);
    pushFile('tokens.css', 'css', tokensCss);
  } else {
    const componentName = toComponentName(options.componentName, doc.name);
    const frameJsx = selectedFrames.map(frame => {
      const frameNodes = sortNodesVisually(visibleNodes.filter(node => node.frameId === frame.id));
      const inner = frameNodes.map(renderReactNode).join('\n');
      return [
        `        <section data-frame-id="${escapeAttr(frame.id)}" aria-label="${escapeAttr(frame.name)}" className="w-full max-w-[${Math.round(frame.width)}px] rounded-md border border-[#d5c5a8]/25 p-6 flex flex-col gap-4" style={{ background: ${JSON.stringify(frame.background)} }}>`,
        `          <header className="font-mono text-xs uppercase tracking-wider text-[#86b1cf]">${escapeJsxText(frame.name)} · ${Math.round(frame.width)}×${Math.round(frame.height)}</header>`,
        inner || '          <p className="text-sm text-[#d5c5a8]/70">Marco vacío</p>',
        '        </section>',
      ].join('\n');
    });
    const tsx = [
      "import './tokens.css';",
      '',
      `export interface ${componentName}Props {`,
      '  className?: string;',
      '}',
      '',
      `export function ${componentName}({ className = '' }: ${componentName}Props) {`,
      '  return (',
      '    <main className={`min-h-screen bg-[#1b1815] text-[#f1e6d4] p-6 flex flex-col items-center gap-6 ${className}`.trim()}>',
      ...frameJsx,
      '    </main>',
      '  );',
      '}',
      '',
    ].join('\n');
    pushFile(`${componentName}.tsx`, 'tsx', tsx);
    pushFile('tokens.css', 'css', tokensCss);
  }

  const readme = [
    `# ${doc.name} (exportado desde LIENZO)`,
    '',
    `- **Documento:** \`${doc.id}\` (revisión \`${doc.revision}\`)`,
    `- **Destino:** \`${options.target}\``,
    `- **Marcos incluidos:** ${selectedFrames.length}`,
    `- **Vista previa aislada (E4-4) SHA-256:** \`${previewBundle.sha256}\``,
    '',
    '## Archivos generados',
    ...files.map(file => `- \`${file.path}\` (\`${file.sha256.slice(0, 12)}\`)`),
    '',
  ].join('\n');
  pushFile('README.md', 'markdown', readme);

  const bundleSha256 = sha256Text(files.map(f => `${f.path}:${f.sha256}`).join('\n'));

  return {
    documentId: doc.id,
    documentName: doc.name,
    revision: doc.revision,
    target: options.target,
    frameIds: selectedFrames.map(frame => frame.id),
    files,
    previewHtml: previewBundle.html,
    previewSha256: previewBundle.sha256,
    bundleSha256,
    warnings,
  };
}
